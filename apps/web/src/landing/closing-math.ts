// The pure parts of the closing section and of the magnetic buttons: where each square of the orbit is for a given scroll progress, where the watcher's pupils look for a
// given pointer, how a button leans toward the cursor and springs back, and when the watcher blinks. Nothing here touches the page, and every function of position or
// pointer depends on nothing else (the orbit's slow drift is an argument), so scrolling back undoes the orbit exactly.
import { phase } from './trust-math.ts';

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

// ---- the orbit

export interface Ring {
  /** how many squares */
  readonly count: number;
  /** the ring's size as a share of the outer ring's */
  readonly scale: number;
  /** 1 turns with the scroll, -1 against it */
  readonly dir: 1 | -1;
  /** the square's side in px at the front of the ring */
  readonly size: number;
  /** a turn offset, so that the rings do not line up */
  readonly phase: number;
}
/** Two rings: the outer one (with the crimson square) and a lighter inner one that turns the other way. */
export const RINGS: readonly Ring[] = [
  { count: 64, scale: 1, dir: 1, size: 9, phase: 0 },
  { count: 40, scale: 0.86, dir: -1, size: 7, phase: 0.5 / 40 },
];
/** The crimson square: the first of the outer ring. */
export const HOT = { ring: 0, index: 0 } as const;
/** How far the rings turn over the whole of the section's pass through the window, in turns. */
export const TURN = 0.5;
/** The very slow drift, in turns per second (a full turn in about twelve minutes). */
export const DRIFT_TURNS_PER_SECOND = 1 / 720;
/** The ring's flattening: the ellipse's height as a share of what would make it a circle of its width. */
export const FLATTEN = 1;
/** How far beyond the content's box a square stays clear of it, and over how many px it fades in beyond that. */
export const CLEAR_MARGIN = 28;
export const CLEAR_FADE = 36;

export interface OrbitGeometry {
  /** the stage (the container's) half sizes, px */
  readonly halfW: number;
  readonly halfH: number;
  /** the content's half sizes (heading, sentence, watcher, button), px, about the same centre */
  readonly boxHalfW: number;
  readonly boxHalfH: number;
  /** a narrow screen: a larger ring than the screen, of which the arcs above and below the content show */
  readonly narrow: boolean;
}

export interface OrbitSquare {
  readonly ring: number;
  readonly index: number;
  /** the centre, px from the stage's centre */
  readonly x: number;
  readonly y: number;
  /** the side, px */
  readonly size: number;
  readonly opacity: number;
  readonly hot: boolean;
}

/** The radii of the outer ring: as tall as the stage allows, and about twice as wide as the content (on a narrow screen wider than the screen, so that only arcs above and below show). */
export function ringRadii(g: OrbitGeometry): { rx: number; ry: number } {
  const ry = Math.max(40, g.halfH - 16) * FLATTEN;
  const rx = g.narrow ? g.halfW * 1.5 : Math.min(g.halfW - 20, Math.max(g.boxHalfW * 1.9, g.boxHalfW + 140));
  return { rx, ry };
}

/** How clear of the content's box a point is: 0 inside the margin around it, 1 further than the fade distance beyond it. */
export function clearOf(x: number, y: number, boxHalfW: number, boxHalfH: number): number {
  const dx = Math.abs(x) - (boxHalfW + CLEAR_MARGIN);
  const dy = Math.abs(y) - (boxHalfH + CLEAR_MARGIN);
  if (dx < 0 && dy < 0) return 0;
  return clamp01(Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) / CLEAR_FADE);
}

/** The ring's squares at a scroll progress (0 as the section comes in at the bottom of the window, 1 as it leaves at the top) and a drift in turns. */
export function orbit(progress: number, drift: number, g: OrbitGeometry, rings: readonly Ring[] = RINGS): OrbitSquare[] {
  const { rx, ry } = ringRadii(g);
  const turn = TURN * clamp01(progress) + drift;
  const arrive = phase(clamp01(progress), 0, 0.32);
  const out: OrbitSquare[] = [];
  rings.forEach((ring, r) => {
    for (let i = 0; i < ring.count; i++) {
      const theta = 2 * Math.PI * (i / ring.count + ring.phase + ring.dir * turn);
      const x = rx * ring.scale * Math.cos(theta);
      const y = ry * ring.scale * Math.sin(theta);
      // the lower half of the ring is the near side: a little larger and brighter; the upper half is the far side
      const depth = (Math.sin(theta) + 1) / 2;
      const hot = r === HOT.ring && i === HOT.index;
      const base = hot ? 1 : 0.3 + 0.6 * depth ** 1.1;
      const size = ring.size * (0.7 + 0.5 * depth) * (hot ? 1.35 : 1);
      out.push({ ring: r, index: i, x, y, size, opacity: base * arrive * clearOf(x, y, g.boxHalfW, g.boxHalfH), hot });
    }
  });
  return out;
}

// ---- the watcher

export interface Pt {
  readonly x: number;
  readonly y: number;
}
export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}
/** The distance from a point to a rectangle, 0 inside it. */
export const distanceToRect = (p: Pt, r: Rect): number => Math.hypot(Math.max(r.left - p.x, 0, p.x - (r.left + r.width)), Math.max(r.top - p.y, 0, p.y - (r.top + r.height)));
/** How near the pointer must be to the button for the watcher to look at it, px. */
export const NEAR_BUTTON = 110;
/** Where the pupils rest when the watcher looks at the button (a little below centre, as the button is below it): a share of the travel. */
export const REST_ON_BUTTON: Pt = { x: 0, y: 0.75 };

/**
 * Where the pupils look, as a share of their travel in each direction (-1 to 1): towards the pointer, further the further it is; at the button when the pointer is
 * near it; at rest (on the button) when there is no pointer.
 */
export function gaze(pointer: Pt | undefined, eye: Pt, button: Rect | undefined): Pt {
  if (pointer === undefined) return REST_ON_BUTTON;
  if (button !== undefined && distanceToRect(pointer, button) <= NEAR_BUTTON) {
    const cx = button.left + button.width / 2 - eye.x;
    const cy = button.top + button.height / 2 - eye.y;
    const d = Math.hypot(cx, cy) || 1;
    return { x: (cx / d) * 0.7, y: Math.max(0.55, (cy / d) * 0.9) };
  }
  const dx = pointer.x - eye.x;
  const dy = pointer.y - eye.y;
  const d = Math.hypot(dx, dy);
  if (d < 1) return { x: 0, y: 0 };
  const reach = 1 - Math.exp(-d / 180);
  return { x: (dx / d) * reach, y: (dy / d) * reach };
}

/** Where the pupils look on a touch screen: down as the page is scrolled down, up as it is scrolled up, and back on the button when it stops. `idleMs` is the time since the last scroll. */
export function touchGaze(direction: -1 | 0 | 1, idleMs: number): Pt {
  const hold = 700;
  const back = clamp01((idleMs - hold) / 500);
  const lookY = direction === 0 ? REST_ON_BUTTON.y : direction * 0.8;
  return { x: 0, y: lookY + (REST_ON_BUTTON.y - lookY) * back };
}

/** One step of a soft follow: the pupil moves a share of the way to its target, the same however long the frame was. */
export const follow = (current: number, target: number, dtMs: number, tauMs: number): number => current + (target - current) * (1 - Math.exp(-dtMs / tauMs));

/** The time between one blink and the next, in ms, from the blink's number (2.6 to 6 s, in no regular order). */
export const blinkGap = (n: number): number => 2600 + ((Math.imul(n + 1, 2654435761) >>> 0) % 3400);
export const BLINK_MS = 170;
/** How much of the eye is open, from 1 to a sliver and back, `ms` after a blink began (1 once it is over). */
export const eyeOpen = (ms: number): number => (ms <= 0 || ms >= BLINK_MS ? 1 : 1 - 0.92 * Math.sin((Math.PI * ms) / BLINK_MS));

// ---- the magnetic button

export interface Magnet {
  /** how far past the button's edge the pull reaches, px */
  readonly radius: number;
  /** how much of the distance from the button's centre to the pointer the button leans */
  readonly pull: number;
  /** the most the button moves, px */
  readonly max: number;
  /** the label moves this much less than the button (it is moved back by this share of the button's move) */
  readonly labelBack: number;
}
export const MAGNET: Magnet = { radius: 96, pull: 0.3, max: 11, labelBack: 0.35 };

/** Where the button wants to be for a pointer: towards it, inside the radius only, never further than `max`, and nowhere (0, 0) with no pointer. */
export function magnetTarget(pointer: Pt | undefined, rect: Rect, m: Magnet = MAGNET): Pt {
  if (pointer === undefined) return { x: 0, y: 0 };
  const d = distanceToRect(pointer, rect);
  if (d >= m.radius) return { x: 0, y: 0 };
  const s = 1 - d / m.radius;
  const strength = s * s * (3 - 2 * s);
  const dx = pointer.x - (rect.left + rect.width / 2);
  const dy = pointer.y - (rect.top + rect.height / 2);
  const len = Math.hypot(dx * m.pull * strength, dy * m.pull * strength);
  const k = len > m.max ? m.max / len : 1;
  return { x: dx * m.pull * strength * k, y: dy * m.pull * strength * k };
}
/** How far the label is moved against the button's lean, so that it moves a little less than the button. */
export const labelOffset = (button: Pt, m: Magnet = MAGNET): Pt => ({ x: -button.x * m.labelBack, y: -button.y * m.labelBack });

export interface SpringState {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}
export const SPRING_REST: SpringState = { x: 0, y: 0, vx: 0, vy: 0 };
export const SPRING = { stiffness: 190, damping: 17 } as const;
/** One step of a spring towards a target (a little under critical damping: it settles with a hint of overshoot). The step is capped so a slow frame cannot throw it. */
export function springStep(s: SpringState, target: Pt, dtMs: number): SpringState {
  const dt = Math.min(dtMs, 32) / 1000;
  const ax = SPRING.stiffness * (target.x - s.x) - SPRING.damping * s.vx;
  const ay = SPRING.stiffness * (target.y - s.y) - SPRING.damping * s.vy;
  const vx = s.vx + ax * dt;
  const vy = s.vy + ay * dt;
  return { x: s.x + vx * dt, y: s.y + vy * dt, vx, vy };
}
/** Whether a spring has come to rest on its target (so the frame loop can stop and the transform can be cleared). */
export const springAtRest = (s: SpringState, target: Pt): boolean => Math.abs(s.x - target.x) < 0.03 && Math.abs(s.y - target.y) < 0.03 && Math.abs(s.vx) < 0.05 && Math.abs(s.vy) < 0.05;
export { clamp };
