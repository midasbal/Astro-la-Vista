import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPublicReplay } from '@astro/chain/replay';
import type { PublicReplay } from '@astro/chain/replay';
import { layoutScene, mixView, sceneAt, staticState, TRANSITION } from '../../apps/web/src/landing/replay-math.ts';
import { amountText, buildStory, filledOf, lentSymbol, listOf, pumpFacts, STORY_WORDS } from '../../apps/web/src/landing/story.ts';
import { storyProblems } from '../check-site.ts';

const record: unknown = JSON.parse(readFileSync(new URL('../../apps/web/src/replay/published.json', import.meta.url), 'utf8'));
if (!isPublicReplay(record)) throw new Error('the committed replay record is not a public replay');
const replay: PublicReplay = record;
const story = buildStory(replay);
if (story === undefined) throw new Error('the committed record gives no story');
const N = story.steps.length;
const tl = story.timeline;

test('the story has six steps in the order of the recording, titled as the page says', () => {
  assert.deepEqual(
    story.steps.map((s) => s.title),
    ['Two wallets armed. One did not.', 'A thin market is pumped.', 'The alarm trips. The bot moves.', 'The pool accepts the price.', 'One ledger later, the borrow.', 'What each wallet kept.'],
  );
});

test('every figure in the text is the record\'s, and the words around the figures hold no digit', () => {
  // take each figure the builder says it wrote out of the text: no digit may remain
  for (const step of story.steps) {
    // the wallets' names are the record's own labels ("W2")
    let rest = `${step.title} ${step.text}`.replace(new RegExp(`\\b(${replay.wallets.map((w) => w.wallet).join('|')})\\b`, 'g'), 'name');
    for (const figure of [...story.figures].sort((a, b) => b.length - a.length)) rest = rest.split(figure).join('#');
    assert.ok(!/\d/.test(rest), `a digit that is not a record figure in: ${rest}`);
  }
  // and the figures themselves are the record's
  const borrow = replay.steps.find((s) => s.id === 'borrow');
  const window = replay.window;
  assert.ok(window !== undefined && borrow !== undefined);
  const text = story.steps.map((s) => s.text).join(' ');
  for (const must of [String(window.acceptedLedger), String(window.borrowLedger), amountText(String(borrow.numbers.borrowed)), amountText(String(borrow.numbers.withdrawable))]) assert.ok(text.includes(must), `the text lacks ${must}`);
  const u = replay.wallets.find((w) => w.role === 'unarmed');
  assert.ok(u !== undefined);
  for (const must of [amountText(u.returned), amountText(u.lost), amountText(u.supplied)]) assert.ok(text.includes(must), `the text lacks ${must}`);
  assert.ok(story.steps[3]?.text.includes('11 ledgers') && story.steps[3].text.includes('55 seconds'), 'the gap between the exits and the price is eleven ledgers');
  assert.ok(story.steps[4]?.title.startsWith('One ledger'), 'the window is one ledger');
});

test('the typed words of the section (the labels, links and scope line) hold no digit', () => {
  assert.ok(!/\d/.test(JSON.stringify(STORY_WORDS)));
  assert.equal(story.links.all.href, '/replay');
  assert.match(story.links.check.href, /^https:\/\/horizon-testnet\.stellar\.org\/transactions\/[0-9a-f]{64}$/);
  assert.match(story.scope, /staged replay on our own practice pool, on the test network/);
});

test('symbols and the pump level are read from the record\'s own labels, and left out when the label is not what we expect', () => {
  assert.equal(lentSymbol(replay), 'PUSDC');
  assert.deepEqual(pumpFacts(replay), { asset: 'PCOL', level: '100' });
  const odd: PublicReplay = { ...replay, steps: replay.steps.map((s) => (s.id === 'pump' ? { ...s, label: 'something else' } : s.id === 'base-lender' ? { ...s, label: 'other' } : s)) };
  const plain = buildStory(odd);
  assert.ok(plain !== undefined);
  assert.ok(!plain.steps[1]?.text.includes(' to 100'));
  assert.ok(!plain.steps[4]?.text.includes('PUSDC'));
});

test('no window, no bot exit or no unarmed wallet in the record means no story at all', () => {
  assert.equal(buildStory({ ...replay, window: undefined }), undefined);
  assert.equal(buildStory({ ...replay, exits: [] }), undefined);
  assert.equal(buildStory({ ...replay, wallets: replay.wallets.filter((w) => w.role !== 'unarmed') }), undefined);
  assert.equal(buildStory({ ...replay, steps: replay.steps.filter((s) => s.id !== 'borrow') }), undefined);
});

test('listOf, amountText and filledOf', () => {
  assert.equal(listOf(['W']), 'W');
  assert.equal(listOf(['W', 'W2']), 'W and W2');
  assert.equal(listOf(['W', 'W2', 'W3']), 'W, W2 and W3');
  assert.equal(amountText('100000000000'), '10,000');
  assert.equal(amountText('3232323802'), '323.23');
  assert.equal(filledOf('99999999999', '100000000000'), 20);
  assert.equal(filledOf('13540456531', '100000000000'), 3);
  assert.equal(filledOf('0', '100000000000'), 0);
  assert.equal(filledOf(undefined, '1'), 0);
});

test('the timeline holds the record\'s ledgers: one square per ledger, markers on the recorded ledgers, the window the accepted ledger', () => {
  const window = replay.window;
  assert.ok(window !== undefined);
  assert.equal(tl.windowLedger, window.acceptedLedger);
  assert.ok(tl.first < 6312103 && tl.last > window.borrowLedger);
  const at = (id: string): number | undefined => tl.markers.find((m) => m.id === id)?.ledger;
  assert.equal(at('pump'), replay.steps.find((s) => s.id === 'pump')?.ledger);
  assert.equal(at('accepted'), window.acceptedLedger);
  assert.equal(at('borrow'), window.borrowLedger);
  assert.equal(at('exits'), 6312126);
  assert.ok(tl.markers.every((m) => m.number === String(m.ledger)), 'a marker is labelled with its own ledger number');
  assert.equal(tl.views.length, N);
  assert.deepEqual(tl.kept.map((k) => k.filled), [20, 20, 3]);
});

test('the scene is a function of progress alone: the same going down, going up and jumping', () => {
  const ps = Array.from({ length: 201 }, (_, i) => i / 200);
  const down = ps.map((p) => JSON.stringify(sceneAt(tl, N, p)));
  const up = [...ps].reverse().map((p) => JSON.stringify(sceneAt(tl, N, p))).reverse();
  const jumped = [...ps].sort((a, b) => ((a * 7919) % 1) - ((b * 7919) % 1)).map((p) => [p, JSON.stringify(sceneAt(tl, N, p))] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  assert.deepEqual(down, up);
  assert.deepEqual(down, jumped);
});

test('progress maps to steps in order, one sixth each, and the text of one step shows at a time', () => {
  for (let k = 0; k < N; k++) assert.equal(sceneAt(tl, N, (k + 0.5) / N).step, k);
  assert.equal(sceneAt(tl, N, 0).step, 0);
  assert.equal(sceneAt(tl, N, 1).step, N - 1);
  assert.equal(sceneAt(tl, N, -3).step, 0);
  assert.equal(sceneAt(tl, N, 9).step, N - 1);
  for (let i = 0; i <= 600; i++) {
    const s = sceneAt(tl, N, i / 600);
    const sum = s.text.reduce((a, b) => a + b, 0);
    assert.ok(s.text.every((a) => a >= 0 && a <= 1));
    assert.ok(s.text.filter((a) => a > 0).length <= 2, 'at most two texts at a time (the one leaving and the one arriving)');
    assert.ok(sum <= 1.0001, `the texts together are no more than one text (${sum})`);
  }
  // in the middle of each step its text is whole and no other shows
  for (let k = 0; k < N; k++) {
    const s = sceneAt(tl, N, (k + 0.7) / N);
    assert.equal(s.text[k], 1);
    assert.equal(s.text.reduce((a, b) => a + b, 0), 1);
  }
});

test('the view zooms in step by step and is whole again at the end: wide, then the pump to the borrow, then the gap, then the window itself', () => {
  const widths = [0, 1, 2, 3, 4, 5].map((k) => {
    const v = sceneAt(tl, N, (k + 0.9) / N).view;
    return v[1] - v[0];
  });
  const full = tl.last - tl.first + 1;
  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0] = widths;
  assert.equal(w0, full);
  assert.ok(w1 < w0 && w2 < w1 && w3 < w2 && w4 < w3);
  assert.ok(w4 <= 6, 'the window step shows only a few ledgers');
  assert.equal(w5, full);
  // the window ledger is inside the view of the step that is about it, and the view never leaves the recorded ledgers by more than a step's margin
  const w = sceneAt(tl, N, 4.9 / N).view;
  assert.ok(tl.windowLedger >= w[0] && tl.windowLedger + 1 <= w[1]);
  for (let i = 0; i <= 300; i++) {
    const v = sceneAt(tl, N, i / 300).view;
    assert.ok(v[0] >= tl.first - 0.01 && v[1] <= tl.last + 1.01 && v[1] > v[0]);
  }
});

test('the view moves continuously (no jump between neighbouring progress values) and holds still in the second half of each step', () => {
  let before = sceneAt(tl, N, 0).view;
  for (let i = 1; i <= 3000; i++) {
    const now = sceneAt(tl, N, i / 3000).view;
    assert.ok(Math.abs(now[0] - before[0]) < 0.5 && Math.abs(now[1] - before[1]) < 0.5, `jump at ${i / 3000}`);
    before = now;
  }
  for (let k = 1; k < N; k++) {
    const a = sceneAt(tl, N, (k + TRANSITION + 0.05) / N).view;
    const b = sceneAt(tl, N, (k + 0.95) / N).view;
    assert.deepEqual(a, b);
  }
});

test('mixView: the centre moves straight and the width geometrically', () => {
  const v = mixView([0, 100], [0, 20], 0.5);
  assert.ok(Math.abs((v[0] + v[1]) / 2 - 30) < 1e-9);
  assert.ok(Math.abs(v[1] - v[0] - Math.sqrt(100 * 20)) < 1e-9);
  const zero = mixView([0, 100], [0, 20], 0);
  assert.ok(Math.abs(zero[0]) < 1e-9 && Math.abs(zero[1] - 100) < 1e-9);
});

test('the accent is only on the alarm and the window, and the window square is brightest in the step about it', () => {
  const lit = (p: number): readonly number[] => sceneAt(tl, N, p).squares;
  const wi = tl.windowLedger - tl.first;
  const ai = (tl.alarmLedger ?? 0) - tl.first;
  assert.ok((lit(4.7 / N)[wi] ?? 0) > (lit(0.5 / N)[wi] ?? 0), 'the window square grows brighter in its own step');
  assert.ok((lit(2.7 / N)[ai] ?? 0) > (lit(0.5 / N)[ai] ?? 0), 'the alarm square grows brighter in its own step');
  assert.equal(tl.markers.filter((m) => m.accent).map((m) => m.id).join(), 'alarm');
});

test('the layout puts the squares one pitch apart, inside the picture where visible, and hides what is out of view', () => {
  const state = sceneAt(tl, N, 4.7 / N);
  const lay = layoutScene(tl, state, 400, 300);
  const pitch = 400 / (state.view[1] - state.view[0]);
  const a = lay.squares[tl.windowLedger - tl.first];
  const b = lay.squares[tl.windowLedger + 1 - tl.first];
  assert.ok(a !== undefined && b !== undefined);
  assert.ok(Math.abs(b.x - a.x - pitch) < 1e-9);
  assert.ok(a.x >= 0 && a.x + a.size <= 400, 'the window square is fully inside the picture');
  assert.equal(lay.squares[0]?.opacity, 0, 'a ledger far outside the view is not drawn');
  for (const l of lay.labels) assert.ok(l.x >= 0 && l.x <= 400, 'a label centre stays inside the picture');
});

test('the static state shows everything: every label, every bar, the row, every text', () => {
  const s = staticState(tl, N);
  assert.ok(s.labels.every((l) => l === 1));
  assert.equal(s.kept, 1);
  assert.equal(s.row, 1);
  assert.ok(s.text.every((t) => t === 1));
});

test('the section\'s served markup is checked against the record: a good page passes and each kind of damage is named', () => {
  const li = story.steps.map((s, i) => `<li class="story-step" data-step=""><h3>${s.title}</h3><p>${s.text}</p>${i === N - 1 ? `<div class="story-end"><p class="story-scope">${story.scope}</p><p class="story-links"><a href="${story.links.all.href}">x</a><a href="${story.links.check.href}">y</a></p></div>` : ''}</li>`).join('');
  const good = `<section class="story"><div class="replay-scene" id="replay-scene" data-replay="off"><ol class="story-steps">${li}</ol><div class="story-visual" aria-hidden="true"><svg></svg></div></div></section>`;
  assert.deepEqual(storyProblems(good, story), []);
  assert.match(storyProblems(good.replace('data-replay="off"', 'data-replay="on"'), story).join(), /plain state/);
  assert.match(storyProblems(good.replace('aria-hidden="true"', ''), story).join(), /not hidden/);
  assert.match(storyProblems(good.replace(story.steps[2]?.title ?? '', 'Changed'), story).join(), /step 3 is titled/);
  assert.match(storyProblems(good.replace('<li class="story-step" data-step="">', '<li class="story-step" data-step=""><span style="x"></span>'), story).join(), /style attribute/);
  assert.match(storyProblems(good.replace(story.links.all.href, '/x'), story).join(), /does not link to \/replay/);
  assert.match(storyProblems(good.replace(story.scope, 'nothing'), story).join(), /staged replay/);
  assert.match(storyProblems('<main></main>', story).join(), /no replay section/);
  const swapped = story.steps.map((s, i) => `<li><h3>${story.steps[(i + 1) % N]?.title}</h3><p>${s.text}</p></li>`).join('');
  assert.match(storyProblems(good.replace(/<ol[\s\S]*<\/ol>/, `<ol class="story-steps">${swapped}</ol>`), story).join(), /step 1 is titled/);
});

test('the hero dissolve runs on phones again: its limit is 320 wide, the same as the replay section\'s', () => {
  const source = readFileSync(new URL('../../apps/web/src/landing/dissolve.ts', import.meta.url), 'utf8');
  assert.match(source, /minWidth: 320,/);
  assert.match(source, /minWidthDebug: 320,/);
  assert.ok(!/minWidth: 481/.test(source));
  const scene = readFileSync(new URL('../../apps/web/src/landing/replay-scene.ts', import.meta.url), 'utf8');
  assert.match(scene, /minWidth: 320,/);
});
