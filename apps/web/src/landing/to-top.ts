// The back-to-top button's pure parts: when it shows, how far down the page the visitor is, and the eased scroll to the top (its duration, its position at a time).
// Nothing here touches the page.
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** The button shows once the visitor is a window below the top (past the hero) and hides again a little before that, so it does not flicker at the edge. */
export function topVisible(scrollY: number, viewHeight: number, wasVisible: boolean): boolean {
  return scrollY > viewHeight * (wasVisible ? 0.8 : 1);
}

/** How far down the page the visitor is, 0 at the top and 1 at the bottom. */
export function pageProgress(scrollY: number, docHeight: number, viewHeight: number): number {
  const room = docHeight - viewHeight;
  return room <= 0 ? 0 : clamp01(scrollY / room);
}

/** The shortest and the longest the scroll to the top takes, in ms: however far it is, it does not take longer than the cap. */
export const TOP_MIN_MS = 380;
export const TOP_MAX_MS = 1100;
export const scrollDuration = (distance: number): number => Math.min(TOP_MAX_MS, Math.max(TOP_MIN_MS, TOP_MIN_MS + Math.abs(distance) * 0.09));

/** Ease in and out along a sine: the gentlest of the usual curves (its fastest speed is about one and a half times the average), kind to the pinned scenes that follow the scroll. */
export const scrollEase = (t: number): number => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(t));

/** Where the page is `elapsed` ms into a scroll from `from` to the top over `duration` ms. */
export const scrollAt = (from: number, elapsed: number, duration: number): number => from * (1 - scrollEase(duration <= 0 ? 1 : elapsed / duration));
