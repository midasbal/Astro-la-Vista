// The arithmetic of the landing's recorded rescue: which text shows, how far the timeline has zoomed, which squares and labels are lit, and where every
// mark sits on a picture of a given size. Pure functions on numbers (no page, no canvas), so a test can read them; the page only draws what they
// return. A state is a function of the story's scroll progress p alone: the same going down, going up, on the first frame and on the thousandth.
//
// The story has `slots` parts: slot 0 is the introduction (the line under the heading), slots 1 to N are the steps. Progress runs through them
// evenly; slot k is centred on u = k + 0.5, where u = p * slots. Everything that moves is a smooth function of u: it eases from one slot's centre
// to the next across the whole slot (no move-then-hold), and stands still at each centre, where the visitor reads.
import { clamp01, smoothstep } from './dissolve-math.ts';

/** One marked ledger of the timeline. */
export interface Marker {
  readonly id: string;
  readonly ledger: number;
  /** two lines: what it is, and its ledger number */
  readonly name: string;
  readonly number: string;
  /** how much of its label shows in each slot (0 to 1), before it fades at the edges of the view */
  readonly emphasis: readonly number[];
}

/** A stretch between two ledgers with a line of text on it, shown in the slots where `shown` is 1. */
export interface Span {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly shown: readonly number[];
}

/** A wallet's bar at the end: how many of its squares are filled, and what it says beside it. */
export interface Kept {
  readonly name: string;
  readonly filled: number;
  readonly amount: string;
}

export const KEPT_SQUARES = 20;

export interface Timeline {
  /** the first and last ledger drawn (one square each) */
  readonly first: number;
  readonly last: number;
  readonly markers: readonly Marker[];
  readonly spans: readonly Span[];
  readonly kept: readonly Kept[];
  /** per slot, the stretch of ledger positions shown, from a to b (ledger L occupies [L, L + 1)) */
  readonly views: readonly (readonly [number, number])[];
  /** per slot, the ledgers (inclusive) lit above the rest, or undefined */
  readonly lit: readonly ({ readonly from: number; readonly to: number } | undefined)[];
  /** the two squares that take the accent, and the slot at which each turns on */
  readonly alarm: { readonly ledger: number; readonly slot: number } | undefined;
  readonly window: { readonly ledger: number; readonly slot: number };
}

/** Smoother than smoothstep: zero speed and zero acceleration at both ends. */
export const smootherstep = (v: number): number => {
  const t = clamp01(v);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

/** A table with a value per slot, read at u: it eases from each slot's centre to the next. */
export function tableAt(table: readonly number[], u: number): number {
  if (table.length === 0) return 0;
  const v = u - 0.5;
  if (v <= 0) return table[0] as number;
  if (v >= table.length - 1) return table[table.length - 1] as number;
  const i = Math.floor(v);
  const a = table[i] as number;
  const b = table[i + 1] as number;
  return a + (b - a) * smootherstep(v - i);
}

/** A view between two views: the centre moves in a straight line and the width in a geometric one, so a zoom feels the same at every depth. */
export function mixView(a: readonly [number, number], b: readonly [number, number], s: number): readonly [number, number] {
  const ca = (a[0] + a[1]) / 2;
  const cb = (b[0] + b[1]) / 2;
  const centre = ca + (cb - ca) * s;
  const span = Math.exp(Math.log(a[1] - a[0]) + (Math.log(b[1] - b[0]) - Math.log(a[1] - a[0])) * s);
  return [centre - span / 2, centre + span / 2];
}

/** The view at u: eased from each slot's view to the next across the whole slot. */
export function viewAt(views: readonly (readonly [number, number])[], u: number): readonly [number, number] {
  const v = u - 0.5;
  if (v <= 0) return views[0] as readonly [number, number];
  if (v >= views.length - 1) return views[views.length - 1] as readonly [number, number];
  const i = Math.floor(v);
  return mixView(views[i] as readonly [number, number], views[i + 1] as readonly [number, number], smootherstep(v - i));
}

/** How far a ledger position is inside the view, 1 well inside, falling to 0 at the edges. */
export function edgeFade(position: number, view: readonly [number, number]): number {
  const into = (position - view[0]) / (view[1] - view[0]);
  return smoothstep(0, 0.05, into) * (1 - smoothstep(0.95, 1, into));
}

export interface TextState {
  /** 0 to 1 */
  readonly alpha: number;
  /** pixels the text is shifted down (positive) or up (negative) from its place: it arrives from below and leaves upwards */
  readonly shift: number;
}

export const TEXT_SHIFT = 14;

/**
 * How much of each text shows at u. Item j (0 is the introduction) is whole from the middle of its slot to a little either side, fades out
 * towards the end of its slot and the next fades in as its own begins, so two texts never share the place. The first item is whole from the start
 * (the dissolve fades it in); the last one stays to the end.
 */
export function textsAt(slots: number, u: number): readonly TextState[] {
  return Array.from({ length: slots }, (_, j) => {
    const centre = j + 0.5;
    const d = u - centre;
    if (j === 0 && d <= 0) return { alpha: 1, shift: 0 };
    if (j === slots - 1 && d >= 0) return { alpha: 1, shift: 0 };
    const alpha = 1 - smoothstep(0.3, 0.5, Math.abs(d));
    const shift = (d < 0 ? (1 - alpha) * TEXT_SHIFT : -(1 - alpha) * TEXT_SHIFT) + 0;
    return { alpha, shift };
  });
}

export interface SceneState {
  readonly u: number;
  /** the slot the progress is in */
  readonly slot: number;
  readonly view: readonly [number, number];
  readonly texts: readonly TextState[];
  /** per ledger from `first`: how lit its square is, 0 to 1 (over the ground), and how far it has turned to the accent */
  readonly level: readonly number[];
  readonly accent: readonly number[];
  /** per ledger: how much of its square has appeared (the squares come in from the left) */
  readonly built: readonly number[];
  /** per marker and per span: how much shows */
  readonly labels: readonly number[];
  readonly spans: readonly number[];
  /** the row's centre as a fraction of the picture's height, how bright the row is, and how much of the bars at the end shows */
  readonly rowAt: number;
  readonly row: number;
  readonly kept: number;
  /** where the bars begin, as a fraction of the picture's height */
  readonly barsTop: number;
  /** how much of the whole picture has appeared */
  readonly present: number;
  /** how much of the picture's frame (its rules) shows */
  readonly frame: number;
}

const BASE = 0.3;
const LIT = 0.62;
const MARK = 0.95;

/** The whole scene at progress p (0 to 1 through the story). `slots` is the number of texts (the introduction and the steps). */
export function sceneAt(timeline: Timeline, slots: number, p: number): SceneState {
  const q = clamp01(p);
  const u = q * slots;
  const slot = Math.min(slots - 1, Math.floor(u));
  const view = viewAt(timeline.views, u);
  const texts = textsAt(slots, u);
  // the squares are laid down from the left during the introduction; the labels and the rest come with the first step
  const present = smoothstep(0, 0.95, u);
  const labelling = smoothstep(0.55, 1.05, u);
  const count = timeline.last - timeline.first + 1;
  const events = new Set(timeline.markers.map((m) => m.ledger));
  const litTable = (ledger: number): readonly number[] => timeline.lit.map((l) => (l !== undefined && ledger >= l.from && ledger <= l.to ? 1 : 0));
  const level: number[] = [];
  const accent: number[] = [];
  const built: number[] = [];
  for (let i = 0; i < count; i++) {
    const ledger = timeline.first + i;
    let value = BASE + (LIT - BASE) * tableAt(litTable(ledger), u);
    if (events.has(ledger)) value = MARK;
    let accentAmount = 0;
    if (timeline.alarm !== undefined && ledger === timeline.alarm.ledger) accentAmount = smoothstep(timeline.alarm.slot, timeline.alarm.slot + 0.4, u);
    if (ledger === timeline.window.ledger) accentAmount = Math.max(accentAmount, smoothstep(timeline.window.slot, timeline.window.slot + 0.4, u));
    level.push(accentAmount > 0 ? value + (1 - value) * accentAmount : value);
    accent.push(accentAmount);
    // the squares come in from the left, a little after one another
    built.push(smootherstep(present * 1.7 - (i / Math.max(1, count - 1)) * 0.7));
  }
  const labels = timeline.markers.map((m, j) => tableAt(m.emphasis, u) * smootherstep((u - 0.85 - j * 0.035) / 0.35) * labelling * edgeFade(m.ledger + 0.5, view));
  const spans = timeline.spans.map((s) => tableAt(s.shown, u) * Math.min(edgeFade(s.from + 0.5, view), edgeFade(s.to + 0.5, view)));
  const keptAmount = smoothstep(slots - 1 + 0.1, slots - 1 + 0.55, u);
  const rowAt = 0.5 - 0.3 * keptAmount;
  return { u, slot, view, texts, level, accent, built, labels, spans, rowAt, row: 1 - 0.72 * keptAmount, kept: keptAmount, barsTop: 0.46, present, frame: smoothstep(0, 0.5, u) };
}

/** What a visitor without script or with reduced motion is given: the whole timeline, every label, every bar. */
export function staticState(timeline: Timeline, slots: number): SceneState {
  const base = sceneAt(timeline, slots, 1);
  const count = timeline.last - timeline.first + 1;
  const view = timeline.views[0] as readonly [number, number];
  const level = base.level.map((v, i) => (i + timeline.first === timeline.window.ledger || i + timeline.first === timeline.alarm?.ledger ? 1 : Math.max(v, BASE)));
  return {
    ...base,
    view,
    texts: Array.from({ length: slots }, () => ({ alpha: 1, shift: 0 })),
    level,
    accent: base.accent.map((_, i) => (i + timeline.first === timeline.window.ledger || i + timeline.first === timeline.alarm?.ledger ? 1 : 0)),
    built: Array.from({ length: count }, () => 1),
    labels: timeline.markers.map(() => 1),
    spans: timeline.spans.map(() => 0),
    rowAt: 0.3,
    row: 1,
    kept: 1,
    barsTop: 0.62,
    present: 1,
    frame: 1,
  };
}

// ---- where things sit, in pixels ----

/** A mono face's advance, as a fraction of its size: the labels are set in one. */
export const MONO_ADVANCE = 0.6;

export type Role = 'paper' | 'read' | 'muted' | 'accent' | 'ground';

export type Primitive =
  | { readonly kind: 'rect'; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly role: Role; /** 0 paper, 1 accent (for squares) */ readonly accent: number; readonly alpha: number; readonly outline: boolean }
  | { readonly kind: 'line'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly role: Role; readonly alpha: number }
  | { readonly kind: 'text'; readonly x: number; readonly y: number; readonly text: string; readonly size: number; readonly align: 'start' | 'middle' | 'end'; readonly role: Role; readonly alpha: number };

export interface LayoutOptions {
  readonly width: number;
  readonly height: number;
  /** the label size in pixels */
  readonly font: number;
  /** device pixels per css pixel, used to snap marks to whole device pixels when `snap` is on (the picture is at rest) */
  readonly ratio: number;
  readonly snap: boolean;
  /** true for the still picture: a label near an edge is moved inside it (its leader stays on the ledger); false while moving, when it fades out at the edge instead */
  readonly clampLabels?: boolean;
}

/** The label text size for a picture of this width. */
export const fontFor = (width: number): number => (width < 420 ? 12 : width < 640 ? 13 : 14.5);

export interface Tier {
  readonly side: 'up' | 'down';
  readonly level: number;
}

const labelWidth = (m: Marker, font: number): number => Math.max(m.name.length, m.number.length) * font * MONO_ADVANCE;

/**
 * Which tier each label sits in: above or below the row, and how far out. Computed for the picture's width at the widest view (every ledger
 * packed as close as it ever is), so that zooming in, which only moves marks apart, never makes two labels meet. A label is never crossed by
 * another's leader line, and no two labels in a tier touch.
 */
export function assignTiers(timeline: Timeline, width: number, font: number): readonly Tier[] {
  const view = timeline.views[0] as readonly [number, number];
  const pitch = width / (view[1] - view[0]);
  const xs = timeline.markers.map((m) => (m.ledger + 0.5 - view[0]) * pitch);
  const ws = timeline.markers.map((m) => labelWidth(m, font));
  const placed: { index: number; tier: Tier }[] = [];
  const GAP = font * 1.1;
  const LEADER = font * 0.5;
  const clash = (i: number, tier: Tier): boolean =>
    placed.some(({ index: j, tier: other }) => {
      const dx = Math.abs((xs[i] as number) - (xs[j] as number));
      if (other.side !== tier.side) return false;
      if (other.level === tier.level) return dx < ((ws[i] as number) + (ws[j] as number)) / 2 + GAP;
      // the farther one's leader passes the nearer one's label
      const farIsNew = tier.level > other.level;
      const nearWidth = farIsNew ? (ws[j] as number) : (ws[i] as number);
      return dx < nearWidth / 2 + LEADER;
    });
  const order = timeline.markers.map((_, i) => i).sort((a, b) => (xs[a] as number) - (xs[b] as number));
  let flip = 0;
  for (const i of order) {
    let chosen: Tier | undefined;
    for (let level = 1; level <= 4 && chosen === undefined; level++) {
      for (const side of (flip % 2 === 0 ? ['up', 'down'] : ['down', 'up']) as ('up' | 'down')[]) {
        const tier = { side, level };
        if (!clash(i, tier)) {
          chosen = tier;
          break;
        }
      }
    }
    const tier = chosen ?? { side: 'up' as const, level: 5 };
    placed.push({ index: i, tier });
    flip++;
  }
  const out: Tier[] = new Array(timeline.markers.length);
  for (const { index, tier } of placed) out[index] = tier;
  return out;
}

const snapTo = (v: number, ratio: number, on: boolean): number => (on ? Math.round(v * ratio) / ratio : v);

export interface Layout {
  readonly primitives: readonly Primitive[];
  readonly tiers: readonly Tier[];
  /** the squares' size and the row's vertical centre, for tests and the debug readout */
  readonly size: number;
  readonly rowY: number;
}

/** Every mark of the picture at a state, in pixels. Nothing here is rounded unless `snap` is on. */
export function layoutScene(timeline: Timeline, state: SceneState, options: LayoutOptions): Layout {
  const { width, height, font, ratio, snap, clampLabels = false } = options;
  const [a, b] = state.view;
  const pitch = width / (b - a);
  const centre = (ledger: number): number => (ledger + 0.5 - a) * pitch;
  const rowY = height * state.rowAt;
  const cap = height * 0.24;
  const size = Math.min(pitch * 0.8, cap);
  const lineH = font * 1.45;
  const tierH = lineH * 2 + font * 0.9;
  const tiers = assignTiers(timeline, width, font);
  const out: Primitive[] = [];
  const s = (v: number): number => snapTo(v, ratio, snap);
  // squares
  const count = timeline.last - timeline.first + 1;
  for (let i = 0; i < count; i++) {
    const cx = centre(timeline.first + i);
    if (cx + size / 2 < 0 || cx - size / 2 > width) continue;
    const alpha = (state.level[i] as number) * (state.built[i] as number) * state.row;
    if (alpha <= 0.002) continue;
    const accent = state.accent[i] as number;
    const x0 = s(cx - size / 2);
    const x1 = s(cx + size / 2);
    const y0 = s(rowY - size / 2);
    const y1 = s(rowY + size / 2);
    out.push({ kind: 'rect', x: x0, y: y0, w: x1 - x0, h: y1 - y0, role: 'paper', accent, alpha: accent > 0 ? Math.max(alpha, accent * (state.built[i] as number)) : alpha, outline: false });
  }
  // labels, in tiers
  const spanLane = 14;
  timeline.markers.forEach((m, j) => {
    const tier = tiers[j] as Tier;
    const w = labelWidth(m, font);
    const at = centre(m.ledger);
    const x = clampLabels ? Math.min(Math.max(at, w / 2 + 2), width - w / 2 - 2) : at;
    const fit = clampLabels ? 1 : smoothstep(0, font * 1.5, x - w / 2) * smoothstep(0, font * 1.5, width - (x + w / 2));
    const alpha = (state.labels[j] as number) * fit * state.row;
    if (alpha <= 0.002) return;
    const up = tier.side === 'up';
    const reach = size / 2 + 12 + (up ? spanLane : 0);
    const top = up ? rowY - reach - tier.level * tierH + (tierH - lineH * 2 - font * 0.9) : rowY + reach + (tier.level - 1) * tierH;
    const turned = m.ledger === timeline.alarm?.ledger || m.ledger === timeline.window.ledger ? (state.accent[m.ledger - timeline.first] as number) : 0;
    const nameRole: Role = turned > 0.5 ? 'accent' : 'read';
    out.push({ kind: 'text', x: s(x), y: s(top + font), text: m.name, size: font, align: 'middle', role: nameRole, alpha });
    out.push({ kind: 'text', x: s(x), y: s(top + font + lineH), text: m.number, size: font, align: 'middle', role: 'muted', alpha });
    // the leader runs from just clear of the label to just clear of the square
    const l1 = up ? top + lineH * 2 + font * 0.35 : rowY + size / 2 + 4;
    const l2 = up ? rowY - size / 2 - 4 : top - font * 0.2 - 2;
    if (l2 > l1) out.push({ kind: 'line', x1: s(at) + 0.5, y1: l1, x2: s(at) + 0.5, y2: l2, role: 'muted', alpha: alpha * 0.8 });
  });
  // spans: a bracket just above the squares, its text broken into the line
  timeline.spans.forEach((sp, j) => {
    const alpha = (state.spans[j] as number) * state.row;
    if (alpha <= 0.002) return;
    const x1 = centre(sp.from);
    const x2 = centre(sp.to);
    const y = rowY - size / 2 - 12 - spanLane / 2 + 2;
    const text = sp.text;
    const tw = text.length * font * MONO_ADVANCE + font;
    const mid = (x1 + x2) / 2;
    const gapA = Math.max(x1, mid - tw / 2);
    const gapB = Math.min(x2, mid + tw / 2);
    out.push({ kind: 'line', x1: s(x1), y1: y - 4, x2: s(x1), y2: y + 4, role: 'read', alpha });
    out.push({ kind: 'line', x1: s(x2), y1: y - 4, x2: s(x2), y2: y + 4, role: 'read', alpha });
    if (gapA > x1) out.push({ kind: 'line', x1: s(x1), y1: s(y) + 0.5, x2: s(gapA), y2: s(y) + 0.5, role: 'read', alpha });
    if (x2 > gapB) out.push({ kind: 'line', x1: s(gapB), y1: s(y) + 0.5, x2: s(x2), y2: s(y) + 0.5, role: 'read', alpha });
    if (tw < x2 - x1 + font * 4) out.push({ kind: 'text', x: s(mid), y: s(y + font * 0.35), text, size: font, align: 'middle', role: 'read', alpha });
  });
  // the bars at the end
  if (state.kept > 0.002) {
    const rows = timeline.kept.length;
    const nameW = Math.max(...timeline.kept.map((k) => k.name.length)) * font * MONO_ADVANCE + font * 0.8;
    const amountW = Math.max(...timeline.kept.map((k) => k.amount.length)) * font * MONO_ADVANCE;
    const top = height * state.barsTop;
    const bottom = height * 0.97;
    const rowH = (bottom - top) / rows;
    const barH = Math.min(rowH * 0.5, 26);
    const amountOnRight = width >= 520;
    const left = nameW;
    const right = amountOnRight ? width - amountW - font : width;
    const pitchBar = (right - left) / KEPT_SQUARES;
    const sq = Math.min(barH, pitchBar * 0.78);
    timeline.kept.forEach((k, r) => {
      const cy = top + rowH * r + rowH / 2;
      const alpha = state.kept;
      out.push({ kind: 'text', x: 0, y: s(cy + font * 0.35), text: k.name, size: font, align: 'start', role: 'read', alpha });
      for (let i = 0; i < KEPT_SQUARES; i++) {
        const x = left + i * pitchBar;
        out.push({ kind: 'rect', x: s(x), y: s(cy - sq / 2), w: s(sq), h: s(sq), role: i < k.filled ? 'paper' : 'muted', accent: 0, alpha: i < k.filled ? alpha : alpha * 0.9, outline: i >= k.filled });
      }
      if (amountOnRight) out.push({ kind: 'text', x: s(width), y: s(cy + font * 0.35), text: k.amount, size: font, align: 'end', role: 'read', alpha });
      else out.push({ kind: 'text', x: s(width), y: s(cy - sq / 2 - font * 0.45), text: k.amount, size: font, align: 'end', role: 'muted', alpha });
    });
  }
  return { primitives: out, tiers, size, rowY };
}
