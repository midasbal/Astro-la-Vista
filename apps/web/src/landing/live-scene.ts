// Drives the live strip's reveal. Without this (no script, reduced motion) the strip is complete and still. With it: the colour block behind the heading's key word
// is drawn in, and the panel, each fact and the link come in by scroll position (scrolling up takes them back), following a smoothed copy of the scroll position
// like the other sections. Written through the CSSOM only (opacity, transform, one custom property), on elements React does not render children into the style of.
// The strip's own motion (a square joining, the row sliding) is the stylesheet's, and its reading of the chain is LiveFeed's.
import { FOLLOW_MS, FOLLOW_TOUCH_MS, markState, windowProgress } from './trust-math.ts';
import { LIVE_RISE, partState } from './live.ts';

const num = (x: number): string => (Math.round(x * 1000) / 1000).toString();

export function startLive(section: HTMLElement): () => void {
  const marks = [...section.querySelectorAll<HTMLElement>('[data-trust-mark]')];
  const parts = [...section.querySelectorAll<HTMLElement>('[data-live-part]')];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (parts.length === 0 || reduce.matches) return () => undefined;
  const touch = window.matchMedia('(pointer: coarse)');
  section.dataset.motion = 'on';

  const last = new Map<HTMLElement, string>();
  const write = (el: HTMLElement, v: number): void => {
    const value = v >= 0.999 ? '' : `${num(v)}`;
    if (last.get(el) === value) return;
    last.set(el, value);
    el.style.opacity = value;
    el.style.transform = value === '' ? '' : `translate3d(0, ${((1 - v) * LIVE_RISE).toFixed(2)}px, 0)`;
  };
  const setVar = (el: HTMLElement, name: string, value: string): void => {
    if (last.get(el) === value) return;
    last.set(el, value);
    if (value === '') el.style.removeProperty(name);
    else el.style.setProperty(name, value);
  };
  const topOf = (el: HTMLElement, y: number): number => el.getBoundingClientRect().top + window.scrollY - y;

  function paint(y: number): void {
    const vh = window.innerHeight;
    const p = (el: HTMLElement): number => windowProgress(topOf(el, y), vh, el.offsetHeight);
    for (const mark of marks) setVar(mark, '--mark-p', markState(p(mark)) >= 0.999 ? '' : num(markState(p(mark))));
    for (const part of parts) write(part, partState(p(part)));
  }

  let cur = window.scrollY;
  let frame = 0;
  let lastNow = 0;
  const tick = (now: number): void => {
    frame = 0;
    const dt = lastNow === 0 ? 16 : Math.min(64, now - lastNow);
    lastNow = now;
    const target = window.scrollY;
    const tau = touch.matches ? FOLLOW_TOUCH_MS : FOLLOW_MS;
    let next = cur + (target - cur) * (1 - Math.exp(-dt / tau));
    const lag = 0.4 * window.innerHeight;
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
  paint(cur);

  const onReduce = (): void => {
    if (reduce.matches) clear();
  };
  function clear(): void {
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', onResize);
    reduce.removeEventListener('change', onReduce);
    for (const el of last.keys()) {
      el.style.opacity = '';
      el.style.transform = '';
      el.style.removeProperty('--mark-p');
    }
    last.clear();
    delete section.dataset.motion;
  }
  reduce.addEventListener('change', onReduce);
  return clear;
}
