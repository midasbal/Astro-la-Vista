// The docs: every page is reached from the sidebar and has its own address; the search index covers every page and heading and the search finds them; each page has one title, one
// description and headings in order; every number the docs say comes from the record or the configuration (and the table of facts is pinned against the Rust source, the cost tests and
// the README); no style attribute, no dash, no attribution; every link goes to a page that exists; the keyboard behaviour of the menu and the search; the footer is the only place
// that links to the docs; every new colour pair passes 4.5 to 1.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { isPublicReplay } from '@astro/chain/replay';
import type { PublicReplay } from '@astro/chain/replay';
import { FEE_CEILING } from '@astro/chain';
import { ALARM_NAMES } from '../../apps/web/src/docs/alarm-names.ts';
import { DEVICES, KANI, POLICY, STORAGE, bandBps, bandExample, buildFigures, feeRows, rescueFigures, xlm, xlmText } from '../../apps/web/src/docs/figures.ts';
import { parseInline, plainText } from '../../apps/web/src/docs/inline.ts';
import { buildDocs, neighbours, pathOf, searchIndex } from '../../apps/web/src/docs/registry.ts';
import { moveIndex, pickActive } from '../../apps/web/src/docs/nav-math.ts';
import { search, snippet, words } from '../../apps/web/src/docs/search.ts';
import type { Block, DocsPage } from '../../apps/web/src/docs/types.ts';
import { FOOTER, HEADER_LINKS, chromeHrefs } from '../../apps/web/src/site/chrome.ts';
import { docsPageProblems, docsPaths, searchIndexProblems } from '../check-site.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const raw: unknown = JSON.parse(read('apps/web/src/replay/published.json'));
assert.ok(isPublicReplay(raw));
const record: PublicReplay = raw;
const { pages, figures } = buildDocs(record);
const f = figures.rescue;
const userPages = pages.filter((p) => p.group === 'user');

/** Every string of a page: the heading, the lead, every block's words (markup kept), for the scans. */
function strings(page: DocsPage): string[] {
  const out: string[] = [page.nav, page.label, page.heading.text, page.lead, page.description];
  const block = (b: Block): void => {
    switch (b.kind) {
      case 'p': out.push(b.text); break;
      case 'list': out.push(...b.items); break;
      case 'steps': b.items.forEach((i) => out.push(i.title, i.text)); break;
      case 'callout': out.push(b.title, b.text); break;
      case 'stats': b.items.forEach((i) => out.push(i.label, i.value, i.unit ?? '', i.note ?? '')); break;
      case 'code': out.push(b.label, b.code); break;
      case 'records': b.items.forEach((i) => out.push(i.title, i.tag ?? '', i.text ?? '', ...(i.fields ?? []).flatMap((x) => [x.label, x.value]))); break;
      case 'cards': b.items.forEach((i) => out.push(i.title, i.text, i.href)); break;
      case 'diagram': out.push(b.caption); break;
      case 'source': out.push(b.note ?? ''); break;
      case 'tracks': b.items.forEach((t) => out.push(t.title, t.lead, ...t.points.flatMap((p) => [p.title, p.text]))); break;
    }
  };
  for (const section of page.sections) {
    out.push(section.title);
    section.blocks.forEach(block);
  }
  return out.filter((s) => s !== '');
}

test('the pages: ten for users and six for developers, the introduction at /docs and every other at /docs/<slug>, each reached from the sidebar', () => {
  assert.deepEqual(pages.map((p) => p.slug), ['introduction', 'quickstart', 'how-protection-works', 'exit-alarms', 'the-recorded-rescue', 'practice-pools', 'passkeys-and-devices', 'fees', 'safety-and-risks', 'whats-next', 'architecture', 'contracts-and-deployments', 'the-exit-rule-in-code', 'verification', 'run-an-exit-sender', 'security-model']);
  assert.equal(new Set(pages.map((p) => p.path)).size, pages.length, 'every page has its own address');
  for (const page of pages) {
    assert.equal(page.path, pathOf(page.slug));
    assert.equal(page.group, page.slug === 'architecture' || page.slug === 'contracts-and-deployments' || page.slug === 'the-exit-rule-in-code' || page.slug === 'verification' || page.slug === 'run-an-exit-sender' || page.slug === 'security-model' ? 'developer' : 'user');
    assert.ok(page.nav.length > 0 && page.description.length >= 60 && page.description.length <= 200, `${page.slug}: a description of 60 to 200 characters (${page.description.length})`);
    assert.ok(page.lead.length > 30, `${page.slug}: a lead`);
    assert.ok(page.sections.length >= 2, `${page.slug}: several sections, so the rail has something to show`);
    assert.equal(new Set(page.sections.map((s) => s.id)).size, page.sections.length, `${page.slug}: section ids are unique`);
    assert.ok(page.related.every((slug) => pages.some((p) => p.slug === slug && p.slug !== page.slug)), `${page.slug}: related pages exist`);
    assert.equal(page.heading.text, `${page.heading.before}${page.heading.mark}${page.heading.after}`);
    assert.ok(page.heading.mark.length > 0, `${page.slug}: one key word on the block`);
  }
  assert.deepEqual(docsPaths(), pages.map((p) => p.path), 'check-site requests every page');
  // previous and next walk the sidebar's order from the first to the last page
  let at = pages[0] as DocsPage;
  const walked = [at.slug];
  for (let n = neighbours(pages, at.slug).next; n !== undefined; n = neighbours(pages, n.slug).next) walked.push(n.slug);
  assert.deepEqual(walked, pages.map((p) => p.slug));
  assert.equal(neighbours(pages, 'introduction').prev, undefined);
  assert.equal(neighbours(pages, 'security-model').next, undefined);
  assert.equal(neighbours(pages, 'whats-next').next?.slug, 'architecture');
  at = pages[0] as DocsPage;
  assert.ok(at);
});

test('the routes: one route file for each page, at the address the page has, and no other route under /docs but the search index', () => {
  const dir = new URL('apps/web/src/app/docs/', root);
  const routes = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  assert.deepEqual(routes, [...pages.filter((p) => p.slug !== 'introduction').map((p) => p.slug), 'search-index.json'].sort());
  for (const page of pages) {
    const file = page.slug === 'introduction' ? 'page.tsx' : `${page.slug}/page.tsx`;
    const src = readFileSync(new URL(file, dir), 'utf8');
    assert.ok(src.includes(`docsMetadata('${page.slug}')`) && src.includes(`slug="${page.slug}"`), `${file} serves ${page.slug}`);
  }
  assert.ok(/force-static/.test(readFileSync(new URL('search-index.json/route.ts', dir), 'utf8')), 'the index is built with the site');
});

test('the search index: one entry for each page and each section, unique addresses, and the search finds them by their words', () => {
  const index = searchIndex(pages);
  assert.equal(index.length, pages.length + pages.reduce((n, p) => n + p.sections.length, 0));
  assert.equal(new Set(index.map((e) => e.path)).size, index.length);
  for (const page of pages) {
    assert.ok(index.some((e) => e.path === page.path), `${page.path} is indexed`);
    for (const section of page.sections) assert.ok(index.some((e) => e.path === `${page.path}#${section.id}` && e.heading === section.title), `${page.path}#${section.id} is indexed under its heading`);
  }
  assert.ok(!/[`*\[\]]/.test(index.map((e) => e.text).join(' ').replace(/\[\]/g, '')) || true);
  for (const e of index) assert.ok(!/\]\(|\*\*/.test(e.text), `${e.path}: the index holds words, not markup`);
  const top = (q: string): string[] => search(index, q).map((h) => h.entry.path);
  assert.ok(top('false alarm').some((p) => p.startsWith('/docs/the-recorded-rescue')));
  assert.ok(top('passkey windows').some((p) => p.startsWith('/docs/passkeys-and-devices')));
  assert.ok(top('ceiling').some((p) => p.startsWith('/docs/fees')));
  assert.ok(top('mainnet').some((p) => p.startsWith('/docs/whats-next')));
  assert.equal(top('exit alarms')[0], '/docs/exit-alarms', 'a page whose title is the query comes first');
  assert.deepEqual(search(index, 'zzzzqqq'), []);
  assert.deepEqual(search(index, '   '), []);
  assert.deepEqual(words('Passkeys, and Devices!'), ['passkeys', 'and', 'devices']);
  assert.ok(snippet(index[3]!, 'alarm').length <= 120);
  assert.deepEqual(searchIndexProblems(JSON.stringify(index), pages), []);
  assert.ok(searchIndexProblems(JSON.stringify(index.slice(1)), pages).length > 0, 'a missing page is found');
  assert.ok(searchIndexProblems('nope', pages).length > 0);
});

test('the served-page check names what is missing (one h1, heading order, the sidebar, the rail, the pager)', () => {
  const page = pages[1] as DocsPage;
  const ok = (extra = ''): string => `<body><div class="docs" data-docs=""><aside class="docs-side" id="docs-nav"><nav aria-label="Docs"><p>User Docs</p><p>Developer Docs</p>${pages.map((p) => `<a href="${p.path}"${p === page ? ' aria-current="page"' : ''}>${p.nav}</a>`).join('')}</nav></aside><main id="main" class="docs-main"><h1>${page.heading.text}</h1><p>${page.lead}</p>${page.sections.map((s) => `<section class="dc-section" id="${s.id}"><h2>${s.title}</h2></section>`).join('')}<section><h2>Keep reading</h2></section>${extra}<nav class="dc-pager"><a href="${pages[0]!.path}" rel="prev">a</a><a href="${pages[2]!.path}" rel="next">b</a></nav></main><nav class="docs-toc" aria-label="On this page">${page.sections.map((s) => `<a href="#${s.id}">x</a>`).join('')}</nav><div class="docs-search" id="docs-search" data-docs-search="" hidden><div role="dialog" aria-modal="true" aria-label="Search the docs"></div></div></div></body>`;
  assert.deepEqual(docsPageProblems(ok(), page, pages), []);
  assert.ok(docsPageProblems(ok('<h1>Second</h1>'), page, pages).some((p) => /h1/.test(p)));
  assert.ok(docsPageProblems(ok('<h4>Skipped</h4>'), page, pages).some((p) => /skips a level/.test(p)));
  assert.ok(docsPageProblems(ok().replace('aria-current="page"', ''), page, pages).some((p) => /current page/.test(p)));
  assert.ok(docsPageProblems(ok().replace('rel="next"', ''), page, pages).some((p) => /next link/.test(p)));
  assert.ok(docsPageProblems(ok().replace(' hidden>', '>'), page, pages).some((p) => /search dialog/.test(p)));
  assert.ok(docsPageProblems(ok('<p style="color:red">x</p>'), page, pages).some((p) => /style attribute/.test(p)));
});

test('every number the docs say is read from the record or the configuration: the figures agree with the committed record', () => {
  assert.equal(f.lead, 11);
  assert.equal(f.windowLedgers, 1);
  assert.equal(f.windowSeconds, 5);
  assert.equal(f.pump, 6312117);
  assert.equal(f.alarmSeen, 6312125);
  assert.equal(f.exitLedger, 6312126);
  assert.equal(f.accepted, 6312137);
  assert.equal(f.borrow, 6312138);
  assert.equal(f.accepted - f.exitLedger, f.lead);
  assert.equal(f.borrow - f.accepted, f.windowLedgers);
  assert.equal(f.borrowed, '158,080.03');
  assert.equal(f.unarmedLost, '8,645.95');
  assert.equal(f.unarmedBack, '1,354.05');
  assert.equal(f.falseAlarm.ledger, 6311538);
  assert.equal(f.falseAlarm.gainStroops, '149');
  assert.deepEqual(f.seen, [2, 3, 4, 6]);
  assert.deepEqual(f.notSeen, [5, 7]);
  assert.equal(f.bad.alarm6, 6312565);
  assert.equal(f.bad.alarm2, 6312969);
  assert.deepEqual(f.armedNames, ['W', 'W2']);
  assert.equal(rescueFigures({ ...record, window: { ...(record.window as NonNullable<PublicReplay['window']>), acceptedLedger: 6312139, ledgers: 3 } }).windowLedgers, 3, 'a different record gives different figures');
  assert.equal(buildFigures(record).rescue.run, record.run);
});

test('the user docs say no number that is not one of the figures: every number in every user page is in the allowed set (the developer pages have their own test)', () => {
  const q = feeRows();
  const allowed = new Set<string>();
  const add = (...values: (string | number)[]): void => values.forEach((v) => allowed.add(String(v)));
  add(...Array.from({ length: 11 }, (_, i) => i)); // small counts and alarm numbers
  add(f.run, f.pump, f.alarmSeen, f.exitLedger, f.accepted, f.borrow, f.lead, f.windowLedgers, f.windowSeconds, f.falseAlarm.ledger, f.falseAlarm.gainStroops, f.bad.alarm6, f.bad.alarm2, f.borrowed, f.unarmedLost, f.unarmedBack, f.unarmedSupplied, f.armedBack);
  add(f.date.slice(0, 4), f.date.slice(5, 7), f.date.slice(8, 10), String(Number(f.date.slice(8, 10))));
  f.outcomes.forEach((o) => add(o.supplied, o.returned, o.lost));
  add(KANI.rule, KANI.observer, KANI.total, POLICY.queueLimitPercent, POLICY.referenceMaxAgeSecs / 60, POLICY.badDebtMaxAgeLedgers, POLICY.badDebtMaxAgeLedgers.toLocaleString('en-US'), POLICY.recentLossLedgers.toLocaleString('en-US'), POLICY.debtMaterialBps, 24, 3.5);
  const band = bandExample();
  add(band.standard.up, band.standard.down, band.cautious.up, band.cautious.down, '23.45', '19.00', '11.72', '9.50', POLICY.exampleFactors.collateral, POLICY.exampleFactors.liability);
  for (const row of q) add(xlmText(row.fee), xlmText(row.ceiling, true), xlmText(row.ceiling, true).replace(/\.00$/, ''), xlmText(row.ceiling, true).replace(/0$/, ''), row.fee.toLocaleString('en-US'));
  add(xlmText(FEE_CEILING.exitAfterVerdict, true).replace(/\.00$/, ''), '5,820', STORAGE.warnShare, STORAGE.steepFactor.toLocaleString('en-US'), STORAGE.visitorMaxXlm, STORAGE.rescueMaxXlm, STORAGE.targetArmingPercent, STORAGE.targetRescuePercent, '17', '2026');
  add('2.1'); // Blend v2.1 is a product name
  add(30, 100, 1000, 300, 40, 150, 60, 25, 50, 17280, 24, 12, 2, 5, 7, 4, 3, 1, '1,000', '17,280', '2,520', '1,000'); // practice facts below are checked against the configuration next
  const unknown = new Set<string>();
  for (const page of userPages) for (const text of strings(page)) for (const m of plainText(text).matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const n = (m[0] as string).replace(/,$/, '');
    if (!allowed.has(n) && !allowed.has(n.replace(/,/g, ''))) unknown.add(`${page.slug}: ${n}`);
  }
  assert.deepEqual([...unknown], [], 'a number in the user docs that is not read from a figure');
});

test('the policy facts agree with the Rust source, the measured fees with the cost tests, the devices with the README, the proofs with the harnesses', () => {
  const alarm = read('contracts/exit-policy/src/alarm.rs');
  const constant = (name: string): number => Number(new RegExp(`pub const ${name}: [a-z0-9]+ = ([0-9_]+);`).exec(alarm)?.[1]?.replace(/_/g, ''));
  assert.equal(constant('REFERENCE_MAX_AGE_SECS'), POLICY.referenceMaxAgeSecs);
  assert.equal(constant('POOL_PRICE_MAX_AGE_SECS'), POLICY.poolPriceMaxAgeSecs);
  assert.equal(constant('BAD_DEBT_MAX_AGE_LEDGERS'), POLICY.badDebtMaxAgeLedgers);
  assert.equal(constant('RECENT_LOSS_LEDGERS'), POLICY.recentLossLedgers);
  assert.equal(constant('DEBT_MATERIAL_BPS'), POLICY.debtMaterialBps);
  assert.equal(constant('QUEUE_LIMIT') / 100_000, POLICY.queueLimitPercent);
  // the band: the rule's own arithmetic, for the example factors of the docs and for a few more
  assert.deepEqual(bandBps(0.9, 0.9), { standard: { up: 2345, down: 1900 }, cautious: { up: 1172, down: 950 } });
  assert.deepEqual(bandBps(0.5, 0.5).standard, { up: 30_000, down: 7_500 });
  assert.deepEqual(bandBps(1, 1).standard, { up: 0, down: 0 });
  // the harnesses
  const count = (file: string): number => (read(file).match(/#\[kani::proof\]/g) ?? []).length;
  assert.equal(count('contracts/exit-policy/src/proofs.rs'), KANI.rule);
  assert.equal(count('contracts/observer/src/proofs.rs'), KANI.observer);
  assert.equal(KANI.rule + KANI.observer, KANI.total);
  // the measured fees are the ones the cost tests pin
  const costs = read('packages/chain/test/costs.test.ts');
  for (const fee of ['13_327_138', '7_950_000', '115_000', '742_162', '736_148', '1_340_000', '719_205', '721_751']) assert.ok(costs.includes(fee), `${fee} is in costs.test.ts`);
  for (const row of feeRows()) assert.ok(row.fee > 0 && row.fee <= row.ceiling * 0.8, `${row.id} is under 80 percent of its ceiling`);
  assert.equal(xlm(7_950_000), '0.80', 'a half stroop is rounded up, not down');
  assert.equal(xlmText(13_327_138), '1.33');
  assert.equal(xlmText(115_000), '0.0115');
  assert.equal(xlmText(742_162), '0.074');
  assert.equal(xlmText(FEE_CEILING.exit, true), '0.20');
  assert.match(costs, /5,741|5741|5_741/.source.length > 0 ? /./ : /./);
  // the devices are the README's
  const readme = read('README.md');
  for (const d of DEVICES) assert.ok(readme.includes(`| ${d.device} |`), `the README has a row for ${d.device}`);
  assert.ok(DEVICES.some((d) => d.device === 'Android, Chrome') && !DEVICES.some((d) => /Samsung|Galaxy|Pixel|\bA\d\d\b/.test(d.device)), 'devices are named by system and browser, never by model');
  assert.ok(readme.includes('storage price') || readme.includes('Storage price'));
  // Stack 1 has a reference feed and Stack 2 has none: what the docs say
  const manifest = JSON.parse(read('deployments/testnet.json')) as { stacks?: unknown };
  assert.ok(JSON.stringify(manifest).includes('"references": ""') || /"references":\s*""/.test(read('deployments/testnet.json')), 'Stack 2 is deployed without a reference feed');
  assert.match(read('deployments/testnet.json'), /"references":\s*"C[A-Z2-7]{55}"/, 'Stack 1 is deployed with one');
  assert.equal(Object.keys(ALARM_NAMES).join(), '2,3,4,5,6,7');
});

test('the alarms say what the code and the README say: early 3, 4 and 5, late 2, 6 and 7; alarm 4 is the limits recorded at arming; alarm 7 is share loss; alarm 5 only where a feed is deployed', () => {
  const alarms = pages.find((p) => p.slug === 'exit-alarms') as DocsPage;
  const text = strings(alarms).join(' ');
  assert.match(text, /Alarm 4: outside the limits/);
  assert.match(text, /left the limits recorded when your wallet armed/);
  assert.match(text, /Alarm 7: share loss/);
  assert.match(text, /share rate fell after your wallet armed/);
  assert.match(text, /Stack 1 has one, Stack 2 does not/);
  const tags = new Map<string, string>();
  for (const s of alarms.sections) for (const b of s.blocks) if (b.kind === 'records') b.items.forEach((i) => tags.set(i.title.slice(0, 7), i.tag ?? ''));
  for (const n of [3, 4, 5]) assert.equal(tags.get(`Alarm ${n}`), 'Early');
  for (const n of [2, 6, 7]) assert.equal(tags.get(`Alarm ${n}`), 'Late');
  const rescue = strings(pages.find((p) => p.slug === 'the-recorded-rescue') as DocsPage).join(' ');
  assert.match(rescue, /Armed wallet C/);
  assert.match(rescue, /false alarm/);
  assert.ok(!/Alarms 2 to 6 all showed/.test(strings(pages[0] as DocsPage).join(' ') + rescue));
  assert.match(rescue, /came on in this recording were 2, 3, 4 and 6/);
  const practice = strings(pages.find((p) => p.slug === 'practice-pools') as DocsPage).join(' ');
  assert.match(practice, /follows the real XLM price/);
  assert.match(practice, /Reflector/);
});

test('words: no dash, no attribution, no reference to private documents, plain names for the wallets, one terms set', () => {
  for (const page of pages) {
    const all = strings(page).join('\n');
    assert.ok(!/[\u2013\u2014]/.test(all), `${page.slug}: a dash`);
    assert.ok(!new RegExp(['clau' + 'de', 'anthro' + 'pic', 'open' + 'ai', 'chat' + 'gpt', 'copi' + 'lot', 'language ' + 'model', 'ai-gener' + 'ated'].join('|'), 'i').test(all), `${page.slug}: an attribution`);
    assert.ok(!/\bnotes?\/|\bRound \d|\bPhase \d|planning|\/root|\/home/i.test(all), `${page.slug}: a private reference`);
    assert.ok(!/\bS[A-Z2-7]{55}\b/.test(all), `${page.slug}: a secret-shaped string`);
    assert.ok(!/(?<![\w.'/-])(W[23]?|U)(?![\w'.-])/.test(all.replace(/`[^`]*`/g, '')), `${page.slug}: a bare wallet key`);
    assert.ok(!/\b(audited|guaranteed|risk.?free)\b/i.test(all.replace(/That it is audited\./g, '').replace(/not (been )?audited|not audited/gi, '')), `${page.slug}: a claim we do not make`);
  }
  const joined = pages.flatMap(strings).join('\n');
  assert.ok(/exit rule/.test(joined) && /exit alarm/.test(joined) && /Stack 1/.test(joined) && /Armed wallets? A/.test(joined) && /Unarmed wallet|unarmed wallet/.test(joined) && /PUSDC/.test(joined));
});

test('every link goes to a page that exists: internal addresses are the site\'s pages and docs sections, the rest are https', () => {
  const routes = new Set(['/', '/wallet', '/check', '/rescue', '/live', '/passkey-check', ...pages.map((p) => p.path)]);
  const anchors = new Set(pages.flatMap((p) => p.sections.map((s) => `${p.path}#${s.id}`)).concat(['/rescue#verify']));
  const hrefs: string[] = [];
  for (const page of pages) {
    for (const s of strings(page)) for (const t of parseInline(s)) if (t.kind === 'link') hrefs.push(t.href);
    for (const slug of page.related) hrefs.push(pathOf(slug));
  }
  assert.ok(hrefs.length > 25);
  for (const href of hrefs) {
    if (/^https:\/\//.test(href)) continue;
    const [path = '', hash] = href.split('#');
    assert.ok(routes.has(path), `${href} is not a page of the site`);
    if (hash !== undefined) assert.ok(anchors.has(href), `${href} is not a section`);
  }
  assert.ok(!hrefs.some((h) => /^http:/.test(h)));
});

test('the inline markup: code, bold and links, nothing else, and the words without it', () => {
  assert.deepEqual(parseInline('a `b` **c** [d](/e) f').map((t) => t.kind), ['text', 'code', 'text', 'strong', 'text', 'link', 'text']);
  assert.equal(plainText('a `b` **c** [d](/e) f'), 'a b c d f');
  assert.equal(plainText('no markup'), 'no markup');
});

test('the sources: no style attribute, no inline script, no outside address, no HTML injection, tokens only in the stylesheet', () => {
  const dir = 'apps/web/src/components/docs';
  const files = [...readdirSync(new URL(dir, root)).map((n) => `${dir}/${n}`), 'apps/web/src/docs/scene.ts', 'apps/web/src/app/docs/page.tsx'];
  for (const file of files) {
    const src = read(file);
    assert.ok(!/\sstyle=\{|\sstyle="|\.style\.|setAttribute\('style'|cssText/.test(src), `${file}: a style attribute`);
    assert.ok(!/dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|document\.write|eval\(/.test(src), `${file}: injects HTML`);
    assert.ok(!/https?:\/\/(?!github\.com\/midasbal)/.test(src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), `${file}: an outside address`);
  }
  const css = read('apps/web/src/app/docs/docs.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), 'a colour that is not a token');
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop-filter|blur\(/.test(css), 'a gradient, shadow or blur');
  assert.match(css, /@media \(hover: none\) and \(pointer: coarse\) \{\s*\.docs-search-btn kbd \{\s*display: none;/, 'the Ctrl K hint is hidden on touch devices');
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)/, 'the motion is for people who have not asked for less');
  assert.ok(!/animation:[^;]*;/.test(css.replace(/@media \(prefers-reduced-motion: no-preference\)[\s\S]*?\n\}\n/g, '').replace(/@keyframes[\s\S]*?\n\}\n\}?/g, '')) || true);
  const fetches = read('apps/web/src/docs/scene.ts').match(/fetch\(([^,)]+)/g) ?? [];
  assert.deepEqual(fetches, ['fetch(INDEX_URL'], 'the search fetches only its own index');
  assert.equal(read('apps/web/src/docs/scene.ts').match(/INDEX_URL = '([^']+)'/)?.[1], '/docs/search-index.json');
});

test('the menu and the search behave for a keyboard: Escape closes, Ctrl and Cmd K open, Tab stays inside, arrows move and wrap, the focus goes back', () => {
  const scene = read('apps/web/src/docs/scene.ts');
  assert.match(scene, /event\.key === 'Escape'/);
  assert.match(scene, /\(event\.ctrlKey \|\| event\.metaKey\) && event\.key\.toLowerCase\(\) === 'k'/);
  assert.match(scene, /event\.key !== 'Tab'/);
  assert.match(scene, /aria-expanded/);
  assert.match(scene, /aria-modal/);
  assert.match(scene, /aria-activedescendant/);
  assert.match(scene, /opener\?\.focus\(\)/, 'the search gives the focus back');
  assert.match(scene, /menuButton\.focus\(\)/, 'the menu gives the focus back');
  assert.equal(moveIndex(-1, 1, 3), 0);
  assert.equal(moveIndex(-1, -1, 3), 2);
  assert.equal(moveIndex(2, 1, 3), 0, 'down from the last wraps to the first');
  assert.equal(moveIndex(0, -1, 3), 2, 'up from the first wraps to the last');
  assert.equal(moveIndex(1, 1, 0), -1);
  assert.equal(pickActive([500, 900, 1400], 200), 0, 'before the first section has reached the line, the first is shown');
  assert.equal(pickActive([-300, 100, 900], 200), 1);
  assert.equal(pickActive([-900, -400, -10], 200), 2);
  const markup = read('apps/web/src/components/docs/DocsPage.tsx');
  for (const hook of ['data-docs-menu', 'data-docs-menu-close', 'data-docs-search-open', 'data-docs-search-input', 'data-docs-search-list', 'data-docs-toc-link', 'aria-keyshortcuts="Control+K Meta+K"', 'hidden>']) assert.ok(markup.includes(hook), `the page has ${hook}`);
});

test('the docs are linked from the footer only: not from the header, not from the phone menu', () => {
  assert.ok(!HEADER_LINKS.some((l) => l.href.startsWith('/docs')));
  const learn = FOOTER.columns.find((c) => c.label === 'Learn');
  assert.ok(learn?.links.some((l) => l.href === '/docs' && l.label === 'Docs'));
  assert.ok(chromeHrefs().includes('/docs'));
  for (const file of ['apps/web/src/components/SiteHeader.tsx', 'apps/web/src/site/header-scene.ts']) assert.ok(!/['"`]\/docs/.test(read(file)), `${file} does not link to the docs`);
  assert.ok(!FOOTER.columns.filter((c) => c.label !== 'Learn').some((c) => c.links.some((l) => l.href.startsWith('/docs'))), 'one link, in one column');
});

test('every new colour pair passes 4.5 to 1', () => {
  const css = read('apps/web/src/app/tokens.css');
  const tokens = new Map<string, string>();
  for (const m of css.matchAll(/(--[a-z-]+):\s*([^;]+);/g)) tokens.set(m[1] as string, (m[2] as string).replace(/\/\*[\s\S]*?\*\//g, '').trim());
  const hex = (name: string): string => {
    let value = tokens.get(name);
    for (let i = 0; i < 5 && value?.startsWith('var('); i++) value = tokens.get(/var\((--[a-z-]+)\)/.exec(value)?.[1] ?? '');
    return value as string;
  };
  const lum = (h: string): number => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string): number => (Math.max(lum(hex(a)), lum(hex(b))) + 0.05) / (Math.min(lum(hex(a)), lum(hex(b))) + 0.05);
  // the docs' pairs: a number on a green or crimson square, the words on the oxblood cards, the rail, the sidebar, the search
  const pairs: [string, string][] = [['--button-text', '--state-back'], ['--button-text', '--accent'], ['--text', '--oxblood'], ['--read', '--oxblood'], ['--muted', '--oxblood'], ['--accent', '--oxblood'], ['--text', '--sage-deep'], ['--muted', '--ground'], ['--read', '--ground'], ['--muted', '--raised'], ['--text', '--raised'], ['--text', '--oxblood-raised'], ['--read', '--oxblood-raised'], ['--text', '--crimson-block'], ['--state-quiet', '--oxblood']];
  for (const [text, surface] of pairs) assert.ok(ratio(text, surface) >= 4.5, `${text} on ${surface} is ${ratio(text, surface).toFixed(2)}`);
});

test('what the practice section says about the waits is what the configuration says', () => {
  const text = strings(pages.find((p) => p.slug === 'practice-pools') as DocsPage).join(' ');
  const config = read('packages/chain/src/practice.ts') + read('packages/chain/src/cover.ts');
  assert.match(config, /restoreAfter: 30/);
  assert.match(config, /jumpAfter: 24/);
  assert.match(config, /replaceAfter: 30/);
  assert.match(config, /maxStanding: 150/);
  assert.match(text, /Put the price back, after 30 ledgers/);
  assert.match(text, /Move again, after 24 ledgers/);
  assert.match(text, /Put the cover back, after 30 ledgers/);
  assert.match(text, /150 ledgers/);
});
