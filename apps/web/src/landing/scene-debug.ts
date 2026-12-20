// The debug readout of the landing scene: what to show, as plain text. It is rendered only when the page is opened with ?scene=debug (see page.tsx),
// and it stays in the code until the landing page is finished (notes/61 says how to remove it). Pure: dissolve.ts fills a Snapshot, this file words it.
import { smallestStage } from './scene-logic.ts';
import type { FitRow } from './scene-logic.ts';

export interface LineReport {
  readonly text: string;
  readonly chars: number;
  readonly expected: number;
  readonly actual: number;
  readonly delta: number;
  readonly ok: boolean;
  readonly why: string;
}

/** One drawn frame, as the browser itself reports what is on screen (computed opacities, not the values the script meant to write). */
export interface TraceRow {
  readonly dir: 'down' | 'up' | '-';
  readonly p: number;
  readonly drawn: number;
  readonly canvas: string;
  readonly h1: string;
  readonly h2: string;
  readonly innerHeight: number;
  readonly visualHeight: number | undefined;
}

export interface Snapshot {
  readonly state: 'waiting' | 'on' | 'off';
  /** why it is off (or what it is waiting for), in words */
  readonly reason: string;
  readonly attempts: number;
  readonly builds: number;
  readonly lastBuildMs: number | undefined;
  readonly motionReduce: boolean;
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly visualWidth: number | undefined;
  readonly visualHeight: number | undefined;
  readonly visualScale: number | undefined;
  readonly dpr: number;
  readonly ratio: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly stageTop: number;
  readonly sceneWidth: number;
  readonly sceneHeight: number;
  readonly scrollY: number;
  readonly p: number;
  readonly drawn: number;
  readonly phase: string;
  readonly visible: boolean;
  readonly sticky: string;
  readonly squares: number;
  readonly frames: number;
  readonly lastFrameMs: number | undefined;
  readonly scrollEvents: number;
  readonly ticks: number;
  readonly face: string;
  readonly faceLoaded: boolean;
  readonly heroBottom: number | undefined;
  readonly revealBottom: number | undefined;
  readonly layout: string;
  readonly lines: readonly LineReport[];
  readonly errors: number;
  readonly lastError: string;
  readonly direction: 'down' | 'up' | '-';
  readonly trace: readonly TraceRow[];
  readonly resizes: number;
  readonly rebuilds: number;
  /** the last few resizes and rebuilds, each with its reason */
  readonly events: readonly string[];
  /** the width the window limit is judged on, and whether the limit is lifted (the debug page lifts it, so that a phone can be tested) */
  readonly viewWidth: number;
  readonly limitLifted: boolean;
  /** the height the visitor really has (the smaller of the window and the visual viewport), and what each pinned part needs of the stage */
  readonly visibleHeight: number;
  readonly fit: readonly FitRow[];
}

const num = (v: number | undefined, digits = 1): string => (v === undefined || !Number.isFinite(v) ? '-' : v.toFixed(digits));
const size = (w: number | undefined, h: number | undefined): string => `${num(w, 0)} by ${num(h, 0)}`;
const yes = (v: boolean): string => (v ? 'yes' : 'no');

const op = (v: string): string => {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(2) : v;
};

/** The fit of every pinned part, in words: the visible height, what each part needs of the stage, and the smallest stage at which all of them fit. */
export function fitLines(s: Pick<Snapshot, 'visibleHeight' | 'fit' | 'stageHeight'>): string[] {
  const need = smallestStage(s.fit);
  return [
    `visible height ${num(s.visibleHeight, 0)} (the stage is the small viewport, ${num(s.stageHeight, 0)})`,
    ...s.fit.map((r) => `fit ${r.scene}: needs ${r.need} of ${r.have} ${r.ok ? 'ok' : 'DOES NOT FIT'}`),
    need === undefined ? 'fit: nothing measured yet (a part failed before the next one was measured)' : `the scenes fit a stage of ${need} or more`,
  ];
}

/** One trace row as a line: direction, progress, drawn value, the computed opacities of canvas, first heading and second heading, the two heights. */
export function traceLine(r: TraceRow): string {
  return `${r.dir === 'down' ? 'DN' : r.dir === 'up' ? 'UP' : '--'} p${num(r.p, 3)} d${num(r.drawn, 3)} cv${op(r.canvas)} h1 ${op(r.h1)} h2 ${op(r.h2)} ih${num(r.innerHeight, 0)} vv${num(r.visualHeight, 0)}`;
}

/** The whole readout as text, the verdict and the frame trace first (they are what a screenshot of a third of the screen should hold), then the facts. */
export function formatDebug(s: Snapshot): string {
  const head = s.state === 'on' ? 'EFFECT: ON' : s.state === 'waiting' ? `EFFECT: WAITING (${s.reason})` : `EFFECT: OFF (${s.reason})`;
  const rows = [
    head,
    `now: ${s.direction.toUpperCase()} p ${num(s.p, 3)} drawn ${num(s.drawn, 3)} phase ${s.phase === '' ? '-' : s.phase} sticky ${s.sticky} y ${num(s.scrollY, 0)}`,
    'last 12 frames (UP/DN, p, drawn, computed opacity of canvas, h1, h2, window and visual viewport height):',
  ];
  if (s.trace.length === 0) rows.push('(no frame drawn yet)');
  for (const r of s.trace) rows.push(traceLine(r));
  rows.push(`resizes ${s.resizes}, rebuilds ${s.rebuilds}, tries ${s.attempts}, builds ${s.builds} (last ${num(s.lastBuildMs, 0)} ms)`);
  for (const e of s.events) rows.push(`  ${e}`);
  rows.push(
    `layout ${s.layout}; reduced motion ${yes(s.motionReduce)}; limit ${s.minWidth} by ${s.minHeight}${s.limitLifted ? ' (lifted on this page)' : ''}, judged on width ${num(s.viewWidth, 0)}`,
    `window ${size(s.innerWidth, s.innerHeight)}; visual viewport ${size(s.visualWidth, s.visualHeight)} scale ${num(s.visualScale, 2)}`,
    `pixel ratio device ${num(s.dpr, 2)} used ${num(s.ratio, 2)}; canvas ${size(s.canvasWidth, s.canvasHeight)}`,
    `stage ${size(s.stageWidth, s.stageHeight)} top ${num(s.stageTop)}; scene ${size(s.sceneWidth, s.sceneHeight)}; pinned distance ${num(s.sceneHeight - s.stageHeight, 0)}`,
    `scene on screen ${yes(s.visible)}; squares ${s.squares}; frames ${s.frames}; last frame ${num(s.lastFrameMs, 2)} ms; scroll events ${s.scrollEvents}; ticks ${s.ticks}`,
    `hero ends ${num(s.heroBottom, 0)}, second section ${num(s.revealBottom, 0)}, stage ${num(s.stageHeight, 0)}`,
    ...fitLines(s),
    `display face ${s.face === '' ? '-' : s.face} loaded ${yes(s.faceLoaded)}`,
  );
  if (s.lines.length === 0) rows.push('font check: not run yet');
  for (const l of s.lines) {
    rows.push(`font "${l.text}": ${l.chars} letters, ${num(l.actual)} vs ${num(l.expected)} (${l.delta >= 0 ? '+' : ''}${num(l.delta * 100)}%) ${l.ok ? 'ok' : `FAILS: ${l.why}`}`);
  }
  rows.push(`errors ${s.errors}${s.lastError === '' ? '' : `, last: ${s.lastError}`}`);
  return rows.join('\n');
}
