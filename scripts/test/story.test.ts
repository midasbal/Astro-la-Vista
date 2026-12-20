import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPublicReplay } from '@astro/chain/replay';
import type { PublicReplay } from '@astro/chain/replay';
import { assignTiers, fontFor, layoutScene, mixView, sceneAt, smootherstep, staticState, tableAt, textsAt, viewAt } from '../../apps/web/src/landing/replay-math.ts';
import { amountText, buildStory, filledOf, lentSymbol, listOf, pumpFacts, STORY_WORDS } from '../../apps/web/src/landing/story.ts';
import { storyProblems } from '../check-site.ts';

const record: unknown = JSON.parse(readFileSync(new URL('../../apps/web/src/replay/published.json', import.meta.url), 'utf8'));
if (!isPublicReplay(record)) throw new Error('the committed replay record is not a public replay');
const replay: PublicReplay = record;
const story = buildStory(replay);
if (story === undefined) throw new Error('the committed record gives no story');
const N = story.steps.length;
const S = story.slots;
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
  for (const must of [amountText(String(borrow.numbers.borrowed)), amountText(String(borrow.numbers.withdrawable))]) assert.ok(text.includes(must), `the text lacks ${must}`);
  const u = replay.wallets.find((w) => w.role === 'unarmed');
  assert.ok(u !== undefined);
  for (const must of [amountText(u.returned), amountText(u.lost), amountText(u.supplied)]) assert.ok(text.includes(must), `the text lacks ${must}`);
  assert.ok(story.steps[3]?.text.includes('11 ledgers') && story.steps[3].text.includes('55 seconds'), 'the gap between the exits and the price is eleven ledgers');
  // the ledger numbers live on the timeline, not in the sentences
  assert.ok(story.steps.every((s) => !/\d{6,}/.test(s.title + s.text)), 'no ledger number in the prose');
  assert.ok(story.steps[4]?.title.startsWith('One ledger'), 'the window is one ledger');
});

test('the typed words of the section (the labels, links and scope line) hold no digit', () => {
  assert.ok(!/\d/.test(JSON.stringify(STORY_WORDS)));
  assert.equal(story.links.all.href, '/rescue');
  assert.ok(!('check' in story.links), 'the check link is the band after the rescue (verify.test.ts), not a second one here');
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
  assert.equal(tl.window.ledger, window.acceptedLedger);
  assert.ok(tl.first < 6312103 && tl.last > window.borrowLedger);
  const at = (id: string): number | undefined => tl.markers.find((m) => m.id === id)?.ledger;
  assert.equal(at('pump'), replay.steps.find((s) => s.id === 'pump')?.ledger);
  assert.equal(at('accepted'), window.acceptedLedger);
  assert.equal(at('borrow'), window.borrowLedger);
  assert.equal(at('exits'), 6312126);
  assert.ok(tl.markers.every((m) => m.number === String(m.ledger)), 'a marker is labelled with its own ledger number');
  assert.equal(tl.views.length, S);
  assert.equal(S, N + 1);
  assert.deepEqual(tl.kept.map((k) => k.filled), [20, 20, 3]);
  assert.ok(tl.kept.every((k) => /^[\d,.]+ PUSDC$/.test(k.amount)));
  // every digit on the timeline is a ledger number or one of the record's figures
  const rest = [...tl.spans.map((s) => s.text), ...tl.kept.map((k) => k.amount)].join(' ');
  let stripped = rest;
  for (const figure of [...story.figures].sort((a, b) => b.length - a.length)) stripped = stripped.split(figure).join('#');
  assert.ok(!/\d/.test(stripped.replace(/\b(PUSDC)\b/g, '')), `a digit that is not a record figure: ${stripped}`);
});

test('the scene is a function of progress alone: the same going down, going up and jumping', () => {
  const ps = Array.from({ length: 301 }, (_, i) => i / 300);
  const down = ps.map((p) => JSON.stringify(sceneAt(tl, S, p)));
  const up = [...ps].reverse().map((p) => JSON.stringify(sceneAt(tl, S, p))).reverse();
  const jumped = ps.map((p, i) => [(i * 7919) % 301, p] as const).sort((a, b) => a[0] - b[0]).map(([, p]) => JSON.stringify(sceneAt(tl, S, p)));
  assert.deepEqual(down, up);
  assert.equal(jumped.length, down.length);
  const lay = (p: number): string => JSON.stringify(layoutScene(tl, sceneAt(tl, S, p), { width: 700, height: 380, font: 14, ratio: 2, snap: false }));
  assert.equal(lay(0.37), lay(0.37));
});

test('progress maps to the parts in order, one seventh each, and the texts take turns: never two whole at once', () => {
  for (let k = 0; k < S; k++) assert.equal(sceneAt(tl, S, (k + 0.5) / S).slot, k);
  assert.equal(sceneAt(tl, S, 0).slot, 0);
  assert.equal(sceneAt(tl, S, 1).slot, S - 1);
  assert.equal(sceneAt(tl, S, -3).slot, 0);
  assert.equal(sceneAt(tl, S, 9).slot, S - 1);
  for (let i = 0; i <= 700; i++) {
    const texts = textsAt(S, (i / 700) * S);
    assert.ok(texts.every((t) => t.alpha >= 0 && t.alpha <= 1));
    assert.ok(texts.filter((t) => t.alpha > 0).length <= 2);
    const sum = texts.reduce((a, t) => a + t.alpha, 0);
    assert.ok(sum <= 1.0001, `the texts together are no more than one text (${sum} at ${i / 700})`);
  }
  for (let k = 0; k < S; k++) {
    const texts = textsAt(S, k + 0.5);
    assert.equal(texts[k]?.alpha, 1);
    assert.equal(texts[k]?.shift, 0);
  }
  // the first text is whole from the start and the last to the end; a text arrives from below and leaves upwards
  assert.equal(textsAt(S, 0)[0]?.alpha, 1);
  assert.equal(textsAt(S, S)[S - 1]?.alpha, 1);
  assert.ok((textsAt(S, 1.1)[1]?.shift ?? 0) > 0 && (textsAt(S, 1.9)[1]?.shift ?? 0) < 0);
});

test('the view zooms in step by step and is whole again at the end: wide, then the pump to the borrow, then the gap, then the window itself', () => {
  const widths = Array.from({ length: S }, (_, k) => {
    const v = viewAt(tl.views, k + 0.5);
    return v[1] - v[0];
  });
  const full = tl.last - tl.first + 1;
  assert.equal(widths[0], full);
  assert.equal(widths[1], full);
  const [, , w2 = 0, w3 = 0, w4 = 0, w5 = 0, w6 = 0] = widths;
  assert.ok(w2 < full && w3 < w2 && w4 < w3 && w5 < w4);
  assert.ok(w5 <= 6, 'the window step shows only a few ledgers');
  assert.equal(w6, full);
  const w = viewAt(tl.views, 5.5);
  assert.ok(tl.window.ledger >= w[0] && tl.window.ledger + 1 <= w[1]);
  for (let i = 0; i <= 400; i++) {
    const v = viewAt(tl.views, (i / 400) * S);
    assert.ok(v[0] >= tl.first - 0.01 && v[1] <= tl.last + 1.01 && v[1] > v[0]);
  }
});

test('the view moves continuously across every part (no move-then-hold) and has no speed jump anywhere', () => {
  const N_STEPS = 4000;
  let before = viewAt(tl.views, 0);
  let moving = 0;
  let maxStep = 0;
  for (let i = 1; i <= N_STEPS; i++) {
    const now = viewAt(tl.views, (i / N_STEPS) * S);
    const d = Math.abs(now[0] - before[0]) + Math.abs(now[1] - before[1]);
    maxStep = Math.max(maxStep, d);
    if (d > 1e-9) moving++;
    before = now;
  }
  assert.ok(maxStep < 0.3, `no jump between neighbouring values (${maxStep})`);
  // between the middle of one part and the middle of the next the view is moving through the whole stretch, not in a short part of it
  for (let k = 1; k < S - 2; k++) {
    let still = 0;
    let n = 0;
    for (let i = 5; i < 95; i++) {
      const a = viewAt(tl.views, k + 0.5 + i / 100);
      const b = viewAt(tl.views, k + 0.5 + (i + 1) / 100);
      n++;
      if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < 1e-6) still++;
    }
    assert.ok(still / n < 0.1, `the view holds still for ${still} of ${n} samples between parts ${k} and ${k + 1}`);
  }
  assert.ok(moving > N_STEPS * 0.5);
});

test('smootherstep and tableAt ease from one part\'s middle to the next\'s, flat at the middles', () => {
  assert.equal(smootherstep(0), 0);
  assert.equal(smootherstep(1), 1);
  assert.ok(Math.abs(smootherstep(0.5) - 0.5) < 1e-12);
  assert.equal(tableAt([0, 1], 0.5), 0);
  assert.equal(tableAt([0, 1], 1.5), 1);
  assert.ok(Math.abs(tableAt([0, 1], 1) - 0.5) < 1e-12);
  assert.equal(tableAt([2, 4, 6], 0), 2);
  assert.equal(tableAt([2, 4, 6], 9), 6);
});

test('mixView: the centre moves straight and the width geometrically', () => {
  const v = mixView([0, 100], [0, 20], 0.5);
  assert.ok(Math.abs((v[0] + v[1]) / 2 - 30) < 1e-9);
  assert.ok(Math.abs(v[1] - v[0] - Math.sqrt(100 * 20)) < 1e-9);
  const zero = mixView([0, 100], [0, 20], 0);
  assert.ok(Math.abs(zero[0]) < 1e-9 && Math.abs(zero[1] - 100) < 1e-9);
});

test('the accent turns on for the alarm and the window at their own steps, and at full strength', () => {
  assert.ok(tl.alarm !== undefined);
  const ai = (tl.alarm?.ledger ?? 0) - tl.first;
  const wi = tl.window.ledger - tl.first;
  const at = (u: number): ReturnType<typeof sceneAt> => sceneAt(tl, S, u / S);
  assert.equal(at(2.5).accent[ai], 0);
  assert.equal(at(3.6).accent[ai], 1);
  assert.equal(at(3.6).accent[wi], 0);
  assert.equal(at(4.6).accent[wi], 1);
  assert.equal(at(6.5).accent[ai], 1, 'it stays on to the end');
  // drawn at full strength: the primitive's accent is 1 and its alpha is 1
  const lay = layoutScene(tl, at(5.5), { width: 700, height: 380, font: 14, ratio: 1, snap: false });
  const reds = lay.primitives.filter((p) => p.kind === 'rect' && p.accent === 1);
  assert.ok(reds.length >= 1 && reds.every((p) => p.kind === 'rect' && p.alpha === 1));
  assert.equal(tl.markers.filter((m) => m.id === 'alarm').length, 1);
});

test('labels: no two in a tier touch, no leader crosses a label, at every width from a phone to a desktop', () => {
  for (const width of [300, 346, 420, 560, 715, 900]) {
    const font = fontFor(width);
    const tiers = assignTiers(tl, width, font);
    assert.ok(tiers.every((t) => t.level <= 3), `at ${width} no label needs a fourth tier`);
    const view = tl.views[0] as readonly [number, number];
    const pitch = width / (view[1] - view[0]);
    const x = tl.markers.map((m) => (m.ledger + 0.5 - view[0]) * pitch);
    const w = tl.markers.map((m) => Math.max(m.name.length, m.number.length) * font * 0.6);
    for (let i = 0; i < tl.markers.length; i++) {
      for (let j = i + 1; j < tl.markers.length; j++) {
        const a = tiers[i];
        const b = tiers[j];
        if (a === undefined || b === undefined || a.side !== b.side) continue;
        const dx = Math.abs((x[i] as number) - (x[j] as number));
        if (a.level === b.level) assert.ok(dx >= ((w[i] as number) + (w[j] as number)) / 2, `labels ${i} and ${j} touch at ${width}`);
        else {
          const [near, far] = a.level < b.level ? [i, j] : [j, i];
          assert.ok(Math.abs((x[far] as number) - (x[near] as number)) > (w[near] as number) / 2, `the leader of ${far} crosses the label ${near} at ${width}`);
        }
      }
    }
  }
});

test('the layout puts the squares one pitch apart, hides what is out of view, and never rounds a mark while it moves', () => {
  const state = sceneAt(tl, S, 5.5 / S);
  const lay = layoutScene(tl, state, { width: 700, height: 380, font: 14, ratio: 2, snap: false });
  const rects = lay.primitives.filter((p) => p.kind === 'rect');
  assert.ok(rects.length >= 5 && rects.length <= 12, 'only the squares in view are drawn');
  const pitch = 700 / (state.view[1] - state.view[0]);
  const a = rects[1];
  const b = rects[2];
  assert.ok(a?.kind === 'rect' && b?.kind === 'rect');
  assert.ok(Math.abs(b.x - a.x - pitch) < 1e-9);
  assert.ok(rects.some((p) => p.kind === 'rect' && Math.abs(p.x * 2 - Math.round(p.x * 2)) > 1e-6), 'while moving, positions are not on whole device pixels');
  const still = layoutScene(tl, state, { width: 700, height: 380, font: 14, ratio: 2, snap: true });
  for (const p of still.primitives) if (p.kind === 'rect') assert.ok(Math.abs(p.x * 2 - Math.round(p.x * 2)) < 1e-9, 'at rest, squares sit on whole device pixels');
  for (const p of lay.primitives) if (p.kind === 'text') assert.ok(p.x >= -1 && p.x <= 701);
});

test('the square at the window step is big enough to have presence', () => {
  const state = sceneAt(tl, S, 5.5 / S);
  const lay = layoutScene(tl, state, { width: 700, height: 380, font: 14, ratio: 1, snap: false });
  assert.ok(lay.size >= 60, `the squares are ${lay.size} px`);
  const overview = layoutScene(tl, sceneAt(tl, S, 1.5 / S), { width: 700, height: 380, font: 14, ratio: 1, snap: false });
  assert.ok(overview.size < lay.size);
});

test('the static state shows everything: every label, every bar, both accents', () => {
  const s = staticState(tl, S);
  assert.ok(s.labels.every((l) => l === 1));
  assert.equal(s.kept, 1);
  assert.ok(s.texts.every((t) => t.alpha === 1));
  const lay = layoutScene(tl, s, { width: 360, height: 470, font: fontFor(360), ratio: 1, snap: false, clampLabels: true });
  const texts = lay.primitives.filter((p) => p.kind === 'text');
  for (const m of tl.markers) assert.ok(texts.some((p) => p.kind === 'text' && p.text === m.name && p.alpha === 1), `${m.name} shows`);
  for (const p of texts) if (p.kind === 'text' && p.align === 'middle') assert.ok(p.x - (p.text.length * p.size * 0.6) / 2 >= -1 && p.x + (p.text.length * p.size * 0.6) / 2 <= 361, `${p.text} is inside the picture`);
});

test('the section\'s served markup is checked against the record: a good page passes and each kind of damage is named', () => {
  const li = story.steps.map((s) => `<li class="story-step" data-step=""><h3>${s.title}</h3><p>${s.text}</p></li>`).join('');
  const good = `<div class="scene" id="landing-scene" data-dissolve="off" data-story=""><section class="reveal"><p class="story-label" data-story-label="">x</p><ol class="story-steps">${li}</ol><div class="story-end"><p class="story-scope">${story.scope}</p><p class="story-links"><a href="${story.links.all.href}">x</a></p></div><div class="story-visual" aria-hidden="true"><svg></svg><canvas></canvas></div></section></div>`;
  assert.deepEqual(storyProblems(good, story), []);
  assert.match(storyProblems(good.replace('data-dissolve="off"', 'data-dissolve="on"'), story).join(), /plain state/);
  assert.match(storyProblems(good.replace('aria-hidden="true"', ''), story).join(), /not hidden/);
  assert.match(storyProblems(good.replace(story.steps[2]?.title ?? '', 'Changed'), story).join(), /step 3 is titled/);
  assert.match(storyProblems(good.replace('<li class="story-step" data-step="">', '<li class="story-step" data-step=""><span style="x"></span>'), story).join(), /style attribute/);
  assert.match(storyProblems(good.replace(`href="${story.links.all.href}"`, 'href="/x"'), story).join(), /does not link to \/rescue/);
  assert.match(storyProblems(good.replace('</p></div><div class="story-visual"', '<a href="/rescue#verify">y</a></p></div><div class="story-visual"'), story).join(), /band after it replaces it/);
  assert.match(storyProblems(good.replace(story.scope, 'nothing'), story).join(), /staged replay/);
  assert.match(storyProblems(good.replace('<canvas></canvas>', ''), story).join(), /one drawing and one canvas/);
  assert.match(storyProblems('<main></main>', story).join(), /no recorded rescue/);
  assert.match(storyProblems(good.replace(' data-story=""', ''), story).join(), /data-story/);
  const swapped = story.steps.map((s, i) => `<li><h3>${story.steps[(i + 1) % N]?.title}</h3><p>${s.text}</p></li>`).join('');
  assert.match(storyProblems(good.replace(/<ol[\s\S]*<\/ol>/, `<ol class="story-steps">${swapped}</ol>`), story).join(), /step 1 is titled/);
});

test('the hero dissolve runs on phones again: its limit is 320 wide', () => {
  const source = readFileSync(new URL('../../apps/web/src/landing/dissolve.ts', import.meta.url), 'utf8');
  assert.match(source, /minWidth: 320,/);
  assert.ok(!/minWidthDebug|scene-debug|scene=debug/.test(source), 'the debug readout and its limit are gone');
  assert.ok(!/minWidth: 481/.test(source));
});
