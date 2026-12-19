// The arithmetic of the dissolve: where the scroll is, which squares there are, where each goes and how big it is at each moment.
// Pure functions on numbers and typed arrays (no page, no canvas), so a test can read them and the page only draws what they return.
// Scrolling back is the same arithmetic run the other way: a frame is a function of the progress p alone.

export const clamp01 = (v: number): number => (v > 1 ? 1 : v > 0 ? v : 0);
/** 0 below a, 1 above b, a smooth S between. */
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * How far the visitor is through the pinned part, 0 to 1. runTop is the top of the tall section relative to the window (its
 * getBoundingClientRect().top), runHeight its height and stageHeight the height of the sticky stage inside it. The stage is pinned while
 * runTop is at or above 0 and the section's bottom has not yet reached the stage's bottom, a distance of runHeight minus stageHeight.
 */
export function progressOf(runTop: number, runHeight: number, stageHeight: number): number {
  const distance = runHeight - stageHeight;
  if (!(distance > 0)) return 0;
  return clamp01(-runTop / distance);
}

/** The scroll position (document y) at which the dissolve has progress p, given the section's top as a document y. */
export const scrollAt = (runDocTop: number, runHeight: number, stageHeight: number, p: number): number => runDocTop + clamp01(p) * (runHeight - stageHeight);

/** One cell of a grid laid over a heading: its top left corner in pixels. */
export interface Cell {
  readonly x: number;
  readonly y: number;
}

/**
 * The cells of a size-`cell` grid (anchored at the raster's top left) that a drawing covers: `alpha` is one byte per pixel, width by height,
 * and a cell is taken when the mean of 3 by 3 samples inside it is at least `cover` (0 to 1) of full. The cells come back in reading order
 * by column then row. `ox` and `oy` are added to every corner (where the raster sits on the stage).
 */
export function sampleCells(alpha: ArrayLike<number>, width: number, height: number, cell: number, ox = 0, oy = 0, cover = 0.5): Cell[] {
  const cells: Cell[] = [];
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      let sum = 0;
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          const px = Math.min(width - 1, Math.floor((c + (i + 0.5) / 3) * cell));
          const py = Math.min(height - 1, Math.floor((r + (j + 0.5) / 3) * cell));
          sum += (alpha[py * width + px] ?? 0) / 255;
        }
      }
      if (sum / 9 >= cover) cells.push({ x: ox + c * cell, y: oy + r * cell });
    }
  }
  return cells;
}

/** A small seeded generator, so that the same page always makes the same scatter. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The settings of the motion. */
export interface Params {
  /** the share of the progress in which the real heading gives way to the squares, and in which the squares give way to the real heading */
  readonly crossIn: number;
  readonly crossOut: readonly [number, number];
  /** when pieces start to move: between `first` and `first + spread` of the progress, in a wave from left to right with a little noise */
  readonly first: number;
  readonly spread: number;
  /** where the last piece lands, as a share of the progress (the rest is the hold before the real heading takes over) */
  readonly lastLanding: number;
  /** the gap between squares in flight, as a share of the square's size (0 when they sit in the headings) */
  readonly gap: number;
  /** how far a piece strays from the straight line at the middle of its trip, as a share of the stage's width and height */
  readonly scatterX: number;
  readonly scatterY: number;
}
export const PARAMS: Params = { crossIn: 0.04, crossOut: [0.94, 0.99], first: 0.04, spread: 0.2, lastLanding: 0.92, gap: 0.18, scatterX: 0.06, scatterY: 0.05 };

/** The squares of the heading, each with a start and an end, and how it behaves in between. All arrays have `count` entries. */
export interface Plan {
  readonly count: number;
  readonly sx: Float32Array;
  readonly sy: Float32Array;
  readonly dx: Float32Array;
  readonly dy: Float32Array;
  readonly ss: number;
  readonly ds: number;
  readonly delay: Float32Array;
  readonly jx: Float32Array;
  readonly jy: Float32Array;
  /** 1 where the square starts in an accent word of the first heading (it turns to paper on the way) */
  readonly accent: Uint8Array;
  /** the one square that stays accent and lands in the accent word of the second heading, or -1 */
  readonly windowIndex: number;
}

const byColumn = (a: Cell, b: Cell): number => a.x - b.x || a.y - b.y;

/**
 * Pairs the squares of two headings line by line. Within a line both lists are put in reading order and matched by rank, so the left of a line
 * goes to the left of the other line; when one line has more cells than the other, some squares share a place at one end (they sit on each other
 * there, and part on the way). `srcAccent[l]` says whether line l of the first heading is in the accent. `windowAt` is the centre of the accent
 * word in the second heading: the square that lands nearest to it (among those that start in the accent, if any) is the window.
 */
export function makePlan(
  srcLines: readonly (readonly Cell[])[],
  dstLines: readonly (readonly Cell[])[],
  srcSize: number,
  dstSize: number,
  srcAccent: readonly boolean[],
  windowAt: { readonly x: number; readonly y: number } | undefined,
  params: Params = PARAMS,
  seed = 7,
): Plan {
  // when the two headings have a different number of lines, each is taken as one line
  const same = srcLines.length === dstLines.length;
  const sl = same ? srcLines : [srcLines.flat()];
  const dl = same ? dstLines : [dstLines.flat()];
  const sa = same ? srcAccent : [false];
  const pairs: { s: Cell; d: Cell; accent: boolean; rank: number }[] = [];
  let widest = 1;
  for (const line of dl) for (const c of line) widest = Math.max(widest, c.x);
  sl.forEach((src, l) => {
    const dst = [...(dl[l] ?? [])].sort(byColumn);
    const from = [...src].sort(byColumn);
    if (from.length === 0 || dst.length === 0) return;
    const n = Math.max(from.length, dst.length);
    for (let i = 0; i < n; i++) {
      const s = from[Math.floor((i * from.length) / n)] as Cell;
      const d = dst[Math.floor((i * dst.length) / n)] as Cell;
      pairs.push({ s, d, accent: sa[l] === true, rank: i / n });
    }
  });
  const count = pairs.length;
  const plan = {
    count,
    sx: new Float32Array(count),
    sy: new Float32Array(count),
    dx: new Float32Array(count),
    dy: new Float32Array(count),
    ss: srcSize,
    ds: dstSize,
    delay: new Float32Array(count),
    jx: new Float32Array(count),
    jy: new Float32Array(count),
    accent: new Uint8Array(count),
    windowIndex: -1,
  };
  const random = seeded(seed);
  let best = Infinity;
  pairs.forEach((p, i) => {
    plan.sx[i] = p.s.x;
    plan.sy[i] = p.s.y;
    plan.dx[i] = p.d.x;
    plan.dy[i] = p.d.y;
    // a wave across the heading (by where the square lands) with a little noise, so the heading does not move as one sheet
    plan.delay[i] = params.first + params.spread * (0.75 * clamp01(p.d.x / widest) + 0.25 * random());
    plan.jx[i] = (random() * 2 - 1) * params.scatterX;
    plan.jy[i] = (random() * 2 - 1) * params.scatterY;
    plan.accent[i] = p.accent ? 1 : 0;
    if (windowAt !== undefined) {
      const dist = Math.hypot(p.d.x + dstSize / 2 - windowAt.x, p.d.y + dstSize / 2 - windowAt.y) + (p.accent ? 0 : 1e6);
      if (dist < best) {
        best = dist;
        plan.windowIndex = i;
      }
    }
  });
  return plan;
}

/** The squares at one moment, ready to draw: position and size of each, and its colour step (0 accent to `steps` paper). */
export interface Frame {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly size: Float32Array;
  readonly mix: Uint8Array;
}
export const COLOUR_STEPS = 7;
export const newFrame = (count: number): Frame => ({ x: new Float32Array(count), y: new Float32Array(count), size: new Float32Array(count), mix: new Uint8Array(count) });

/** How much of the canvas is shown, 0 to 1: it fades in as the real first heading fades out, and out as the second comes in. */
export const canvasAlpha = (p: number, params: Params = PARAMS): number => smoothstep(0, params.crossIn, p) * (1 - smoothstep(params.crossOut[0], params.crossOut[1], p));
/** How much of the real first heading is shown, 1 at rest and 0 once the squares have taken over. */
export const sourceAlpha = (p: number, params: Params = PARAMS): number => 1 - smoothstep(0, params.crossIn, p);
/** How much of the real second heading is shown. */
export const targetAlpha = (p: number, params: Params = PARAMS): number => smoothstep(params.crossOut[0], params.crossOut[1], p);

/**
 * Fills `out` with the squares at progress p. `width` and `height` are the stage's size (the scatter is a share of them).
 * A square's trip runs from its delay to its delay plus the common length, eased; at the middle it strays by its scatter; its size goes from the
 * first heading's to the second's; it parts from its neighbours a little while it travels and closes up again where it lands.
 */
export function fillFrame(plan: Plan, p: number, width: number, height: number, out: Frame, params: Params = PARAMS): void {
  const length = params.lastLanding - (params.first + params.spread);
  for (let i = 0; i < plan.count; i++) {
    const t = clamp01((p - (plan.delay[i] as number)) / length);
    const e = t * t * (3 - 2 * t);
    const bump = Math.sin(Math.PI * t);
    const size = (plan.ss + (plan.ds - plan.ss) * e) * (1 - params.gap * smoothstep(0, 0.2, t) * (1 - smoothstep(0.8, 1, t)));
    const cx = plan.sx[i] as number + ((plan.dx[i] as number) - (plan.sx[i] as number)) * e;
    const cy = plan.sy[i] as number + ((plan.dy[i] as number) - (plan.sy[i] as number)) * e;
    const nominal = plan.ss + (plan.ds - plan.ss) * e;
    // the square keeps its centre where the cell's centre is, so a smaller square sits in the middle of its cell
    out.x[i] = cx + (nominal - size) / 2 + bump * (plan.jx[i] as number) * width;
    out.y[i] = cy + (nominal - size) / 2 + bump * (plan.jy[i] as number) * height;
    out.size[i] = size;
    out.mix[i] = i === plan.windowIndex ? 0 : plan.accent[i] === 1 ? Math.round(COLOUR_STEPS * smoothstep(0, 0.5, t)) : COLOUR_STEPS;
  }
}

/**
 * Everything that decides what the visitor sees at progress p, as one pure function: how much of the real first heading, of the hero's other
 * parts, of the real second heading and of its line shows, how much of the canvas shows, and the phase. It holds no state: the same p gives the
 * same answer going down, going up, on the first frame after a build and on the thousandth, and the page writes all of it on every frame.
 */
export interface Visibility {
  readonly src: number;
  readonly rest: number;
  readonly dst: number;
  readonly late: number;
  readonly canvas: number;
  readonly phase: 'hero' | 'moving' | 'reveal';
}
export function visibilityAt(p: number, params: Params = PARAMS): Visibility {
  const q = clamp01(p);
  return {
    src: sourceAlpha(q, params),
    rest: 1 - smoothstep(0, 0.08, q),
    dst: targetAlpha(q, params),
    late: smoothstep(params.crossOut[0], 1, q),
    canvas: canvasAlpha(q, params),
    phase: q < 0.06 ? 'hero' : q >= params.crossOut[0] ? 'reveal' : 'moving',
  };
}
