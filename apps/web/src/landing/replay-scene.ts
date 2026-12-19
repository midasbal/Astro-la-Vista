// The browser side of the landing's replay section: pins the section while the visitor scrolls through it, and draws the step texts and the timeline for
// the scroll position. The arithmetic is in replay-math.ts (pure, tested). Like the hero's dissolve (dissolve.ts), what is on screen is a pure function of
// the scroll progress: every frame writes every value, nothing is skipped because the last frame wrote the same, and a touch screen draws the scroll
// position itself. Styles are set only through the CSSOM (element.style.setProperty); the picture's geometry is set as SVG attributes, which are not styles.
import { progressOf, scrollAt } from './dissolve-math.ts';
import { debugNotes } from './debug-bus.ts';
import { layoutScene, sceneAt } from './replay-math.ts';
import type { Layout, Timeline } from './replay-math.ts';
import { needsFrame, placeAfterSwitch } from './scene-logic.ts';
import { viewWidth } from './viewport.ts';

export const REPLAY_SETTINGS = {
  /** the section is not pinned on a screen smaller than this */
  minWidth: 320,
  minHeight: 480,
  /** the whole section's fit: the content must be at least this much shorter than the stage (pixels of air) */
  air: 4,
} as const;

const r = (n: number): string => String(Math.round(n * 100) / 100);

export interface ReplayOptions {
  readonly debug?: boolean;
}

/** Starts the pinned scroll on the section. Returns a function that stops it and leaves the plain layout. */
export function startReplay(scene: HTMLElement, timeline: Timeline, steps: number, options: ReplayOptions = {}): () => void {
  const stage = scene.querySelector<HTMLElement>('.replay-stage');
  const grid = scene.querySelector<HTMLElement>('.replay-grid');
  const svg = scene.querySelector<SVGSVGElement>('svg[data-timeline]');
  const items = [...scene.querySelectorAll<HTMLElement>('[data-step]')];
  const ticks = [...scene.querySelectorAll<HTMLElement>('[data-tick]')];
  if (stage === null || grid === null || svg === null || items.length !== steps) return () => undefined;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const squares = [...svg.querySelectorAll<SVGRectElement>('rect[data-sq]')];
  const labelGroups = [...svg.querySelectorAll<SVGGElement>('g[data-label]')];
  const spanGroups = [...svg.querySelectorAll<SVGGElement>('g[data-span]')];
  const barGroups = [...svg.querySelectorAll<SVGGElement>('g[data-bar]')];
  const rowGroup = svg.querySelector<SVGGElement>('g[data-row]');
  if (rowGroup === null || squares.length !== timeline.last - timeline.first + 1 || labelGroups.length !== timeline.markers.length || spanGroups.length !== timeline.spans.length || barGroups.length !== timeline.kept.length) {
    return () => undefined;
  }

  let on = false;
  let building = false;
  let stopped = false;
  let width = 0;
  let height = 0;
  let raf = 0;
  let lastScrollAt = -1e9;
  let failedAt = '';
  let state: 'waiting' | 'on' | 'off' = 'waiting';
  let reason = 'not tried yet';
  let frames = 0;
  let ticks_ = 0;
  let lastP = 0;
  let lastStep = 0;
  let lastView: readonly [number, number] = timeline.views[0] as readonly [number, number];
  let lastFrameMs: number | undefined;

  const progress = (): number => {
    const rect = scene.getBoundingClientRect();
    return progressOf(rect.top, rect.height, stage.offsetHeight);
  };

  /** Draws the scene at progress p: every text, square, label, bar and tick, from the one pure state. */
  function paint(p: number): void {
    const started = performance.now();
    const state_ = sceneAt(timeline, steps, p);
    items.forEach((li, i) => {
      const a = state_.text[i] ?? 0;
      li.style.setProperty('opacity', a.toFixed(3));
      li.dataset.on = a > 0.5 ? '1' : '';
    });
    ticks.forEach((tick, i) => tick.style.setProperty('opacity', (0.25 + 0.75 * (state_.text[i] ?? 0)).toFixed(3)));
    const layout = layoutScene(timeline, state_, width, height);
    apply(layout);
    lastP = p;
    lastStep = state_.step;
    lastView = state_.view;
    frames++;
    lastFrameMs = performance.now() - started;
  }

  function apply(layout: Layout): void {
    rowGroup?.setAttribute('opacity', r(layout.rowOpacity));
    squares.forEach((rect, i) => {
      const box = layout.squares[i];
      if (box === undefined) return;
      rect.setAttribute('x', r(box.x));
      rect.setAttribute('y', r(box.y));
      rect.setAttribute('width', r(box.size));
      rect.setAttribute('height', r(box.size));
      rect.setAttribute('opacity', r(box.opacity));
    });
    labelGroups.forEach((g, i) => {
      const box = layout.labels[i];
      if (box === undefined) return;
      g.setAttribute('opacity', r(box.opacity));
      const line = g.querySelector('line');
      line?.setAttribute('x1', r(box.leaderX));
      line?.setAttribute('x2', r(box.leaderX));
      line?.setAttribute('y1', r(box.leaderTop));
      line?.setAttribute('y2', r(box.leaderBottom));
      const name = g.querySelector('[data-name]');
      name?.setAttribute('x', r(box.x));
      name?.setAttribute('y', r(box.y + layout.fontSize));
      name?.setAttribute('font-size', r(layout.fontSize));
      const num = g.querySelector('[data-num]');
      num?.setAttribute('x', r(box.x));
      num?.setAttribute('y', r(box.y + layout.fontSize * 2.3));
      num?.setAttribute('font-size', r(layout.fontSize));
    });
    spanGroups.forEach((g, i) => {
      const box = layout.spans[i];
      if (box === undefined) return;
      g.setAttribute('opacity', r(box.opacity));
      const line = g.querySelector('line');
      line?.setAttribute('x1', r(box.x1));
      line?.setAttribute('x2', r(box.x2));
      line?.setAttribute('y1', r(box.lineY));
      line?.setAttribute('y2', r(box.lineY));
      const text = g.querySelector('text');
      text?.setAttribute('x', r(box.textX));
      text?.setAttribute('y', r(box.textY));
      text?.setAttribute('font-size', r(layout.fontSize));
    });
    barGroups.forEach((g, row) => {
      const box = layout.bars[row];
      if (box === undefined) return;
      g.setAttribute('opacity', r(box.opacity));
      const name = g.querySelector('text');
      name?.setAttribute('x', r(box.labelX));
      name?.setAttribute('y', r(box.labelY));
      name?.setAttribute('font-size', r(layout.fontSize));
      g.querySelectorAll('rect').forEach((rect, i) => {
        const sq = box.squares[i];
        if (sq === undefined) return;
        rect.setAttribute('x', r(sq.x));
        rect.setAttribute('y', r(sq.y));
        rect.setAttribute('width', r(sq.size));
        rect.setAttribute('height', r(sq.size));
      });
    });
  }

  /** Sizes the drawing to the pixels it is shown at (one unit is one pixel, so the labels keep a readable size). False when it is too small to be read. */
  function size(): boolean {
    const w = svg?.clientWidth ?? 0;
    const h = svg?.clientHeight ?? 0;
    if (!(w >= 200 && h >= 150)) return false;
    width = w;
    height = h;
    svg?.setAttribute('viewBox', `0 0 ${r(w)} ${r(h)}`);
    return true;
  }

  /** Why the section cannot be pinned on this screen, or undefined. */
  function problem(): string | undefined {
    if (motion.matches) return 'reduced motion is on: the system asks for less movement';
    const w = viewWidth();
    if (w < REPLAY_SETTINGS.minWidth || window.innerHeight < REPLAY_SETTINGS.minHeight) return `the screen, ${Math.round(w)} wide by ${window.innerHeight} high, is smaller than ${REPLAY_SETTINGS.minWidth} by ${REPLAY_SETTINGS.minHeight}`;
    return undefined;
  }
  /** Whether the pinned stage can hold the whole of the grid (the head, the tallest step, the picture), measured in the pinned layout. */
  function fits(): string | undefined {
    const stageHeight = stage?.clientHeight ?? 0;
    const need = grid?.getBoundingClientRect().height ?? 0;
    if (need > stageHeight - REPLAY_SETTINGS.air) return `the section is ${Math.round(need)} tall and the stage ${Math.round(stageHeight)}: its end would be cut off`;
    if (!size()) return 'the drawing would be smaller than 200 by 150';
    return undefined;
  }

  function switchLayout(to: 'on' | 'off'): void {
    if (scene.dataset.replay === to) return;
    const root = document.documentElement;
    const y = window.scrollY;
    const top = y + scene.getBoundingClientRect().top;
    const before = scene.offsetHeight;
    root.style.setProperty('overflow-anchor', 'none');
    scene.dataset.replay = to;
    const after = scene.offsetHeight;
    const next = placeAfterSwitch(y, top, before, after);
    if (Math.abs(next - y) >= 1) window.scrollTo(0, next);
    requestAnimationFrame(() => root.style.removeProperty('overflow-anchor'));
  }

  function repaint(): void {
    if (on) paint(progress());
  }
  function tick(now: number): void {
    raf = 0;
    if (!on) return;
    ticks_++;
    paint(progress());
    if (needsFrame(now, lastScrollAt, 0, 0)) schedule();
  }
  function schedule(): void {
    if (raf === 0 && on) raf = requestAnimationFrame(tick);
  }

  function attempt(force = false): void {
    if (on || building || stopped) return;
    const key = `${viewWidth()}x${window.innerHeight}`;
    if (!force && failedAt === key) return;
    const why = problem();
    if (why !== undefined) {
      state = 'off';
      reason = why;
      return;
    }
    building = true;
    state = 'waiting';
    reason = 'the pinned layout is being measured';
    switchLayout('on');
    requestAnimationFrame(() => {
      building = false;
      if (stopped) return;
      const bad = problem() ?? fits();
      if (bad !== undefined) {
        failedAt = key;
        return void disable(bad);
      }
      on = true;
      state = 'on';
      reason = 'running';
      repaint();
    });
  }
  function disable(why: string): void {
    on = false;
    if (raf !== 0) cancelAnimationFrame(raf);
    raf = 0;
    switchLayout('off');
    items.forEach((li) => {
      li.style.removeProperty('opacity');
      delete li.dataset.on;
    });
    ticks.forEach((tick) => tick.style.removeProperty('opacity'));
    state = 'off';
    reason = why;
  }

  const onScroll = (): void => {
    lastScrollAt = performance.now();
    schedule();
  };
  const onViewport = (): void => {
    if (!on) return;
    const bad = problem() ?? fits();
    if (bad !== undefined) {
      failedAt = `${viewWidth()}x${window.innerHeight}`;
      return void disable(bad);
    }
    repaint();
  };
  const onMotion = (): void => (motion.matches ? disable('reduced motion is on: the system asks for less movement') : attempt(true));
  let resizeTimer = 0;
  const resizer = new ResizeObserver(() => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => (on ? onViewport() : attempt()), 100);
  });
  // a keyboard user who tabs to the links at the end is taken to where they show
  const onFocus = (): void => {
    if (on && lastP < 0.94) window.scrollTo({ top: scrollAt(window.scrollY + scene.getBoundingClientRect().top, scene.offsetHeight, stage.offsetHeight, 1) });
  };
  const links = [...scene.querySelectorAll<HTMLElement>('.story-end a')];

  resizer.observe(stage);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onViewport);
  window.visualViewport?.addEventListener('resize', onViewport);
  motion.addEventListener('change', onMotion);
  links.forEach((a) => a.addEventListener('focus', onFocus));
  let readout = 0;
  if (options.debug === true) {
    const note = (): void => {
      const s = sceneAt(timeline, steps, lastP);
      const shown = items.map((li) => Number(getComputedStyle(li).opacity).toFixed(2)).join(' ');
      debugNotes.set('story', {
        tab: `story ${state === 'on' ? 'ON' : state === 'off' ? 'OFF' : 'WAITING'} s${lastStep + 1}`,
        body: `STORY: ${state.toUpperCase()}${state === 'on' ? '' : ` (${reason})`}\nlayout ${scene.dataset.replay ?? '-'}; progress ${progress().toFixed(3)} (drawn ${lastP.toFixed(3)}); step ${lastStep + 1} of ${steps}, local ${s.local.toFixed(2)}\nview ${lastView[0].toFixed(1)} to ${lastView[1].toFixed(1)}; picture ${Math.round(width)} by ${Math.round(height)}\nframes ${frames}; ticks ${ticks_}; last frame ${lastFrameMs === undefined ? '-' : lastFrameMs.toFixed(2)} ms\nstep text opacity as the browser reports it: ${shown}`,
      });
    };
    note();
    readout = window.setInterval(note, 250);
  }
  void document.fonts.ready.then(() => attempt());
  attempt(true);

  return () => {
    stopped = true;
    window.clearTimeout(resizeTimer);
    window.clearInterval(readout);
    debugNotes.delete('story');
    resizer.disconnect();
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onViewport);
    window.visualViewport?.removeEventListener('resize', onViewport);
    motion.removeEventListener('change', onMotion);
    links.forEach((a) => a.removeEventListener('focus', onFocus));
    disable('stopped');
  };
}
