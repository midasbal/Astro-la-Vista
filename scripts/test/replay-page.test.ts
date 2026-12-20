// The /rescue page. Its outcome agrees number for number with the landing's story (one record, one builder per figure), every fact the old page carried is still said and
// pinned against the record, wallets and exits link to their status page with the stack of the run, and the page's check in check-site names what is missing.
import { tidy } from '../../apps/web/src/lib/numbers.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPublicReplay } from '@astro/chain/replay';
import type { PublicReplay } from '@astro/chain/replay';
import { VERIFY_TEXT } from '@astro/chain/replay-check';
import { framingText } from '../../apps/web/src/landing/facts.ts';
import { GROUPS } from '@astro/chain/replay-text';
import { REPLAY_PAGE, buildCast, buildOutcome, buildTimeline, exitRecords, replayView, walletRecords } from '../../apps/web/src/landing/replay-page.ts';
import { STORY_WORDS, amountText, buildStory } from '../../apps/web/src/landing/story.ts';
import { windowFacts } from '../../apps/web/src/landing/facts.ts';
import { VERIFY_WORDS, stackOfRun } from '../../apps/web/src/landing/verify.ts';
import { replayPageProblems, squash } from '../check-site.ts';

const read = (path: string): string => readFileSync(new URL(`../../apps/web/src/${path}`, import.meta.url), 'utf8');
const raw: unknown = JSON.parse(read('replay/published.json'));
assert.ok(isPublicReplay(raw), 'the committed record is a public replay');
const record: PublicReplay = raw;
const view = replayView(record);
const pieces = (p: readonly (string | { text: string })[]): string => p.map((x) => (typeof x === 'string' ? x : x.text)).join('');

test('the outcome says the same numbers as the landing: armed wallets out, the loss, the window, the bot exits', () => {
  const outcome = buildOutcome(record, view);
  assert.ok(outcome !== undefined);
  const facts = windowFacts(record);
  assert.ok(facts !== undefined);
  const story = buildStory(record);
  assert.ok(story !== undefined);
  const byId = Object.fromEntries(outcome.stats.map((s) => [s.id, s]));
  assert.equal(byId.window?.value, String(facts.ledgers), 'the window in ledgers is the landing\'s');
  assert.match(byId.window?.text ?? '', new RegExp(`about ${facts.seconds} seconds`));
  const unarmed = record.wallets.find((w) => w.role === 'unarmed');
  assert.ok(unarmed !== undefined);
  assert.equal(byId.lost?.value, amountText(unarmed.lost));
  assert.ok(story.figures.includes(amountText(unarmed.lost)), 'the loss is a figure the landing shows too');
  assert.ok(story.figures.includes(String(facts.ledgers)), 'the window is a figure the landing shows too');
  assert.equal(byId.armed?.value, String(facts.lead?.wallets), 'the wallets the bot had out in the window are the landing\'s count');
  const botExits = record.exits.filter((e) => e.by === 'bot').length;
  assert.equal(byId.bot?.value, String(botExits));
  assert.match(outcome.verdict, new RegExp(`The unarmed wallet, which had not armed, lost ${amountText(unarmed.lost)}`));
  assert.equal(outcome.framing, framingText(record), 'the framing sentence is the one the live page and this page use');
  // the verdict, the framing sentence and the landing name the same wallets, from the same exits
  const who = /^(Armed wallets? [A-C](?:, [A-C])*(?: and [A-C])?) (?:was|were) out before the borrow/.exec(outcome.verdict)?.[1];
  assert.ok(who !== undefined, outcome.verdict);
  assert.ok((outcome.framing ?? '').includes(`The bot had ${who.charAt(0).toLowerCase()}${who.slice(1)} out`), outcome.framing);
  assert.ok(!/both armed wallets/.test(outcome.framing ?? ''));
  assert.equal(outcome.window, view.window);
  // every figure the page puts in a big number is in the landing's own text or figure list: nothing is computed twice
  const landing = `${story.figures.join(' ')} ${story.steps.map((s) => s.text).join(' ')} ${story.scope}`;
  for (const stat of outcome.stats) if (stat.id !== 'bot') assert.ok(landing.includes(stat.value) || stat.value === String(facts.lead?.wallets), `the figure ${stat.value} of "${stat.label}" is not on the landing`);
});

test('the outcome is never made up: no record of a window or an unarmed wallet means no outcome', () => {
  const noWindow = { ...record, window: undefined } as unknown as PublicReplay;
  assert.equal(buildOutcome(noWindow), undefined);
  const noUnarmed = { ...record, wallets: record.wallets.filter((w) => w.role !== 'unarmed') };
  assert.equal(buildOutcome(noUnarmed), undefined);
  assert.equal(buildOutcome({ ...record, exits: record.exits.filter((e) => e.by !== 'bot') }), undefined);
});

test('the facts of the old page are still in the view the page prints: scope, run, divergence, exits, window, late alarms line, limits, verify block', () => {
  const page = read('app/rescue/page.tsx');
  const verify = read('app/rescue/VerifyReplay.tsx');
  assert.match(page, /view\.about\[0\]/);
  assert.match(page, /view\.about\[1\]/);
  assert.match(page, /STORY_WORDS\.scopeTail/);
  assert.match(page, /view\.run/);
  assert.match(page, /view\.divergence/);
  assert.match(page, /view\.exitsIntro/);
  assert.match(page, /view\.alsoExited/);
  assert.match(page, /outcome\.window/);
  assert.match(page, /view\.limits/);
  assert.match(page, /VERIFY_WORDS\.note/);
  assert.match(page, /Alarms 2, 6 and 7 come late: the policy still allows the exit, but by then the pool may have no cash left to pay it\./);
  assert.match(page, /<VerifyReplay/);
  assert.match(page, /appConfig\.botSources/);
  assert.match(verify, /VERIFY_TEXT\.heading/);
  assert.match(verify, /VERIFY_TEXT\.intro/);
  assert.match(verify, /VERIFY_TEXT\.checks/);
  assert.match(verify, /VERIFY_TEXT\.cannot/);
  assert.match(verify, /VERIFY_TEXT\.retention/);
  assert.match(verify, /VERIFY_TEXT\.command/);
  assert.equal(VERIFY_TEXT.command.includes('node scripts/verify-replay.ts'), true, 'the terminal command is the one in the repository');
  assert.match(VERIFY_TEXT.retention, /7 days/);
  assert.match(VERIFY_WORDS.note, /The test network is sometimes reset, and an explorer then loses its history\. The record on \/rescue stays\./);
  assert.match(STORY_WORDS.scopeTail, /\S/);
  assert.ok(!/detection only/i.test(page), 'the page never calls the exit "detection only"');
  assert.ok(view.about.length >= 2 && view.limits.length >= 1 && view.exitsIntro.length > 20);
  assert.match(pieces(view.run), /run 6/i);
});

test('the staged replay is said as staged: on the test network, our own pool, our own wallets', () => {
  assert.match(view.about.join(' '), /test network/i);
  assert.match(REPLAY_PAGE.cast.lead, /Every wallet and account in the replay is ours, on our own practice pool/);
  assert.match(REPLAY_PAGE.timeline.sender, /run by our replay script/);
  assert.match(REPLAY_PAGE.notPublished.lead, /test network only/);
});

test('the timeline: every group of the record has its words, steps carry ledger, time and facts, the exits name their sender, and only the attack opens', () => {
  const groups = buildTimeline(record);
  assert.deepEqual(groups.map((g) => g.title), GROUPS.map((g) => g.title).filter((t) => groups.some((x) => x.title === t)));
  for (const g of groups) assert.ok(REPLAY_PAGE.timeline.groups[g.title] !== undefined, `the group "${g.title}" has no introduction in REPLAY_PAGE`);
  assert.deepEqual(groups.filter((g) => g.open).map((g) => g.title), ['The attack']);
  const steps = groups.flatMap((g) => g.steps);
  assert.equal(steps.length, record.steps.length, 'every step of the record is on the page');
  for (const step of steps) {
    assert.ok(step.ledger > 0 && step.time.length > 0 && step.title.length > 0);
  }
  const notes = steps.flatMap((s) => s.txs).map((t) => t.note).filter((n) => n !== undefined);
  const onSteps = new Set(record.steps.flatMap((s) => s.txs));
  assert.equal(notes.length, record.exits.filter((e) => e.tx !== undefined && onSteps.has(e.tx)).length, 'each exit that is a step of the record is marked on its step, with who sent it (the rest are in the exits section)');
  assert.ok(notes.some((n) => /sent by the bot$/.test(n ?? '')));
  assert.ok(notes.some((n) => /sent by the wallet's owner$/.test(n ?? '')));
  for (const tx of steps.flatMap((s) => s.txs)) assert.match(tx.href, /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/);
});

test('exits and wallets are records that link to the status page with the stack of the run', () => {
  const stack = 'stack2';
  const exits = exitRecords(record, view, stack, 'PUSDC');
  const wallets = walletRecords(record, view, stack, 'PUSDC');
  assert.equal(exits.length, record.exits.length);
  assert.equal(wallets.length, record.wallets.length);
  for (const w of record.wallets) {
    const r = wallets.find((x) => x.statusHref?.includes(w.address ?? '?'));
    assert.ok(r !== undefined, `wallet ${w.wallet} has a record with its status link`);
    assert.equal(r.statusHref, `/check/${w.address}?stack=${stack}`);
  }
  for (const e of exits) assert.match(e.statusHref ?? '', new RegExp(`^/check/C[A-Z2-7]{55}\\?stack=${stack}$`));
  for (const [i, row] of view.exits.rows.entries()) assert.equal(exits[i]?.sentBy, typeof row[2] === 'string' ? row[2] : row[2]?.text, 'the sender is the view table\'s own word');
  assert.equal(stackOfRun(record, [{ id: 'stack2', runs: [{ run: record.run, pool: record.pool, served: true }] }]), 'stack2');
  assert.ok(exits.some((e) => e.tx !== undefined), 'at least one exit links to its transaction');
});

test('the cast and the words you will meet: wallets by role, then the accounts, then four plain terms', () => {
  const cast = buildCast(record);
  assert.ok(cast.length >= 5);
  for (const c of cast) assert.ok(c.name.length > 0 && c.text.length > 10);
  assert.deepEqual(REPLAY_PAGE.cast.terms.items.map((i) => i.term), ['Armed', 'Alarm', 'Backstop', 'Auction']);
  const text = JSON.stringify([REPLAY_PAGE, cast]);
  assert.ok(!/[\u2013\u2014]/.test(text), 'no dash');
});

test('check-site: the page as served passes against the record and each missing fact is named', () => {
  const outcome = buildOutcome(record, view);
  assert.ok(outcome !== undefined);
  const groups = buildTimeline(record);
  const html = [
    `<h1 class="ap-title">The <span class="mark" data-trust-mark=""><span class="mark-word">recorded</span></span> rescue.</h1>`,
    ...view.about, pieces(view.run), view.divergence === undefined ? '' : pieces(view.divergence), view.exitsIntro, view.alsoExited === undefined ? '' : pieces(view.alsoExited), view.window ?? '', ...view.limits,
    outcome.verdict, outcome.framing ?? '', ...outcome.stats.map((s) => `${s.label}${s.value}${s.unit ?? ''} ${s.text}`),
    ...buildCast(record).map((c) => `${c.name} ${c.text}`),
    ...groups.flatMap((g) => [g.title, ...g.steps.flatMap((s) => [tidy(s.title), `Ledger ${s.ledger} ${s.time}`, s.facts.length > 0 ? `${tidy(s.facts.join('; '))}.` : '', ...s.txs.map((t) => `<a href="${t.href}">x</a>`)])]),
    ...record.exits.map((e) => (e.tx === undefined ? '' : `<a href="https://stellar.expert/explorer/testnet/tx/${e.tx}">tx</a>`)),
    ...view.exits.rows.map((row) => `Sent by ${String(row[2] ?? '')}`),
    ...record.wallets.map((w) => `<a href="/check/${w.address}?stack=stack2">w</a>`),
    VERIFY_TEXT.heading, VERIFY_TEXT.intro, VERIFY_TEXT.checks, VERIFY_TEXT.cannot, VERIFY_TEXT.retention, VERIFY_TEXT.button, VERIFY_TEXT.command,
    '<section class="ap-section" id="verify" aria-labelledby="v">',
  ].join(' <p> ');
  const served = `<html><body><main id="main" class="ap-page">${html}</main></body></html>`;
  assert.deepEqual(replayPageProblems(served, record), []);
  const without = (text: string) => replayPageProblems(served.replace(text, 'REMOVED'), record).join(' | ');
  assert.match(without(view.about[0] ?? ''), /scope line 1/);
  assert.match(without(view.exitsIntro), /exits sentence/);
  assert.match(without(view.limits[0] ?? ''), /a limit/);
  assert.match(without(VERIFY_TEXT.retention), /verify block/);
  assert.match(without(VERIFY_TEXT.command), /verify block/);
  assert.match(without(outcome.verdict), /outcome sentence/);
  assert.match(without('id="verify"'), /no anchor #verify|verify block/);
  assert.match(replayPageProblems(served.replace('<main id="main" class="ap-page">', '<main id="main" class="ap-page" style="a">').replace('<p> <p>', ''), record).join(), /style attribute/);
  assert.equal(squash('<b>a</b> b&amp;c\n d'), 'ab&cd');
});

test('the page has no table, no style attribute in its sources and no outside link without noopener', () => {
  for (const file of ['app/rescue/page.tsx', 'app/rescue/VerifyReplay.tsx']) {
    const source = read(file);
    assert.ok(!/<table|style=\{/.test(source), `${file}: no table, no style`);
    for (const m of source.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) assert.match(m[0], /rel="noopener noreferrer"/);
  }
});
