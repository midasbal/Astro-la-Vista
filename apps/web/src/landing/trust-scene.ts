// Drives the trust section's reveal. Without this (no script, reduced motion) the section is complete and still: the page's own styles show every part.
// With it, the card settles (a small rise and a fade), each line draws from the card out to its label, and the label's text fades in after its line.
// It follows the scroll position, not the clock, so scrolling up takes it back. Like the hero, it follows a smoothed copy of the scroll position, so a
// thumb's fling does not make it jump. Everything is written through the CSSOM (opacity and transform on the parts), never as a style attribute.
import { FOLLOW_MS, FOLLOW_TOUCH_MS, RISE, SLIDE, WIDE_QUERY, stackedState, wideState, windowProgress } from './trust-math.ts';
import type { WideState } from './trust-math.ts';

interface Note {
  root: HTMLElement;
  rule: HTMLElement | null;
  dot: HTMLElement | null;
  text: HTMLElement | null;
  tag: HTMLElement | null;
  side: 'left' | 'right';
  rank: number;
}

const num = (x: number): string => (Math.round(x * 1000) / 1000).toString();

export function startTrust(section: HTMLElement): () => void {
  const figure = section.querySelector<HTMLElement>('[data-trust-figure]');
  const card = section.querySelector<HTMLElement>('[data-trust-card]');
  const still = section.querySelector<HTMLElement>('[data-trust-still]');
  const notes: Note[] = [...section.querySelectorAll<HTMLElement>('[data-trust-note]')].map((root, i) => ({
    root,
    rule: root.querySelector<HTMLElement>('[data-trust-rule]'),
    dot: root.querySelector<HTMLElement>('[data-trust-dot]'),
    text: root.querySelector<HTMLElement>('[data-trust-text]'),
    tag: section.querySelector<HTMLElement>(`[data-trust-tag="${i}"]`),
    side: root.dataset.side === 'right' ? 'right' : 'left',
    rank: Number(root.dataset.rank ?? i),
  }));
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (figure === null || card === null || still === null || notes.length === 0 || reduce.matches) return () => undefined;

  const wide = window.matchMedia(WIDE_QUERY);
  const touch = window.matchMedia('(pointer: coarse)');
  section.dataset.motion = 'on';

  const last = new Map<HTMLElement, string>();
  const write = (el: HTMLElement | null, opacity: number, transform: string): void => {
    if (el === null) return;
    const value = opacity >= 0.999 && transform === '' ? '' : `${num(opacity)}|${transform}`;
    if (last.get(el) === value) return;
    last.set(el, value);
    if (value === '') {
      el.style.opacity = '';
      el.style.transform = '';
    } else {
      el.style.opacity = num(opacity);
      el.style.transform = transform;
    }
  };
  const move = (dx: number, dy: number): string => (dx === 0 && dy === 0 ? '' : `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`);

  function paint(s: WideState): void {
    write(card, s.card, move(0, (1 - s.card) * RISE));
    notes.forEach((n, i) => {
      const line = s.lines[i] ?? 0;
      const label = s.labels[i] ?? 0;
      // the line grows from the card outward (its box sets the side it grows from); the stacked layout draws it from the badge towards the title
      if (n.rule !== null) {
        const value = line >= 0.999 ? '' : `scaleX(${num(line)})`;
        if (last.get(n.rule) !== value) {
          last.set(n.rule, value);
          n.rule.style.transform = value;
        }
      }
      write(n.dot, line > 0.02 ? 1 : 0, '');
      write(n.tag, line > 0.02 ? 1 : 0, '');
      const away = n.side === 'left' ? SLIDE : -SLIDE;
      write(n.text, label, move(wide.matches ? (1 - label) * away : 0, wide.matches ? 0 : (1 - label) * 8));
    });
    write(still, s.still, move(0, (1 - s.still) * RISE));
  }

  const viewHeight = (): number => window.innerHeight;
  const topOf = (el: HTMLElement, y: number): number => el.getBoundingClientRect().top + window.scrollY - y;

  function state(y: number): WideState {
    const vh = viewHeight();
    if (wide.matches) {
      const p = windowProgress(topOf(figure as HTMLElement, y), vh, (figure as HTMLElement).offsetHeight);
      return wideState(p, notes.map((n) => n.rank));
    }
    const p = (el: HTMLElement): number => windowProgress(topOf(el, y), vh, el.offsetHeight);
    return stackedState(p(card as HTMLElement), notes.map((n) => p(n.root)), p(still as HTMLElement));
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
    paint(state(cur));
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
  paint(state(cur));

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
