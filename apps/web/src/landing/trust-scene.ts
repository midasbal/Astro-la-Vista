// Drives the trust section's reveal. Without this (no script, reduced motion) the section is complete and still: the page's own styles show every part.
// With it: the colour block behind each heading's key word is drawn in; the card's parts appear one after another; each line draws out from its part and
// its end square lands, and the note's number, title and text follow; the six dependency cards settle one after another. It follows the scroll position,
// not the clock, so scrolling up takes it back. Like the hero, it follows a smoothed copy of the scroll position, so a thumb's fling does not make it
// jump. Everything is written through the CSSOM (opacity, transform, one custom property), never as a style attribute.
import { FOLLOW_MS, FOLLOW_TOUCH_MS, LAND_FROM, RISE, SLIDE, WIDE_QUERY, depsStacked, depsWide, markState, stackedState, wideState, windowProgress } from './trust-math.ts';
import type { FigureState } from './trust-math.ts';

interface Note {
  root: HTMLElement;
  rule: HTMLElement | null;
  dot: HTMLElement | null;
  index: HTMLElement | null;
  title: HTMLElement | null;
  body: HTMLElement | null;
  rank: number;
}

const num = (x: number): string => (Math.round(x * 1000) / 1000).toString();

export function startTrust(section: HTMLElement): () => void {
  const figure = section.querySelector<HTMLElement>('[data-trust-figure]');
  const card = section.querySelector<HTMLElement>('[data-trust-card]');
  const parts = [...section.querySelectorAll<HTMLElement>('[data-trust-part]')];
  const marks = [...section.querySelectorAll<HTMLElement>('[data-trust-mark]')];
  const notes: Note[] = [...section.querySelectorAll<HTMLElement>('[data-trust-note]')].map((root, i) => ({
    root,
    rule: root.querySelector<HTMLElement>('[data-trust-rule]'),
    dot: root.querySelector<HTMLElement>('[data-trust-dot]'),
    index: root.querySelector<HTMLElement>('[data-trust-index]'),
    title: root.querySelector<HTMLElement>('[data-trust-title]'),
    body: root.querySelector<HTMLElement>('[data-trust-body]'),
    rank: Number(root.dataset.rank ?? i),
  }));
  const tags = notes.map((_, i) => section.querySelector<HTMLElement>(`[data-trust-tag="${i}"]`));
  const deps = section.querySelector<HTMLElement>('[data-trust-deps]');
  const depItems = [...section.querySelectorAll<HTMLElement>('[data-trust-dep]')];
  const check = section.querySelector<HTMLElement>('[data-trust-check]');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (figure === null || card === null || parts.length === 0 || notes.length === 0 || reduce.matches) return () => undefined;

  const wide = window.matchMedia(WIDE_QUERY);
  const touch = window.matchMedia('(pointer: coarse)');
  section.dataset.motion = 'on';

  const last = new Map<HTMLElement, string>();
  const move = (dx: number, dy: number, scale = 1): string => (dx === 0 && dy === 0 && scale === 1 ? '' : `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)${scale === 1 ? '' : ` scale(${num(scale)})`}`);
  /** Opacity and transform of one element; a complete value clears both, so the final state is the stylesheet's own. */
  const write = (el: HTMLElement | null | undefined, opacity: number, transform: string): void => {
    if (el === null || el === undefined) return;
    const value = opacity >= 0.999 && transform === '' ? '' : `${num(opacity)}|${transform}`;
    if (last.get(el) === value) return;
    last.set(el, value);
    el.style.opacity = value === '' ? '' : num(opacity);
    el.style.transform = value === '' ? '' : transform;
  };
  const setVar = (el: HTMLElement, name: string, value: string): void => {
    if (last.get(el) === value) return;
    last.set(el, value);
    if (value === '') el.style.removeProperty(name);
    else el.style.setProperty(name, value);
  };

  function paintFigure(s: FigureState): void {
    parts.forEach((part, k) => {
      const v = s.parts[k] ?? 0;
      for (const el of part.querySelectorAll<HTMLElement>('dt, dd')) write(el, v, move(0, (1 - v) * RISE));
    });
    notes.forEach((n, i) => {
      const line = s.lines[i] ?? 0;
      if (n.rule !== null) {
        const value = line >= 0.999 ? '' : `scaleX(${num(line)})`;
        if (last.get(n.rule) !== value) {
          last.set(n.rule, value);
          n.rule.style.transform = value;
        }
      }
      const tag = tags[i];
      const t = s.tags[i] ?? 0;
      write(tag, t, move(0, 0, LAND_FROM + (1 - LAND_FROM) * t));
      const d = s.dots[i] ?? 0;
      write(n.dot, d, move(0, 0, LAND_FROM + (1 - LAND_FROM) * d));
      const ix = s.index[i] ?? 0;
      const ti = s.title[i] ?? 0;
      const bo = s.body[i] ?? 0;
      write(n.index, ix, move(0, (1 - ix) * SLIDE));
      write(n.title, ti, move(0, (1 - ti) * SLIDE));
      write(n.body, bo, move(0, (1 - bo) * SLIDE));
    });
  }

  const viewHeight = (): number => window.innerHeight;
  const topOf = (el: HTMLElement, y: number): number => el.getBoundingClientRect().top + window.scrollY - y;

  function paint(y: number): void {
    const vh = viewHeight();
    const p = (el: HTMLElement): number => windowProgress(topOf(el, y), vh, el.offsetHeight);
    for (const mark of marks) setVar(mark, '--mark-p', markState(p(mark)) >= 0.999 ? '' : num(markState(p(mark))));
    const rank = notes.map((n) => n.rank);
    paintFigure(wide.matches ? wideState(p(figure as HTMLElement), rank) : stackedState(p(card as HTMLElement), notes.map((n) => p(n.root)), rank));
    if (deps !== null) {
      const v = wide.matches ? depsWide(p(deps), depItems.length) : depsStacked(depItems.map((el) => p(el)));
      depItems.forEach((el, i) => write(el, v[i] ?? 0, move(0, (1 - (v[i] ?? 0)) * RISE)));
    }
    if (check !== null) {
      const c = wide.matches ? p(check) : p(check);
      const v = Math.min(1, Math.max(0, (c - 0.1) / 0.7));
      write(check, v, move(0, (1 - v) * RISE));
    }
  }

  // the drawn scroll position follows the real one
  let cur = window.scrollY;
  let target = cur;
  let frame = 0;
  let lastNow = 0;
  const tick = (now: number): void => {
    frame = 0;
    const dt = lastNow === 0 ? 16 : Math.min(64, now - lastNow);
    lastNow = now;
    target = window.scrollY;
    const tau = touch.matches ? FOLLOW_TOUCH_MS : FOLLOW_MS;
    let next = cur + (target - cur) * (1 - Math.exp(-dt / tau));
    const lag = 0.4 * viewHeight();
    if (next < target - lag) next = target - lag;
    if (next > target + lag) next = target + lag;
    cur = Math.abs(target - next) < 0.4 ? target : next;
    paint(cur);
    if (cur !== target) frame = requestAnimationFrame(tick);
    else lastNow = 0;
  };
  const schedule = (): void => {
    if (frame === 0) frame = requestAnimationFrame(tick);
  };
  const onResize = (): void => {
    last.clear();
    cur = window.scrollY;
    schedule();
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', onResize);
  wide.addEventListener('change', onResize);
  paint(cur);

  const clear = (): void => {
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', onResize);
    wide.removeEventListener('change', onResize);
    reduce.removeEventListener('change', onReduce);
    for (const el of last.keys()) {
      el.style.opacity = '';
      el.style.transform = '';
      el.style.removeProperty('--mark-p');
    }
    for (const n of notes) if (n.rule !== null) n.rule.style.transform = '';
    last.clear();
    delete section.dataset.motion;
  };
  const onReduce = (): void => {
    if (reduce.matches) clear();
  };
  reduce.addEventListener('change', onReduce);
  return clear;
}
