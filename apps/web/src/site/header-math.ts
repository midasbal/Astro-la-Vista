// The header's pure parts: when the full header turns into the floating pill (and back), how the morph moves, and where Tab goes inside the open menu. Nothing here
// touches the page; site/header-scene.ts reads the scroll and writes the result.

/** Scrolling down past this many pixels turns the full header into the pill. */
export const PILL_ENTER_Y = 96;
/** Back at or above this many pixels the full header always returns. */
export const PILL_EXIT_Y = 40;
/** Scrolling up by this many pixels in one go brings the full header back, wherever the page is. */
export const PILL_UP_TRAVEL = 28;
/** The header does not change its mind again within this long (a wobble of the thumb or the wheel at the threshold cannot make it flicker). */
export const PILL_DWELL_MS = 320;

export type HeaderState = 'full' | 'pill';

/** The scroll travelled in one direction: the earlier travel plus this step if it goes the same way, otherwise just this step. */
export const travelAfter = (travel: number, dy: number): number => (dy === 0 ? travel : travel !== 0 && Math.sign(travel) === Math.sign(dy) ? travel + dy : dy);

/**
 * The state the header should be in: the pill once the page is past PILL_ENTER_Y and going down, the full header again after an upward run of PILL_UP_TRAVEL or back
 * near the top. A change is refused while the last one is younger than PILL_DWELL_MS, except the return to the very top, which is always allowed.
 */
export function nextHeaderState(was: HeaderState, y: number, travel: number, sinceChangeMs: number): HeaderState {
  if (y <= PILL_EXIT_Y) return 'full';
  if (sinceChangeMs < PILL_DWELL_MS) return was;
  if (was === 'full') return y > PILL_ENTER_Y && travel > 0 ? 'pill' : 'full';
  return travel <= -PILL_UP_TRAVEL ? 'full' : 'pill';
}

/** The pill's lower edge, in rem from the top of the window (its top gap 0.75 plus its height 3.25: chrome.css), and the full header's height. */
export const PILL_EDGE_REM = 4;
export const FULL_EDGE_REM = 4.5;
/** Once aside, the pill comes back only when the footer's top is this many pixels below its edge (so a wobble at the edge never makes it flicker). */
export const ASIDE_BACK_PX = 24;

/** Where the header's lower edge is, in pixels, for a root font size: the full header's or the pill's. */
export const asideEdge = (rootPx: number, fullHeader: boolean): number => (fullHeader ? FULL_EDGE_REM : PILL_EDGE_REM) * rootPx;

/**
 * Whether the header steps aside over the footer: it goes once the footer's top (its distance from the top of the window) reaches the header's lower edge, and it comes back only
 * when the footer's top is ASIDE_BACK_PX below that edge again. Between the two it stays as it was.
 */
export function nextAside(was: boolean, footerTop: number, edge: number): boolean {
  if (was) return footerTop <= edge + ASIDE_BACK_PX;
  return footerTop <= edge;
}

/** The morph's state: where it is (0 the full header, 1 the pill) and how fast it is moving. */
export interface Morph {
  readonly p: number;
  readonly v: number;
}
export const MORPH_REST_FULL: Morph = { p: 0, v: 0 };
/** Stiffness of the critically damped spring that carries the morph: about 0.45 s to settle, no overshoot, and a change of mind mid-way turns smoothly. */
export const MORPH_STIFFNESS = 120;

/** One step of the morph toward `target` (0 or 1). Critically damped, so it eases in and out and never overshoots; a long frame is capped. */
export function morphStep(m: Morph, target: number, dtMs: number): Morph {
  const dt = Math.min(dtMs, 32) / 1000;
  const k = MORPH_STIFFNESS;
  const c = 2 * Math.sqrt(k);
  const a = k * (target - m.p) - c * m.v;
  const v = m.v + a * dt;
  const p = m.p + v * dt;
  return { p: Math.min(1, Math.max(0, p)), v };
}
export const morphAtRest = (m: Morph, target: number): boolean => Math.abs(m.p - target) < 0.0015 && Math.abs(m.v) < 0.01;

/** Parts of the morph: the links fade out in the first part of it and the pill's name fades in in the last part. */
export const navOpacity = (p: number): number => Math.min(1, Math.max(0, 1 - p * 2.4));
export const pillOpacity = (p: number): number => Math.min(1, Math.max(0, (p - 0.45) * 2.2));

/**
 * Where Tab or Shift+Tab goes inside the open menu: the index to focus when the key would leave the menu (past the last control or before the first), otherwise null
 * (let the browser move on). With no controls at all, focus stays on the menu itself (-1).
 */
export function trapTarget(active: number, count: number, shift: boolean): number | null {
  if (count <= 0) return -1;
  if (active < 0 || active >= count) return shift ? count - 1 : 0;
  if (shift && active === 0) return count - 1;
  if (!shift && active === count - 1) return 0;
  return null;
}

/**
 * The state the header shows: the one the scroll asks for, except that while keyboard focus is inside the header it is the full header, so that the links can be reached by Tab.
 * When the focus leaves, the state the scroll asks for is shown again (it has been followed all along, with its own hysteresis).
 */
export const effectiveState = (fromScroll: HeaderState, keyboardFocusInside: boolean): HeaderState => (keyboardFocusInside ? 'full' : fromScroll);
