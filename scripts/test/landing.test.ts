import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPublicReplay } from '@astro/chain/replay';
import type { PublicReplay } from '@astro/chain/replay';
import { replayFraming } from '@astro/chain/replay-check';
import { HERO } from '../../apps/web/src/landing/copy.ts';
import { COLOUR_STEPS, PARAMS, canvasAlpha, fillFrame, makePlan, newFrame, progressOf, sampleCells, scrollAt, sourceAlpha, targetAlpha, visibilityAt } from '../../apps/web/src/landing/dissolve-math.ts';
import type { Cell } from '../../apps/web/src/landing/dissolve-math.ts';
import { LEDGER_GLOSS, countWord, revealCopy, windowFacts } from '../../apps/web/src/landing/facts.ts';
import { GLYPHS, GLYPH_UPM } from '../../apps/web/src/landing/glyph-data.ts';
import { formatDebug, traceLine } from '../../apps/web/src/landing/scene-debug.ts';
import { advanceOf, directionOf, fitReason, fitRows, needsFrame, pitchReport, placeAfterSwitch, stickyState } from '../../apps/web/src/landing/scene-logic.ts';

const record: unknown = JSON.parse(readFileSync(new URL('../../apps/web/src/replay/published.json', import.meta.url), 'utf8'));
if (!isPublicReplay(record)) throw new Error('the committed replay record is not a public replay');
const replay: PublicReplay = record;

test('progress: 0 until the stage is pinned, 1 when it lets go, linear between, and the scroll position is its inverse', () => {
  // a section 2250 tall holding a stage 900 tall: the pinned distance is 1350
  assert.equal(progressOf(300, 2250, 900), 0);
  assert.equal(progressOf(0, 2250, 900), 0);
  assert.equal(progressOf(-675, 2250, 900), 0.5);
  assert.equal(progressOf(-1350, 2250, 900), 1);
  assert.equal(progressOf(-5000, 2250, 900), 1);
  assert.equal(progressOf(-10, 900, 900), 0, 'no distance to travel means no dissolve');
  assert.equal(scrollAt(1000, 2250, 900, 0.5), 1675);
  assert.equal(progressOf(-(scrollAt(1000, 2250, 900, 0.3) - 1000), 2250, 900), 0.3);
});

test('sampling: a cell is taken when half of it is covered; the corners carry the offset of the raster', () => {
  const w = 40;
  const h = 20;
  const alpha = new Uint8Array(w * h);
  for (let y = 0; y < 10; y++) for (let x = 0; x < 20; x++) alpha[y * w + x] = 255; // a block of 20 by 10 in the top left
  const cells = sampleCells(alpha, w, h, 5);
  assert.equal(cells.length, 8, '4 by 2 cells of size 5');
  assert.deepEqual(cells[0], { x: 0, y: 0 });
  assert.ok(cells.every((c) => c.x < 20 && c.y < 10));
  assert.equal(sampleCells(new Uint8Array(w * h), w, h, 5).length, 0);
  assert.deepEqual(sampleCells(alpha, w, h, 5, 100, 200)[0], { x: 100, y: 200 });
  // a cell that is one third covered is left out, one that is two thirds covered is taken
  const strip = new Uint8Array(15 * 15);
  for (let y = 0; y < 15; y++) for (let x = 0; x < 5; x++) strip[y * 15 + x] = 255;
  assert.equal(sampleCells(strip, 15, 15, 15).length, 0);
  const wide = new Uint8Array(15 * 15);
  for (let y = 0; y < 15; y++) for (let x = 0; x < 10; x++) wide[y * 15 + x] = 255;
  assert.equal(sampleCells(wide, 15, 15, 15).length, 1);
});

const grid = (cols: number, rows: number, size: number, x0: number, y0: number): Cell[] => {
  const out: Cell[] = [];
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) out.push({ x: x0 + c * size, y: y0 + r * size });
  return out;
};

test('plan: every square of both headings is used, lines go to lines, left goes to left, and the same input gives the same plan', () => {
  const src = [grid(3, 2, 10, 0, 0), grid(2, 2, 10, 0, 40)];
  const dst = [grid(5, 2, 6, 0, 200), grid(4, 2, 6, 0, 230)];
  const plan = makePlan(src, dst, 10, 6, [false, true], { x: 15, y: 235 });
  assert.equal(plan.count, 10 + 8, 'the larger of each line pair');
  const landed = new Set([...plan.dx].map((x, i) => `${x},${plan.dy[i]}`));
  for (const line of dst) for (const c of line) assert.ok(landed.has(`${c.x},${c.y}`), 'every target square is covered');
  const started = new Set([...plan.sx].map((x, i) => `${x},${plan.sy[i]}`));
  for (const line of src) for (const c of line) assert.ok(started.has(`${c.x},${c.y}`), 'every source square is used');
  // line 1 squares start above y 40 and land at y 200 to 212; line 2 start at 40 or more and land at 230 or more
  for (let i = 0; i < plan.count; i++) assert.equal((plan.sy[i] as number) < 40, (plan.dy[i] as number) < 225);
  assert.equal(plan.accent.reduce((n, v) => n + v, 0), 8, 'the squares that start in the accent line');
  assert.ok(plan.windowIndex >= 0 && plan.accent[plan.windowIndex] === 1, 'the window starts in the accent');
  // the window is the square that lands nearest the accent word
  const near = Math.hypot((plan.dx[plan.windowIndex] as number) + 3 - 15, (plan.dy[plan.windowIndex] as number) + 3 - 235);
  for (let i = 0; i < plan.count; i++) if (plan.accent[i] === 1) assert.ok(Math.hypot((plan.dx[i] as number) + 3 - 15, (plan.dy[i] as number) + 3 - 235) >= near - 1e-9);
  const again = makePlan(src, dst, 10, 6, [false, true], { x: 15, y: 235 });
  assert.deepEqual([...again.delay], [...plan.delay]);
  assert.deepEqual([...again.jx], [...plan.jx]);
  for (const d of plan.delay) assert.ok(d >= PARAMS.first && d <= PARAMS.first + PARAMS.spread);
  // headings with a different number of lines are taken as one line each
  assert.ok(makePlan([grid(2, 2, 10, 0, 0)], dst, 10, 6, [false], undefined).count > 0);
});

test('frames: at progress 0 the squares sit in the first heading, at 1 in the second, a frame depends only on p, and the window stays accent', () => {
  const src = [grid(3, 2, 10, 0, 0), grid(3, 2, 10, 0, 40)];
  const dst = [grid(4, 2, 6, 0, 200), grid(4, 2, 6, 0, 230)];
  const plan = makePlan(src, dst, 10, 6, [false, true], { x: 15, y: 235 });
  const a = newFrame(plan.count);
  const b = newFrame(plan.count);
  fillFrame(plan, 0, 1000, 800, a);
  for (let i = 0; i < plan.count; i++) {
    assert.equal(a.x[i], plan.sx[i]);
    assert.equal(a.y[i], plan.sy[i]);
    assert.equal(a.size[i], 10, 'tiling squares at rest: no gap');
  }
  fillFrame(plan, 1, 1000, 800, a);
  for (let i = 0; i < plan.count; i++) {
    assert.ok(Math.abs((a.x[i] as number) - (plan.dx[i] as number)) < 1e-4 && Math.abs((a.y[i] as number) - (plan.dy[i] as number)) < 1e-4);
    assert.ok(Math.abs((a.size[i] as number) - 6) < 1e-4);
    assert.equal(a.mix[i], i === plan.windowIndex ? 0 : COLOUR_STEPS, 'only the window is accent at the end');
  }
  // the same p gives the same frame, whatever came before (so scrolling back is the same picture)
  fillFrame(plan, 0.37, 1000, 800, a);
  fillFrame(plan, 0.9, 1000, 800, b);
  fillFrame(plan, 0.37, 1000, 800, b);
  assert.deepEqual([...a.x], [...b.x]);
  assert.deepEqual([...a.size], [...b.size]);
  // in flight the squares part (smaller than their cells) and stay inside the stage
  fillFrame(plan, 0.5, 1000, 800, a);
  assert.ok([...a.size].some((s) => s < 10 * (1 - PARAMS.gap / 2)));
  for (let i = 0; i < plan.count; i++) assert.ok((a.x[i] as number) > -100 && (a.x[i] as number) < 1100 && (a.y[i] as number) > -100 && (a.y[i] as number) < 900);
});

test('cross fades: the real first heading gives way to the canvas near the start, the canvas to the real second heading near the end, never both missing', () => {
  assert.equal(sourceAlpha(0), 1);
  assert.equal(canvasAlpha(0), 0);
  assert.equal(sourceAlpha(PARAMS.crossIn), 0);
  assert.equal(canvasAlpha(PARAMS.crossIn), 1);
  assert.equal(canvasAlpha(0.5), 1);
  assert.equal(targetAlpha(0.5), 0);
  assert.equal(targetAlpha(1), 1);
  assert.equal(canvasAlpha(1), 0);
  for (let p = 0; p <= 1.0001; p += 0.01) assert.ok(sourceAlpha(p) + canvasAlpha(p) + targetAlpha(p) >= 0.99, `something is shown at ${p}`);
});

test('the second section: the numbers come from the record, and the heading says "one" only when the window is one ledger', () => {
  const facts = windowFacts(replay);
  assert.ok(facts !== undefined);
  const copy = revealCopy(facts);
  assert.equal(copy.heading, `The window was ${countWord(replay.window?.ledgers ?? 0)} ${replay.window?.ledgers === 1 ? 'ledger' : 'ledgers'}.`);
  assert.equal(facts.ledgers, replay.window?.ledgers);
  assert.equal(facts.seconds, replay.window?.seconds);
  // the same lead the board's framing sentence states
  const framing = replayFraming(replay) ?? '';
  assert.ok(facts.lead !== undefined && framing.includes(`out ${facts.lead.ledgers} ledgers before`), framing);
  assert.ok(copy.line.startsWith(`About ${facts.seconds} seconds passed between the pool accepting a manipulated price and the attacker's borrow.`));
  assert.ok(copy.line.includes(`The bot had both armed wallets out ${facts.lead?.ledgers} ledgers before the pool accepted that price.`));
  assert.ok(framing.includes(`(about ${facts.seconds} seconds)`));
  // other windows
  const base = JSON.parse(JSON.stringify(replay)) as PublicReplay;
  const wider = { ...base, window: { ...(base.window as NonNullable<PublicReplay['window']>), ledgers: 3, seconds: 15 } };
  const text = revealCopy(windowFacts(wider) as NonNullable<ReturnType<typeof windowFacts>>);
  assert.equal(text.heading, 'The window was three ledgers.');
  assert.ok(!/\bone\b/.test(text.heading) && text.line.startsWith('About 15 seconds'));
  const twelve = revealCopy({ ledgers: 12, seconds: 60 });
  assert.equal(twelve.heading, 'The window was 12 ledgers.');
  assert.equal(twelve.line, `About 60 seconds passed between the pool accepting a manipulated price and the attacker's borrow. ${LEDGER_GLOSS}`, 'no lead, no second sentence, and the word ledger explained');
  assert.equal(revealCopy({ ledgers: 1, seconds: 5, lead: { ledgers: 1, wallets: 1 } }).line.endsWith(`The bot had the armed wallet out 1 ledger before the pool accepted that price. ${LEDGER_GLOSS}`), true);
  // no window in the record, or no bot exit: nothing is claimed
  assert.equal(windowFacts({ ...base, window: undefined }), undefined);
  const noBot = windowFacts({ ...base, exits: base.exits.map((e) => ({ ...e, by: 'owner' as const })) });
  assert.ok(noBot !== undefined && noBot.lead === undefined);
});

test('the hero copy holds no number (every figure on the page comes from the record), no dash, and the words Midas asked for', () => {
  for (const [key, text] of Object.entries(HERO)) {
    assert.ok(!/\d/.test(text), `${key} has a digit`);
    assert.ok(!/[\u2013\u2014]/.test(text), `${key} has a dash`);
  }
  assert.equal(HERO.lineOne, 'Out before');
  assert.equal(HERO.lineTwo, 'the borrow.');
  assert.equal(HERO.primary, 'Enter the app');
  assert.equal(HERO.quiet, 'Watch the recorded rescue');
});

test('every letter of both headings has an outline, so the dissolve can draw them', () => {
  const facts = windowFacts(replay);
  assert.ok(facts !== undefined);
  const copy = revealCopy(facts);
  const letters = new Set([...HERO.lineOne, ...HERO.lineTwo, ...copy.lineOne, ...copy.accent, ...copy.lineTwo].filter((c) => c !== ' '));
  for (const c of letters) assert.ok(GLYPHS[c] !== undefined && GLYPHS[c].a > 0 && GLYPHS[c].d.startsWith('M'), `no outline for ${c}`);
  // a window of up to a hundred ledgers still has its digits
  for (const c of '0123456789s') assert.ok(GLYPHS[c] !== undefined, c);
});

test('the letters of a line: on the traced widths they pass, a stand-in face or a missing outline does not, and the report says by how much', () => {
  // "Out" at 100 px with -2 px tracking: the outlines' own advances put the letters here
  const px = 100;
  const at = (text: string, scale = 1) => {
    let x = 0;
    return [...text].map((ch) => {
      const placed = { ch, x };
      x += ((advanceOf(ch) ?? 0) / GLYPH_UPM) * px * scale - 2;
      return placed;
    });
  };
  const exact = pitchReport(at('Out before'), px, -2, 0.03);
  assert.ok(exact.ok && Math.abs(exact.delta) < 1e-9, exact.why);
  const wide = pitchReport(at('Out before', 1.08), px, -2, 0.03);
  assert.ok(!wide.ok && wide.delta > 0.05 && /percent off the traced widths/.test(wide.why));
  const near = pitchReport(at('Out before', 1.02), px, -2, 0.03);
  assert.ok(near.ok, 'a kerning sized difference is allowed');
  assert.ok(!pitchReport(at('Out Q'), px, -2, 0.03).ok);
  assert.match(pitchReport(at('Out Q'), px, -2, 0.03).why, /no outline for "Q"/);
  assert.ok(!pitchReport([{ ch: 'O', x: 0 }], px, -2, 0.03).ok);
});

test('after the layout changes height: a visitor already below the scene keeps their place, one above or inside it is not moved', () => {
  // a scene at document y 600, 1000 tall plain and 2500 tall pinned
  assert.equal(placeAfterSwitch(100, 600, 1000, 2500), 100, 'above the scene');
  assert.equal(placeAfterSwitch(900, 600, 1000, 2500), 900, 'inside it');
  assert.equal(placeAfterSwitch(1599, 600, 1000, 2500), 1599, 'a pixel before the end of it');
  assert.equal(placeAfterSwitch(1600, 600, 1000, 2500), 3100, 'below it: what they were looking at moved down by 1500');
  assert.equal(placeAfterSwitch(4000, 600, 2500, 1000), 2500, 'and back when the layout goes plain again');
  assert.equal(placeAfterSwitch(3100, 600, 2500, 100), 700, 'never above where the scene was');
});

test('the stage must hold both parts, and is said to be pinned only inside the pinned part', () => {
  assert.equal(fitReason(600, 700, 800), undefined);
  assert.match(fitReason(900, 700, 800) ?? '', /hero is 900 tall and the stage 800/);
  assert.match(fitReason(500, 801.5, 800) ?? '', /second section ends at 802/);
  assert.equal(fitReason(800.5, 800, 800), undefined, 'a pixel of rounding is not a failure');
  assert.equal(stickyState(false, 0.5, 0), 'not pinned');
  assert.equal(stickyState(true, 0, 55), 'not in range', 'before the pin the stage is still lower down the page');
  assert.equal(stickyState(true, 1, -900), 'not in range');
  assert.equal(stickyState(true, 0.5, 0), 'holds');
  assert.equal(stickyState(true, 0.5, -0.4), 'holds');
  assert.equal(stickyState(true, 0.5, -300), 'NOT HOLDING', 'the stage scrolled away with the page');
});

test('the debug readout says every fact it was asked to: the verdict and the frame trace first, then the sizes, the counters and the font check', () => {
  const lines = [{ text: 'Out before', chars: 10, expected: 307.1, actual: 308.4, delta: 0.004, ok: true, why: '' }, { text: 'the borrow.', chars: 11, expected: 340, actual: 390, delta: 0.147, ok: false, why: 'letters are 14.7 percent off the traced widths (more than 3)' }];
  const trace = [
    { dir: 'down' as const, p: 0.215, drawn: 0.215, canvas: '1', h1: '0', h2: '0', innerHeight: 1355, visualHeight: 774 },
    { dir: 'up' as const, p: 0.2, drawn: 0.205, canvas: '0.5', h1: '0.25', h2: '0', innerHeight: 1355, visualHeight: 774 },
  ];
  const base = {
    state: 'off' as const, reason: 'line "the borrow.": letters are 14.7 percent off', attempts: 2, builds: 1, lastBuildMs: 41.6, motionReduce: false, innerWidth: 390, innerHeight: 750, minWidth: 320, minHeight: 520,
    visualWidth: 390, visualHeight: 659, visualScale: 1, dpr: 2.75, ratio: 2, canvasWidth: 780, canvasHeight: 1500, stageWidth: 390, stageHeight: 750, stageTop: 0, sceneWidth: 390, sceneHeight: 2550, scrollY: 812.4,
    p: 0.372, drawn: 0.368, phase: 'moving', visible: true, sticky: 'holds', squares: 681, frames: 51, lastFrameMs: 0.31, scrollEvents: 120, ticks: 80, face: 'anybody', faceLoaded: true, heroBottom: 560, revealBottom: 640,
    layout: 'on', lines, errors: 0, lastError: '', direction: 'down' as const, trace, resizes: 3, rebuilds: 1, events: ['120 ms: window resize: window 390 by 700, visual 390 by 700'], viewWidth: 390, limitLifted: true, visibleHeight: 659, fit: fitRows(750, 560, 700),
  };
  const text = formatDebug(base);
  for (const need of ['EFFECT: OFF (line "the borrow."', 'now: DOWN p 0.372 drawn 0.368', 'sticky holds', 'last 12 frames', 'DN p0.215 d0.215 cv1.00 h1 0.00 h2 0.00 ih1355 vv774', 'UP p0.200 d0.205 cv0.50 h1 0.25 h2 0.00', 'resizes 3, rebuilds 1', 'window resize: window 390 by 700', 'limit 320 by 520 (lifted on this page), judged on width 390', 'visual viewport 390 by 659', 'device 2.75 used 2.00', 'stage 390 by 750', 'scene 390 by 2550', 'pinned distance 1800', 'squares 681; frames 51', 'font "Out before"', 'FAILS: letters are 14.7 percent', 'reduced motion no']) {
    assert.ok(text.includes(need), `missing: ${need}`);
  }
  assert.ok(text.indexOf('last 12 frames') < text.indexOf('pixel ratio'), 'the trace comes before the facts');
  for (const need of ['visible height 659', 'fit hero: needs 560 of 750 ok', 'fit recorded rescue: needs 724 of 750 ok', 'the scenes fit a stage of 724 or more']) assert.ok(text.includes(need), `missing: ${need}`);
  assert.match(formatDebug({ ...base, fit: fitRows(640, 541, 640) }), /fit recorded rescue: needs 664 of 640 DOES NOT FIT/);
  assert.ok(text.split('\n').slice(0, 20).join('\n').includes('UP p0.200'), 'the verdict and the trace are in the first lines');
  assert.match(formatDebug({ ...base, state: 'on', reason: 'running' }), /^EFFECT: ON\n/);
  assert.match(formatDebug({ ...base, state: 'waiting', reason: 'the pinned layout is being measured' }), /EFFECT: WAITING \(the pinned layout/);
  assert.match(formatDebug({ ...base, lines: [], trace: [], visualWidth: undefined, lastBuildMs: undefined }), /\(no frame drawn yet\)[\s\S]*font check: not run yet[\s\S]*errors 0/);
  assert.equal(traceLine(trace[1] as (typeof trace)[number]), 'UP p0.200 d0.205 cv0.50 h1 0.25 h2 0.00 ih1355 vv774');
  assert.ok(!/[\u2013\u2014]/.test(text));
});

test('what is visible is a pure function of the progress: the same going down, going up, twice, and on the first frame', () => {
  const steps = Array.from({ length: 401 }, (_, i) => i / 400);
  const down = steps.map((p) => visibilityAt(p));
  const up = [...steps].reverse().map((p) => visibilityAt(p)).reverse();
  assert.deepEqual(down, up, 'a pass down and a pass up give every progress the same answer');
  assert.deepEqual(visibilityAt(0.5), visibilityAt(0.5));
  // jumping straight to a progress (a fling, a restored position, a rebuild) gives the answer a slow pass gives
  for (const p of [0, 0.03, 0.2, 0.5, 0.93, 0.96, 0.99, 1]) assert.deepEqual(visibilityAt(p), down[Math.round(p * 400)] ?? visibilityAt(p), `p ${p}`);
  // outside 0 to 1 is held at the ends, and a stray value is not a dead state
  assert.deepEqual(visibilityAt(-3), visibilityAt(0));
  assert.deepEqual(visibilityAt(7), visibilityAt(1));
  // the two ends
  assert.deepEqual(visibilityAt(0), { src: 1, rest: 1, dst: 0, late: 0, canvas: 0, phase: 'hero' });
  assert.deepEqual(visibilityAt(1), { src: 0, rest: 0, dst: 1, late: 1, canvas: 0, phase: 'reveal' });
  assert.deepEqual(visibilityAt(0.5), { src: 0, rest: 0, dst: 0, late: 0, canvas: 1, phase: 'moving' });
  // there is always something to see: at every progress the real first heading, the squares or the real second heading carries at least half
  for (const v of down) assert.ok(Math.max(v.src, v.canvas, v.dst) >= 0.5 - 1e-9, `an empty moment at ${JSON.stringify(v)}`);
  // the second heading is never behind its own line: the line never shows more than the heading
  for (const v of down) assert.ok(v.late <= v.dst + 1e-9, `the line shows before the heading: ${JSON.stringify(v)}`);
  // and the three of them cross in the right order: the first heading only goes down, the second only up
  for (let i = 1; i < down.length; i++) {
    const a = down[i - 1] as (typeof down)[number];
    const b = down[i] as (typeof down)[number];
    assert.ok(b.src <= a.src + 1e-9 && b.dst >= a.dst - 1e-9 && b.late >= a.late - 1e-9 && b.rest <= a.rest + 1e-9);
  }
  // the pieces agree with the older single-purpose functions
  for (const p of [0.01, 0.3, 0.95]) {
    const v = visibilityAt(p);
    assert.equal(v.src, sourceAlpha(p));
    assert.equal(v.dst, targetAlpha(p));
    assert.equal(v.canvas, canvasAlpha(p));
  }
});

test('the squares at a progress are the same on the first frame after a build as on any later one, whatever the frame held before', () => {
  const cells = (n: number, ox: number): Cell[] => Array.from({ length: n }, (_, i) => ({ x: ox + (i % 20) * 5, y: Math.floor(i / 20) * 5 }));
  const plan = makePlan([cells(200, 0), cells(200, 0)], [cells(200, 40), cells(200, 40)], 5, 4, [false, true], { x: 60, y: 10 });
  for (const p of [0, 0.1, 0.5, 0.97]) {
    const fresh = newFrame(plan.count);
    fillFrame(plan, p, 400, 300, fresh);
    const used = newFrame(plan.count);
    fillFrame(plan, 0.77, 400, 300, used);
    fillFrame(plan, 0.33, 400, 300, used);
    fillFrame(plan, p, 400, 300, used);
    assert.deepEqual([...used.x], [...fresh.x]);
    assert.deepEqual([...used.y], [...fresh.y]);
    assert.deepEqual([...used.size], [...fresh.size]);
    assert.deepEqual([...used.mix], [...fresh.mix]);
    // and the same going down to p as coming up to it
    const viaDown = newFrame(plan.count);
    for (const q of [0, p / 2, p]) fillFrame(plan, q, 400, 300, viaDown);
    const viaUp = newFrame(plan.count);
    for (const q of [1, (1 + p) / 2, p]) fillFrame(plan, q, 400, 300, viaUp);
    assert.deepEqual([...viaDown.x], [...viaUp.x]);
    assert.deepEqual([...viaDown.mix], [...viaUp.mix]);
  }
});

test('the frame loop keeps going until the drawn value has caught up and for a while after the last scroll event, and the direction is read from the scroll', () => {
  assert.equal(needsFrame(1000, 900, 0.5, 0.5), true, 'a scroll event 100 ms ago');
  assert.equal(needsFrame(1000, 700, 0.5, 0.5), false, 'at rest and caught up');
  assert.equal(needsFrame(1000, 700, 0.4, 0.5), true, 'not caught up');
  assert.equal(needsFrame(1000, -1e9, 0, 0), false, 'never scrolled');
  assert.equal(directionOf(100, 140), 'down');
  assert.equal(directionOf(140, 100), 'up');
  assert.equal(directionOf(100, 100), '-');
});
