// Fetches pages of a running site with plain HTTP requests and checks every security header against the expected values
// (the same text the site serves, from @astro/chain). Works on localhost and on the live host. Sends GET requests to the
// site you name and nothing else.
//
// Usage: node scripts/check-site.ts <url> [--development]
//   --development  expect the policy a `next dev` server serves (eval allowed, no upgrade of insecure requests)
import { readFileSync } from 'node:fs';
import { isPublicReplay } from '@astro/chain/replay';
import { HERO } from '../apps/web/src/landing/copy.ts';
import { buildStory } from '../apps/web/src/landing/story.ts';
import { HOW } from '../apps/web/src/landing/how.ts';
import { CLOSING } from '../apps/web/src/landing/closing.ts';
import { FOOTER, HEADER_CTA, HEADER_LINKS, REPOSITORY_URL, SKIP_LABEL } from '../apps/web/src/site/chrome.ts';
import { FAQ, faqCount } from '../apps/web/src/landing/faq.ts';
import { LIVE } from '../apps/web/src/landing/live.ts';
import { LIVE_PAGE } from '../apps/web/src/landing/live-page.ts';
import { SUMMARY_WORDS } from '../apps/web/src/landing/live-board.ts';
import { STAT_LABELS, STAT_WAIT, STATUS_PAGE } from '../apps/web/src/landing/wallet-status.ts';
import { canonicalUrl } from '@astro/chain/host';
import { RENAMED } from '../apps/web/src/site/renamed.ts';
import { NETWORK } from '../apps/web/src/site/network.ts';
import { buildDocs, searchIndex } from '../apps/web/src/docs/registry.ts';
import type { DocsPage } from '../apps/web/src/docs/types.ts';
import { tidy } from '../apps/web/src/lib/numbers.ts';
import { REPLAY_PAGE, buildCast, buildOutcome, buildTimeline, replayView } from '../apps/web/src/landing/replay-page.ts';
import { VERIFY_TEXT } from '@astro/chain/replay-check';

import type { Piece } from '@astro/chain/replay-text';
import type { PublicReplay } from '@astro/chain/replay';
import { buildTrust, CHECK_HREF, indexText } from '../apps/web/src/landing/trust.ts';
import { buildVerify, explorerTxUrl } from '../apps/web/src/landing/verify.ts';
import type { Verify } from '../apps/web/src/landing/verify.ts';
import { RULE_WORDS, buildRule } from '../apps/web/src/landing/rule.ts';
import type { Trust } from '../apps/web/src/landing/trust.ts';
import type { Story } from '../apps/web/src/landing/story.ts';
import { cspProblems, nonceOf, STATIC_HEADERS } from '@astro/chain';
import { bundleProblems, clientProblems, hostRuleVerdict } from './check-bundle.ts';

export interface HeaderReport {
  path: string;
  status: number;
  problems: string[];
}

/** Problems with one response's headers; empty when all are as expected. */
export function headerProblems(headers: Headers, development: boolean): string[] {
  const problems: string[] = [];
  for (const { key, value } of STATIC_HEADERS) {
    // a local plain http server must not send HSTS meaningfully, but the value is still ours to set; check it everywhere
    const got = headers.get(key);
    if (got !== value) problems.push(`${key}: expected "${value}", got ${got === null ? 'nothing' : `"${got}"`}`);
  }
  const csp = headers.get('content-security-policy');
  if (csp === null) problems.push('Content-Security-Policy: missing');
  else problems.push(...cspProblems(csp, development).map((p) => `Content-Security-Policy: ${p}`));
  if (headers.get('x-powered-by') !== null) problems.push('X-Powered-By: should not be sent');
  return problems;
}

/** Problems with the markup of one HTML response: every script and stylesheet is ours and carries the request's nonce; no inline style. */
export function markupProblems(body: string, nonce: string, base: string): string[] {
  const problems: string[] = [];
  const origin = new URL(base).origin;
  const attrOf = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((v) => v !== undefined);
  for (const [tag] of body.matchAll(/<script\b[^>]*>/gi)) {
    if (attrOf(tag, 'nonce') !== nonce) problems.push(`a script has no nonce, or not this request's nonce: ${tag.slice(0, 80)}`);
    const src = attrOf(tag, 'src');
    if (src !== undefined && new URL(src, base).origin !== origin) problems.push(`a script is loaded from another origin: ${src}`);
  }
  for (const [tag] of body.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attrOf(tag, 'rel') ?? '').toLowerCase();
    const href = attrOf(tag, 'href');
    if (rel !== 'canonical' && href !== undefined && new URL(href, base).origin !== origin) problems.push(`a link points to another origin: ${href}`);
    if ((rel === 'stylesheet' || rel === 'preload') && attrOf(tag, 'nonce') !== nonce) problems.push(`a ${rel} link has no nonce: ${tag.slice(0, 80)}`);
  }
  if (/<style\b(?![^>]*\bnonce=)/i.test(body)) problems.push('a style element has no nonce');
  if (/<[a-z][^>]*\sstyle\s*=/i.test(body)) problems.push('an inline style attribute (the policy blocks it)');
  return problems;
}

/** The same-origin script files a page loads: script elements and script preloads (the host rule sits in a chunk that may only be preloaded). */
export function scriptUrls(body: string, base: string): string[] {
  const origin = new URL(base).origin;
  const attrOf = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((v) => v !== undefined);
  const urls = new Set<string>();
  const add = (value: string | undefined): void => {
    if (value === undefined) return;
    const url = new URL(value, base);
    if (url.origin === origin && /\.js$/.test(url.pathname)) urls.add(url.href);
  };
  for (const [tag] of body.matchAll(/<script\b[^>]*>/gi)) add(attrOf(tag, 'src'));
  for (const [tag] of body.matchAll(/<link\b[^>]*>/gi)) if ((attrOf(tag, 'as') ?? '').toLowerCase() === 'script') add(attrOf(tag, 'href'));
  return [...urls].sort();
}

/**
 * The old addresses and where each must lead: a permanent redirect (308) to the new address with the rest of the path and the query kept.
 * Built from the list next.config.ts uses, plus a status page with its stack and a page with a query.
 */
export const REDIRECTS: ReadonlyArray<{ from: string; to: string }> = [
  ...RENAMED.map(([from, to]) => ({ from, to })),
  { from: `/s/C${'A'.repeat(55)}`, to: `/check/C${'A'.repeat(55)}` },
  { from: `/s/C${'A'.repeat(55)}?stack=stack2`, to: `/check/C${'A'.repeat(55)}?stack=stack2` },
  { from: '/replay?from=link', to: '/rescue?from=link' },
];

/**
 * Requests, and what each must show: the three pages (the gate twice, to see a fresh nonce), a page that does not exist, and a prefetch
 * request, which once slipped past the proxy. Every one must carry the full set of headers.
 */
const REQUESTS: ReadonlyArray<{ path: string; status: number; headers?: Record<string, string>; json?: true; assets?: true; landing?: true; live?: true; page?: 'lookup' | 'status' | 'invalid' | 'replay'; docs?: string }> = [
  // the home page also has its icons and fonts fetched (see assetProblems) and its hero read (see landingProblems)
  { path: '/', status: 200, assets: true, landing: true },
  { path: '/passkey-check', status: 200 },
  { path: '/passkey-check', status: 200 },
  { path: '/passkey-check', status: 200, headers: { Purpose: 'prefetch' } },
  { path: '/passkey-check', status: 200, headers: { 'next-router-prefetch': '1' } },
  { path: '/wallet', status: 200 },
  { path: '/wallet', status: 200, headers: { Purpose: 'prefetch' } },
  // the replay page: static data from the published record, no chain read
  { path: '/rescue', status: 200, page: 'replay' },
  // the live page: the board, health, host and build panels that the home page used to carry, served in their waiting state
  { path: '/live', status: 200, live: true },
  // the wallet lookup page the home page links to
  { path: '/check', status: 200, page: 'lookup' },
  // the public status page: a well formed address is served (200), the page reads the chain in the browser
  { path: `/check/C${'A'.repeat(55)}`, status: 200, page: 'status' },
  { path: `/check/C${'A'.repeat(55)}?stack=stack2`, status: 200, page: 'status' },
  // an address that is not a wallet address: the page says so and shows the lookup again
  { path: '/check/not-an-address', status: 200, page: 'invalid' },
  // the board's read: a plain GET that answers 200 with JSON (it reads the chain on our side; a failed reading is said inside the answer, not by a status)
  { path: '/api/board', status: 200, json: true },
  // the docs: every page of the sidebar, its own address (the introduction is /docs), and the static search index
  ...docsPaths().map((path) => ({ path, status: 200, docs: path })),
  { path: '/docs/search-index.json', status: 200 },
  { path: '/docs/introduction', status: 404 },
  { path: '/docs/no-such-page', status: 404 },
  { path: '/no-such-page', status: 404 },
];

/**
 * The landing hero as the server sends it, before any script runs: one h1 with both lines in order, the second section's h2, the scene in its plain
 * state (the dissolve is switched on only by script), a canvas only if it is hidden from screen readers, the title and a description.
 */
export function landingProblems(body: string): string[] {
  const problems: string[] = [];
  const text = (html: string): string =>
    html
      .replace(/<[^>]*>/g, ' ')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const h1s = [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  if (h1s.length !== 1) problems.push(`the home page has ${h1s.length} h1 headings, expected 1`);
  else if (!/^Out before\s+the borrow\.$/.test(text(h1s[0]?.[1] ?? ''))) problems.push(`the h1 reads "${text(h1s[0]?.[1] ?? '')}", expected "Out before the borrow."`);
  const target = /<h2\b[^>]*data-dissolve-role="target"[^>]*>([\s\S]*?)<\/h2>/i.exec(body);
  if (target === null) problems.push('the second section has no heading');
  else if (!/^The window was\s+\S+\s+ledgers?\.$/.test(text(target[1] ?? ''))) problems.push(`the second heading reads "${text(target[1] ?? '')}"`);
  if (!/id="landing-scene"[^>]*data-dissolve="off"/.test(body)) problems.push('the scene is not in its plain state (data-dissolve="off") in the served page');
  for (const [tag] of body.matchAll(/<canvas\b[^>]*>/gi)) if (!/aria-hidden="true"/.test(tag)) problems.push(`a canvas is not hidden from screen readers: ${tag.slice(0, 80)}`);
  const sentence = /<p class="hero-sentence">([\s\S]*?)<\/p>/.exec(body);
  if (sentence === null) problems.push('the hero has no sentence');
  else if (text(sentence[1] ?? '') !== HERO.sentence) problems.push(`the hero sentence reads "${text(sentence[1] ?? '')}", expected the one in landing/copy.ts`);
  // the plain-words line under it
  const plain = /<p class="hero-plain">([\s\S]*?)<\/p>/.exec(body);
  if (plain !== null && text(plain[1] ?? '') !== HERO.plain) problems.push(`the plain line under the hero reads "${text(plain[1] ?? '')}", expected the one in landing/copy.ts`);
  if (plain === null && /class="hero-sentence"/.test(body)) problems.push('the hero has no plain-words line under its sentence');
  if (/scene-debug/.test(body.replace(/<link[^>]*>/g, ''))) problems.push('a debug readout is still in the home page');
  if (!/<title>Astro la Vista<\/title>/.test(body)) problems.push('the title is not "Astro la Vista"');
  if (!/<meta name="description" content="[^"]{40,}"/.test(body)) problems.push('the meta description is missing or short');
  return problems;
}

/** The committed replay record, the one the home page is built from. */
function publishedReplay() {
  const data: unknown = JSON.parse(readFileSync(new URL('../apps/web/src/replay/published.json', import.meta.url), 'utf8'));
  return isPublicReplay(data) ? data : undefined;
}

function storyOfRecord(): Story | undefined {
  const replay = publishedReplay();
  return replay === undefined ? undefined : buildStory(replay);
}

/**
 * The recorded rescue as the server sends it, inside the landing scene after the second heading: six steps as an ordered list of real text, in order,
 * each with the title and sentences the record gives (landing/story.ts); the scene in its plain state (the pinned scroll is switched on only by
 * script); the picture hidden from screen readers and holding one drawing and one canvas; no style attribute anywhere in it; and, at the end, the
 * scope line and the two links (our /rescue page and its verify block).
 */
export function storyProblems(body: string, story: Story | undefined): string[] {
  if (story === undefined) return ['the committed record gives no story, so there is nothing to check the page against'];
  const problems: string[] = [];
  const text = (html: string): string =>
    html
      .replace(/<[^>]*>/g, ' ')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const start = body.indexOf('class="story-label"');
  const end = start < 0 ? -1 : body.indexOf('</section>', start);
  if (start < 0 || end < 0) return ['the home page has no recorded rescue after the second heading'];
  const html = body.slice(start, end);
  if (!/id="landing-scene"[^>]*data-dissolve="off"/.test(body)) problems.push('the scene is not in its plain state (data-dissolve="off") in the served page');
  if (!/id="landing-scene"[^>]*data-story/.test(body)) problems.push('the scene does not say that it holds a story (data-story)');
  const list = /<ol\b[^>]*class="story-steps"[^>]*>([\s\S]*?)<\/ol>/.exec(html);
  const items = list === null ? [] : [...(list[1] ?? '').matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)];
  if (items.length !== story.steps.length) problems.push(`the recorded rescue has ${items.length} steps, expected ${story.steps.length}`);
  story.steps.forEach((step, i) => {
    const item = items[i]?.[1] ?? '';
    const title = /<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(item);
    if (text(title?.[1] ?? '') !== step.title) problems.push(`step ${i + 1} is titled "${text(title?.[1] ?? '')}", expected "${step.title}"`);
    if (!text(item).includes(step.text)) problems.push(`step ${i + 1} does not hold the sentences the record gives`);
  });
  if (html.indexOf('class="story-steps"') > html.indexOf('class="story-visual"')) problems.push('the picture comes before the steps in the page: the text must come first in reading order');
  const visual = /<div\b[^>]*class="story-visual"[^>]*>[\s\S]*$/.exec(html);
  if (visual === null || !/^<div\b[^>]*aria-hidden="true"/.test(visual[0])) problems.push('the picture is not hidden from screen readers');
  if (((visual?.[0] ?? '').match(/<svg\b/g) ?? []).length !== 1 || ((visual?.[0] ?? '').match(/<canvas\b/g) ?? []).length !== 1) problems.push('the picture should hold exactly one drawing and one canvas');
  if (/\sstyle=/.test(html)) problems.push('the recorded rescue has a style attribute');
  const hrefs = [...html.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map((m) => m[1] ?? '');
  if (!hrefs.includes(story.links.all.href)) problems.push(`the recorded rescue does not link to ${story.links.all.href}`);
  if (hrefs.some((h) => h.includes('#verify'))) problems.push('the recorded rescue still carries its own check link: the band after it replaces it');
  if (!text(html).includes(story.scope)) problems.push('the recorded rescue does not say that it is a staged replay on the test network');
  return problems;
}

function verifyOfRecord(): Verify | undefined {
  const replay = publishedReplay();
  const config = JSON.parse(readFileSync(new URL('../apps/web/src/generated/app-config.json', import.meta.url), 'utf8')) as { stacks: { id: string; runs?: { run: number; pool: string; served?: boolean }[] }[] };
  return replay === undefined ? undefined : buildVerify(replay, config.stacks);
}

/**
 * The "Check it yourself" band as the server sends it: three checks in order, the transaction hash and the wallet address the ones the record gives (never
 * others), the explorer link in the explorer's documented form with the whole hash, the verify link to /rescue#verify, the status link to /check/<address> with the
 * stack of the recorded run, outside links with rel noopener noreferrer, the whole values in the accessible names, and no style attribute. The outside
 * explorer is not fetched.
 */
export function verifyProblems(body: string, verify: Verify | undefined): string[] {
  if (verify === undefined) return ['the committed record gives no band to check, so there is nothing to check the page against'];
  const section = /<section class="verify"[\s\S]*?<\/section>/.exec(body)?.[0];
  if (section === undefined) return ['the home page has no "Check it yourself" band'];
  const problems: string[] = [];
  if (/\sstyle=/.test(section)) problems.push('the band has a style attribute');
  const items = [...section.matchAll(/<li class="verify-check" data-check="([a-z]+)">([\s\S]*?)<\/li>/g)];
  if (items.map((m) => m[1]).join() !== verify.checks.map((c) => c.id).join()) problems.push(`the band's checks are ${items.map((m) => m[1]).join()}, expected ${verify.checks.map((c) => c.id).join()}`);
  verify.checks.forEach((check, i) => {
    const html = items[i]?.[2] ?? '';
    const link = /<a class="verify-link" href="([^"]*)"([^>]*)>/.exec(html);
    if (link === null || (link[1] ?? '').replace(/&amp;/g, '&') !== check.link.href) problems.push(`check ${i + 1} links to "${link?.[1]}", expected ${check.link.href}`);
    const outside = /^https:\/\//.test(link?.[1] ?? '');
    if (outside !== check.link.external) problems.push(`check ${i + 1}: an outside link must be marked as one, and an inside one must not`);
    if (outside && !/rel="noopener noreferrer"/.test(link?.[2] ?? '')) problems.push(`check ${i + 1}: the outside link lacks rel="noopener noreferrer"`);
    if (check.code !== undefined) {
      if (!html.includes(check.code.short) || !html.includes(check.code.label)) problems.push(`check ${i + 1} does not show the record's value and its whole accessible name`);
      if (!html.includes(`title="${check.code.full}"`)) problems.push(`check ${i + 1} lacks the whole value in the code's title`);
    }
  });
  const first = verify.checks[0];
  if (first !== undefined && first.link.href !== explorerTxUrl(first.code?.full ?? '')) problems.push('the explorer link is not the explorer\'s documented transaction address for the record\'s hash');
  if (!/^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/.test(first?.link.href ?? '')) problems.push('the explorer link is not of the form https://stellar.expert/explorer/testnet/tx/<64 hex>');
  if (!/^\/check\/C[A-Z2-7]{55}\?stack=stack[12]$/.test(verify.checks[2]?.link.href ?? '')) problems.push('the status link is not /check/<address>?stack=<stack>');
  if (verify.checks[1]?.link.href !== '/rescue#verify') problems.push('the verify link is not /rescue#verify');
  return problems;
}

/**
 * "The whole rule" as the server sends it: the caption names the file and the lines, every line is there in order with its number, the pieces carry only
 * classes (no style attribute), the proof count and the existing no-review sentence are there, and the link goes to the same lines at the repository with
 * rel noopener noreferrer. That the lines equal the contract's own is the drift test's (scripts/test/rule.test.ts).
 */
export function ruleProblems(body: string): string[] {
  const rule = buildRule();
  const section = /<div class="rule"[\s\S]*?<div class="trust-still"/.exec(body)?.[0];
  if (section === undefined) return ['the trust section has no "The whole rule" panel'];
  const problems: string[] = [];
  const text = (html: string): string => html.replace(/<[^>]*>/g, '').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  if (/\sstyle=/.test(section)) problems.push('the rule panel has a style attribute');
  if (!section.includes(`<figcaption>${rule.caption}</figcaption>`)) problems.push('the rule panel\'s caption does not name the file and the lines');
  const rows = [...section.matchAll(/<span class="rl" data-n="(\d+)">([\s\S]*?)<\/span>(?=<span class="rl"|<\/code>)/g)];
  if (rows.length !== rule.lines.length) problems.push(`the rule panel shows ${rows.length} lines, expected ${rule.lines.length}`);
  rule.lines.forEach((line, i) => {
    const row = rows[i];
    if (row === undefined) return;
    if (Number(row[1]) !== line.n) problems.push(`line ${i + 1} of the panel is numbered ${row[1]}, expected ${line.n}`);
    if (text(row[2] ?? '') !== `${line.pieces.map((p) => p.text).join('')}\n`) problems.push(`line ${line.n} of the panel differs from the source`);
  });
  if (!new RegExp(`<b class="rule-count">${rule.proofs}</b>`).test(section)) problems.push('the rule panel does not show the proof count');
  if (!section.includes(RULE_WORDS.review)) problems.push('the rule panel lacks the no-outside-review line');
  if (!section.includes(`href="${rule.href}" rel="noopener noreferrer" target="_blank"`)) problems.push('the rule panel does not link to the same lines at the repository');
  return problems;
}

function trustOfRecord(): Trust | undefined {
  const replay = publishedReplay();
  return replay === undefined ? undefined : buildTrust(replay);
}

/**
 * The trust section as the server sends it: its label and heading, the card (the wallet, the supplied amount, the exit rule, the alarm) with the caption
 * that says it is a recorded wallet, the four notes as real text in reading order, the block of what the owner still relies on with its items and its one
 * link, nothing in it as a style attribute, and the section complete in the served markup (the reveal is script's, so nothing is hidden before it runs).
 */
export function trustProblems(body: string, trust: Trust | undefined): string[] {
  if (trust === undefined) return ['the committed record gives no trust section, so there is nothing to check the page against'];
  const text = (html: string): string =>
    html
      .replace(/<[^>]*>/g, ' ')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const start = body.indexOf('<section class="trust"');
  const end = start < 0 ? -1 : body.indexOf('</section>', start);
  if (start < 0 || end < 0) return ['the home page has no trust section'];
  const html = body.slice(start, end);
  const problems: string[] = [];
  const words = text(html);
  if (!/<section class="trust" id="trust" aria-labelledby="trust-title"/.test(html)) problems.push('the trust section is not named by its heading');
  const plain = (s: string): string => text(s).replace(/\s+([.,])/g, '$1');
  const heading = /<h2\b[^>]*id="trust-title"[^>]*>([\s\S]*?)<\/h2>/.exec(html);
  if (plain(heading?.[1] ?? '') !== trust.heading) problems.push(`the trust heading is "${plain(heading?.[1] ?? '')}", expected "${trust.heading}"`);
  if (((heading?.[1] ?? '').match(/data-trust-mark/g) ?? []).length !== 1) problems.push('the trust heading should have exactly one word on the colour block');
  if (!/class="trust-label"[^>]*>\s*Trust\s*</.test(html)) problems.push('the trust section has no "Trust" label');
  const cardWords = text(/<dl\b[^>]*data-trust-card[^>]*>([\s\S]*?)<\/dl>/.exec(html)?.[1] ?? '');
  const cardParts = [trust.card.walletLabel, trust.card.wallet, trust.card.suppliedLabel, trust.card.amount, trust.card.ruleLabel, trust.card.rule, trust.card.level, trust.card.alarmLabel, trust.card.alarm];
  if (trust.card.unit !== undefined) cardParts.push(trust.card.unit);
  for (const part of cardParts) {
    if (!` ${cardWords} `.includes(part.length < 3 ? ` ${part} ` : part)) problems.push(`the card lacks "${part}"`);
  }
  if (!/<p class="trust-caption">([^<]*)<\/p>/.test(html) || !words.includes(trust.card.caption)) problems.push('the card has no caption saying where its wallet is from');
  const notes = [...html.matchAll(/<div\b[^>]*data-trust-note[^>]*>([\s\S]*?)<\/div><\/div>/g)];
  if (notes.length !== trust.notes.length) problems.push(`the trust section has ${notes.length} notes, expected ${trust.notes.length}`);
  trust.notes.forEach((note, i) => {
    const item = notes[i]?.[1] ?? '';
    const title = /<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(item);
    if (text(title?.[1] ?? '') !== note.title) problems.push(`note ${i + 1} is titled "${text(title?.[1] ?? '')}", expected "${note.title}"`);
    if (!text(item).includes(note.text)) problems.push(`note ${i + 1} does not hold its sentences`);
  });
  const still = /<div class="trust-still"[^>]*>([\s\S]*?)<\/div><\/div>/.exec(html);
  if (still === null) problems.push('the trust section has no block of what is still trusted');
  else {
    const block = still[1] ?? '';
    const stillHeading = /<h2\b[^>]*id="still-title"[^>]*>([\s\S]*?)<\/h2>/.exec(block);
    if (plain(stillHeading?.[1] ?? '') !== trust.still.title) problems.push('the block of what is still trusted has the wrong title');
    if (((stillHeading?.[1] ?? '').match(/data-trust-mark/g) ?? []).length !== 1) problems.push('the heading of what is still trusted should have exactly one word on the colour block');
    if (!/aria-labelledby="still-title"/.test(html)) problems.push('the block of what is still trusted is not named by its heading');
    if (!new RegExp(`class="trust-label"[^>]*>\\s*${trust.still.label}\\s*<`).test(block)) problems.push(`the block of what is still trusted has no "${trust.still.label}" label`);
    if (!text(block).includes(trust.still.intro)) problems.push('the block of what is still trusted lacks its introductory sentence');
    if (!text(block).includes(trust.still.lead)) problems.push('the block of what is still trusted lacks the sentence before its link');
    const items = [...block.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1] ?? '');
    if (items.length !== trust.still.items.length) problems.push(`the block of what is still trusted has ${items.length} cards, expected ${trust.still.items.length}`);
    trust.still.items.forEach((item, i) => {
      const li = items[i] ?? '';
      const title = text(/<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(li)?.[1] ?? '');
      if (title !== item.title) problems.push(`card ${i + 1} is titled "${title}", expected "${item.title}"`);
      if (!text(/<p\b[^>]*>([\s\S]*?)<\/p>/.exec(li)?.[1] ?? '').includes(item.text)) problems.push(`card ${i + 1} does not hold its sentences`);
      if (!new RegExp(`class="trust-dep-index"[^>]*>${indexText(i)}<`).test(li)) problems.push(`card ${i + 1} has no index ${indexText(i)}`);
      if (!/<svg\b[^>]*aria-hidden="true"/.test(li)) problems.push(`card ${i + 1} has no hidden mark`);
    });
    if (items.some((li) => /\sstyle=/.test(li))) problems.push('a dependency card has a style attribute');
  }
  // the rule panel's own link to the source is checked by ruleProblems; here it is not one of the section's links
  const links = [...html.replace(/<div class="rule"[\s\S]*?(?=<div class="trust-still")/, '').matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)];
  if (links.length !== 1 || links[0]?.[1] !== CHECK_HREF || text(links[0]?.[2] ?? '') !== trust.still.link.text) problems.push(`the trust section should have the one link "${trust.still.link.text}" to ${CHECK_HREF}`);
  if (/\sstyle=/.test(html)) problems.push('the trust section has a style attribute');
  if (/<script\b/.test(html)) problems.push('the trust section holds a script tag');
  return problems;
}

/**
 * The "How it works" section as the server sends it: its label, its heading with exactly one word on the colour band, one sentence, the four steps in order
 * (each with its number, a hidden scene, its title and its text, nothing hidden before the script runs), and its one link: the primary "Try it yourself" to
 * /wallet. No style attribute and no script tag.
 */
export function howProblems(body: string): string[] {
  const text = (html: string): string =>
    html
      .replace(/<[^>]*>/g, ' ')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const start = body.indexOf('<section class="how"');
  const end = start < 0 ? -1 : body.indexOf('</section>', start);
  if (start < 0 || end < 0) return ['the home page has no "How it works" section'];
  const html = body.slice(start, end);
  const problems: string[] = [];
  if (!/<section class="how" id="how" aria-labelledby="how-title"/.test(html)) problems.push('the how section is not named by its heading');
  if (!new RegExp(`class="how-label"[^>]*>\\s*${HOW.label}\\s*<`).test(html)) problems.push(`the how section has no "${HOW.label}" label`);
  const heading = /<h2\b[^>]*id="how-title"[^>]*>([\s\S]*?)<\/h2>/.exec(html);
  if (text(heading?.[1] ?? '') !== HOW.headingParts.text) problems.push(`the how heading is "${text(heading?.[1] ?? '')}", expected "${HOW.headingParts.text}"`);
  if (((heading?.[1] ?? '').match(/data-trust-mark/g) ?? []).length !== 1) problems.push('the how heading should have exactly one word on the colour block');
  if (!text(html).includes(HOW.intro)) problems.push('the how section lacks its sentence');
  const steps = [...html.matchAll(/<li\b[^>]*data-how-step[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[0]);
  if (steps.length !== HOW.steps.length) problems.push(`the how section has ${steps.length} steps, expected ${HOW.steps.length}`);
  HOW.steps.forEach((step, i) => {
    const li = steps[i] ?? '';
    if (!new RegExp(`data-scene="${step.id}"`).test(li)) problems.push(`step ${i + 1} is not the "${step.id}" step`);
    if (!new RegExp(`class="how-index"[^>]*>${indexText(i)}<`).test(li)) problems.push(`step ${i + 1} has no index ${indexText(i)}`);
    if (text(/<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(li)?.[1] ?? '') !== step.title) problems.push(`step ${i + 1} is not titled "${step.title}"`);
    if (text(/<p\b[^>]*>([\s\S]*?)<\/p>/.exec(li)?.[1] ?? '') !== step.text) problems.push(`step ${i + 1} does not hold its sentences`);
    if (!/class="how-art"[^>]*aria-hidden="true"/.test(li) || !/<svg\b[^>]*aria-hidden="true"/.test(li)) problems.push(`the scene of step ${i + 1} is not hidden from a screen reader`);
    if (/<canvas\b/.test(li)) problems.push(`the scene of step ${i + 1} is a canvas, not markup`);
  });
  const links = [...html.matchAll(/<a\b([^>]*)href="([^"]*)"([^>]*)>([\s\S]*?)<\/a>/g)];
  const [primary] = links;
  if (links.length !== 1) problems.push(`the how section should have one link, it has ${links.length}`);
  if (primary?.[2] !== HOW.primary.href || text(primary?.[4] ?? '') !== HOW.primary.text || !/class="button primary"/.test(`${primary?.[1] ?? ''}${primary?.[3] ?? ''}`)) problems.push(`the link should be the primary button "${HOW.primary.text}" to ${HOW.primary.href}`);
  if (/\sstyle=/.test(html)) problems.push('the how section has a style attribute');
  if (/<script\b/.test(html)) problems.push('the how section holds a script tag');
  return problems;
}

/**
 * The live strip as the server sends it, before the browser has read anything: its label, its heading with exactly one word on the colour block, its sentence, the
 * row of ledgers hidden from a screen reader and carrying no style, the key line, the three facts as real text (a label and a plain "not read yet" each, never a number
 * that was not read), the message for a browser without scripts, and its one link, to the full board on /live. No style attribute and no script tag.
 */
export function liveProblems(body: string): string[] {
  const text = (html: string): string =>
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const start = body.indexOf('<section class="live"');
  const end = start < 0 ? -1 : body.indexOf('</section>', start);
  if (start < 0 || end < 0) return ['the home page has no live strip'];
  const html = body.slice(start, end);
  const problems: string[] = [];
  if (!/<section class="live" id="live" aria-labelledby="live-title"/.test(html)) problems.push('the live strip is not named by its heading');
  if (!new RegExp(`class="live-label"[^>]*>\\s*${LIVE.label}\\s*<`).test(html)) problems.push(`the live strip has no "${LIVE.label}" label`);
  const heading = /<h2\b[^>]*id="live-title"[^>]*>([\s\S]*?)<\/h2>/.exec(html);
  const headingText = text((heading?.[1] ?? '').replace(/<[^>]*>/g, ''));
  if (headingText !== LIVE.headingParts.text) problems.push(`the live heading is "${headingText}", expected "${LIVE.headingParts.text}"`);
  if (((heading?.[1] ?? '').match(/data-trust-mark/g) ?? []).length !== 1) problems.push('the live heading should have exactly one word on the colour block');
  if (!text(html).includes(LIVE.intro)) problems.push('the live strip lacks its sentence');
  if (!/class="live-row" aria-hidden="true"/.test(html)) problems.push('the row of ledgers is not hidden from a screen reader');
  if (/class="live-sq"/.test(html)) problems.push('the server sent a square: no ledger may be drawn before the page has read one');
  const key = text(/<p class="live-key">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '');
  for (const part of [LIVE.key.ledger, `Sage: ${LIVE.key.look}.`, `Crimson: ${LIVE.key.exit}.`]) if (!key.includes(part)) problems.push(`the key line lacks "${part}"`);
  const facts = [...html.matchAll(/<div class="live-fact"[^>]*>([\s\S]*?)<\/div>/g)].map((m) => m[1] ?? '');
  const labels = [LIVE.facts.bot, LIVE.facts.pools, LIVE.facts.exit];
  if (facts.length !== 3) problems.push(`the live strip has ${facts.length} facts, expected 3`);
  labels.forEach((label, i) => {
    const fact = facts[i] ?? '';
    if (text(/<dt\b[^>]*>([\s\S]*?)<\/dt>/.exec(fact)?.[1] ?? '') !== label) problems.push(`fact ${i + 1} is not labelled "${label}"`);
    if (!text(/<dd\b[^>]*>([\s\S]*?)<\/dd>/.exec(fact)?.[1] ?? '').includes(LIVE.waiting)) problems.push(`fact ${i + 1} should say "${LIVE.waiting}" until the page has read the chain`);
  });
  if (!text(/<noscript>([\s\S]*?)<\/noscript>/.exec(html)?.[1] ?? '').includes(LIVE.noScript)) problems.push('the live strip does not say what it does without a script');
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)];
  if (links.length !== 1 || links[0]?.[1] !== LIVE.link.href || text(links[0]?.[2] ?? '') !== LIVE.link.text) problems.push(`the live strip should have the one link "${LIVE.link.text}" to ${LIVE.link.href}`);
  if (/\sstyle=/.test(html)) problems.push('the live strip has a style attribute');
  if (/<script\b/.test(html)) problems.push('the live strip holds a script tag');
  return problems;
}

/**
 * The FAQ as the server sends it: the label with a count chip whose number is the number of questions, the heading with exactly one word on the colour block, the
 * sentence, and every question as the summary of a native details element with its answer (and dry line) present in the markup, closed, in order, numbered 01, 02 and
 * so on. No style attribute, no script tag, and never the word "audited".
 */
/** The landing's closing section: the heading with one marked word, the sentence, the decorative parts hidden from assistive technology and empty of script output, the main link and the one quiet link. */
export function closingProblems(body: string): string[] {
  const text = (html: string): string =>
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const start = body.indexOf('<section class="closing"');
  const end = start < 0 ? -1 : body.indexOf('</section>', start);
  if (start < 0 || end < 0) return ['the home page has no closing section'];
  const html = body.slice(start, end);
  const problems: string[] = [];
  if (!/<section class="closing" id="closing" aria-labelledby="closing-title"/.test(html)) problems.push('the closing section is not named by its heading');
  const heading = /<h2\b[^>]*id="closing-title"[^>]*>([\s\S]*?)<\/h2>/.exec(html);
  if (text(heading?.[1] ?? '').replace(/ ([.,;:!?])/g, '$1') !== CLOSING.headingParts.text) problems.push(`the closing heading is "${text(heading?.[1] ?? '')}", expected "${CLOSING.headingParts.text}"`);
  if (((heading?.[1] ?? '').match(/data-trust-mark/g) ?? []).length !== 1) problems.push('the closing heading should have exactly one word on the colour block');
  if (!text(html).includes(CLOSING.sentence)) problems.push('the closing section lacks its sentence');
  if (!text(html).includes(CLOSING.label)) problems.push('the closing section lacks its label');
  const orbit = /<div class="closing-orbit" aria-hidden="true" data-closing-orbit=""><\/div>/.test(html);
  if (!orbit) problems.push('the orbit is not an empty box hidden from assistive technology (the squares are made by script)');
  if (!/<div class="closing-watcher" aria-hidden="true"/.test(html)) problems.push('the watcher is not hidden from assistive technology');
  const primary = /<a class="button primary" href="([^"]*)" data-magnetic="">([\s\S]*?)<\/a>/.exec(html);
  if (primary === null || primary[1] !== CLOSING.primary.href || text(primary[2] ?? '') !== CLOSING.primary.text) problems.push(`the closing main link is not "${CLOSING.primary.text}" to ${CLOSING.primary.href}`);
  const quiet = [...html.matchAll(/<a class="quiet-link" href="([^"]*)">([\s\S]*?)<\/a>/g)];
  if (quiet.length !== 1 || quiet[0]?.[1] !== CLOSING.quiet.href || text(quiet[0]?.[2] ?? '') !== CLOSING.quiet.text) problems.push('the closing section should have exactly one quiet link, the one in its words');
  if (/\sstyle=/.test(html)) problems.push('the closing section is served with a style attribute');
  if (/<script\b/.test(html)) problems.push('the closing section carries a script tag of its own');
  if (/[\u2013\u2014]/.test(html)) problems.push('the closing section has a dash');
  return problems;
}

/** The back-to-top button: a real button with its label, its icons hidden from assistive technology, served hidden (the script shows it), no style attribute. */
export function topProblems(body: string): string[] {
  const button = /<button\b[^>]*class="to-top"[^>]*>([\s\S]*?)<\/button>/.exec(body);
  if (button === null) return ['the home page has no back-to-top button'];
  const problems: string[] = [];
  const tag = /<button\b[^>]*class="to-top"[^>]*>/.exec(body)?.[0] ?? '';
  if (!/type="button"/.test(tag)) problems.push('the back-to-top button is not type=button');
  if (!/aria-label="Back to top"/.test(tag)) problems.push('the back-to-top button has no label "Back to top"');
  if (/data-visible="true"/.test(tag)) problems.push('the back-to-top button is served visible');
  if (/\sstyle=/.test(tag)) problems.push('the back-to-top button is served with a style attribute');
  const svgs = [...(button[1] ?? '').matchAll(/<svg\b[^>]*>/g)];
  if (svgs.length === 0 || svgs.some((s) => !/aria-hidden="true"/.test(s[0]))) problems.push('the back-to-top icons are not hidden from assistive technology');
  return problems;
}

/** The docs of the committed record (built the way the site builds them), or undefined when the record is missing. */
function docsOfRecord(): DocsPage[] | undefined {
  const replay = publishedReplay();
  return replay === undefined ? undefined : buildDocs(replay).pages;
}

/** The address of every docs page, in the sidebar's order. */
export function docsPaths(): string[] {
  const pages = docsOfRecord();
  return pages === undefined ? ['/docs'] : pages.map((p) => p.path);
}

const plain = (html: string): string =>
  html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * One docs page as the server sends it: one h1 with the page's heading, the headings in order (h1, then h2 for each section, then the "Keep reading" cards, never a skipped level), every
 * section with its id, the sidebar naming every page with this one marked as current (and the Developer Docs only named, not linked), the rail linking to every section, the previous
 * and next links, one main region, the search dialog served closed, and no script and no style attribute in the docs' own markup.
 */
export function docsPageProblems(body: string, page: DocsPage, pages: readonly DocsPage[]): string[] {
  const problems: string[] = [];
  const main = /<main\b[^>]*id="main"[^>]*>[\s\S]*?<\/main>/.exec(body)?.[0] ?? '';
  if (main === '') return ['the page has no main region'];
  const heads = [...main.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/g)].map((m) => ({ level: Number(m[1]), text: plain(m[2] ?? '').replace(/ #$/, '').replace(/ ([.,;:!?])/g, '$1') }));
  const h1s = heads.filter((h) => h.level === 1);
  if (h1s.length !== 1) problems.push(`the page has ${h1s.length} h1 headings, expected one`);
  else if (h1s[0]?.text !== page.heading.text) problems.push(`the h1 is "${h1s[0]?.text}", expected "${page.heading.text}"`);
  heads.forEach((h, i) => {
    if (i > 0 && h.level > (heads[i - 1]?.level ?? 1) + 1) problems.push(`the heading "${h.text}" skips a level`);
  });
  const h2s = heads.filter((h) => h.level === 2).map((h) => h.text);
  const expected = page.sections.map((s) => s.title);
  if (page.related.length > 0) expected.push('Keep reading');
  if (JSON.stringify(h2s) !== JSON.stringify(expected)) problems.push(`the section headings are ${JSON.stringify(h2s)}, expected ${JSON.stringify(expected)}`);
  for (const section of page.sections) if (!new RegExp(`<section class="dc-section" id="${section.id}"`).test(main)) problems.push(`the section ${section.id} is missing or has no id`);
  const side = /<aside class="docs-side"[\s\S]*?<\/aside>/.exec(body)?.[0] ?? '';
  if (side === '') problems.push('the page has no docs sidebar');
  for (const p of pages) {
    const link = new RegExp(`<a href="${p.path}"([^>]*)>${p.nav.replace(/'/g, '(?:\'|&#x27;|&#39;)')}</a>`).exec(side);
    if (link === null) problems.push(`the sidebar has no link to ${p.path}`);
    else if (p.slug === page.slug !== /aria-current="page"/.test(link[1] ?? '')) problems.push(`the sidebar marks ${p.path} wrongly as ${p.slug === page.slug ? 'not ' : ''}the current page`);
  }
  if (!/Developer Docs/.test(side) || /<a [^>]*>Architecture<\/a>/.test(side)) problems.push('the Developer Docs group should be named in the sidebar and not linked');
  if (!/<nav aria-label="Docs">/.test(side)) problems.push('the sidebar has no navigation landmark named Docs');
  const rail = /<nav class="docs-toc"[\s\S]*?<\/nav>/.exec(body)?.[0] ?? '';
  for (const section of page.sections) if (!rail.includes(`href="#${section.id}"`)) problems.push(`the rail has no link to ${section.id}`);
  if (!/aria-label="On this page"/.test(rail)) problems.push('the rail is not named "On this page"');
  const pager = /<nav class="dc-pager"[\s\S]*?<\/nav>/.exec(main)?.[0] ?? '';
  const at = pages.findIndex((p) => p.slug === page.slug);
  const prev = pages[at - 1];
  const next = pages[at + 1];
  if ((prev !== undefined) !== pager.includes('rel="prev"') || (prev !== undefined && !pager.includes(`href="${prev.path}"`))) problems.push('the previous link is missing or wrong');
  if ((next !== undefined) !== pager.includes('rel="next"') || (next !== undefined && !pager.includes(`href="${next.path}"`))) problems.push('the next link is missing or wrong');
  if (!/<div class="docs-search" id="docs-search" data-docs-search="" hidden/.test(body)) problems.push('the search dialog is not served closed');
  if (!/role="dialog" aria-modal="true" aria-label="Search the docs"/.test(body)) problems.push('the search dialog is not a labelled modal dialog');
  if (!plain(main).includes(page.lead)) problems.push('the lead is missing');
  const docsMarkup = /<div class="docs"[\s\S]*<\/div>\s*(?=<(?:button|script|div class="seam"))/.exec(body)?.[0] ?? main;
  if (/<script\b/.test(docsMarkup)) problems.push('the docs markup holds a script tag');
  if (/\sstyle=/.test(docsMarkup)) problems.push('the docs markup has a style attribute');
  if (/[\u2013\u2014]/.test(plain(docsMarkup))) problems.push('the docs have a dash');
  const text = plain(main);
  if (/(?<![\w.'/-])(W[23]?|U)(?![\w'.-])/.test(text.replace(/\bW[23]?\b(?= is Armed)/g, ''))) problems.push('a bare wallet key is shown');
  return problems;
}

/** The static search index: JSON, one entry for every page and every section, with the same addresses the pages have. */
export function searchIndexProblems(body: string, pages: readonly DocsPage[], contentType: string | null = 'application/json'): string[] {
  const kind: string[] = contentType !== null && /^application\/json/i.test(contentType) ? [] : [`the search index has content type ${contentType ?? 'none'}, expected application/json`];
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return ['the search index is not JSON'];
  }
  if (!Array.isArray(data)) return ['the search index is not a list'];
  const have = new Set((data as { path?: unknown }[]).map((e) => e.path));
  const problems: string[] = [...kind];
  for (const entry of searchIndex(pages)) if (!have.has(entry.path)) problems.push(`the search index has no entry for ${entry.path}`);
  for (const e of data as { path?: unknown; heading?: unknown; text?: unknown; page?: unknown }[]) if (typeof e.path !== 'string' || typeof e.heading !== 'string' || typeof e.text !== 'string' || typeof e.page !== 'string') problems.push('an entry of the search index is not {path, page, heading, text}');
  return problems;
}

/** The landing's sections that the footer links to by anchor (the live strip has its own page now: the footer goes to /live). */
export const CHROME_ANCHORS = ['how', 'trust', 'faq'] as const;
const CHROME_ROUTES = ['/', '/wallet', '/check', '/rescue', '/live', '/passkey-check', ...docsPaths()];

/** Every anchor the footer links to must be the id of a section of the served landing page. */
export function anchorProblems(body: string): string[] {
  return CHROME_ANCHORS.filter((id) => !new RegExp(`\\sid="${id}"`).test(body)).map((id) => `the landing page has no section with id "${id}", which the footer links to`);
}

/**
 * The network indicator, served where it belongs: in the header and in the phone menu (a labelled group with "Test network" active and "Mainnet" a button marked
 * unavailable with its reason, the explanation closed), and in the opening of the wallet page. Never inside the pill, and never a way to switch.
 */
export function networkProblems(body: string, needsPage: boolean): string[] {
  const problems: string[] = [];
  const clean = body.replace(/<!--[\s\S]*?-->/g, '');
  const parts: [string, RegExp | undefined][] = [
    ['header', /<header class="site-header"[\s\S]*?<\/header>/],
    ['menu', /<div class="menu-sheet"[\s\S]*?<a class="button primary menu-cta"/],
  ];
  if (needsPage) parts.push(['page', /<main\b[\s\S]*?<\/main>/]);
  for (const [name, pattern] of parts) {
    const part = pattern?.exec(clean)?.[0] ?? '';
    const group = /<div class="net net-(header|sheet|page)" role="group" aria-label="Network"[^>]*>([\s\S]*?)<div class="net-why"[^>]*data-open="false"[^>]*>([\s\S]*?)<\/div><\/div>/.exec(part);
    if (group === null) { problems.push(`the ${name} has no network indicator (a labelled group with the explanation closed)`); continue; }
    const inner = group[2] ?? '';
    if (!inner.includes(NETWORK.active.label)) problems.push(`the ${name} indicator does not say "${NETWORK.active.label}"`);
    if (!/<button type="button" class="net-chip net-locked"[^>]*aria-disabled="true"[^>]*aria-expanded="false"/.test(inner)) problems.push(`the ${name} indicator's chip is not an unavailable button`);
    if (!inner.includes(NETWORK.locked.label)) problems.push(`the ${name} indicator does not say "${NETWORK.locked.label}"`);
    if (!inner.includes(NETWORK.locked.hidden)) problems.push(`the ${name} indicator does not give its reason to a screen reader`);
    if (!(group[3] ?? '').includes(NETWORK.why)) problems.push(`the ${name} indicator's explanation is not the agreed sentence`);
    if (!(group[3] ?? '').includes(`href="${NETWORK.link.href}"`)) problems.push(`the ${name} indicator's explanation does not link to the answer about mainnet`);
  }
  return problems;
}

/** No bare key from the record (W, W2, W3, U) is shown as a name on a page, apart from the one line that maps the keys to the names. */
export function bareKeyProblems(body: string): string[] {
  const main = /<main\b[\s\S]*?<\/main>/.exec(body)?.[0] ?? '';
  const visible = main
    .replace(/<p class="[^"]*ap-keymap[^"]*">[\s\S]*?<\/p>/g, ' ')
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&');
  const found = [...visible.matchAll(/(?<![\w.'/-])(W[23]?|U)(?![\w'.-])/g)].map((m) => m[1]);
  return found.length === 0 ? [] : [`a bare wallet key is shown (${[...new Set(found)].join(', ')}): the pages use the plain names`];
}

/**
 * The header, the menu and the footer on a served page: a skip link first and a main region for it to reach, a header with a main navigation, links only to routes and anchors that
 * exist (or to other sites as plain links with rel noopener noreferrer), the current page marked, the copyright line, the wordmark hidden from assistive technology, and no style attribute.
 */
export function chromeProblems(body: string): string[] {
  const problems: string[] = [];
  const text = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();
  const bodyStart = body.indexOf('<body');
  const afterBody = bodyStart < 0 ? body : body.slice(bodyStart);
  if (!new RegExp(`^<body[^>]*>(<div[^>]*></div>)?<a class="skip-link" href="#main">${SKIP_LABEL}</a>`).test(afterBody.replace(/<!--[\s\S]*?-->/g, ''))) problems.push('the skip link is not the first thing in the page');
  if (!/<main\b[^>]*\sid="main"/.test(body)) problems.push('the page has no main region with id "main" for the skip link');
  const header = /<header class="site-header"[\s\S]*?<\/header>/.exec(body)?.[0];
  const sheet = /<div class="menu-sheet"[\s\S]*?<\/nav>[\s\S]*?<a class="button primary menu-cta"[^>]*>[\s\S]*?<\/a><\/div>/.exec(body)?.[0];
  const footer = /<footer class="site-footer"[\s\S]*?<\/footer>/.exec(body)?.[0]?.replace(/<!--[\s\S]*?-->/g, '');
  if (header === undefined) problems.push('the page has no header');
  if (sheet === undefined) problems.push('the page has no menu sheet');
  if (footer === undefined) problems.push('the page has no footer');
  if (header === undefined || footer === undefined) return problems;
  // the seam above the footer, on every page: crimson squares as an SVG pattern (no plain band), hidden from assistive technology, right before the footer
  if (!/<div class="seam" aria-hidden="true"><svg class="seam-svg"[^>]*><defs><pattern id="seam-tile"[\s\S]*?<\/svg><\/div><footer class="site-footer"/.test(body.replace(/<!--[\s\S]*?-->/g, ''))) problems.push('the page has no seam of squares right above the footer');
  if (!/<nav class="hdr-nav" aria-label="Main">/.test(header)) problems.push('the header has no navigation landmark named Main');
  if (!/<nav class="foot-cols" aria-label="Footer">/.test(footer)) problems.push('the footer has no navigation landmark named Footer');
  if (sheet !== undefined && !/role="dialog" aria-modal="true" aria-label="Menu"[^>]*hidden/.test(sheet)) problems.push('the menu sheet is not a hidden modal dialog');
  if ((header.match(/aria-current="page"/g) ?? []).length > 2) problems.push('more than one link is marked as the current page');
  for (const link of HEADER_LINKS) if (!header.includes(`href="${link.href}"`)) problems.push(`the header lacks its link to ${link.href}`);
  // the one link the header and the menu hold is the network indicator's explanation of the locked mainnet, which goes to the page on what comes next
  const withoutNetwork = (html: string): string => html.split(`href="${NETWORK.link.href}"`).join('');
  if (/href="\/docs["/#]/.test(withoutNetwork(header)) || /href="\/docs["/#]/.test(withoutNetwork(sheet ?? ''))) problems.push('the header or the phone menu links to the docs (the footer is the only place)');
  if (!/href="\/docs"/.test(footer)) problems.push('the footer has no link to the docs');
  if (!header.includes(`href="${HEADER_CTA.href}"`) || !text(header).includes(HEADER_CTA.label)) problems.push('the header lacks its main button');
  if (!/<span class="visually-hidden">Astro la Vista<\/span>/.test(header)) problems.push('the wordmark is not given a name for assistive technology');
  if (!/<svg[^>]*aria-hidden="true"/.test(header)) problems.push('the header drawing is not hidden from assistive technology');
  if (!text(footer).includes(FOOTER.fine)) problems.push('the footer lacks its copyright line');
  if (!text(footer).includes(FOOTER.statement)) problems.push('the footer lacks its statement');
  if (!/class="foot-mark" aria-hidden="true"/.test(footer)) problems.push('the footer wordmark is not hidden from assistive technology');
  // the live line: served as the strip's own "Not read yet." (never a number), announced politely, and the footer's old button is gone
  const live = /<p class="foot-live" aria-live="polite" data-state="unread">([\s\S]*?)<\/p>/.exec(footer)?.[1];
  if (live === undefined) problems.push('the footer has no live line served in its waiting state');
  else if (text(live) !== LIVE.waiting || /\d/.test(text(live))) problems.push(`the footer's live line is served as "${text(live)}", expected "${LIVE.waiting}" and no number`);
  if (/class="button primary"/.test(footer)) problems.push('the footer has a button again (the closing section and the header already have one)');
  if (!footer.includes(`<a href="${REPOSITORY_URL}" rel="noopener noreferrer" target="_blank">Repository on GitHub</a>`)) problems.push('the footer lacks its link to the repository');
  const commit = /<a class="foot-commit" href="([^"]*)" rel="([^"]*)" target="_blank">build ([^<]*)<\/a>/.exec(footer);
  if (commit !== null) {
    const full = /^https:\/\/github\.com\/midasbal\/Astro-la-Vista\/commit\/([0-9a-f]{7,40})$/i.exec(commit[1] ?? '')?.[1];
    if (full === undefined) problems.push(`the build link is "${commit[1]}", not a commit page of the repository`);
    else if (commit[3] !== full.slice(0, 7)) problems.push('the build link shows a different short commit than its address');
    if (commit[2] !== 'noopener noreferrer') problems.push('the build link lacks rel="noopener noreferrer"');
  } else if (/foot-commit|build [0-9a-f]{7}/i.test(footer)) problems.push('the build is shown without its link');
  for (const part of [header, sheet ?? '', footer]) {
    if (/\sstyle=/.test(part)) problems.push('the header, menu or footer is served with a style attribute');
    if (/[\u2013\u2014]/.test(text(part))) problems.push('the header, menu or footer has a dash');
    for (const match of part.matchAll(/<a\b([^>]*)>/g)) {
      const attrs = match[1] ?? '';
      const href = /href="([^"]*)"/.exec(attrs)?.[1] ?? '';
      if (href.startsWith('#')) continue;
      if (/^https:\/\//.test(href)) {
        if (!/rel="noopener noreferrer"/.test(attrs)) problems.push(`the outside link ${href} lacks rel="noopener noreferrer"`);
        continue;
      }
      const [path = '', hash = ''] = href.split('#');
      if (!CHROME_ROUTES.includes(path)) problems.push(`a link goes to ${href}, which is not a page of the site`);
      if (hash !== '' && !(path === '/' && (CHROME_ANCHORS as readonly string[]).includes(hash)) && !(path === '/rescue' && hash === 'verify') && !(path === '/' && hash === NETWORK.link.href.split('#')[1])) problems.push(`a link goes to #${hash} on ${path}, which is not a section that exists`);
    }
  }
  return problems;
}

export function faqProblems(body: string): string[] {
  const text = (html: string): string =>
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const start = body.indexOf('<section class="faq"');
  const end = start < 0 ? -1 : body.indexOf('</section>', start);
  if (start < 0 || end < 0) return ['the home page has no FAQ'];
  const html = body.slice(start, end);
  const problems: string[] = [];
  if (!/<section class="faq" id="faq" aria-labelledby="faq-title"/.test(html)) problems.push('the FAQ is not named by its heading');
  const label = /<p class="faq-label">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '';
  const chip = text(/<span class="faq-chip"[^>]*>([\s\S]*?)<\/span>/.exec(label)?.[1] ?? '');
  if (text(label.replace(/<span class="faq-chip"[\s\S]*?<\/span>/, '')) !== FAQ.label) problems.push(`the FAQ label is not "${FAQ.label}"`);
  const items = [...html.matchAll(/<details class="faq-item"([^>]*)>([\s\S]*?)<\/details>/g)];
  if (chip !== String(items.length) || chip !== String(faqCount())) problems.push(`the chip says "${chip}" but the page has ${items.length} questions (the words have ${faqCount()})`);
  const heading = /<h2\b[^>]*id="faq-title"[^>]*>([\s\S]*?)<\/h2>/.exec(html);
  if (text(heading?.[1] ?? '').replace(/ ([.,;:!?])/g, '$1') !== FAQ.headingParts.text) problems.push(`the FAQ heading is "${text(heading?.[1] ?? '')}", expected "${FAQ.headingParts.text}"`);
  if (((heading?.[1] ?? '').match(/data-trust-mark/g) ?? []).length !== 1) problems.push('the FAQ heading should have exactly one word on the colour block');
  if (!text(html).includes(FAQ.intro)) problems.push('the FAQ lacks its sentence');
  if (items.length !== FAQ.items.length) problems.push(`the FAQ has ${items.length} items, expected ${FAQ.items.length}`);
  FAQ.items.forEach((item, i) => {
    const found = items[i];
    if (found === undefined) return;
    const attrs = found[1] ?? '';
    const inner = found[2] ?? '';
    if (!new RegExp(`id="faq-${item.id}"`).test(attrs)) problems.push(`item ${i + 1} has no id faq-${item.id}`);
    if (/\sopen(=|\s|$)/.test(attrs)) problems.push(`item ${i + 1} is served open`);
    const summary = /<summary\b[^>]*>([\s\S]*?)<\/summary>/.exec(inner)?.[1] ?? '';
    if (text(/<span class="faq-q">([\s\S]*?)<\/span>/.exec(summary)?.[1] ?? '') !== item.question) problems.push(`item ${i + 1}: the summary is not "${item.question}"`);
    if (text(/<span class="faq-index"[^>]*>([\s\S]*?)<\/span>/.exec(summary)?.[1] ?? '') !== String(i + 1).padStart(2, '0')) problems.push(`item ${i + 1}: the index is wrong`);
    const answer = text(/<p class="faq-a">([\s\S]*?)<\/p>/.exec(inner)?.[1] ?? '');
    if (answer !== item.answer) problems.push(`item ${i + 1}: the answer in the markup is not the one in the words`);
    const wry = /<p class="faq-wry">([\s\S]*?)<\/p>/.exec(inner)?.[1];
    if ((wry === undefined ? undefined : text(wry)) !== item.wry) problems.push(`item ${i + 1}: the dry line in the markup is not the one in the words`);
  });
  if (/\sstyle=/.test(html)) problems.push('the FAQ has a style attribute');
  if (/<script\b/.test(html)) problems.push('the FAQ holds a script tag');
  if (/audited/i.test(text(html))) problems.push('the FAQ says "audited"');
  return problems;
}

/**
 * The icons and fonts a page asks for must be there, from this origin, and be what they claim to be: the page names an icon and an Apple touch icon, each answers 200 with an
 * image type; every stylesheet it loads declares its fonts with a font-display that never hides text (swap or optional), and each font file answers 200 as font/woff2.
 */
export async function assetProblems(body: string, base: string, fetcher: typeof fetch): Promise<string[]> {
  const problems: string[] = [];
  const origin = new URL(base).origin;
  const attrOf = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((v) => v !== undefined);
  const links = [...body.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => ({ rel: (attrOf(tag, 'rel') ?? '').toLowerCase(), href: attrOf(tag, 'href') }));
  const fetchOne = async (href: string, from: string): Promise<{ url: URL; response: Response } | undefined> => {
    const url = new URL(href, from);
    if (url.origin !== origin) {
      problems.push(`${href} is not from this origin`);
      return undefined;
    }
    const response = await fetcher(url);
    if (response.status !== 200) {
      problems.push(`${url.pathname}: status ${response.status}, expected 200`);
      return undefined;
    }
    return { url, response };
  };
  const icons = links.filter((l) => l.rel === 'icon' || l.rel === 'shortcut icon');
  if (icons.length === 0) problems.push('the page names no icon');
  if (!links.some((l) => l.rel === 'apple-touch-icon')) problems.push('the page names no Apple touch icon');
  for (const link of links.filter((l) => l.href !== undefined && (l.rel.includes('icon')))) {
    const got = await fetchOne(link.href as string, base);
    const type = got?.response.headers.get('content-type') ?? '';
    if (got !== undefined && !/^image\//i.test(type)) problems.push(`${got.url.pathname}: content type "${type}", expected an image`);
  }
  let faces = 0;
  for (const link of links.filter((l) => l.rel === 'stylesheet' && l.href !== undefined)) {
    const sheet = await fetchOne(link.href as string, base);
    if (sheet === undefined) continue;
    const css = await sheet.response.text();
    for (const [rule] of css.matchAll(/@font-face\s*\{[^}]*\}/gi)) {
      const sources = [...rule.matchAll(/url\(\s*["']?([^"')]+\.woff2[^"')]*)["']?\s*\)/gi)];
      if (sources.length === 0) continue;
      faces++;
      const display = /font-display\s*:\s*([a-z]+)/i.exec(rule)?.[1]?.toLowerCase();
      if (display !== 'swap' && display !== 'optional') problems.push(`a font is declared with font-display ${display ?? 'unset'}: text could be invisible while it loads`);
      for (const [, href] of sources) {
        const font = await fetchOne(href as string, sheet.url.href);
        const type = font?.response.headers.get('content-type') ?? '';
        if (font !== undefined && !/^font\/woff2/i.test(type)) problems.push(`${font.url.pathname}: content type "${type}", expected font/woff2`);
      }
    }
  }
  if (faces < 3) problems.push(`the page's stylesheets declare ${faces} font(s), expected the three of the site (display, body, numbers)`);
  return problems;
}

/** Problems with a JSON answer of the board: the content type, and a body that is an object with the board's lists. */
export function jsonProblems(contentType: string | null, body: string): string[] {
  const problems: string[] = [];
  if (contentType === null || !/^application\/json/i.test(contentType)) problems.push(`content type ${contentType === null ? 'missing' : `"${contentType}"`}, expected application/json`);
  try {
    const parsed = JSON.parse(body) as { stacks?: unknown; problems?: unknown; bot?: unknown };
    if (typeof parsed !== 'object' || parsed === null || !Array.isArray(parsed.stacks) || !Array.isArray(parsed.problems) || typeof parsed.bot !== 'object') problems.push('the answer is JSON but is not a board (stacks, bot and problems are expected)');
  } catch {
    problems.push('the body is not JSON');
  }
  return problems;
}

/**
 * The /live page as the server sends it, before any script has read anything: one h1 with exactly one word on the heading block, the label and the plain lines, the summary in its
 * waiting state (a sentence and four figures that say "Not read yet." and show no number), the sections in order each with its label and title and its waiting words, the build facts,
 * the closing block with its three links, no style attribute, no script of its own, no dash.
 */
export function livePageProblems(body: string): string[] {
  const problems: string[] = [];
  const text = (html: string): string =>
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const main = /<main\b[^>]*class="ap-page"[\s\S]*?<\/main>/.exec(body)?.[0];
  if (main === undefined) return ['the live page has no main region of its own'];
  const h1s = [...main.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  if (h1s.length !== 1 || text(h1s[0]?.[1] ?? '') !== LIVE_PAGE.heading) problems.push(`the live page should have the one heading "${LIVE_PAGE.heading}"`);
  if ((h1s[0]?.[1]?.match(/data-trust-mark/g) ?? []).length !== 1) problems.push('the live heading should have exactly one word on the block');
  const head = /<header class="ap-open">([\s\S]*?)<\/header>/.exec(main)?.[1] ?? '';
  for (const [cls, expected] of [['ap-label', LIVE_PAGE.label], ['ap-lead', LIVE_PAGE.lead]] as const) {
    const part = new RegExp(`<p class="${cls}">([\\s\\S]*?)</p>`).exec(head)?.[1];
    if (part === undefined || text(part) !== expected) problems.push(`the live page's ${cls} line is not "${expected}"`);
  }
  // on a phone the first screen must hold the sentence and the first figures, so the small print is not in the opening: it comes after the figures
  if (/class="ap-small"/.test(head)) problems.push('the small print is in the opening: it belongs below the summary figures');
  const summary = /<section class="ap-summary"[\s\S]*?<\/section>/.exec(main)?.[0];
  if (summary === undefined) problems.push('the live page has no summary');
  else {
    const small = /<p class="ap-small">([\s\S]*?)<\/p>/.exec(summary)?.[1];
    if (small === undefined || text(small) !== LIVE_PAGE.small) problems.push(`the live page's ap-small line is not "${LIVE_PAGE.small}"`);
    if (summary.indexOf('class="ap-small"') < summary.indexOf('</dl>')) problems.push('the small print comes before the figures');
    if (!/<p class="ap-verdict" data-tone="unread" aria-live="polite">[\s\S]*?<span>Reading the chain\.<\/span><\/p>/.test(summary)) problems.push('the summary sentence is not served in its waiting state ("Reading the chain.")');
    const stats = [...summary.matchAll(/<div class="ap-stat" data-tone="unread"><dt>([^<]*)<\/dt><dd><span class="ap-figure ap-figure-word">([^<]*)<\/span>/g)];
    const labels = stats.map((m) => m[1]).join('|');
    if (labels !== ['ledger', 'look', 'pools', 'alarms'].map((k) => SUMMARY_WORDS.labels[k as keyof typeof SUMMARY_WORDS.labels]).join('|')) problems.push(`the summary's figures are "${labels}"`);
    for (const m of stats) if (m[2] !== LIVE.waiting) problems.push(`the figure "${m[1]}" is served as "${m[2]}", expected "${LIVE.waiting}" (no number before a read)`);
  }
  const sections = [...main.matchAll(/<section class="ap-section" id="([a-z]+)" aria-labelledby="[^"]*"><header class="ap-section-head"><p class="ap-label">([^<]*)<\/p><h2 class="ap-section-title" id="[^"]*">([^<]*)<\/h2>/g)].map((m) => `${m[1]}|${text(m[2] ?? '')}|${text(m[3] ?? '')}`);
  const expected = [LIVE_PAGE.pools, LIVE_PAGE.exits, LIVE_PAGE.services, LIVE_PAGE.about].map((s) => `${s.id}|${s.label}|${s.title}`);
  if (sections.join(';') !== expected.join(';')) problems.push(`the live page's sections are "${sections.join('; ')}", expected "${expected.join('; ')}"`);
  if ((main.match(/<p class="ap-status">Reading the chain\.<\/p>/g) ?? []).length !== 3) problems.push('the pools, the exits and the services should each say "Reading the chain." before a read');
  if (!/<p class="ap-status">Checking the host\.<\/p>/.test(main)) problems.push('the reference section lacks "Checking the host."');
  for (const label of ['Commit', 'Built at', 'Network']) if (!new RegExp(`<dt>${label}</dt>`).test(main)) problems.push(`the live page lacks its build fact "${label}"`);
  const closing = /<section class="ap-closing"[\s\S]*?<\/section>/.exec(main)?.[0] ?? '';
  const hrefs = [...closing.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]).join(',');
  if (hrefs !== LIVE_PAGE.closing.links.map((l) => l.href).join(',')) problems.push(`the closing block links to "${hrefs}"`);
  if (!text(closing).startsWith(LIVE_PAGE.closing.label)) problems.push('the closing block lacks its label');
  if (/\sstyle=/.test(main)) problems.push('the live page is served with a style attribute');
  if (/<script\b/.test(main.replace(/<script\b[^>]*nonce="[^"]*"[^>]*>/g, ''))) problems.push('the live page has a script tag without a nonce');
  if (/[\u2013\u2014]/.test(text(main))) problems.push('the live page has a dash');
  return problems;
}

/** What a served page says, as one string without spaces: tags, comments and entities taken out, so that adjacent spans and line breaks cannot hide or invent a match. */
export function squash(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, '');
}

const mainOf = (body: string): string | undefined => /<main\b[^>]*class="ap-page"[\s\S]*?<\/main>/.exec(body)?.[0];
const oneHeading = (main: string, expected: string): string[] => {
  const h1s = [...main.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  const out: string[] = [];
  if (h1s.length !== 1 || squash(h1s[0]?.[1] ?? '') !== squash(expected)) out.push(`the page should have the one heading "${expected}"`);
  if ((h1s[0]?.[1]?.match(/data-trust-mark/g) ?? []).length !== 1) out.push('the heading should have exactly one word on the block');
  return out;
};
const commonProblems = (main: string): string[] => {
  const out: string[] = [];
  if (/\sstyle=/.test(main)) out.push('the page is served with a style attribute');
  if (/[\u2013\u2014]/.test(squash(main))) out.push('the page has a dash');
  const padded = /\d\.\d*0(?![\d.])/.exec(squash(main.replace(/<[^>]+>/g, ' ')).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, ''));
  if (padded !== null) out.push(`a number is shown with padded zeros (${padded[0]}): one formatting function trims them everywhere`);
  return out;
};

/** /check as the server sends it: the opening, the one field with its label, hint and the example wallet of the recorded rescue, the button, and what the answer will contain. */
export function lookupPageProblems(body: string): string[] {
  const main = mainOf(body);
  if (main === undefined) return ['the lookup page has no main region of its own'];
  const problems = [...oneHeading(main, STATUS_PAGE.headingParts.text), ...commonProblems(main)];
  const words = STATUS_PAGE.lookup;
  if (!/<label class="ap-field-label" for="wallet-address">Wallet address<\/label>/.test(main)) problems.push('the field has no label "Wallet address"');
  if (!/<input id="wallet-address"[^>]*name="address"/.test(main)) problems.push('the lookup has no address field');
  if (!squash(main).includes(squash(words.hint))) problems.push('the hint under the field is missing');
  if (!squash(main).includes(squash(words.button))) problems.push('the button "Check this wallet" is missing');
  const example = /<a href="(\/check\/C[A-Z2-7]{55}\?stack=stack[12])">/.exec(main)?.[1];
  if (example === undefined) problems.push('the example wallet of the recorded rescue is not offered');
  if (!squash(main).includes(squash(STATUS_PAGE.lead))) problems.push('the lead is missing');
  for (const item of STATUS_PAGE.what.items) if (!squash(main).includes(squash(item))) problems.push(`"${item}" is missing from what you will see`);
  return problems;
}

/** /check/<address> as the server sends it, before the browser has read anything: the address, the answer in its waiting state with four figures that show no number, the closing links. */
export function statusPageProblems(body: string, address: string): string[] {
  const main = mainOf(body);
  if (main === undefined) return ['the status page has no main region of its own'];
  const problems = [...oneHeading(main, STATUS_PAGE.statusHeadingParts.text), ...commonProblems(main)];
  if (!squash(main).includes(squash(STATUS_PAGE.statusLead))) problems.push('the lead is missing');
  if (!main.includes(`<code class="ap-addr-full">${address}</code>`)) problems.push('the whole address is not shown');
  if (!main.includes(`href="https://stellar.expert/explorer/testnet/contract/${address}"`)) problems.push('the explorer link is missing');
  if (!/<p class="ap-verdict ap-verdict-tight" data-tone="unread" aria-live="polite">[\s\S]*?Reading this wallet on Stack 1 and Stack 2 from the chain\.<\/span><\/p>/.test(main.replace(/<!--[\s\S]*?-->/g, ''))) problems.push('the answer is not served in its waiting state');
  const stats = [...main.matchAll(/<div class="ap-stat" data-tone="unread"><dt>([^<]*)<\/dt><dd><span class="ap-figure ap-figure-word">([^<]*)<\/span>/g)];
  const labels = stats.map((m) => m[1]).join('|');
  if (labels !== Object.values(STAT_LABELS).join('|')) problems.push(`the figures are "${labels}"`);
  for (const m of stats) if (m[2] !== STAT_WAIT) problems.push(`the figure "${m[1]}" is served as "${m[2]}": no number before a read`);
  const hrefs = [...(/<section class="ap-closing"[\s\S]*?<\/section>/.exec(main)?.[0] ?? '').matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]).join(',');
  if (hrefs !== STATUS_PAGE.closing.links.map((l) => l.href).join(',')) problems.push(`the closing links go to "${hrefs}"`);
  return problems;
}

/** /check/<something that is not an address>: it says so in plain words, says what to do, and shows the lookup again. */
export function invalidStatusProblems(body: string): string[] {
  const main = mainOf(body);
  if (main === undefined) return ['the page has no main region of its own'];
  const problems = [...oneHeading(main, STATUS_PAGE.invalidHeading.text), ...commonProblems(main)];
  if (!/<div class="ap-notice" data-notice="error" role="alert">/.test(main)) problems.push('the problem is not said as an alert');
  if (!squash(main).includes(squash(STATUS_PAGE.lookup.invalid))) problems.push('the plain sentence about the address is missing');
  if (!squash(main).includes(squash(STATUS_PAGE.invalidNext))) problems.push('what to do next is missing');
  if (!/<input id="wallet-address"/.test(main)) problems.push('the lookup is not shown again');
  return problems;
}

const pieceText = (pieces: readonly Piece[]): string => pieces.map((p) => (typeof p === 'string' ? p : p.text)).join('');

/**
 * /rescue as the server sends it: every fact of the committed record that the page promises. The expected strings are built from the record by the same text builder the page uses,
 * so a fact that goes missing from the page (the scope line, the run line, the divergence, the window, the late alarms line, a step's ledger and facts, an exit's sender, the verify
 * block with its command and its retention note) is named here, and the outcome's figures are the landing's own.
 */
export function replayPageProblems(body: string, replay: PublicReplay): string[] {
  const main = mainOf(body);
  if (main === undefined) return ['the replay page has no main region of its own'];
  const problems = [...oneHeading(main, REPLAY_PAGE.headingParts.text), ...commonProblems(main)];
  const page = squash(main);
  const view = replayView(replay);
  const need = (what: string, text: string | undefined): void => {
    if (text !== undefined && text !== '' && !page.includes(squash(text))) problems.push(`the replay page is missing ${what}: "${text.slice(0, 70)}"`);
  };
  for (const [i, text] of view.about.entries()) need(`the scope line ${i + 1}`, text);
  need('the run line', pieceText(view.run));
  if (view.divergence !== undefined) need('the divergence', pieceText(view.divergence));
  need('the exits sentence', view.exitsIntro);
  if (view.alsoExited !== undefined) need('the line about the check wallet', pieceText(view.alsoExited));
  need('the window sentence', view.window);
  for (const limit of view.limits) need('a limit', limit);
  const outcome = buildOutcome(replay, view);
  if (outcome === undefined) problems.push('the record gives no outcome');
  else {
    need('the outcome sentence', outcome.verdict);
    need('the framing sentence', outcome.framing);
    for (const stat of outcome.stats) {
      need(`the figure "${stat.label}"`, `${stat.label}${stat.value}${stat.unit ?? ''}`);
      need(`the words of the figure "${stat.label}"`, stat.text);
    }
  }
  for (const item of buildCast(replay)) need('a person of the replay', `${item.name}${item.text}`);
  for (const group of buildTimeline(replay)) {
    need('a group of the timeline', group.title);
    for (const step of group.steps) {
      need('a step label', tidy(step.title));
      need('a step ledger', `Ledger ${step.ledger}${step.time}`);
      if (step.facts.length > 0) need('the facts of a step', `${tidy(step.facts.join('; '))}.`);
      for (const tx of step.txs) if (!main.includes(`href="${tx.href}"`)) problems.push(`the step "${step.title.slice(0, 40)}" lacks its transaction link`);
    }
  }
  for (const exit of replay.exits) {
    if (exit.tx !== undefined && !main.includes(`href="https://stellar.expert/explorer/testnet/tx/${exit.tx}"`)) problems.push(`the exit of ${exit.wallet} lacks its transaction link`);
  }
  for (const [i, row] of view.exits.rows.entries()) need(`the sender of exit ${i + 1}`, `Sent by ${pieceText([row[2] ?? ''])}`);
  for (const wallet of replay.wallets) {
    if (wallet.address !== undefined && !new RegExp(`href="/check/${wallet.address}\\?stack=stack[12]"`).test(main)) problems.push(`wallet ${wallet.wallet} does not link to its status page with a stack`);
  }
  for (const text of [VERIFY_TEXT.heading, VERIFY_TEXT.intro, VERIFY_TEXT.checks, VERIFY_TEXT.cannot, VERIFY_TEXT.retention, VERIFY_TEXT.button, VERIFY_TEXT.command]) need('the verify block', text);
  if (!/<section class="ap-section" id="verify"/.test(main)) problems.push('the verify block has no anchor #verify');
  return problems;
}

/** The home page no longer carries the old panels: they are on /live. */
export function homeWithoutLivePanels(body: string): string[] {
  const problems: string[] = [];
  if (/id="live-board"/.test(body)) problems.push('the home page still has the board (id live-board): it is on /live');
  if (/Checking the host\./.test(body)) problems.push('the home page still has the host panel: it is on /live');
  if (/<h2>Health<\/h2>/.test(body)) problems.push('the home page still has the health panel: it is on /live');
  if (/class="home-rest"/.test(body)) problems.push('the home page still has the old content wrapper');
  return problems;
}

const attr = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]?.replace(/&amp;/g, '&');
const metaOf = (body: string, key: 'name' | 'property', value: string): string | undefined => {
  const tag = [...body.matchAll(/<meta\b[^>]*>/g)].map((m) => m[0]).find((m) => attr(m, key) === value);
  return tag === undefined ? undefined : attr(tag, 'content');
};

/**
 * The page's metadata as served: a title and a description of its own, a canonical address on our origin, the Open Graph and Twitter card tags with the preview image on
 * our origin, and no outside address anywhere in them. `expectedPath` is the path the canonical address must have (undefined: the page has none, as the 404).
 */
export function metaProblems(body: string, expectedPath: string | undefined, origin: string = canonicalUrl().replace(/\/$/, ''), isNotFound = false): string[] {
  const out: string[] = [];
  const title = /<title>([^<]*)<\/title>/.exec(body)?.[1];
  const description = metaOf(body, 'name', 'description');
  if (title === undefined || title.length < 3) out.push('the page has no title');
  if (description === undefined || description.length < 40) out.push('the meta description is missing or short');
  const canonical = /<link rel="canonical" href="([^"]*)"/.exec(body)?.[1];
  if (expectedPath === undefined) {
    if (canonical !== undefined) out.push('this page has no address of its own but names a canonical one');
  } else {
    const want = `${origin}${expectedPath === '/' ? '' : expectedPath}`;
    if (canonical !== want) out.push(`the canonical address is ${canonical ?? 'missing'}, expected ${want}`);
    if (metaOf(body, 'property', 'og:url') !== want) out.push(`og:url is ${metaOf(body, 'property', 'og:url') ?? 'missing'}, expected ${want}`);
  }
  if (metaOf(body, 'property', 'og:title') === undefined || metaOf(body, 'property', 'og:title') !== metaOf(body, 'name', 'twitter:title')) out.push('og:title is missing or differs from twitter:title');
  if (metaOf(body, 'property', 'og:title') !== undefined && !isNotFound && !(title ?? '').startsWith((metaOf(body, 'property', 'og:title') ?? '').split(' · ')[0] ?? '')) out.push('og:title does not match the page title');
  if ((metaOf(body, 'property', 'og:description') ?? '') !== (description ?? '#') || metaOf(body, 'name', 'twitter:description') !== description) out.push('og:description and twitter:description must be the page description');
  if (metaOf(body, 'property', 'og:type') !== 'website') out.push('og:type is not website');
  if (metaOf(body, 'name', 'twitter:card') !== 'summary_large_image') out.push('twitter:card is not summary_large_image');
  for (const key of ['og:image', 'twitter:image']) {
    const value = metaOf(body, key === 'og:image' ? 'property' : 'name', key);
    if (value !== `${origin}/preview.png`) out.push(`${key} is ${value ?? 'missing'}, expected ${origin}/preview.png (an image of ours, on our origin)`);
  }
  if (metaOf(body, 'property', 'og:image:width') !== '1200' || metaOf(body, 'property', 'og:image:height') !== '630') out.push('the preview image size is not declared as 1200 by 630');
  if ((metaOf(body, 'property', 'og:image:alt') ?? '').length < 20) out.push('the preview image has no description');
  for (const tag of body.match(/<meta\b[^>]*(?:og:|twitter:)[^>]*>/g) ?? []) for (const url of tag.match(/https?:\/\/[^"\s]+/g) ?? []) if (!url.startsWith(origin)) out.push(`a metadata tag points outside our origin: ${url}`);
  return out;
}

/**
 * What every page must have as the server sends it: the language, one h1, headings that never skip a level going down, one main region that the skip link leads to,
 * navigation regions that are named and named differently, no image without a description, and no id used twice.
 */
export function structureProblems(body: string): string[] {
  const out: string[] = [];
  if (!/<html\b[^>]*\slang="en"/.test(body)) out.push('the page has no language (lang="en")');
  const headings = [...body.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
  if (headings.filter((h) => h === 1).length !== 1) out.push(`the page has ${headings.filter((h) => h === 1).length} h1 headings, expected one`);
  headings.forEach((h, i) => {
    if (i > 0 && h - (headings[i - 1] ?? 0) > 1) out.push(`a heading level is skipped: h${headings[i - 1]} is followed by h${h}`);
  });
  if ((body.match(/<main\b/g) ?? []).length !== 1) out.push('the page should have exactly one main region');
  if (!/<main\b[^>]*\sid="main"/.test(body) || !/<a\b[^>]*class="skip-link"[^>]*href="#main"/.test(body)) out.push('the skip link to #main, or the main region it leads to, is missing');
  const navs = [...body.matchAll(/<nav\b[^>]*>/g)].map((m) => attr(m[0], 'aria-label'));
  if (navs.some((n) => n === undefined || n === '')) out.push('a navigation region has no name');
  if (new Set(navs).size !== navs.length) out.push('two navigation regions have the same name');
  for (const tag of body.match(/<img\b[^>]*>/g) ?? []) if (attr(tag, 'alt') === undefined) out.push(`an image has no alt text: ${tag.slice(0, 60)}`);
  const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1] as string);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dup.length > 0) out.push(`an id is used twice: ${[...new Set(dup)].join(', ')}`);
  for (const button of body.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []) if (!/aria-label="[^"]+"/.test(button) && squash(button.replace(/<[^>]+>/g, ' ')) === '') out.push(`a button has no name: ${button.slice(0, 70)}`);
  return out;
}

/** The preview image file: a PNG of 1200 by 630 and small enough for a link preview. */
export function previewImageProblems(bytes: Uint8Array, contentType: string | null): string[] {
  const out: string[] = [];
  if (contentType?.split(';')[0]?.trim() !== 'image/png') out.push(`the preview image is served as ${contentType ?? 'nothing'}, expected image/png`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b);
  if (!signature || bytes.byteLength < 33) return [...out, 'the preview image is not a PNG file'];
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width !== 1200 || height !== 630) out.push(`the preview image is ${width} by ${height}, expected 1200 by 630`);
  if (bytes.byteLength > 300 * 1024) out.push(`the preview image is ${Math.round(bytes.byteLength / 1024)} KB: link previews want a small file (under 300 KB)`);
  return out;
}

/** An old address answers with a permanent redirect (308) to the new address, the rest of the path and the query kept, and no body that is a page. */
export async function redirectProblems(from: string, to: string, base: string, fetcher: typeof fetch = fetch): Promise<string[]> {
  const response = await fetcher(new URL(from, base), { redirect: 'manual' });
  const problems: string[] = [];
  if (response.status !== 308) problems.push(`status ${response.status}, expected a permanent redirect (308)`);
  const location = response.headers.get('location') ?? '';
  const target = location === '' ? '' : new URL(location, base).pathname + new URL(location, base).search;
  if (target !== to) problems.push(`it leads to "${location}", expected "${to}"`);
  await response.text();
  return problems;
}

/** The path a page's canonical address must have, from the path that was asked for (the query is not part of it). */
export function canonicalPathOf(requested: string): string {
  const path = requested.split('?')[0] ?? requested;
  if (/^\/check\/C[A-Z2-7]{55}$/.test(path)) return path;
  if (path.startsWith('/check/')) return '/check';
  return path;
}

export async function checkSite(base: string, development: boolean, fetcher: typeof fetch = fetch): Promise<HeaderReport[]> {
  const reports: HeaderReport[] = [];
  const nonces = new Set<string>();
  const chunkUrls = new Set<string>();
  const titles = new Map<string, string>();
  for (const request of REQUESTS) {
    const label = request.headers === undefined ? request.path : `${request.path} (${Object.keys(request.headers).join(', ')})`;
    const response = await fetcher(new URL(request.path, base), { redirect: 'manual', ...(request.headers !== undefined ? { headers: request.headers } : {}) });
    const problems = headerProblems(response.headers, development);
    const body = await response.text();
    if (response.status !== request.status) problems.push(`status ${response.status}, expected ${request.status}`);
    if (request.json === true) problems.push(...jsonProblems(response.headers.get('content-type'), body));
    if (request.path === '/docs/search-index.json' && response.status === 200) problems.push(...searchIndexProblems(body, docsOfRecord() ?? [], response.headers.get('content-type')));
    const nonce = nonceOf(response.headers.get('content-security-policy') ?? '');
    if (nonce !== undefined) {
      if (nonces.has(nonce)) problems.push('the nonce was used before: it must be fresh for every request');
      nonces.add(nonce);
      problems.push(...markupProblems(body, nonce, base));
      if (/<html\b/.test(body) && request.headers === undefined) {
        const notFound = response.status === 404;
        problems.push(...structureProblems(body));
        problems.push(...metaProblems(body, notFound ? undefined : canonicalPathOf(request.path), undefined, notFound));
        const title = /<title>([^<]*)<\/title>/.exec(body)?.[1] ?? '';
        const kind = request.path.startsWith('/check/') ? '/check/' : (request.path.split('?')[0] ?? request.path);
        const seen = titles.get(title);
        if (!notFound && seen !== undefined && seen !== kind) problems.push(`the title "${title}" is also the title of ${seen}: every page has a title of its own`);
        titles.set(title, kind);
      }
      if (request.assets === true && response.status === 200) problems.push(...(await assetProblems(body, base, fetcher)));
      if (request.json !== true && request.headers === undefined && /<html\b/.test(body)) {
        problems.push(...chromeProblems(body));
        if (response.status === 200) {
          problems.push(...networkProblems(body, request.path === '/wallet'));
          problems.push(...bareKeyProblems(body));
        }
      }
      if (request.live === true && response.status === 200) problems.push(...livePageProblems(body));
      if (request.docs !== undefined && response.status === 200) {
        const pages = docsOfRecord() ?? [];
        const page = pages.find((p) => p.path === request.docs);
        problems.push(...(page === undefined ? ['the docs page is not in the registry'] : docsPageProblems(body, page, pages)));
      }
      if (request.page !== undefined && response.status === 200) {
        const address = /^\/check\/(C[A-Z2-7]{55})/.exec(request.path)?.[1] ?? '';
        const replay = publishedReplay();
        if (request.page === 'lookup') problems.push(...lookupPageProblems(body));
        if (request.page === 'status') problems.push(...statusPageProblems(body, address));
        if (request.page === 'invalid') problems.push(...invalidStatusProblems(body));
        if (request.page === 'replay') problems.push(...(replay === undefined ? ['the committed replay record is missing'] : replayPageProblems(body, replay)));
      }
      if (request.landing !== undefined && response.status === 200) {
        problems.push(...homeWithoutLivePanels(body));
        problems.push(...landingProblems(body));
        problems.push(...storyProblems(body, storyOfRecord()));
        problems.push(...verifyProblems(body, verifyOfRecord()));
        problems.push(...ruleProblems(body));
        problems.push(...trustProblems(body, trustOfRecord()));
        problems.push(...howProblems(body));
        problems.push(...liveProblems(body));
        problems.push(...faqProblems(body));
        problems.push(...closingProblems(body));
        problems.push(...topProblems(body));
        problems.push(...anchorProblems(body));
      }
      if (response.status === 200 && request.headers === undefined) for (const url of scriptUrls(body, base)) chunkUrls.add(url);
    }
    reports.push({ path: label, status: response.status, problems });
  }
  for (const { from, to } of REDIRECTS) reports.push({ path: `${from} (old address)`, status: 308, problems: await redirectProblems(from, to, base, fetcher) });
  const image = await fetcher(new URL('/preview.png', base));
  reports.push({ path: '/preview.png', status: image.status, problems: image.status === 200 ? previewImageProblems(new Uint8Array(await image.arrayBuffer()), image.headers.get("content-type")) : [`status ${image.status}, expected 200`] });
  reports.push(await liveBundleReport([...chunkUrls].sort(), fetcher, development));
  return reports;
}

/** Downloads each chunk with a plain GET and applies the same host rule and content scans as check-bundle. */
export async function liveBundleReport(urls: string[], fetcher: typeof fetch, development = false): Promise<HeaderReport> {
  const chunks: { name: string; text: string }[] = [];
  const problems: string[] = [];
  for (const url of urls) {
    const response = await fetcher(url);
    if (response.status !== 200) problems.push(`${url}: status ${response.status}`);
    else chunks.push({ name: new URL(url).pathname, text: await response.text() });
  }
  // what is served must pass the same scans as the build: no secret shapes, no soft signer, no Buffer or environment reads, no secret paths
  if (!development) for (const chunk of chunks) for (const problem of [...bundleProblems(chunk.text), ...clientProblems(chunk.text)]) problems.push(`${chunk.name}: ${problem}`);
  const verdict = hostRuleVerdict(chunks);
  problems.push(...verdict.problems);
  return { path: `live bundle (${chunks.length} chunks, ${verdict.withHost} with the host rule)`, status: 200, problems };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const url = args.find((a) => !a.startsWith('--'));
  if (url === undefined) {
    console.error('usage: node scripts/check-site.ts <url> [--development]');
    process.exit(2);
  }
  const reports = await checkSite(url, args.includes('--development'));
  let count = 0;
  for (const report of reports) {
    for (const problem of report.problems) {
      console.error(`${report.path}: ${problem}`);
      count++;
    }
  }
  if (count > 0) {
    console.error(`check-site: ${count} problem(s) at ${url}`);
    process.exit(1);
  }
  console.log(`check-site: ${url} is as expected (${reports.length - 1} requests including a 404 and two prefetches, ${STATIC_HEADERS.length + 1} headers each; ${reports[reports.length - 1]?.path})`);
}

if (import.meta.main) await main();
