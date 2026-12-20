import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPublicReplay } from '@astro/chain/replay';
import type { PublicReplay } from '@astro/chain/replay';
import { amountText } from '../../apps/web/src/landing/story.ts';
import { walletName } from '../../apps/web/src/lib/wallet-names.ts';
import { ARMED_LEVEL_NAME, CHECK_HREF, NOTE_PLACE, PARTS, TRUST_WORDS, buildTrust, indexText } from '../../apps/web/src/landing/trust.ts';
import { FOLLOW_MS, FOLLOW_TOUCH_MS, SETTLED_AT, WIDE_QUERY, depsStacked, depsWide, markState, phase, stackedState, wideState, windowProgress } from '../../apps/web/src/landing/trust-math.ts';
import { trustProblems } from '../check-site.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const record: unknown = JSON.parse(read('../../apps/web/src/replay/published.json'));
if (!isPublicReplay(record)) throw new Error('the committed replay record is not a public replay');
const replay: PublicReplay = record;
const trust = buildTrust(replay);
if (trust === undefined) throw new Error('the committed record gives no trust section');
const css = read('../../apps/web/src/app/landing.css');

const allText = (): string =>
  [
    trust.label,
    trust.heading,
    trust.headingParts.text,
    ...Object.values(trust.card).filter((v): v is string => typeof v === 'string'),
    ...trust.notes.flatMap((n) => [n.title, n.text]),
    trust.still.label,
    trust.still.title,
    trust.still.intro,
    ...trust.still.items.flatMap((i) => [i.title, i.text]),
    trust.still.lead,
    trust.still.link.text,
  ].join('\n');

test('the card shows a wallet of the record: its name, its supplied amount and the lent symbol, as the record gives them', () => {
  const w = replay.wallets.find((x) => walletName(x.wallet) === trust.card.wallet);
  assert.ok(w !== undefined && w.role === 'armed', 'the card wallet is an armed wallet of the record');
  assert.equal(trust.card.wallet, 'Armed wallet A', 'the record\'s W is shown by its plain name');
  assert.equal(trust.card.amount, amountText(w.supplied));
  assert.equal(trust.card.unit, 'PUSDC');
  assert.ok(replay.steps.some((s) => s.id === 'arm-w'), 'the record has the step that armed it');
  assert.equal(trust.card.caption, 'Armed wallet A from the recorded rescue, as it stood before the alarm tripped.');
});

test('the bot figure in the third note is the record\'s: the delay of the bot exit of that wallet after the alarm could be read', () => {
  const exit = replay.exits.find((e) => e.by === 'bot' && e.wallet.toLowerCase() === 'w' && e.alarm === 3);
  assert.ok(exit?.deltaFromRead !== undefined);
  const note = trust.notes.find((n) => n.id === 'anyone');
  assert.ok(note?.text.includes(`${exit.deltaFromRead} ledger`) && note.text.includes(`${exit.deltaFromRead * 5} seconds`));
});

test('the words around the figures hold no digit, no dash and no claim of an audit', () => {
  let words = allText();
  for (const figure of [...trust.figures].sort((a, b) => b.length - a.length)) words = words.split(figure).join('#');
  assert.ok(!/\d/.test(words), `a digit that is not a record figure: ${words.match(/.{0,20}\d.{0,20}/)?.[0]}`);
  assert.ok(!/[\u2013\u2014]/.test(allText()), 'a dash');
  assert.ok(!/audit/i.test(allText()), 'the section never says audited');
  // the whole of the words file is free of digits too (the figures are never typed there)
  const source = read('../../apps/web/src/landing/trust.ts');
  const words2 = source.slice(source.indexOf('export const TRUST_WORDS'), source.indexOf('export function buildTrust'));
  assert.ok(!/\d/.test(words2), 'a digit is typed in the words');
});

test('the four notes, the six dependency cards and the headings are the ones the brief names', () => {
  assert.deepEqual(trust.notes.map((n) => n.title), ['Your passkey', 'Your exit rule', 'Anyone can send it', 'What it cannot do']);
  assert.deepEqual(
    trust.still.items.map((i) => i.title),
    ['Cash in the pool', "Blend's contracts", 'The price feeds', 'The code, not yet reviewed', 'The test network', 'Someone sending the exit'],
  );
  for (const item of trust.still.items) {
    const words = item.title.split(' ').length;
    assert.ok(words >= 2 && words <= 5, `"${item.title}" is ${words} words`);
    assert.ok(item.text.split(/(?<=\.)\s/).length <= 3, `"${item.title}" has more than a few sentences`);
  }
  assert.equal(new Set(trust.still.items.map((i) => i.id)).size, 6, 'each card has its own mark');
  assert.equal(trust.label, 'Trust');
  assert.equal(trust.heading, 'What you are trusting.');
  assert.deepEqual([trust.headingParts.before, trust.headingParts.mark, trust.headingParts.after], ['What you are ', 'trusting', '.']);
  assert.equal(trust.headingParts.text, trust.heading);
  assert.equal(trust.still.title, 'What you are still trusting');
  assert.deepEqual([trust.still.headingParts.before, trust.still.headingParts.mark, trust.still.headingParts.after], ['What you are ', 'still', ' trusting']);
  assert.equal(trust.still.headingParts.text, trust.still.title);
  assert.equal(trust.still.label, 'Dependencies');
  assert.deepEqual(trust.still.link, { text: 'Check any wallet', href: '/check' });
  assert.equal(CHECK_HREF, '/check');
  assert.deepEqual(PARTS, ['wallet', 'supplied', 'rule', 'alarm']);
  assert.deepEqual(['01', '02', '03', '04'], [0, 1, 2, 3].map(indexText));
  // two notes on each side, each at its own part
  assert.deepEqual(Object.values(NOTE_PLACE).map((p) => p.side).sort(), ['left', 'left', 'right', 'right']);
  assert.equal(new Set(Object.values(NOTE_PLACE).map((p) => p.part)).size, 4, 'no two notes share a part');
});

test('the review line is the approved one, and what backs the proof clause is in the repo', () => {
  const code = trust.still.items.find((i) => i.id === 'code');
  assert.ok(code !== undefined && code.text.includes('No outside reviewer has gone over the code yet.'));
  assert.ok(code.text.includes('Machine-checked proofs cover the rule'));
  const proofs = read('../../contracts/exit-policy/src/proofs.rs');
  assert.match(proofs, /#\[kani::proof\]\s*#\[kani::unwind\(5\)\]\s*fn only_a_plain_withdrawal_to_the_owner_while_the_alarm_is_on_gets_through/);
  assert.match(read('../prove'), /cargo-kani/);
});

test('the claims stay tied to the code: the level of the recorded wallets, the rule\'s one move, no administrator, no upgrade', () => {
  // the recorded wallets were armed at level 0 by the replay script, which the wallet package names Standard
  const levels = read('../../packages/wallet/src/pool.ts');
  assert.match(levels, new RegExp(`\\{ id: 0, name: '${ARMED_LEVEL_NAME}'`));
  const script = read('../demo-replay.ts');
  assert.match(script, /wallets\[who\]\.supplyAndArm\([^)]*level: 0 \}/);
  // the policy: no administrator, no upgrade; the one move is a withdrawal (request type 1) of the wallet's own supply to the wallet
  const policy = read('../../contracts/exit-policy/src/lib.rs');
  assert.match(policy, /The policy has no administrator and cannot be upgraded/);
  assert.ok(!/update_current_contract_wasm|fn upgrade|fn set_admin/.test(policy));
  const decision = read('../../contracts/exit-policy/src/decision.rs');
  assert.match(decision, /pub const WITHDRAW: u32 = 1;/);
  assert.match(decision, /Party::Other => return Err\(Error::WrongTarget\)/);
  assert.match(decision, /Reason::Quiet => Err\(Error::NoAlarm\)/);
  // the wallet's administration and upgrade are refused under the exit rule, and a stranger never uses rule 0
  const enforce = read('../../contracts/exit-policy/src/test/enforce.rs');
  assert.match(enforce, /fn c9_wallet_administration_is_refused_under_the_exit_rule/);
  assert.match(enforce, /fn c13_the_wallets_execute_and_upgrade_are_refused_under_the_exit_rule/);
  assert.match(read('../../packages/wallet/src/stranger.ts'), /A stranger never uses rule 0/);
  // rule 0 has exactly one signer, the passkey
  assert.match(read('../../packages/wallet/src/rule0.ts'), /Rule 0 does not have exactly one signer/);
});

test('the notes stand where their parts are: the stylesheet puts each at its side and at the row of its part', () => {
  for (const [id, place] of Object.entries(NOTE_PLACE)) {
    const block = new RegExp(`\\.trust-note\\[data-note='${id}'\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    assert.match(block, new RegExp(`grid-column:\\s*${place.side === 'left' ? 1 : 3};`), `${id} is on the ${place.side}`);
    assert.match(block, new RegExp(`grid-row:\\s*${PARTS.indexOf(place.part) + 1} / span 2;`), `${id} is level with its part`);
  }
  // notes on one side never share a row
  for (const side of ['left', 'right'] as const) {
    const rows = Object.values(NOTE_PLACE).filter((p) => p.side === side).map((p) => PARTS.indexOf(p.part));
    assert.ok(Math.abs((rows[0] as number) - (rows[1] as number)) >= 2, `the two notes on the ${side} do not overlap`);
  }
});

test('the stylesheet and the script use the same width for the beside layout', () => {
  assert.equal(WIDE_QUERY, '(min-width: 64rem)');
  assert.ok(css.includes(`@media ${WIDE_QUERY} {\n  .trust-figure`));
});

test('the reveal is a function of position: nothing at the start, everything at the end, parts one after another, then lines, then the notes', () => {
  const rank = [0, 2, 3, 1]; // the notes' order in the markup, and the part each points at, top to bottom
  const keys = ['parts', 'tags', 'lines', 'dots', 'index', 'title', 'body'] as const;
  const flat = (s: ReturnType<typeof wideState>): number[] => keys.flatMap((k) => s[k]);
  assert.ok(flat(wideState(0, rank)).every((v) => v === 0));
  assert.ok(flat(wideState(1, rank)).every((v) => v === 1));
  const ps = Array.from({ length: 2001 }, (_, i) => i / 2000);
  const first = (pick: (s: ReturnType<typeof wideState>) => number, level = 0.001): number => ps.find((p) => pick(wideState(p, rank)) > level) as number;
  const done = (pick: (s: ReturnType<typeof wideState>) => number): number => ps.find((p) => pick(wideState(p, rank)) >= 0.999) as number;
  // the card's parts one after another, top to bottom
  for (let k = 1; k < 4; k++) assert.ok(first((s) => s.parts[k] as number) > first((s) => s.parts[k - 1] as number), `part ${k} starts after part ${k - 1}`);
  for (let i = 0; i < 4; i++) {
    const r = rank[i] as number;
    assert.ok(first((s) => s.tags[i] as number) >= first((s) => s.parts[r] as number) - 0.05, `the tab of note ${i} comes with its part`);
    assert.ok(first((s) => s.lines[i] as number) > first((s) => s.parts[r] as number), `the line of note ${i} starts after its part`);
    assert.ok(first((s) => s.dots[i] as number) >= first((s) => s.lines[i] as number) + 0.1, `the end square of note ${i} lands as its line arrives, not as it starts`);
    assert.ok(done((s) => s.dots[i] as number) >= done((s) => s.lines[i] as number) - 0.02, `the square of note ${i} is the last of the line`);
    const ix = first((s) => s.index[i] as number);
    const ti = first((s) => s.title[i] as number);
    const bo = first((s) => s.body[i] as number);
    assert.ok(first((s) => s.lines[i] as number) < ix && ix < ti && ti < bo, `note ${i}: line, then number, then title, then text`);
  }
  // all four parts are in before any line is done: the card first, then the lines
  assert.ok(done((s) => s.parts[3] as number) < done((s) => s.lines[0] as number) + 0.2);
  // lines draw top to bottom of the card
  const order = [0, 3, 1, 2].map((i) => done((s) => s.lines[i] as number));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'rank order: note 0, then 3, then 1, then 2');
  // monotone, and the same going down as going up
  for (const pick of [(s: ReturnType<typeof wideState>) => s.parts[2] as number, (s: ReturnType<typeof wideState>) => s.lines[2] as number, (s: ReturnType<typeof wideState>) => s.dots[1] as number, (s: ReturnType<typeof wideState>) => s.body[3] as number]) {
    const series = ps.map((p) => pick(wideState(p, rank)));
    for (let i = 1; i < series.length; i++) assert.ok((series[i] as number) >= (series[i - 1] as number) - 1e-12);
    assert.deepEqual(series, [...ps].reverse().map((p) => pick(wideState(p, rank))).reverse());
  }
  // the dependency cards come in one after another
  const cards = (p: number): number[] => depsWide(p, 6);
  for (let i = 1; i < 6; i++) assert.ok(ps.find((p) => (cards(p)[i] as number) > 0.001) as number > (ps.find((p) => (cards(p)[i - 1] as number) > 0.001) as number));
  assert.ok(cards(1).every((v) => v === 1) && cards(0).every((v) => v === 0));
  // the colour block is drawn from nothing to whole as its heading comes in
  assert.equal(markState(0), 0);
  assert.equal(markState(1), 1);
  assert.ok(markState(0.5) > 0 && markState(0.5) < 1);
});

test('stacked, the card by its own position and each note by its own: line, number, title, text', () => {
  const rank = [0, 2, 3, 1];
  const s = stackedState(1, [0, 0.1, 0.6, 1], rank);
  assert.ok(s.parts.every((v) => v === 1) && s.tags.every((v) => v === 1));
  assert.equal(s.lines[0], 0);
  assert.ok((s.lines[1] as number) > 0 && (s.title[1] as number) === 0 && (s.body[1] as number) === 0, 'at 0.1 the line has started and the text has not');
  assert.equal(s.lines[3], 1);
  assert.equal(s.body[3], 1);
  assert.ok(stackedState(0, [0, 0, 0, 0], rank).parts.every((v) => v === 0));
  assert.ok(depsStacked([0, 0.3, 1]).every((v, i) => v === [0, depsStacked([0.3])[0], 1][i]));
  assert.equal(phase(0.5, 0, 0.5), 1);
});

test('windowProgress: 0 while a box is below the window, 1 once its middle has risen to the settled line, and that is before the section\'s own middle reaches the middle of the window', () => {
  const vh = 800;
  assert.equal(windowProgress(vh, vh, 400), 0);
  assert.equal(windowProgress(vh * 0.94, vh, 400), 0);
  // a box whose middle is at the settled line is whole
  assert.equal(windowProgress(vh * SETTLED_AT - 200, vh, 400), 1);
  assert.equal(windowProgress(-500, vh, 400), 1);
  assert.ok(SETTLED_AT > 0.5, 'settled while its middle is still below the middle of the window, so before the section\'s middle (which is lower still) gets there');
  // a box taller than the window allows completes when its top has risen to 6 percent of the window
  assert.equal(windowProgress(vh * 0.06, vh, 2000), 1);
  assert.ok(windowProgress(vh * 0.5, vh, 2000) < 1);
  // a small box still takes a real stretch of scrolling (at least 28 percent of a window)
  assert.ok(windowProgress(vh * 0.8, vh, 20) < 0.7);
  let last = 0;
  for (let top = vh; top > -vh; top -= 10) {
    const p = windowProgress(top, vh, 600);
    assert.ok(p >= last);
    last = p;
  }
  assert.ok(FOLLOW_MS > FOLLOW_TOUCH_MS && FOLLOW_TOUCH_MS > 0);
});

test('the driver writes through the CSSOM only, and does not start with reduced motion', () => {
  const source = read('../../apps/web/src/landing/trust-scene.ts');
  assert.ok(!/setAttribute\(\s*['"]style|cssText|innerHTML|insertAdjacentHTML|createElement|<style/.test(source));
  assert.match(source, /prefers-reduced-motion: reduce/);
  assert.match(source, /reduce\.matches\) return/);
  assert.match(source, /setProperty\('--mark-p'|setProperty\(name, value\)/);
  assert.ok(!/import\s.*from\s+['"][^.]/.test(source.replace(/^\/\/.*$/gm, '')), 'no outside imports');
});

/** The served markup of the section, as Trust.tsx writes it, for the record's trust data. */
function served(t: NonNullable<typeof trust>): string {
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/'/g, '&#x27;');
  const marked = (h: typeof t.headingParts): string => {
    const end = /^[.,;:!?]+/.exec(h.after)?.[0] ?? '';
    return `${esc(h.before)}<span class="mark" data-trust-mark=""><span class="mark-word">${esc(h.mark)}</span>${end === '' ? '' : `<span class="mark-stop">${end}</span>`}</span>${esc(h.after.slice(end.length))}`;
  };
  const part = (id: string, label: string, value: string, tag: number): string => `<div class="trust-part" data-part="${id}" data-trust-part=""><dt>${label}</dt><dd>${value}</dd><b class="trust-tag" data-trust-tag="${tag}" data-side="left" aria-hidden="true">${indexText(tag)}</b></div>`;
  const notes = t.notes
    .map((n, i) => `<div class="trust-note" data-trust-note="" data-note="${n.id}" data-side="${NOTE_PLACE[n.id].side}" data-rank="${i}"><div class="trust-text"><div class="trust-head"><span class="trust-index" data-trust-index="" aria-hidden="true">${indexText(i)}</span><span class="trust-line" aria-hidden="true"><i class="trust-rule" data-trust-rule=""></i><b class="trust-dot" data-trust-dot=""></b></span><h3 data-trust-title="">${esc(n.title)}</h3></div><p data-trust-body="">${esc(n.text)}</p></div></div>`)
    .join('');
  const c = t.card;
  const cards = t.still.items.map((item, i) => `<li class="trust-dep" data-trust-dep=""><span class="trust-dep-index">${indexText(i)}</span><svg class="trust-glyph" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><rect class="on" x="4" y="4" width="10" height="10"></rect></svg><h3>${esc(item.title)}</h3><p>${esc(item.text)}</p></li>`).join('');
  return `<main><section class="trust" id="trust" aria-labelledby="trust-title"><div class="trust-inner"><p class="trust-label">${t.label}</p><h2 id="trust-title">${marked(t.headingParts)}</h2><div class="trust-figure" data-trust-figure=""><div class="trust-cardwrap"><dl class="trust-card" data-trust-card="">${part('wallet', c.walletLabel, c.wallet, 0)}${part('supplied', c.suppliedLabel, `${c.amount}<span> ${c.unit}</span>`, 3)}${part('rule', c.ruleLabel, `${c.rule}<span> &#x27;&middot; ${c.level}</span>`, 1)}${part('alarm', c.alarmLabel, `<i></i>${c.alarm}`, 2)}</dl><p class="trust-caption">${esc(c.caption)}</p></div>${notes}</div><div class="trust-still" data-trust-still="" role="group" aria-labelledby="still-title"><div class="trust-still-head"><div><p class="trust-label">${t.still.label}</p><h2 id="still-title">${marked(t.still.headingParts)}</h2></div><p class="trust-intro">${esc(t.still.intro)}</p></div><ul class="trust-deps" data-trust-deps="">${cards}</ul><div class="trust-check" data-trust-check=""><p>${esc(t.still.lead)}</p><a class="button primary" href="${t.still.link.href}">${t.still.link.text}</a></div></div></div></section></main>`;
}

test('the section as served is checked against the record: a good page passes and each kind of damage is named', () => {
  const good = served(trust);
  assert.deepEqual(trustProblems(good, trust), []);
  assert.match(trustProblems('<main></main>', trust).join(), /no trust section/);
  assert.match(trustProblems(good.replace('<span class="mark-word">trusting</span>', '<span class="mark-word">Trust us</span>'), trust).join(), /trust heading/);
  assert.match(trustProblems(good.replace('aria-labelledby="trust-title"', ''), trust).join(), /not named by its heading/);
  assert.match(trustProblems(good.replace(trust.card.caption, 'A wallet.'), trust).join(), /no caption/);
  assert.match(trustProblems(good.replace('Your passkey', 'Your key'), trust).join(), /note 1 is titled/);
  assert.match(trustProblems(good.replace(trust.notes[3]?.text ?? '', 'Nothing.'), trust).join(), /note 4 does not hold/);
  assert.match(trustProblems(good.replace('<li class="trust-dep" data-trust-dep="">', '<li class="trust-dep" data-trust-dep=""></li><li class="trust-dep" data-trust-dep="">'), trust).join(), /cards, expected 6/);
  assert.match(trustProblems(good.replace('Cash in the pool', 'Money'), trust).join(), /card 1 is titled/);
  assert.match(trustProblems(good.replace('No outside reviewer has gone over the code yet.', ''), trust).join(), /card 4 does not hold/);
  assert.match(trustProblems(good.replace('<span class="mark" data-trust-mark="">', '<span class="mark">'), trust).join(), /exactly one word on the colour block/);
  assert.match(trustProblems(good.replace('<p class="trust-label">Dependencies</p>', '<p class="trust-label">Other</p>'), trust).join(), /no "Dependencies" label/);
  assert.match(trustProblems(good.replace(trust.still.intro, 'Hello.'), trust).join(), /introductory sentence/);
  assert.match(trustProblems(good.replace('href="/check"', 'href="/wallet"'), trust).join(), /one link/);
  assert.match(trustProblems(good.replace('<p class="trust-caption">', '<p class="trust-caption" style="x">'), trust).join(), /style attribute/);
  assert.match(trustProblems(good.replace('<li class="trust-dep" data-trust-dep="">', '<li class="trust-dep" data-trust-dep="" style="x">'), trust).join(), /style attribute/);
  assert.match(trustProblems(good.replace('<h3 data-trust-title="">Your exit rule</h3>', '<h3 data-trust-title="">Your exit rule</h3><script>1</script>'), trust).join(), /script tag/);
  assert.match(trustProblems(good.replace(`>${trust.card.wallet}<`, '><'), trust).join(), /lacks "Armed wallet A"/);
});

test('the section is not made up: without an armed wallet and a bot exit in the record there is none', () => {
  assert.equal(buildTrust({ ...replay, exits: [] }), undefined);
  assert.equal(buildTrust({ ...replay, wallets: replay.wallets.filter((w) => w.role !== 'armed') }), undefined);
  assert.equal(buildTrust({ ...replay, steps: replay.steps.filter((s) => s.id !== 'arm-w' && s.id !== 'arm-w2') }), undefined);
  assert.equal(TRUST_WORDS.checkLink, trust.still.link.text);
});

test('the colour band of a heading is drawn from nothing to whole, fast at first and slowly at the end, and is whole at 60 percent of the heading\'s progress', () => {
  assert.equal(markState(0), 0);
  assert.equal(markState(0.6), 1);
  assert.equal(markState(1), 1);
  let last = 0;
  for (let p = 0; p <= 0.6; p += 0.01) {
    assert.ok(markState(p) >= last, 'never goes back as the heading comes in');
    last = markState(p);
  }
  // a stroke: a third of the way in, well over a third is drawn; the last tenth of the stroke draws very little
  assert.ok(markState(0.2) > 0.6);
  assert.ok(markState(0.6) - markState(0.54) < 0.01);
});

test('a heading\'s full stop is inside its colour band, not left outside it', () => {
  // the component is a .tsx file, which this runner does not load: its source is read for the one rule that matters
  const source = read('../../apps/web/src/components/Trust.tsx');
  assert.match(source, /const end = \/\^\[\.,;:!\?\]\+\/\.exec\(parts\.after\)/);
  assert.match(source, /<span className="mark-word">\{parts\.mark\}<\/span>\s*\{end !== '' && <span className="mark-stop">\{end\}<\/span>\}\s*<\/span>/);
  assert.match(source, /\{parts\.after\.slice\(end\.length\)\}/);
  assert.equal(trust.headingParts.after, '.', 'the first heading ends in a full stop, which is the one that goes inside');
  assert.equal(trust.still.headingParts.after, ' trusting');
});
