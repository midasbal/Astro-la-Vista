// The arithmetic of the landing's replay section: which step the visitor is in, how far the timeline has zoomed, how much of each text, square,
// label and bar shows, and where each of them sits on a timeline of a given pixel size. Pure functions on numbers (no page, no canvas), so a test can
// read them; the page only applies what they return. A state is a function of the scroll progress p alone: the same going down, going up, on the
// first frame and on the thousandth. replay-scene.ts writes all of it on every frame.
import { clamp01, smoothstep } from './dissolve-math.ts';

/** One marked ledger of the timeline. `tier` says on which side of the row its label sits. */
export interface Marker {
  readonly id: string;
  readonly ledger: number;
  /** the label, two lines: what it is and its ledger number */
  readonly name: string;
  readonly number: string;
  readonly tier: 'up' | 'down';
  /** drawn in the accent (the alarm and the window) */
  readonly accent: boolean;
}

/** A stretch between two ledgers (by number, centre to centre) with a line of text above it. */
export interface Span {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** A wallet's bar at the end: how many of its 20 squares are filled. */
export interface Kept {
  readonly name: string;
  readonly filled: number;
}

export const KEPT_SQUARES = 20;

export interface Timeline {
  /** the first and last ledger drawn (one square each) */
  readonly first: number;
  readonly last: number;
  readonly markers: readonly Marker[];
  readonly spans: readonly Span[];
  readonly kept: readonly Kept[];
  /** the view of each step: the stretch of ledger positions shown, from a to b (ledger L occupies [L, L + 1)) */
  readonly views: readonly (readonly [number, number])[];
  /** per step, the ledgers (inclusive) that are lit above the rest, or undefined for none */
  readonly focus: readonly ({ readonly from: number; readonly to: number } | undefined)[];
  /** the ledgers of the two accent squares */
  readonly alarmLedger: number | undefined;
  readonly windowLedger: number;
}

/** The share of each step's stretch of progress in which the picture moves to the step's view; after it the step holds. */
export const TRANSITION = 0.35;

/** A table indexed by step, read at step k with k's transition share s (0 just arrived from k - 1, 1 arrived). */
export function tableAt(table: readonly number[], k: number, s: number): number {
  const here = table[k] ?? 0;
  if (k === 0) return here;
  const before = table[k - 1] ?? here;
  return before + (here - before) * s;
}

// how much of each marker's label shows at each step (before the label also fades at the edges of the view)
const LABELS: Readonly<Record<string, readonly number[]>> = {
  armed: [1, 0.35, 0, 0, 0, 1],
  pump: [1, 1, 1, 0.5, 0.25, 1],
  alarm: [1, 0.6, 1, 0.5, 0, 1],
  exits: [1, 0.6, 1, 1, 0.3, 1],
  accepted: [1, 0.6, 0.3, 1, 1, 1],
  borrow: [1, 0.6, 0.2, 0.5, 1, 1],
};
const labelTable = (id: string): readonly number[] => LABELS[id.startsWith('armed') ? 'armed' : id] ?? [1, 1, 1, 1, 1, 1];
const ALARM_EMPHASIS = [0.4, 0.4, 1, 0.7, 0.6, 0.6] as const;
const WINDOW_EMPHASIS = [0.3, 0.3, 0.3, 0.55, 1, 0.9] as const;
const ROW = [1, 1, 1, 1, 1, 0.28] as const;
const KEPT = [0, 0, 0, 0, 0, 1] as const;

export interface SceneState {
  /** the step the progress is in (0 to steps - 1) */
  readonly step: number;
  /** how far into the step, 0 to 1 */
  readonly local: number;
  /** the stretch of ledger positions on show */
  readonly view: readonly [number, number];
  /** per step, how much of its text shows */
  readonly text: readonly number[];
  /** per ledger from `first`, how much of its square shows (0 to 1) */
  readonly squares: readonly number[];
  /** per marker, how much of its label shows; per span, how much of its line */
  readonly labels: readonly number[];
  readonly spans: readonly number[];
  /** how much of the timeline row shows, and how much of the bars at the end */
  readonly row: number;
  readonly kept: number;
}

/** A view between two views: the centre moves in a straight line and the width in a geometric one, so a zoom feels the same at every depth. */
export function mixView(a: readonly [number, number], b: readonly [number, number], s: number): readonly [number, number] {
  const centre = (a[0] + a[1]) / 2 + ((b[0] + b[1]) / 2 - (a[0] + a[1]) / 2) * s;
  const span = Math.exp(Math.log(a[1] - a[0]) + (Math.log(b[1] - b[0]) - Math.log(a[1] - a[0])) * s);
  return [centre - span / 2, centre + span / 2];
}

/** The whole scene at progress p. `steps` is the number of steps (the timeline has one view for each). */
export function sceneAt(timeline: Timeline, steps: number, p: number): SceneState {
  const q = clamp01(p);
  const segment = q * steps;
  const k = Math.min(steps - 1, Math.floor(segment));
  const local = q >= 1 ? 1 : segment - k;
  const s = k === 0 ? 1 : smoothstep(0, TRANSITION, local);
  const viewOf = (i: number): readonly [number, number] => timeline.views[Math.min(i, timeline.views.length - 1)] as readonly [number, number];
  const view = k === 0 ? viewOf(0) : mixView(viewOf(k - 1), viewOf(k), s);
  // the text of a step goes out before the next comes in, so two paragraphs never share the place
  const text = Array.from({ length: steps }, (_, i) => {
    if (i === k) return k === 0 ? 1 : smoothstep(0.2, 0.4, local);
    if (i === k - 1) return 1 - smoothstep(0, 0.2, local);
    return 0;
  });
  // how far each step's lit stretch reaches into each ledger: mixed between the last step's and this one's
  const litAt = (i: number, ledger: number): number => {
    const f = timeline.focus[Math.max(0, Math.min(i, timeline.focus.length - 1))];
    return f !== undefined && ledger >= f.from && ledger <= f.to ? 1 : 0;
  };
  const events = new Set(timeline.markers.map((m) => m.ledger));
  const squares: number[] = [];
  for (let ledger = timeline.first; ledger <= timeline.last; ledger++) {
    const lit = k === 0 ? litAt(0, ledger) : litAt(k - 1, ledger) + (litAt(k, ledger) - litAt(k - 1, ledger)) * s;
    let level = 0.22 + 0.4 * lit;
    if (events.has(ledger)) level = 0.95;
    if (ledger === timeline.alarmLedger) level = tableAt(ALARM_EMPHASIS, k, s);
    if (ledger === timeline.windowLedger) level = tableAt(WINDOW_EMPHASIS, k, s);
    squares.push(level);
  }
  const labels = timeline.markers.map((m) => tableAt(labelTable(m.id), k, s) * edgeFade(m.ledger + 0.5, view));
  const spanTable = (id: string): readonly number[] => (id === 'gap' ? [0, 0, 0, 1, 0, 0] : id === 'window' ? [0, 0, 0, 0, 1, 0] : [0, 0, 0, 0, 0, 0]);
  const spans = timeline.spans.map((sp) => tableAt(spanTable(sp.id), k, s) * Math.min(edgeFade(sp.from + 0.5, view), edgeFade(sp.to + 0.5, view)));
  return { step: k, local, view, text, squares, labels, spans, row: tableAt(ROW, k, s), kept: tableAt(KEPT, k, s) };
}

/** 1 well inside the view, fading to 0 at its edges and beyond (a label at the edge is cut). */
export function edgeFade(position: number, view: readonly [number, number]): number {
  const width = view[1] - view[0];
  const into = (position - view[0]) / width;
  return smoothstep(0, 0.06, into) * (1 - smoothstep(0.94, 1, into));
}

/** The static state: the whole timeline, every label, every bar, nothing dimmed. What a visitor without script or with reduced motion is given. */
export function staticState(timeline: Timeline, steps: number): SceneState {
  const base = sceneAt(timeline, steps, 0);
  return { ...base, step: 0, text: Array.from({ length: steps }, () => 1), labels: timeline.markers.map(() => 1), spans: timeline.spans.map(() => 0), row: 1, kept: 1 };
}

// ---- where things sit, in pixels ----

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly opacity: number;
}
export interface LabelBox {
  /** the label's centre (clamped to the picture) and where its leader meets the square */
  readonly x: number;
  readonly y: number;
  readonly leaderX: number;
  readonly leaderTop: number;
  readonly leaderBottom: number;
  readonly opacity: number;
  readonly anchor: 'middle';
}
export interface SpanBox {
  readonly x1: number;
  readonly x2: number;
  readonly lineY: number;
  readonly textX: number;
  readonly textY: number;
  readonly opacity: number;
}
export interface BarBox {
  readonly labelX: number;
  readonly labelY: number;
  readonly squares: readonly { readonly x: number; readonly y: number; readonly size: number }[];
  readonly opacity: number;
}
export interface Layout {
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
  readonly rowY: number;
  readonly squares: readonly Box[];
  readonly labels: readonly LabelBox[];
  readonly spans: readonly SpanBox[];
  readonly bars: readonly BarBox[];
  readonly rowOpacity: number;
}

/** The pixel geometry of a state on a picture `width` by `height`. One square per ledger; the row sits a little below the middle, labels above and below it. */
export function layoutScene(timeline: Timeline, state: SceneState, width: number, height: number): Layout {
  const [a, b] = state.view;
  const pitch = width / (b - a);
  const fontSize = width < 420 ? 10.5 : 12;
  const rowY = height * 0.55;
  const size = Math.min(pitch * 0.78, height * 0.24);
  const centre = (ledger: number): number => (ledger + 0.5 - a) * pitch;
  const squares: Box[] = state.squares.map((level, i) => {
    const cx = centre(timeline.first + i);
    const on = cx + size / 2 > 0 && cx - size / 2 < width;
    return { x: cx - size / 2, y: rowY - size / 2, size, opacity: on ? level : 0 };
  });
  const block = fontSize * 2.4;
  const labels: LabelBox[] = timeline.markers.map((m, i) => {
    const cx = centre(m.ledger);
    const half = (Math.max(m.name.length, m.number.length) * fontSize * 0.62) / 2 + 2;
    const x = Math.min(Math.max(cx, half), width - half);
    const up = m.tier === 'up';
    const y = up ? rowY - size / 2 - 10 - block : rowY + size / 2 + 10;
    return { x, y, leaderX: cx, leaderTop: up ? y + block - 2 : rowY + size / 2, leaderBottom: up ? rowY - size / 2 : y - 2, opacity: state.labels[i] ?? 0, anchor: 'middle' };
  });
  const spans: SpanBox[] = timeline.spans.map((sp, i) => {
    const x1 = centre(sp.from);
    const x2 = centre(sp.to);
    const lineY = rowY - size / 2 - 10 - block - 14;
    return { x1, x2, lineY, textX: Math.min(Math.max((x1 + x2) / 2, width * 0.18), width * 0.82), textY: lineY - 6, opacity: state.spans[i] ?? 0 };
  });
  const barSize = Math.max(4, Math.min(height * 0.045, 14));
  const gap = barSize * 0.3;
  const left = fontSize * 3.2;
  const pitchBar = Math.min((width - left) / KEPT_SQUARES, barSize + gap + 3);
  const bars: BarBox[] = timeline.kept.map((_, row) => {
    const y = height * 0.76 + row * (barSize + gap * 2);
    return {
      labelX: 0,
      labelY: y + barSize * 0.85,
      squares: Array.from({ length: KEPT_SQUARES }, (_, i) => ({ x: left + i * pitchBar, y, size: Math.min(barSize, pitchBar - 1) })),
      opacity: state.kept,
    };
  });
  return { width, height, fontSize, rowY, squares, labels, spans, bars, rowOpacity: state.row };
}
