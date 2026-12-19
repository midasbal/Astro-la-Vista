// The magnetic buttons: a link marked data-magnetic leans toward the cursor when the cursor comes within a small radius of it, and springs back when the cursor leaves; its
// label (a span marked data-magnetic-label) moves a little less than the button. Only on a fine pointer that can hover, and not with reduced motion: nowhere else is anything
// moved. Keyboard focus is unaffected (focus never moves the button). The pointer listener runs only while one of the buttons is on screen; the frame loop only while one is
// away from rest; the writes are one transform on the button and one on its label.
import { MAGNET, SPRING_REST, labelOffset, magnetTarget, springAtRest, springStep } from './closing-math.ts';
import type { Pt, SpringState } from './closing-math.ts';

interface Item {
  readonly el: HTMLElement;
  readonly label: HTMLElement | null;
  spring: SpringState;
  target: Pt;
}

export function startMagnetic(root: ParentNode = document): () => void {
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const els = [...root.querySelectorAll<HTMLElement>('[data-magnetic]')];
  if (els.length === 0 || !fine.matches || reduce.matches) return () => undefined;
  const items: Item[] = els.map((el) => ({ el, label: el.querySelector<HTMLElement>('[data-magnetic-label]'), spring: SPRING_REST, target: { x: 0, y: 0 } }));
  const onScreen = new Set<Item>();
  let pointer: Pt | undefined;
  let frame = 0;
  let lastNow = 0;
  let listening = false;

  const write = (item: Item): void => {
    const s = item.spring;
    const rest = Math.abs(s.x) < 0.02 && Math.abs(s.y) < 0.02;
    item.el.style.transform = rest ? '' : `translate3d(${s.x.toFixed(2)}px, ${s.y.toFixed(2)}px, 0)`;
    if (item.label !== null) {
      const l = labelOffset(s, MAGNET);
      item.label.style.transform = rest ? '' : `translate3d(${l.x.toFixed(2)}px, ${l.y.toFixed(2)}px, 0)`;
    }
  };
  const tick = (now: number): void => {
    frame = 0;
    const dt = lastNow === 0 ? 16 : now - lastNow;
    lastNow = now;
    let busy = false;
    for (const item of items) {
      const box = item.el.getBoundingClientRect();
      // the rectangle the button has at rest: the one measured, less the lean it has now
      const rect = { left: box.left - item.spring.x, top: box.top - item.spring.y, width: box.width, height: box.height };
      item.target = onScreen.has(item) ? magnetTarget(pointer, rect, MAGNET) : { x: 0, y: 0 };
      item.spring = springAtRest(item.spring, item.target) && item.target.x === 0 && item.target.y === 0 ? SPRING_REST : springStep(item.spring, item.target, dt);
      write(item);
      if (item.spring !== SPRING_REST || item.target.x !== 0 || item.target.y !== 0) busy = true;
    }
    if (busy) frame = requestAnimationFrame(tick);
    else lastNow = 0;
  };
  const schedule = (): void => {
    if (frame === 0) frame = requestAnimationFrame(tick);
  };
  const onMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    pointer = { x: e.clientX, y: e.clientY };
    schedule();
  };
  const onLeave = (e: MouseEvent): void => {
    if (e.relatedTarget === null) {
      pointer = undefined;
      schedule();
    }
  };
  const listen = (on: boolean): void => {
    if (on === listening) return;
    listening = on;
    const add = on ? window.addEventListener.bind(window) : window.removeEventListener.bind(window);
    add('pointermove', onMove as EventListener, { passive: true } as AddEventListenerOptions);
    add('mouseout', onLeave as EventListener);
  };
  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const item = items.find((i) => i.el === entry.target);
      if (item === undefined) continue;
      if (entry.isIntersecting) onScreen.add(item);
      else onScreen.delete(item);
    }
    listen(onScreen.size > 0);
    schedule(); // an item that has gone off screen springs back to rest
  });
  for (const item of items) watcher.observe(item.el);

  return () => {
    watcher.disconnect();
    listen(false);
    if (frame !== 0) cancelAnimationFrame(frame);
    for (const item of items) {
      item.el.style.transform = '';
      if (item.label !== null) item.label.style.transform = '';
    }
  };
}
