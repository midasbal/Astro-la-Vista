// How the trust section reveals itself, as pure functions of where its parts are on the screen. Nothing here touches the page.
// The heading is there from the start (only the colour block behind its key word is drawn in, left to right). The card's frame is there too; its four parts
// appear one after another, each with its numbered tab, then each line draws out from its part with a fine easing and its end square lands, and then the
// note's number, title and text follow. The block of what is still trusted comes in as six cards, one after another. Every value is a function of
// position alone, so scrolling back undoes it exactly.
import { smootherstep } from './replay-math.ts';

/** The widths at which the labels stand beside the card (the stylesheet carries the same query; a test keeps the two equal). */
export const WIDE_QUERY = '(min-width: 64rem)';
/** How long the drawn scroll position takes to follow the real one, as for the hero (the page's other scroll-driven scene). */
export const FOLLOW_MS = 85;
export const FOLLOW_TOUCH_MS = 55;
/** How far a part rises as it settles, how far a label's text rises, and the size a landing square starts at. */
export const RISE = 14;
export const SLIDE = 10;
export const LAND_FROM = 0.2;
/** A box is whole and settled once its middle is this far down the window (before the section's own middle could reach the window's middle). */
export const SETTLED_AT = 0.62;

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** How far along a part is between `delay` and `delay + span` of a run from 0 to 1, eased at both ends. */
export const phase = (p: number, delay: number, span: number): number => smootherstep(clamp01((p - delay) / span));

/**
 * How far through its reveal something is, from the top of its box: 0 while its top is at the bottom of the window (just below it), and 1 once the box's
 * middle has risen to `SETTLED_AT` of the window's height (or, for a box too tall for that, once its top has risen to 6 percent), taking at least 28
 * percent of a window of scrolling. Easing is in `phase`.
 */
export function windowProgress(top: number, viewHeight: number, height: number): number {
  const start = viewHeight * 0.94;
  const end = Math.min(start - viewHeight * 0.28, Math.max(viewHeight * 0.06, viewHeight * SETTLED_AT - height / 2));
  return clamp01((start - top) / (start - end));
}

/**
 * How far the colour band behind a heading's key word is drawn, from the heading's own progress: it starts the moment the heading begins to come in
 * (before anything else of the section moves) and is drawn fast at first and slowly to its end, like a stroke, whole at 60 percent.
 */
export const markState = (p: number): number => {
  const t = clamp01(p / 0.6);
  return 1 - (1 - t) ** 3;
};

export interface FigureState {
  /** the card's parts, top to bottom */
  parts: number[];
  /** by the note's position in the markup: its tab on the card, its line, the square at the line's end, and the note's number, title and text */
  tags: number[];
  lines: number[];
  dots: number[];
  index: number[];
  title: number[];
  body: number[];
}

const noteSteps = (p: number, r: number, base: number): { dot: number; index: number; title: number; body: number } => ({
  dot: phase(p, base + 0.06 * r + 0.15, 0.08),
  index: phase(p, base + 0.14 + 0.06 * r, 0.12),
  title: phase(p, base + 0.18 + 0.06 * r, 0.14),
  body: phase(p, base + 0.24 + 0.06 * r, 0.16),
});

/** One progress for the whole figure; `rank[i]` is the card part note i points at (0 first from the top), which sets the order the lines draw in. */
export function wideState(p: number, rank: readonly number[]): FigureState {
  const BASE = 0.3;
  const steps = rank.map((r) => noteSteps(p, r, BASE));
  return {
    parts: [0, 1, 2, 3].map((k) => phase(p, 0.02 + 0.1 * k, 0.16)),
    tags: rank.map((r) => phase(p, 0.06 + 0.1 * r, 0.14)),
    lines: rank.map((r) => phase(p, BASE + 0.06 * r, 0.2)),
    dots: steps.map((s) => s.dot),
    index: steps.map((s) => s.index),
    title: steps.map((s) => s.title),
    body: steps.map((s) => s.body),
  };
}

/** Stacked: the card by its own position, each note by its own. */
export function stackedState(pCard: number, pNotes: readonly number[], rank: readonly number[]): FigureState {
  const parts = [0, 1, 2, 3].map((k) => phase(pCard, 0.04 * k, 0.4));
  return {
    parts,
    tags: rank.map((r) => parts[r] as number),
    lines: pNotes.map((p) => phase(p, 0, 0.4)),
    dots: pNotes.map((p) => phase(p, 0.3, 0.15)),
    index: pNotes.map((p) => phase(p, 0, 0.25)),
    title: pNotes.map((p) => phase(p, 0.15, 0.3)),
    body: pNotes.map((p) => phase(p, 0.3, 0.4)),
  };
}

/** The six dependency cards: one progress for the grid beside each other (one after another by position), or each card's own when stacked. */
export const depsWide = (p: number, count: number): number[] => Array.from({ length: count }, (_, i) => phase(p, 0.09 * i, 0.34));
export const depsStacked = (ps: readonly number[]): number[] => ps.map((p) => phase(p, 0, 0.6));
