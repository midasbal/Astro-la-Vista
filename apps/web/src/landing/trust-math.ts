// How the trust section reveals itself, as pure functions of where its parts are on the screen. Nothing here touches the page.
// The card settles, then each line draws from its point on the card out to its label with a short stagger, then the label's text arrives; the "still
// trusting" block comes last. Every value is a function of position alone, so scrolling back undoes it exactly.
import { smootherstep } from './replay-math.ts';

/** The widths at which the labels stand beside the card (the stylesheet carries the same query; a test keeps the two equal). */
export const WIDE_QUERY = '(min-width: 64rem)';
/** How long the drawn scroll position takes to follow the real one, as for the hero (the page's other scroll-driven scene). */
export const FOLLOW_MS = 85;
export const FOLLOW_TOUCH_MS = 55;
/** How far a card rises as it settles and how far a label slides in, in pixels. */
export const RISE = 18;
export const SLIDE = 12;

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** How far along a part is between `delay` and `delay + span` of a run from 0 to 1, eased at both ends. */
export const phase = (p: number, delay: number, span: number): number => smootherstep(clamp01((p - delay) / span));

/**
 * How far through its reveal something is, from the top of its box: 0 while its top is at the bottom of the window (just below it), 1 once the whole
 * box is in view with room to spare (or, for a box taller than the window allows, once its top has risen to the top of the window), and eased
 * nowhere: the easing is in `phase`.
 */
export function windowProgress(top: number, viewHeight: number, height: number): number {
  const start = viewHeight * 0.94;
  const end = Math.min(start - viewHeight * 0.28, Math.max(viewHeight * 0.06, viewHeight * 0.92 - height));
  return clamp01((start - top) / (start - end));
}

export interface WideState {
  card: number;
  /** by the note's position in the markup */
  lines: number[];
  labels: number[];
  still: number;
}

/** One progress for the whole figure; `rank[i]` is where note i stands from the top of the figure (0 first), which sets the order the lines draw in. */
export function wideState(p: number, rank: readonly number[]): WideState {
  return {
    card: phase(p, 0, 0.3),
    lines: rank.map((r) => phase(p, 0.24 + 0.1 * r, 0.2)),
    labels: rank.map((r) => phase(p, 0.38 + 0.1 * r, 0.2)),
    still: phase(p, 0.62, 0.3),
  };
}

/** Stacked: the card by its own position, each note by its own, the block by its own. */
export function stackedState(pCard: number, pNotes: readonly number[], pStill: number): WideState {
  return { card: phase(pCard, 0, 0.7), lines: pNotes.map((p) => phase(p, 0, 0.5)), labels: pNotes.map((p) => phase(p, 0.3, 0.6)), still: phase(pStill, 0, 0.8) };
}
