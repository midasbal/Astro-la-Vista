// How the "How it works" section reveals itself, as pure functions of where its parts are on the screen (the page is not touched here). The heading is there
// from the start (only the colour band behind its key word is drawn). Each step comes in as a small sequence: its scene settles, its crimson number lands, the
// line after the number draws out toward the next step, then its title and its text. Beside each other (four columns, or two) the steps follow one another by
// position along one progress; one under the other each follows its own. Every value is a function of position alone, so scrolling back undoes it exactly.
import { phase } from './trust-math.ts';

/** How far a step's scene and text rise as they settle, in pixels. */
export const HOW_RISE = 18;
export const HOW_SLIDE = 10;

export interface StepState {
  scene: number;
  index: number;
  rule: number;
  title: number;
  text: number;
}

/** One step from its own progress (0 to 1). */
export function stepState(p: number): StepState {
  return { scene: phase(p, 0, 0.5), index: phase(p, 0.12, 0.25), rule: phase(p, 0.2, 0.45), title: phase(p, 0.3, 0.3), text: phase(p, 0.42, 0.34) };
}

/** Steps side by side: one progress for the row, each step starting a little after the one before it. */
export function stepsWide(p: number, count: number): StepState[] {
  const gap = count > 1 ? 0.5 / (count - 1) : 0;
  return Array.from({ length: count }, (_, i) => stepState(Math.min(1, Math.max(0, (p - gap * i) / 0.5))));
}

/** Steps one under the other: each by its own position. */
export const stepsStacked = (ps: readonly number[]): StepState[] => ps.map((p) => stepState(p));

/** The row of two buttons under the steps. */
export const actionsState = (p: number): number => phase(p, 0.1, 0.7);
