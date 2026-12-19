// The landing's live strip: its words, the pure logic that turns the board's answers into squares and facts (ledger row building from reads, jumps, exits in range,
// failure states), how the page asks (only while on screen and shown, at the board's own interval), its stylesheet (fits from 320, tokens only, only opacity and
// transform move) and the check the live page is held to.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { BoardExit, BoardReport } from '@astro/chain';
import { LIVE, MARGIN, MAX_LOOKS, POLL_MS, WAITING, WINDOW, applyRead, botFact, headline, isGoodRead, ledgerText, ledgersAgo, newestExit, partState, poolFacts, rowOf } from '../../apps/web/src/landing/live.ts';
import { liveProblems } from '../check-site.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../../apps/web/src/app/landing.css');
const feed = read('../../apps/web/src/components/LiveFeed.tsx');
const section = read('../../apps/web/src/components/Live.tsx');
const liveCss = css.slice(css.lastIndexOf('/*', css.indexOf('The live strip: is the system running')));
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '');
function declarationsOf(source: string, selector: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim());
    if (selectors.includes(selector)) out.push((match[2] ?? '').replace(/\/\*[\s\S]*?\*\//g, ''));
  }
  return out;
}

const cond = (id: 'price' | 'cover' | 'debt' | 'diverged', alarm: number, state: 'quiet' | 'on' | 'unknown' | 'na' = 'quiet', tag: 'quiet' | 'ON' | 'does not apply' | 'could not be read' | 'not judged' = 'quiet') => ({ id, alarm, state, tag, text: id });
const report = (ledger: number, over: Partial<BoardReport> = {}): BoardReport & { ledger: number } => ({
  ledger,
  stacks: [
    { id: 'stack1', label: 'Stack 1', conditions: [cond('price', 3), cond('cover', 2), cond('debt', 6), cond('diverged', 5, 'na', 'does not apply')] },
    { id: 'stack2', label: 'Stack 2', conditions: [cond('price', 3), cond('cover', 2)] },
  ],
  bot: { state: 'ok', text: 'Exit bot: it last looked 7 ledgers ago (it records a look about every 5 minutes; more than 120 ledgers would mean it is not running).' },
  problems: [],
  ...over,
});
const exit = (ledger: number, alarm = 3, stack: 'stack1' | 'stack2' = 'stack1', tx: string | null = 'ab'.repeat(32)): BoardExit => ({ stack, wallet: 'G', ledger, alarm, ...(tx !== null ? { tx } : {}), by: 'bot', text: 't' });

test('the words hold no digit and no dash, and the heading has one key word', () => {
  for (const w of [LIVE.label, LIVE.headingParts.text, LIVE.intro, ...Object.values(LIVE.facts), LIVE.waiting, LIVE.noScript, LIVE.neverRead, LIVE.link.text]) {
    assert.ok(!/\d/.test(w), `a digit in: ${w}`);
    assert.ok(!/[\u2013\u2014]/.test(w), `a dash in: ${w}`);
  }
  assert.equal(LIVE.headingParts.before + LIVE.headingParts.mark + LIVE.headingParts.after, LIVE.headingParts.text);
  assert.equal(LIVE.headingParts.mark, 'watching');
  assert.equal(LIVE.link.href, '#live-board');
  assert.match(read('../../apps/web/src/app/BoardPanel.tsx'), /<section id="live-board">/, 'the link lands on the board');
  assert.equal(LIVE.intro.split('. ').length, 1, 'one sentence');
});

test('a good read is a ledger, the stacks and the bot; the route\'s answer when the network did not answer is not one', () => {
  assert.ok(isGoodRead(report(100)));
  assert.ok(!isGoodRead({ stacks: [], bot: { state: 'unknown', text: 'x' }, problems: ['no'] }));
  assert.ok(!isGoodRead({ ...report(100), ledger: undefined }));
  assert.ok(!isGoodRead({ ...report(100), stacks: [] }));
  assert.ok(!isGoodRead({ ...report(100), ledger: 1.5 }));
  assert.ok(!isGoodRead('failed') && !isGoodRead(null) && !isGoodRead(undefined));
});

test('each read that brings a new ledger adds one square, however far it jumped; nothing is added between reads', () => {
  let s = applyRead(WAITING, report(1000));
  assert.deepEqual(s.looks, [1000]);
  s = applyRead(s, report(1005));
  s = applyRead(s, report(1016));
  assert.deepEqual(s.looks, [1000, 1005, 1016], 'a jump of eleven is one square');
  assert.equal(s.status, 'ok');
  // the same ledger again (the board's cache) adds none
  const again = applyRead(s, report(1016));
  assert.deepEqual(again.looks, s.looks);
  // an older copy changes nothing: the row never steps back, and the facts stay the newer read's
  const older = applyRead(s, report(1010));
  assert.deepEqual(older.looks, s.looks);
  assert.equal(older.report?.ledger, 1016);
  // the list is bounded
  let long = WAITING;
  for (let i = 1; i <= MAX_LOOKS + 5; i++) long = applyRead(long, report(1000 + i * 5));
  assert.equal(long.looks.length, MAX_LOOKS);
  assert.equal(long.looks[long.looks.length - 1], 1000 + (MAX_LOOKS + 5) * 5);
});

test('a read that does not come back is said, keeps the last good read with its ledger, and never takes its place', () => {
  let s = applyRead(WAITING, report(2000));
  s = applyRead(s, report(2006));
  const failed = applyRead(applyRead(s, 'failed'), { stacks: [], bot: { state: 'unknown', text: 'x' }, problems: [] });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failures, 2);
  assert.deepEqual(failed.looks, [2000, 2006], 'no square for a read that did not come');
  assert.equal(failed.report?.ledger, 2006);
  const h = headline(failed);
  assert.equal(h.stale, true);
  assert.equal(h.number, '2,006');
  assert.match(h.caption, /did not come back\. Last good read: ledger 2,006\./);
  // it recovers on the next good read
  const back = applyRead(failed, report(2013));
  assert.equal(back.status, 'ok');
  assert.equal(back.failures, 0);
  assert.equal(headline(back).stale, false);
  // never read at all
  const none = applyRead(WAITING, 'failed');
  assert.equal(headline(none).number, undefined);
  assert.equal(headline(none).caption, LIVE.neverRead);
  assert.equal(headline(WAITING).caption, LIVE.waiting);
  assert.equal(headline(none).stale, true);
});

test('the row places each read by its ledger number, drops what is a window and a margin behind, and puts an exit only where its ledger falls', () => {
  assert.equal(rowOf([], undefined), undefined);
  const one = rowOf([5000], undefined);
  assert.deepEqual(one?.squares.map((s) => [s.ledger, s.x, s.jump, s.latest]), [[5000, 1, 0, true]]);
  const row = rowOf([5000, 5005, 5016, 5030], [exit(5010), exit(5004, 2, 'stack2'), exit(4900)]);
  assert.ok(row !== undefined);
  assert.equal(row.to, 5030);
  assert.equal(row.from, 5030 - WINDOW);
  assert.deepEqual(row.squares.map((s) => s.jump), [0, 5, 11, 14], 'the step each read made, as it was');
  assert.deepEqual(row.squares.map((s) => s.latest), [false, false, false, true]);
  for (const s of row.squares) assert.ok(Math.abs(s.x - (s.ledger - row.from) / WINDOW) < 1e-12);
  assert.ok(row.squares.every((s, i, a) => i === 0 || (s.x > (a[i - 1] as { x: number }).x)), 'in order, no two together');
  // the exits that fall in the row; the one from long before is not there
  assert.deepEqual(row.exits.map((e) => e.ledger), [5004, 5010]);
  assert.deepEqual(row.exits.map((e) => e.label), ['exit, alarm 2', 'exit, alarm 3']);
  assert.ok(row.exits.every((e) => e.x >= 0 && e.x <= 1));
  // after a while the oldest reads slide out: kept until the margin, then dropped
  const late = rowOf([1000, 1500, 1560, 1570], [exit(1559), exit(1505), exit(1495)]);
  assert.deepEqual(late?.squares.map((s) => s.ledger), [1500, 1560, 1570].filter((l) => l >= 1570 - WINDOW - MARGIN));
  assert.ok((late?.squares[0]?.x ?? 0) < 0 || late?.squares[0]?.ledger === 1560, 'a square past the edge sits at a negative place, out of view');
  assert.ok(late?.exits.every((e) => e.ledger >= 1570 - WINDOW - MARGIN));
  assert.ok(!late?.exits.some((e) => e.ledger === 1495));
  // an exit after the newest read is not drawn: no ledger is shown that was not read
  assert.deepEqual(rowOf([100, 110], [exit(111)])?.exits, []);
  // an exit with no transaction has no link
  assert.equal(rowOf([100], [exit(100, 3, 'stack1', null)])?.exits[0]?.tx, undefined);
  assert.equal(rowOf([100], [exit(100)])?.exits[0]?.tx, 'ab'.repeat(32));
});

test('the bot fact reads the board\'s own sentence, and that sentence is still the one the board writes', () => {
  assert.deepEqual(botFact(report(1).bot), { state: 'quiet', text: 'Last looked 7 ledgers ago. It is running.' });
  assert.equal(botFact({ state: 'ok', text: 'Exit bot: it last looked 1 ledger ago (x).' }).text, 'Last looked 1 ledger ago. It is running.');
  assert.deepEqual(botFact({ state: 'bad', text: 'Exit bot: it last looked 412 ledgers ago, so it is not running.' }), { state: 'alarm', text: 'It last looked 412 ledgers ago, so it is not running.' });
  assert.equal(botFact({ state: 'unknown', text: 'Exit bot: could not be read, x.' }).state, 'unread');
  // an answer in another form is not guessed at
  assert.equal(botFact({ state: 'ok', text: 'Exit bot: fine.' }).state, 'unread');
  const board = read('../../packages/chain/src/board.ts');
  assert.ok(board.includes('Exit bot: it last looked ${ledgersText(Math.max(0, latest - (ledger as number)))} ago'), 'the board\'s sentence for a bot that is running');
  assert.ok(board.includes('`Exit bot: ${verdict.reason}.`'), 'and for one that is not');
  assert.match(read('../../packages/chain/src/format.ts'), /ledgersText = \(count: number\): string => `\$\{count\} \$\{count === 1 \? 'ledger' : 'ledgers'\}`/);
});

test('the pools: quiet, which alarms are on, which could not be read or are not judged; what does not apply is left out', () => {
  const quiet = poolFacts(report(1).stacks);
  assert.deepEqual(quiet.map((p) => [p.name, p.state, p.text]), [['Stack 1', 'quiet', 'quiet'], ['Stack 2', 'quiet', 'quiet']]);
  const on = poolFacts([{ id: 'stack2', label: 'x', conditions: [cond('price', 3, 'on', 'ON'), cond('cover', 2), cond('debt', 6, 'unknown', 'not judged')] }]);
  assert.deepEqual([on[0]?.state, on[0]?.text], ['alarm', 'alarm 3 is on; alarm 6 not judged']);
  const unread = poolFacts([{ id: 'stack1', label: 'x', conditions: [cond('price', 3, 'unknown', 'could not be read'), cond('cover', 2)] }]);
  assert.deepEqual([unread[0]?.state, unread[0]?.text], ['unread', 'the rest quiet; alarm 3 could not be read']);
  const all = poolFacts([{ id: 'stack1', label: 'x', conditions: [cond('price', 3, 'unknown', 'could not be read')] }]);
  assert.equal(all[0]?.text, 'alarm 3 could not be read');
  const none = poolFacts([{ id: 'stack1', label: 'x', conditions: [cond('diverged', 5, 'na', 'does not apply')] }]);
  assert.deepEqual([none[0]?.state, none[0]?.text], ['unread', 'Could not be read.']);
});

test('the newest exit is the one with the highest ledger, how many ledgers ago, with its transaction; no list is said, not guessed', () => {
  const r = report(9000, { exits: { items: [exit(8000, 3, 'stack2'), exit(8990, 2, 'stack1'), exit(8500)], text: 'Exits in the last 2 days that this node still holds, newest first.' } });
  const n = newestExit(r);
  assert.equal(n.exit?.ledger, 8990);
  assert.equal(n.fact.text, 'Stack 1, under alarm 2, 10 ledgers ago.');
  assert.equal(newestExit({ ...report(9000), exits: { items: [], text: 'No exit in the last day.' } }).fact.text, 'No exit in the last day.');
  assert.equal(newestExit(report(9000)).fact.state, 'unread');
  assert.match(newestExit(report(9000)).fact.text, /Could not be read/);
  assert.equal(ledgersAgo(1), '1 ledger ago');
  assert.equal(ledgersAgo(41022), '41,022 ledgers ago');
  assert.equal(ledgerText(6340031), '6,340,031');
});

test('the reveal of a part is a function of position alone, from nothing to whole', () => {
  assert.equal(partState(0), 0);
  assert.equal(partState(1), 1);
  let last = 0;
  for (let p = 0; p <= 1; p += 0.02) {
    assert.ok(partState(p) >= last - 1e-9);
    last = partState(p);
  }
});

test('the page asks the board only while the strip is on screen and the tab is shown, at the board\'s own interval, and never more than one ask at a time', () => {
  assert.equal(POLL_MS, 20_000);
  const route = read('../../apps/web/src/app/api/board/route.ts');
  assert.match(route, /FRESH_MS = 20_000/, 'asking faster than the board\'s cache would only be shown the same read');
  const code = feed.replace(/\/\/.*$/gm, '');
  assert.match(code, /new IntersectionObserver/);
  assert.match(code, /!document\.hidden/);
  assert.match(code, /visibilitychange/);
  assert.match(code, /if \(asking\) return/);
  assert.ok(!/setInterval/.test(code), 'a timer set again after each answer, so a slow answer never piles up asks');
  assert.deepEqual([...code.matchAll(/fetch\(\s*'([^']+)'/g)].map((m) => m[1]), ['/api/board'], 'the one endpoint, the board\'s own');
  assert.match(code, /cache: 'no-store'/);
  assert.match(code, /AbortController/);
  assert.match(code, /applyRead\(s, body\)/, 'what comes back goes through the one function that is tested');
  assert.ok(!/style=\{\{[^}]*(?!--x)/.test(code.replace(/style=\{at\([^)]*\)\}/g, '')), 'the only style is the place of a square, as a custom property');
  assert.ok(!/localStorage|sessionStorage|navigator\.sendBeacon|XMLHttpRequest/.test(code));
  assert.ok(!/style=/.test(section));
});

test('the stylesheet: one column from 320, three from 48rem; the row clips and nothing else does; only opacity and transform move; no gradient, glow or colour literal', () => {
  const rules = stripComments(liveCss);
  assert.match(declarationsOf(rules, '.live-facts').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(rules, /@media \(min-width: 48rem\)\s*\{\s*\.live-facts\s*\{\s*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  for (const selector of ['.live-facts', '.live-list', '.live-actions']) assert.ok(declarationsOf(rules, selector).some((d) => /max-width:\s*none|margin:/.test(d)), `${selector} is not narrowed by the page's measure`);
  assert.ok(declarationsOf(rules, '.live-facts').some((d) => /max-width:\s*none/.test(d)));
  assert.ok(declarationsOf(rules, '.live-fact').some((d) => /min-width:\s*0/.test(d)));
  assert.ok(declarationsOf(rules, '.live-fact dd').some((d) => /overflow-wrap:\s*anywhere/.test(d)), 'long words break');
  assert.ok(declarationsOf(rules, '.live-panel').some((d) => /min-width:\s*0/.test(d)));
  const clipped = [...rules.matchAll(/([^{}]+)\{([^{}]*overflow:\s*(?:hidden|auto|scroll|clip)[^{}]*)\}/g)].map((m) => (m[1] ?? '').trim());
  assert.deepEqual(clipped, ['.live-row'], 'only the row clips, so a square can slide past its left edge');
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop-filter|blur\(|will-change/.test(rules));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(rules), 'every colour is a token');
  for (const d of declarationsOf(rules, '.live-row')) assert.ok(!/(^|;)\s*width:/.test(d), 'the row is as wide as its panel');
  for (const m of rules.matchAll(/(?<!min-|max-|line-)(width|height):\s*(\d+(?:\.\d+)?)(px|rem)/g)) {
    assert.ok(Number(m[2]) * (m[3] === 'rem' ? 16 : 1) <= 140, `a fixed ${m[1]} of ${m[2]}${m[3]}`);
  }
  const frames = [...rules.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)];
  assert.deepEqual(frames.map((f) => f[1]), ['live-in']);
  for (const prop of new Set([...(frames[0]?.[2] ?? '').matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]))) assert.equal(prop, 'opacity');
  assert.ok(declarationsOf(rules, '.live-read').some((d) => /transform:\s*translateX\(/.test(d)) || declarationsOf(rules, '.live-read, .live-exit').length === 0 || /\.live-exit\s*\{[^}]*transform: translateX\(calc\(var\(--x\)/.test(rules));
  assert.match(rules, /transition:\s*transform 0\.9s/);
  assert.match(rules, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.live-read,\s*\.live-exit\s*\{\s*transition:\s*none;\s*animation:\s*none/);
  // one gap above (the section) and, through the home content, below; no second gap under the last block
  assert.ok(declarationsOf(css, '.live').some((d) => /padding-top:\s*var\(--section-gap\)/.test(d)));
  assert.ok(!declarationsOf(css, '.live').some((d) => /padding-bottom|margin/.test(d)));
  assert.ok(!declarationsOf(css, '.live-actions').some((d) => /margin-bottom|padding-bottom/.test(d)));
  const page = read('../../apps/web/src/app/page.tsx');
  assert.ok(page.indexOf('<How />') < page.indexOf('<Live />') && page.indexOf('<Live />') < page.indexOf('<div className="home-rest">'), 'how it works, then the live strip, then the rest');
});

// ---- the check the live page is held to

const served =
  '<main><section class="live" id="live" aria-labelledby="live-title"><div class="live-inner"><p class="live-label">Live</p><div class="live-head"><h2 id="live-title">Is the bot <span class="mark" data-trust-mark=""><span class="mark-word">watching</span><span class="mark-stop">?</span></span></h2>' +
  `<p class="live-intro">${LIVE.intro}</p></div><div class="live-panel" data-live-part=""><div class="live-top"><p class="live-wait">Not read yet.</p></div><div class="live-row" aria-hidden="true"><i class="live-axis"></i></div>` +
  '<p class="live-key">Each square is a ledger this page read.</p><noscript><p class="live-noscript">This strip is read from the chain by the page&#x27;s script, which is off here. It shows nothing rather than a number that may be old.</p></noscript></div>' +
  '<dl class="live-facts"><div class="live-fact" data-live-part=""><dt>The bot&#x27;s last look</dt><dd><i class="live-state" data-state="unread" aria-hidden="true"></i><span>Not read yet.</span></dd></div>' +
  '<div class="live-fact" data-live-part=""><dt>The pools, now</dt><dd><ul class="live-list"><li><span>Not read yet.</span></li></ul></dd></div>' +
  '<div class="live-fact" data-live-part=""><dt>The newest exit</dt><dd><span>Not read yet.</span></dd></div></dl>' +
  '<p class="live-actions" data-live-part=""><a class="quiet-link" href="#live-board">Read the whole live board</a></p></div></section></main>';

test('the page check accepts the strip as the server sends it and names what is wrong otherwise', () => {
  assert.deepEqual(liveProblems(served), []);
  assert.match(liveProblems('<main></main>').join(), /no live strip/);
  assert.match(liveProblems(served.replace('aria-labelledby="live-title"', '')).join(), /not named by its heading/);
  assert.match(liveProblems(served.replace('>watching<', '>sleeping<')).join(), /live heading is/);
  assert.match(liveProblems(served.replace(' data-trust-mark=""', '')).join(), /exactly one word/);
  assert.match(liveProblems(served.replace(' aria-hidden="true"><i class="live-axis">', '><i class="live-axis">')).join(), /not hidden from a screen reader/);
  assert.match(liveProblems(served.replace('<dt>The pools, now</dt>', '<dt>Pools</dt>')).join(), /fact 2 is not labelled/);
  assert.match(liveProblems(served.replace('<span>Not read yet.</span></dd></div></dl>', '<span>6,340,031</span></dd></div></dl>')).join(), /fact 3 should say "Not read yet\."/);
  assert.match(liveProblems(served.replace(/<noscript>[\s\S]*<\/noscript>/, '')).join(), /without a script/);
  assert.match(liveProblems(served.replace('href="#live-board"', 'href="#x"')).join(), /one link/);
  assert.match(liveProblems(served.replace('</p></div></section>', '</p><a href="/s">x</a></div></section>')).join(), /one link/);
  assert.match(liveProblems(served.replace('<p class="live-wait"', '<p style="x" class="live-wait"')).join(), /style attribute/);
  assert.match(liveProblems(served.replace('</dl>', '</dl><script>1</script>')).join(), /script tag/);
  assert.match(liveProblems(served.replace('<div class="live-fact" data-live-part=""><dt>The newest exit</dt><dd><span>Not read yet.</span></dd></div>', '')).join(), /2 facts, expected 3/);
});
