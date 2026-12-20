// The decisions of the scene that need no page: whether a line's letters sit where the traced outlines say, where the visitor ends up when the
// layout changes under them, whether the pinned stage can hold its two parts, and whether the stage is really pinned. Pure functions on numbers, so a
// test can read them; dissolve.ts feeds them what it measures.
import { GLYPHS, GLYPH_UPM, SPACE_ADVANCE } from './glyph-data.ts';

/** The advance of a letter in outline units, or undefined when there is no outline for it. */
export const advanceOf = (ch: string): number | undefined => (ch === ' ' ? SPACE_ADVANCE : GLYPHS[ch]?.a);

export interface Placed {
  readonly ch: string;
  /** the left edge of the letter as the page lays it out */
  readonly x: number;
}

export interface PitchReport {
  readonly ok: boolean;
  /** empty when ok, else the reason in words */
  readonly why: string;
  /** the distance from the first letter's left edge to the last one's, as the outlines' own widths say, and as measured */
  readonly expected: number;
  readonly actual: number;
  /** (actual - expected) / expected */
  readonly delta: number;
}

/**
 * Whether a line's letters sit where the outlines' own advances (plus the tracking) say they should, within `tolerance`. A heading set in a stand-in
 * face, or at another width, would not, and the squares would then be drawn over letters that are not those of the outlines.
 */
export function pitchReport(chars: readonly Placed[], fontSize: number, spacing: number, tolerance: number): PitchReport {
  const fail = (why: string, expected = 0, actual = 0): PitchReport => ({ ok: false, why, expected, actual, delta: expected > 0 ? (actual - expected) / expected : 0 });
  if (chars.length < 2) return fail('fewer than two letters');
  let expected = 0;
  for (let i = 0; i < chars.length - 1; i++) {
    const ch = (chars[i] as Placed).ch;
    const a = advanceOf(ch);
    if (a === undefined) return fail(`no outline for "${ch}"`);
    expected += (a / GLYPH_UPM) * fontSize + spacing;
  }
  const last = chars[chars.length - 1] as Placed;
  if (advanceOf(last.ch) === undefined) return fail(`no outline for "${last.ch}"`);
  const actual = last.x - (chars[0] as Placed).x;
  const delta = expected > 0 ? (actual - expected) / expected : 0;
  return Math.abs(delta) <= tolerance
    ? { ok: true, why: '', expected, actual, delta }
    : { ok: false, why: `letters are ${(delta * 100).toFixed(1)} percent off the traced widths (more than ${(tolerance * 100).toFixed(0)})`, expected, actual, delta };
}

/**
 * Where the scroll position should be after the scene's layout has changed height, so that the visitor sees what they saw. `y` is the scroll position
 * before, `sceneTop` the scene's top as a document position, `before` and `after` the scene's height before and after. A visitor whose window already
 * starts below the scene keeps their place by the whole difference (everything under the scene moved by it); one above or inside the scene is not
 * moved: for them the scene itself is what changed, and they see it from where they are.
 */
export function placeAfterSwitch(y: number, sceneTop: number, before: number, after: number): number {
  return y >= sceneTop + before ? Math.max(0, y + (after - before)) : y;
}

/**
 * Why the pinned stage cannot hold both parts, or undefined when it can. Heights are measured from the stage's top: the hero must end inside the
 * stage (its buttons are in it and cannot be reached otherwise), and so must the second section with its line and link.
 */
export function fitReason(heroBottom: number, revealBottom: number, stageHeight: number): string | undefined {
  if (heroBottom > stageHeight + 1) return `the hero is ${Math.round(heroBottom)} tall and the stage ${Math.round(stageHeight)}: its end would be cut off`;
  if (revealBottom > stageHeight + 1) return `the second section ends at ${Math.round(revealBottom)} and the stage at ${Math.round(stageHeight)}: its end would be cut off`;
  return undefined;
}

/** The room the story keeps free in the stage, in pixels: the story's composition must be at least this much shorter than the stage (the header's shadow, the stage's own edge). */
export const STORY_ROOM = 24;

export interface FitRow {
  readonly scene: string;
  /** the stage height this part needs, and the one it has */
  readonly need: number;
  readonly have: number;
  readonly ok: boolean;
}

/**
 * What each pinned part needs of the stage, and what the verdict is: the hero (its buttons are in it) and the recorded rescue (its composition plus STORY_ROOM). The second
 * section's own box is the whole stage by construction (it is laid over it), so it needs nothing of its own here. A part that has not been measured yet is left out.
 */
export function fitRows(stageHeight: number, heroBottom: number | undefined, storyHeight: number | undefined): FitRow[] {
  const row = (scene: string, need: number | undefined): FitRow[] => (need === undefined || !Number.isFinite(need) ? [] : [{ scene, need: Math.ceil(need), have: Math.round(stageHeight), ok: need <= stageHeight + 1 }]);
  return [...row('hero', heroBottom), ...row('recorded rescue', storyHeight === undefined ? undefined : storyHeight + STORY_ROOM)];
}

/** The smallest stage height at which every measured part fits, or undefined when nothing has been measured. */
export const smallestStage = (rows: readonly FitRow[]): number | undefined => (rows.length === 0 ? undefined : Math.max(...rows.map((r) => r.need)));

/**
 * Whether the stage is pinned as it should be. While the visitor is inside the pinned part (0 < p < 1) the stage's top must be at the top of the window;
 * anywhere else it is not asked to be. `tolerance` is in pixels.
 */
export function stickyState(on: boolean, p: number, stageTop: number, tolerance = 1.5): 'holds' | 'NOT HOLDING' | 'not in range' | 'not pinned' {
  if (!on) return 'not pinned';
  if (!(p > 0.001 && p < 0.999)) return 'not in range';
  return Math.abs(stageTop) <= tolerance ? 'holds' : 'NOT HOLDING';
}

/**
 * Whether the frame loop should run another frame: while the drawn value has not reached the scroll position, and for `hold` milliseconds after the
 * last scroll event, so that a final position is always drawn even if the last event was missed (a fling can end between two events).
 */
export function needsFrame(now: number, lastScrollAt: number, drawn: number, wanted: number, hold = 250): boolean {
  return drawn !== wanted || now - lastScrollAt < hold;
}

/** Which way the page is going: down, up, or - when it has not moved. */
export const directionOf = (before: number, after: number): 'down' | 'up' | '-' => (after > before ? 'down' : after < before ? 'up' : '-');
