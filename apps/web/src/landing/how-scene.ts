// Drives the "How it works" section. Without this (no script, reduced motion) the section is complete and still, and each scene shows its last frame.
// With it: the colour band behind the heading's key word is drawn in; each step comes in as a small sequence (its scene, its crimson number, the line after the
// number, its title, its text) by scroll position, so scrolling up takes it back; and each scene's loop runs only while the scene is on screen (and the tab is
// shown). Like the trust section it follows a smoothed copy of the scroll position. Everything is written through the CSSOM (opacity, transform, one custom
// property) or as a data attribute, never as a style attribute.
import { FOLLOW_MS, FOLLOW_TOUCH_MS, WIDE_QUERY, markState, windowProgress } from './trust-math.ts';
import { HOW_RISE, HOW_SLIDE, actionsState, stepsStacked, stepsWide } from './how-math.ts';
import type { StepState } from './how-math.ts';

const num = (x: number): string => (Math.round(x * 1000) / 1000).toString();

interface Step {
  root: HTMLElement;
  art: HTMLElement | null;
  index: HTMLElement | null;
  rule: HTMLElement | null;
  title: HTMLElement | null;
  text: HTMLElement | null;
}

export function startHow(section: HTMLElement): () => void {
  const list = section.querySelector<HTMLElement>('[data-how-steps]');
  const marks = [...section.querySelectorAll<HTMLElement>('[data-trust-mark]')];
  const steps: Step[] = [...section.querySelectorAll<HTMLElement>('[data-how-step]')].map((root) => ({
    root,
    art: root.querySelector<HTMLElement>('[data-how-art]'),
    index: root.querySelector<HTMLElement>('[data-how-index]'),
    rule: root.querySelector<HTMLElement>('[data-how-rule]'),
    title: root.querySelector<HTMLElement>('[data-how-title]'),
    text: root.querySelector<HTMLElement>('[data-how-text]'),
  }));
  const actions = section.querySelector<HTMLElement>('[data-how-actions]');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (list === null || steps.length === 0 || reduce.matches) return () => undefined;

  const wide = window.matchMedia(WIDE_QUERY);
  const touch = window.matchMedia('(pointer: coarse)');
  section.dataset.motion = 'on';

  const last = new Map<HTMLElement, string>();
  const move = (dy: number, scale = 1): string => (dy === 0 && scale === 1 ? '' : `translate3d(0, ${dy.toFixed(2)}px, 0)${scale === 1 ? '' : ` scale(${num(scale)})`}`);
  const write = (el: HTMLElement | null, opacity: number, transform: string): void => {
    if (el === null) return;
    const value = opacity >= 0.999 && transform === '' ? '' : `${num(opacity)}|${transform}`;
    if (last.get(el) === value) return;
    last.set(el, value);
    el.style.opacity = value === '' ? '' : num(opacity);
    el.style.transform = value === '' ? '' : transform;
  };
  const writeRule = (el: HTMLElement | null, v: number): void => {
    if (el === null) return;
    const value = v >= 0.999 ? '' : `scaleX(${num(v)})`;
    if (last.get(el) === value) return;
    last.set(el, value);
    el.style.transform = value;
  };
  const setVar = (el: HTMLElement, name: string, value: string): void => {
    if (last.get(el) === value) return;
    last.set(el, value);
    if (value === '') el.style.removeProperty(name);
    else el.style.setProperty(name, value);
  };

  const paintStep = (step: Step, s: StepState): void => {
    write(step.art, s.scene, move((1 - s.scene) * HOW_RISE));
    write(step.index, s.index, move((1 - s.index) * HOW_SLIDE));
    writeRule(step.rule, s.rule);
    write(step.title, s.title, move((1 - s.title) * HOW_SLIDE));
    write(step.text, s.text, move((1 - s.text) * HOW_SLIDE));
  };

  const viewHeight = (): number => window.innerHeight;
  const topOf = (el: HTMLElement, y: number): number => el.getBoundingClientRect().top + window.scrollY - y;

  function paint(y: number): void {
    const vh = viewHeight();
    const p = (el: HTMLElement): number => windowProgress(topOf(el, y), vh, el.offsetHeight);
    for (const mark of marks) setVar(mark, '--mark-p', markState(p(mark)) >= 0.999 ? '' : num(markState(p(mark))));
    // steps all in one row come in along one progress; otherwise (two columns, one column) each by its own position
    const first = (steps[0] as Step).root.getBoundingClientRect().top;
    const sideBySide = steps.length > 1 && steps.every((s) => Math.abs(s.root.getBoundingClientRect().top - first) < 4);
    const states = sideBySide ? stepsWide(p(list as HTMLElement), steps.length) : stepsStacked(steps.map((s) => p(s.root)));
    steps.forEach((step, i) => paintStep(step, states[i] as StepState));
    if (actions !== null) {
      const v = actionsState(p(actions));
      write(actions, v, move((1 - v) * HOW_RISE));
    }
  }

  // the drawn scroll position follows the real one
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

  // the loops: a scene runs while at least a fifth of it is on screen and the tab is shown, and stands still where it is otherwise
  const arts = steps.map((s) => s.art).filter((a): a is HTMLElement => a !== null);
  const seen = new Set<HTMLElement>();
  const apply = (): void => {
    for (const art of arts) art.dataset.live = seen.has(art) && !document.hidden ? 'on' : 'paused';
  };
  const watcher = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) seen.add(entry.target as HTMLElement);
        else seen.delete(entry.target as HTMLElement);
      }
      apply();
    },
    { threshold: 0.2 },
  );
  for (const art of arts) {
    art.dataset.live = 'paused';
    watcher.observe(art);
  }
  document.addEventListener('visibilitychange', apply);

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', onResize);
  wide.addEventListener('change', onResize);
  paint(cur);

  const onReduce = (): void => {
    if (reduce.matches) clear();
  };
  function clear(): void {
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    watcher.disconnect();
    document.removeEventListener('visibilitychange', apply);
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', onResize);
    wide.removeEventListener('change', onResize);
    reduce.removeEventListener('change', onReduce);
    for (const el of last.keys()) {
      el.style.opacity = '';
      el.style.transform = '';
      el.style.removeProperty('--mark-p');
    }
    for (const art of arts) delete art.dataset.live;
    last.clear();
    delete section.dataset.motion;
  }
  reduce.addEventListener('change', onReduce);
  return clear;
}
