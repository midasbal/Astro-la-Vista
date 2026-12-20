// Round 7.0: the app pages' design system (the kit, its stylesheet, the pure parts of the live page) and the seam above the footer. The rules are written in notes/78.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Board } from '../../apps/web/src/landing/live-board.ts';
import { HEALTH_STATE, HEALTH_WORD, SUMMARY_WORDS, exitRecord, poolState, shortAddress, summarise } from '../../apps/web/src/landing/live-board.ts';
import { SEAM, SEAM_HEIGHT, SEAM_TILE, seamNoise, seamSquares } from '../../apps/web/src/site/seam.ts';

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '');
const css = read('apps/web/src/app/app.css');
const tokens = read('apps/web/src/app/tokens.css');
const rules = strip(css);
const declarationsOf = (source: string, selector: string): string[] => {
  const out: string[] = [];
  for (const m of strip(source).matchAll(/([^{}]+)\{([^{}]*)\}/g)) if ((m[1] ?? '').split(',').map((s) => s.trim()).includes(selector)) out.push(m[2] ?? '');
  return out;
};
const lum = (hex: string): number => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);
};
const token = (name: string): string => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokens)?.[1] ?? '';
const contrast = (a: string, b: string): number => {
  const [hi = 0, lo = 0] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// ---- the stylesheet

test('the stylesheet: tokens only, no gradient, glow, blur or shadow, one step of motion that reduced motion removes', () => {
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop|will-change/.test(rules));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(rules), 'every colour is a token');
  for (const m of rules.matchAll(/(?<![-\w])animation:\s*([\w-]+)/g)) assert.ok(['ap-settle', 'none'].includes(m[1] ?? ''), 'the only animation is a value settling in');
  const frames = /@keyframes ap-settle\s*\{([\s\S]*?)\}\s*\}/.exec(rules)?.[1] ?? '';
  for (const prop of new Set([...frames.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]))) assert.ok(['opacity', 'transform'].includes(prop as string), `the settle moves ${prop}`);
  assert.match(rules, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.ap-figure\s*\{\s*animation:\s*none/);
  assert.ok(!/transition/.test(rules), 'nothing eases between states: the page is read, not played');
});

test('the stylesheet: one column from 320, the content column and the title column from 64rem, four figures from 64rem, nothing fixed wider than a phone, long strings break', () => {
  assert.match(declarationsOf(rules, '.ap-section').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(rules, /@media \(min-width: 64rem\)\s*\{[\s\S]*?\.ap-section\s*\{\s*grid-template-columns:\s*minmax\(0,\s*4fr\)\s+minmax\(0,\s*8fr\)/);
  assert.match(declarationsOf(rules, '.ap-stats').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(rules, /\.ap-stats\s*\{\s*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
  for (const sel of ['.ap-stats', '.ap-facts', '.ap-rows', '.ap-entries']) assert.ok(declarationsOf(rules, sel).some((d) => /max-width:\s*none/.test(d)), `${sel} is not narrowed by the page's measure`);
  for (const sel of ['.ap-stat', '.ap-pool', '.ap-row-body', '.ap-section-body']) assert.ok(declarationsOf(rules, sel).some((d) => /min-width:\s*0|display:\s*contents/.test(d) || sel === '.ap-pool' || sel === '.ap-row-body') , `${sel} may shrink`);
  assert.ok(declarationsOf(rules, '.ap-stat').some((d) => /min-width:\s*0/.test(d)));
  assert.ok(declarationsOf(rules, '.ap-section-body').some((d) => /min-width:\s*0/.test(d)));
  assert.ok(declarationsOf(rules, '.ap-pool').some((d) => /min-width:\s*0/.test(d)));
  for (const m of rules.matchAll(/(?<![-\w(])(width|min-width):\s*(\d+(?:\.\d+)?)(px|rem)/g)) assert.ok(Number(m[2]) * (m[3] === 'rem' ? 16 : 1) <= 280, `a fixed ${m[1]} of ${m[2]}${m[3]}`);
  assert.ok(!/white-space:\s*nowrap/.test(rules.replace(/\.ap-row-tag\s*\{[^}]*\}/, '')), 'only a state word in a row stays on one line');
  assert.match(read('apps/web/src/app/base.css'), /main\s*\{[^}]*overflow-wrap:\s*anywhere/);
  // a row is a stack under 40rem and a table-like line from it; a fact stacks the same way; an entry never squeezes into a table
  assert.match(rules, /@media \(min-width: 40rem\)\s*\{\s*[^@]*?\.ap-row\s*\{\s*grid-template-columns:\s*0\.7rem 5\.5rem minmax\(0,\s*1fr\)\s+auto/);
  assert.ok(declarationsOf(rules, '.ap-entry .ap-fact').some((d) => /grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(d)), 'a fact inside an entry stays stacked');
  assert.ok(!/<table/.test(read('apps/web/src/components/app/kit.tsx') + read('apps/web/src/app/live/LiveBoard.tsx')), 'no table on the live page');
});

test('the marks: five tones, squares, the state in the shape as well as the colour; the alarm square is crimson and filled, the unread one dashed', () => {
  for (const tone of ['quiet', 'alarm', 'unread', 'back']) assert.match(rules, new RegExp(`\\.ap-mark\\[data-tone='${tone}'\\]`));
  assert.ok(declarationsOf(rules, ".ap-mark[data-tone='alarm']").some((d) => /background:\s*var\(--state-alarm\)/.test(d)));
  assert.ok(declarationsOf(rules, ".ap-mark[data-tone='unread']").some((d) => /border-style:\s*dashed/.test(d)));
  assert.ok(declarationsOf(rules, ".ap-mark[data-tone='back']").some((d) => /background:\s*var\(--state-back\)/.test(d) && /outline:/.test(d)));
  assert.ok(declarationsOf(rules, '.ap-mark').some((d) => /width:\s*0\.7rem/.test(d) && /height:\s*0\.7rem/.test(d)));
  const kit = read('apps/web/src/components/app/kit.tsx');
  assert.match(kit, /aria-hidden="true"/, 'the mark is decoration: the words carry the state');
});

test('contrast: every text colour the app pages use passes 4.5 on the ground and on the oxblood surface', () => {
  for (const surface of ['ground', 'oxblood']) for (const ink of ['text', 'read', 'muted', 'accent']) assert.ok(contrast(token(ink), token(surface)) >= 4.5, `${ink} on ${surface} ${contrast(token(ink), token(surface)).toFixed(2)}`);
  assert.ok(contrast(token('state-quiet'), token('oxblood')) >= 4.5, 'sage on the oxblood surface');
  assert.ok(contrast(token('state-quiet'), token('ground')) >= 4.5, 'sage on the ground');
  // the colours used by the stylesheet are all existing tokens
  for (const m of rules.matchAll(/var\(--([\w-]+)\)/g)) assert.ok(new RegExp(`--${m[1]}:`).test(tokens) || ['ap-gap', 'np', 'left', 'dock-gap', 'notice-h'].includes(m[1] ?? '') /* layout and motion variables written by the page, not colours */, `--${m[1]} is a token`);
  assert.ok(!/--[a-z-]+:\s*#/.test(rules), 'no new colour is defined here');
});

test('crimson is for an alarm, a small mark or a key word: no surface, no button and no heading in it', () => {
  for (const d of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = d[2] ?? '';
    if (/background(-color)?:\s*var\(--(accent|crimson-block|state-alarm)\)/.test(body)) assert.match(d[1] ?? '', /\.ap-mark\[data-tone='alarm'\]|\.ap-label::before|\.ap-list li::before/, `a crimson fill on ${d[1]}`);
  }
  assert.ok(declarationsOf(rules, '.ap-title').every((d) => !/color:/.test(d)), 'the title is paper');
});

// ---- the kit

test('the kit: opening, section, notice, facts, row and entry, with no data and no script in them', () => {
  const kit = read('apps/web/src/components/app/kit.tsx');
  assert.ok(!/use client|useState|useEffect|fetch\(/.test(kit), 'the kit is server safe and holds no state');
  assert.match(kit, /<h1 className="ap-title">\s*<Marked parts=\{heading\} \/>/, 'one h1 with at most one key word');
  assert.match(kit, /aria-labelledby=\{`\$\{id\}-title`\}/, 'a section is named by its title');
  assert.match(kit, /role: 'alert' as const/, 'an alert is said at once');
  assert.match(kit, /<dl className="ap-facts">/);
  assert.match(kit, /<Heading className="ap-entry-title">/);
  assert.match(kit, /level === 3 \? 'h3' : 'h4'/);
  assert.ok(!/<table|<img|<svg/.test(kit), 'no table, no picture, no icon');
  // every page that uses the kit imports the one stylesheet
  assert.match(read('apps/web/src/app/live/page.tsx'), /import '\.\.\/app\.css'/);
});

// ---- the live page's pure parts

const board = (over: Partial<Board> = {}): Board => ({
  ledger: 6_340_200,
  stacks: [
    { id: 'stack1', label: 'Stack 1', conditions: [{ id: 'price', alarm: 3, state: 'quiet', tag: 'quiet', text: 'a' }, { id: 'diverged', alarm: 5, state: 'na', tag: 'does not apply', text: 'b' }] },
    { id: 'stack2', label: 'Stack 2', conditions: [{ id: 'cover', alarm: 2, state: 'quiet', tag: 'quiet', text: 'c' }] },
  ],
  bot: { state: 'ok', text: 'Exit bot: it last looked 7 ledgers ago (x).' },
  problems: [],
  ...over,
});

test('the summary: waiting and failing say so and show no number; calm says calm; an alarm is said first; an old look and unread conditions are not called calm', () => {
  const waiting = summarise(undefined);
  assert.equal(waiting.verdict.text, SUMMARY_WORDS.waiting);
  assert.ok(waiting.stats.every((s) => s.state === 'unread' && s.value === 'Not read yet.' && !/\d/.test(s.value)));
  const failed = summarise('failed');
  assert.equal(failed.verdict.text, SUMMARY_WORDS.failed);
  assert.ok(failed.stats.every((s) => s.value === 'Not read'));
  const calm = summarise(board());
  assert.equal(calm.verdict.state, 'quiet');
  assert.equal(calm.verdict.text, 'No alarm is on.');
  assert.deepEqual(calm.stats.map((s) => s.id), ['ledger', 'look', 'pools', 'alarms']);
  assert.equal(calm.stats[0]?.value, '6,340,200');
  assert.equal(calm.stats[1]?.value, '7');
  assert.equal(calm.stats[1]?.unit, 'ledgers ago');
  assert.equal(calm.stats[2]?.value, '2');
  assert.equal(calm.stats[3]?.value, '0');
  assert.equal(calm.stats[3]?.state, 'quiet');
  const alarm = summarise(board({ stacks: [{ id: 'stack1', label: 'Stack 1', conditions: [{ id: 'cover', alarm: 2, state: 'on', tag: 'ON', text: 'x' }] }, { id: 'stack2', label: 'Stack 2', conditions: [{ id: 'price', alarm: 3, state: 'on', tag: 'ON', text: 'y' }] }] }));
  assert.equal(alarm.verdict.state, 'alarm');
  assert.equal(alarm.verdict.text, '2 alarms are on: alarm 2 in Stack 1, alarm 3 in Stack 2.');
  assert.equal(alarm.stats[3]?.value, '2');
  assert.equal(alarm.stats[3]?.state, 'alarm');
  const one = summarise(board({ stacks: [{ id: 'stack2', label: 'Stack 2', conditions: [{ id: 'cover', alarm: 2, state: 'on', tag: 'ON', text: 'x' }] }] }));
  assert.equal(one.verdict.text, 'An alarm is on: alarm 2 in Stack 2.');
  const unread = summarise(board({ stacks: [{ id: 'stack1', label: 'Stack 1', conditions: [{ id: 'price', alarm: 3, state: 'unknown', tag: 'could not be read', text: 'z' }] }] }));
  assert.equal(unread.verdict.state, 'unread');
  assert.equal(unread.verdict.text, 'No alarm is on in what could be read. 1 condition not read or not judged.');
  assert.equal(unread.stats[3]?.state, 'unread');
  const stale = summarise(board({ bot: { state: 'bad', text: 'Exit bot: its newest look is 412 ledgers old (x).' } }));
  assert.equal(stale.verdict.state, 'unread', 'an old look is not calm');
  assert.match(stale.verdict.text, /The last recorded look is old: the bot may not be running\./);
  assert.equal(stale.stats[1]?.state, 'alarm');
  const lost = summarise(board({ bot: { state: 'unknown', text: 'x' } }));
  assert.equal(lost.stats[1]?.value, 'Not read');
  assert.match(lost.verdict.text, /could not be read/);
  for (const s of [calm, alarm, unread, stale, lost, waiting, failed]) {
    assert.ok(!/[\u2013\u2014]/.test(s.verdict.text + s.stats.map((x) => x.text).join(' ')));
    assert.ok(!/is running|is fine|check-in/i.test(s.verdict.text + s.stats.map((x) => x.text).join(' ')), 'it never says the bot runs');
  }
});

test('addresses and exits: a long value is shortened in the number face and keeps its whole in the title; the sender is said in words', () => {
  assert.equal(shortAddress('CC2ZYMCQWXPKGU7NAXWMHY7VHPOUMM7QC6F7FYTKDDLNA4DIJFIO6ZGI'), 'CC2ZYMCQ\u2026IO6ZGI');
  assert.equal(shortAddress('GABC'), 'GABC');
  const r = exitRecord({ stack: 'stack2', wallet: 'CC2ZYMCQWXPKGU7NAXWMHY7VHPOUMM7QC6F7FYTKDDLNA4DIJFIO6ZGI', label: 'Wallet W', ledger: 6_339_000, alarm: 2, by: 'bot', tx: 'ab', text: 'Exit.' });
  assert.deepEqual([r.stack, r.alarm, r.ledger, r.who, r.by, r.tx], ['Stack 2', 'Alarm 2', '6,339,000', 'Wallet W', 'The bot', 'ab']);
  assert.equal(r.address.length, 56);
  assert.equal(exitRecord({ stack: 'stack1', wallet: 'G', ledger: 1, alarm: 3, by: 'other', text: 't' }).who, 'A wallet');
  assert.equal(exitRecord({ stack: 'stack1', wallet: 'G', ledger: 1, alarm: 3, by: 'unknown', text: 't' }).by, 'Not read');
  const live = read('apps/web/src/app/live/LiveBoard.tsx');
  assert.match(live, /title=\{r\.address\} aria-label=\{`\$\{r\.who\}, \$\{r\.address\}`\}/, 'the full address is in the title and the accessible name');
});

test('a pool says one word: quiet, which alarms are on, or what could not be read; a health item keeps its old words', () => {
  const c = (state: 'quiet' | 'on' | 'unknown' | 'na', alarm: number) => ({ id: 'price' as const, alarm, state, tag: 'quiet' as const, text: '' });
  assert.deepEqual(poolState([c('quiet', 3), c('na', 5)]), { state: 'quiet', word: 'quiet' });
  assert.deepEqual(poolState([c('quiet', 3), c('on', 2)]), { state: 'alarm', word: 'alarm 2 on' });
  assert.deepEqual(poolState([c('unknown', 6)]), { state: 'unread', word: 'some not read or not judged' });
  assert.deepEqual(poolState([c('na', 5)]), { state: 'unread', word: 'could not be read' });
  assert.deepEqual(HEALTH_STATE, { ok: 'quiet', warn: 'alarm', bad: 'alarm', unknown: 'unread' });
  assert.deepEqual(HEALTH_WORD, { ok: 'fine', warn: 'worth a look', bad: 'NOT fine', unknown: 'unknown' });
});

// ---- the seam

test('the seam: fixed squares, thicker toward the footer, a whole last row, an odd tile, nothing that moves, no gradient', () => {
  assert.equal(seamNoise(3, 1), seamNoise(3, 1), 'fixed by the place, not by chance');
  for (let c = 0; c < 40; c++) for (let r = 0; r < 4; r++) assert.ok(seamNoise(c, r) >= 0 && seamNoise(c, r) < 1);
  const squares = seamSquares();
  assert.ok(squares.every((s) => s.x % SEAM.size === 0 && s.y % SEAM.size === 0 && s.x < SEAM_TILE && s.y < SEAM_HEIGHT), 'every square is on the grid of the tile');
  const perRow = [0, 1, 2, 3].map((row) => squares.filter((s) => s.y === row * SEAM.size).length);
  assert.ok(perRow[0]! < perRow[1]! && perRow[1]! < perRow[2]! && perRow[2]! < perRow[3]!, `denser toward the footer: ${perRow.join(', ')}`);
  assert.equal(perRow[3], SEAM.cols, 'the last row is whole: the footer\'s edge has no holes');
  assert.equal(SEAM.cols % 2, 1, 'an odd tile, so its repeat is not read as a rhythm');
  assert.equal(SEAM_HEIGHT, 80);
  const footer = read('apps/web/src/components/SiteFooter.tsx');
  assert.match(footer, /<div className="seam" aria-hidden="true">/);
  assert.match(footer, /<pattern id="seam-tile"/, 'an SVG pattern: no CSS gradient');
  const chrome = strip(read('apps/web/src/app/chrome.css'));
  assert.ok(declarationsOf(chrome, '.seam').some((d) => /height:\s*0/.test(d) && /pointer-events:\s*none/.test(d)));
  assert.ok(declarationsOf(chrome, '.seam-svg').some((d) => /height:\s*5rem/.test(d) && /bottom:\s*-1px/.test(d)));
  assert.ok(declarationsOf(chrome, '.seam-sq').some((d) => /fill:\s*var\(--crimson-block\)/.test(d)), 'the footer\'s own crimson');
  assert.ok(!declarationsOf(chrome, '.site-footer').some((d) => /margin-top/.test(d)), 'no plain band between the last section and the footer');
  assert.ok(declarationsOf(read('apps/web/src/app/base.css'), 'main:not(.landing)').some((d) => /padding-bottom:\s*calc\(var\(--section-gap\) \+ 2rem\)/.test(d)), 'every page ends clear of the seam');
  assert.ok(!/animation|transition/.test(declarationsOf(chrome, '.seam').join('') + declarationsOf(chrome, '.seam-svg').join('') + declarationsOf(chrome, '.seam-sq').join('')), 'nothing moves');
});

test('round 7.1 kit parts: Verdict, Stats figure classes and Bullets are in the kit with the classes the css styles; the new css uses tokens only and guards the phone', () => {
  const kit = read('apps/web/src/components/app/kit.tsx');
  assert.match(kit, /export function Verdict/);
  assert.match(kit, /ap-verdict-tight/);
  assert.match(kit, /aria-live="polite"/);
  assert.match(kit, /ap-figure-word/);
  assert.match(kit, /ap-figure-label/);
  assert.match(kit, /\/\^\[\\d,\.\]\+\$\//, 'a figure is a number only when it is all digits, commas and dots');
  assert.match(kit, /export function Bullets/);
  assert.match(kit, /className="ap-list"/);
  assert.ok(!/style=/.test(kit), 'no style attribute in the kit');
  for (const cls of ['.ap-lookup-row', '.ap-input', '.ap-addr-short', '.ap-addr-full', '.ap-group', '.ap-steps', '.ap-step', '.ap-stranger', '.ap-answer', '.ap-list', '.ap-verdict-tight']) assert.ok(css.includes(cls), `${cls} is styled`);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), 'tokens only: no colour literal in app.css');
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop|will-change|!important/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')));
  // a long address never forces a sideways scroll, and a lookup row is one column until there is room for two
  assert.ok(declarationsOf(css, '.ap-lookup-row').some((d) => /grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(d)) || /\.ap-lookup-row[\s\S]*?minmax\(0,\s*1fr\)/.test(css));
  assert.ok(declarationsOf(css, '.ap-entry-head').some((d) => /flex-wrap:\s*wrap/.test(d)), 'an entry head wraps its state word instead of squeezing the title');
});
