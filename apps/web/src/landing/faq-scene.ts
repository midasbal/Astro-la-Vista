// The FAQ in the browser. Two things, both on top of a section that is complete and works without any of this (native details and summary):
// 1. The accordion: a click on a question row opens or closes its answer with a smooth height and opacity, through the item's data-state (closed, opening, open, closing)
//    and the stylesheet's transition; the details element's own `open` stays set while it closes, so the answer is there until it has gone. Several may be open at once.
//    With reduced motion the item changes at once. The section's data-enhanced marks that this is running, so the stylesheet's plain (no script) rules step aside.
// 2. The reveal: the colour block behind the heading's key word is drawn in and the items settle one after another as they come up the window (scrolling up takes
//    them back), following a smoothed copy of the scroll position like the other sections. Written through the CSSOM only (opacity, transform, one custom property).
import { FAQ_RISE, FAQ_SETTLE_MS, afterClick, itemState } from './faq.ts';
import type { ItemState } from './faq.ts';
import { FOLLOW_MS, FOLLOW_TOUCH_MS, markState, windowProgress } from './trust-math.ts';

const num = (x: number): string => (Math.round(x * 1000) / 1000).toString();
const asState = (value: string | undefined, open: boolean): ItemState => (value === 'closed' || value === 'opening' || value === 'open' || value === 'closing' ? value : open ? 'open' : 'closed');

function startAccordion(section: HTMLElement): () => void {
  const items = [...section.querySelectorAll<HTMLDetailsElement>('details[data-faq-item]')];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const timers = new Map<HTMLDetailsElement, number>();
  const set = (item: HTMLDetailsElement, state: ItemState): void => {
    item.dataset.state = state;
  };
  const cancel = (item: HTMLDetailsElement): void => {
    const timer = timers.get(item);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.delete(item);
  };
  /** Ends a close: the answer has gone, so the details element may close as well. */
  const finishClose = (item: HTMLDetailsElement): void => {
    cancel(item);
    if (asState(item.dataset.state, item.open) !== 'closing') return;
    item.open = false;
    set(item, 'closed');
  };

  function toggle(item: HTMLDetailsElement): void {
    const next = afterClick(asState(item.dataset.state, item.open));
    cancel(item);
    if (next === 'opening') {
      item.open = true;
      if (reduce.matches) {
        set(item, 'open');
        return;
      }
      set(item, 'opening');
      void item.getBoundingClientRect(); // the collapsed look is drawn once before the open one, so the change is a transition
      set(item, 'open');
      return;
    }
    if (reduce.matches) {
      item.open = false;
      set(item, 'closed');
      return;
    }
    set(item, 'closing');
    timers.set(item, window.setTimeout(() => finishClose(item), FAQ_SETTLE_MS));
  }

  const handlers = new Map<HTMLDetailsElement, { click: (e: Event) => void; end: (e: Event) => void; toggle: () => void }>();
  for (const item of items) {
    set(item, item.open ? 'open' : 'closed');
    const summary = item.querySelector('summary');
    const body = item.querySelector('.faq-body');
    if (summary === null || body === null) continue;
    const click = (event: Event): void => {
      event.preventDefault();
      toggle(item);
    };
    const end = (event: Event): void => {
      if (event.target === body && (event as TransitionEvent).propertyName === 'grid-template-rows') finishClose(item);
    };
    // opened by something other than a click (find in page, a link to the item): the item is simply open
    const opened = (): void => {
      if (item.open && asState(item.dataset.state, true) === 'closed') set(item, 'open');
    };
    summary.addEventListener('click', click);
    body.addEventListener('transitionend', end);
    item.addEventListener('toggle', opened);
    handlers.set(item, { click, end, toggle: opened });
  }
  section.dataset.enhanced = 'on';
  return () => {
    delete section.dataset.enhanced;
    for (const [item, h] of handlers) {
      cancel(item);
      item.querySelector('summary')?.removeEventListener('click', h.click);
      item.querySelector('.faq-body')?.removeEventListener('transitionend', h.end);
      item.removeEventListener('toggle', h.toggle);
      delete item.dataset.state;
    }
  };
}

function startReveal(section: HTMLElement): () => void {
  const marks = [...section.querySelectorAll<HTMLElement>('[data-trust-mark]')];
  const parts = [...section.querySelectorAll<HTMLElement>('.faq-label, .faq-intro, [data-faq-item]')];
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
    el.style.transform = value === '' ? '' : `translate3d(0, ${((1 - v) * FAQ_RISE).toFixed(2)}px, 0)`;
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
    for (const part of parts) write(part, itemState(p(part)));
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

export function startFaq(section: HTMLElement): () => void {
  const stopAccordion = startAccordion(section);
  const stopReveal = startReveal(section);
  return () => {
    stopReveal();
    stopAccordion();
  };
}
