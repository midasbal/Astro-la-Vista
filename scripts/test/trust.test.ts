import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPublicReplay } from '@astro/chain/replay';
import type { PublicReplay } from '@astro/chain/replay';
import { amountText } from '../../apps/web/src/landing/story.ts';
import { ARMED_LEVEL_NAME, CHECK_HREF, NOTE_PLACE, PARTS, TRUST_WORDS, buildTrust } from '../../apps/web/src/landing/trust.ts';
import { FOLLOW_MS, FOLLOW_TOUCH_MS, WIDE_QUERY, phase, stackedState, wideState, windowProgress } from '../../apps/web/src/landing/trust-math.ts';
import { trustProblems } from '../check-site.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const record: unknown = JSON.parse(read('../../apps/web/src/replay/published.json'));
if (!isPublicReplay(record)) throw new Error('the committed replay record is not a public replay');
const replay: PublicReplay = record;
const trust = buildTrust(replay);
if (trust === undefined) throw new Error('the committed record gives no trust section');
const css = read('../../apps/web/src/app/landing.css');

const allText = (): string => [trust.label, trust.heading, ...Object.values(trust.card).filter((v): v is string => typeof v === 'string'), ...trust.notes.flatMap((n) => [n.title, n.text]), trust.still.title, ...trust.still.items, trust.still.link.text].join('\n');

test('the card shows a wallet of the record: its name, its supplied amount and the lent symbol, as the record gives them', () => {
  const w = replay.wallets.find((x) => x.wallet === trust.card.wallet);
  assert.ok(w !== undefined && w.role === 'armed', 'the card wallet is an armed wallet of the record');
  assert.equal(trust.card.wallet, 'W');
  assert.equal(trust.card.amount, amountText(w.supplied));
  assert.equal(trust.card.unit, 'PUSDC');
  assert.ok(replay.steps.some((s) => s.id === 'arm-w'), 'the record has the step that armed it');
  assert.equal(trust.card.caption, 'Wallet W from the recorded rescue, as it stood before the alarm tripped.');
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

test('the four notes and the four parts are the ones the brief names, in the order of the story', () => {
  assert.deepEqual(trust.notes.map((n) => n.title), ['Your passkey', 'Your exit rule', 'Anyone can send it', 'What it cannot do']);
  assert.deepEqual(trust.still.items.length, 6);
  assert.equal(trust.label, 'Trust');
  assert.equal(trust.heading, 'What you are trusting.');
  assert.equal(trust.still.title, 'What you are still trusting');
  assert.deepEqual(trust.still.link, { text: 'Check any wallet', href: '/s' });
  assert.equal(CHECK_HREF, '/s');
  assert.deepEqual(PARTS, ['wallet', 'supplied', 'rule', 'alarm']);
  // two notes on each side, each at its own part
  assert.deepEqual(Object.values(NOTE_PLACE).map((p) => p.side).sort(), ['left', 'left', 'right', 'right']);
  assert.equal(new Set(Object.values(NOTE_PLACE).map((p) => p.part)).size, 4, 'no two notes share a part');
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

test('the reveal is a function of position: nothing at the start, everything at the end, the card first, each line before its label, the lines top to bottom', () => {
  const rank = [0, 2, 3, 1]; // the notes' order in the markup, and where each stands from the top
  const start = wideState(0, rank);
  assert.deepEqual([start.card, start.still, ...start.lines, ...start.labels], Array(10).fill(0));
  const end = wideState(1, rank);
  assert.deepEqual([end.card, end.still, ...end.lines, ...end.labels], Array(10).fill(1));
  const firstAbove = (series: number[], level: number): number => series.findIndex((v) => v > level);
  const ps = Array.from({ length: 1001 }, (_, i) => i / 1000);
  const at = (pick: (s: ReturnType<typeof wideState>) => number): number[] => ps.map((p) => pick(wideState(p, rank)));
  const cardDone = ps.find((p) => wideState(p, rank).card >= 0.999) as number;
  for (let i = 0; i < 4; i++) {
    assert.ok(firstAbove(at((s) => s.lines[i] as number), 0.001) / 1000 >= 0.2, 'no line starts before the card has mostly settled');
    assert.ok(firstAbove(at((s) => s.labels[i] as number), 0.001) > firstAbove(at((s) => s.lines[i] as number), 0.001), `the label of note ${i} starts after its line`);
    // by the time the label is half in, its line is complete
    const half = ps.find((p) => wideState(p, rank).labels[i] as number >= 0.5) as number;
    assert.ok((wideState(half, rank).lines[i] as number) > 0.9, `line ${i} is drawn when its label is half in`);
  }
  assert.ok(cardDone < (ps.find((p) => (wideState(p, rank).lines[0] as number) >= 0.999) as number));
  // lines draw from the top of the card down
  const done = (i: number): number => ps.find((p) => (wideState(p, rank).lines[i] as number) >= 0.999) as number;
  assert.ok(done(0) < done(3) && done(3) < done(1) && done(1) < done(2), 'rank order: note 0, then 3, then 1, then 2');
  // monotone: scrolling down only ever adds, and every value is reached from the same position the same way (up equals down)
  for (const pick of [(s: ReturnType<typeof wideState>) => s.card, (s: ReturnType<typeof wideState>) => s.lines[2] as number, (s: ReturnType<typeof wideState>) => s.labels[1] as number, (s: ReturnType<typeof wideState>) => s.still]) {
    const series = at(pick);
    for (let i = 1; i < series.length; i++) assert.ok((series[i] as number) >= (series[i - 1] as number) - 1e-12);
    assert.deepEqual(series, [...ps].reverse().map((p) => pick(wideState(p, rank))).reverse());
  }
});

test('stacked, each part reveals by its own position, the line before the text', () => {
  const s = stackedState(1, [0, 0.3, 1, 1], 0);
  assert.equal(s.card, 1);
  assert.equal(s.lines[0], 0);
  assert.ok((s.lines[1] as number) > 0 && (s.labels[1] as number) === 0, 'at 0.3 the line has started and the text has not');
  assert.equal(s.lines[2], 1);
  assert.equal(s.labels[3], 1);
  assert.equal(s.still, 0);
  assert.equal(phase(0.5, 0, 0.5), 1);
});

test('windowProgress: 0 while a box is below the window, 1 once it is whole in view, and a tall box does not need to be whole', () => {
  const vh = 800;
  assert.equal(windowProgress(vh, vh, 400), 0);
  assert.equal(windowProgress(vh * 0.94, vh, 400), 0);
  assert.equal(windowProgress(vh * 0.2, vh, 400), 1);
  assert.equal(windowProgress(-500, vh, 400), 1);
  // a box taller than the window completes when its top has risen to 6 percent of the window
  assert.equal(windowProgress(vh * 0.06, vh, 2000), 1);
  assert.ok(windowProgress(vh * 0.5, vh, 2000) < 1);
  // a small box still takes a real stretch of scrolling (at least 28 percent of the window)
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
  assert.ok(!/import\s.*from\s+['"][^.]/.test(source.replace(/^\/\/.*$/gm, '')), 'no outside imports');
});

/** The served markup of the section, as Trust.tsx writes it, for the record's trust data. */
function served(t: NonNullable<typeof trust>): string {
  const part = (id: string, label: string, value: string, tag: number): string => `<div class="trust-part" data-part="${id}"><dt>${label}</dt><dd>${value}</dd><b class="trust-tag" data-trust-tag="${tag}" aria-hidden="true">${tag + 1}</b></div>`;
  const notes = t.notes
    .map((n, i) => `<div class="trust-note" data-trust-note="" data-note="${n.id}" data-side="${NOTE_PLACE[n.id].side}" data-rank="${i}"><span class="trust-line" aria-hidden="true"><i class="trust-rule" data-trust-rule=""></i><b class="trust-dot" data-trust-dot="">${i + 1}</b></span><div class="trust-text" data-trust-text=""><h3>${n.title}</h3><p>${n.text}</p></div></div>`)
    .join('');
  const c = t.card;
  return `<main><section class="trust" id="trust" aria-labelledby="trust-title"><div class="trust-inner"><p class="trust-label">${t.label}</p><h2 id="trust-title">${t.heading}</h2><div class="trust-figure" data-trust-figure=""><div class="trust-cardwrap"><dl class="trust-card" data-trust-card="">${part('wallet', c.walletLabel, c.wallet, 0)}${part('supplied', c.suppliedLabel, `${c.amount}<span> ${c.unit}</span>`, 3)}${part('rule', c.ruleLabel, `${c.rule}<span> &#x27;&middot; ${c.level}</span>`, 1)}${part('alarm', c.alarmLabel, `<i></i>${c.alarm}`, 2)}</dl><p class="trust-caption">${c.caption}</p></div>${notes}</div><div class="trust-still" data-trust-still=""><h3>${t.still.title}</h3><div class="trust-still-body"><ul>${t.still.items.map((item) => `<li>${item}</li>`).join('')}</ul><p class="trust-check"><a href="${t.still.link.href}">${t.still.link.text}</a></p></div></div></div></section></main>`.replace(/'/g, (m, offset, all: string) => (all.slice(offset - 2, offset) === '&#' ? m : '&#x27;'));
}

test('the section as served is checked against the record: a good page passes and each kind of damage is named', () => {
  const good = served(trust);
  assert.deepEqual(trustProblems(good, trust), []);
  assert.match(trustProblems('<main></main>', trust).join(), /no trust section/);
  assert.match(trustProblems(good.replace('What you are trusting.', 'Trust us.'), trust).join(), /trust heading/);
  assert.match(trustProblems(good.replace('aria-labelledby="trust-title"', ''), trust).join(), /not named by its heading/);
  assert.match(trustProblems(good.replace(trust.card.caption, 'A wallet.'), trust).join(), /no caption/);
  assert.match(trustProblems(good.replace('Your passkey', 'Your key'), trust).join(), /note 1 is titled/);
  assert.match(trustProblems(good.replace(trust.notes[3]?.text ?? '', 'Nothing.'), trust).join(), /note 4 does not hold/);
  assert.match(trustProblems(good.replace('<li>', '<li>Extra. </li><li>'), trust).join(), /does not list the items/);
  assert.match(trustProblems(good.replace('href="/s"', 'href="/w"'), trust).join(), /one link/);
  assert.match(trustProblems(good.replace('<p class="trust-caption">', '<p class="trust-caption" style="x">'), trust).join(), /style attribute/);
  assert.match(trustProblems(good.replace('<h3>Your exit rule</h3>', '<h3>Your exit rule</h3><script>1</script>'), trust).join(), /script tag/);
  assert.match(trustProblems(good.replace(`>${trust.card.wallet}<`, '><'), trust).join(), /lacks "W"/);
});

test('the section is not made up: without an armed wallet and a bot exit in the record there is none', () => {
  assert.equal(buildTrust({ ...replay, exits: [] }), undefined);
  assert.equal(buildTrust({ ...replay, wallets: replay.wallets.filter((w) => w.role !== 'armed') }), undefined);
  assert.equal(buildTrust({ ...replay, steps: replay.steps.filter((s) => s.id !== 'arm-w' && s.id !== 'arm-w2') }), undefined);
  assert.equal(TRUST_WORDS.checkLink, trust.still.link.text);
});
