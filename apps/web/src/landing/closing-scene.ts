// The closing section in the browser: the orbit of ledger squares, the watcher and the reveal. The section is complete and still without any of this (the orbit is an
// empty, decorative box that the script fills; the watcher is a drawn figure at rest). With it:
//  - the orbit turns with the scroll position (a function of the section's progress through the window, so scrolling back undoes it) plus a very slow drift;
//  - the watcher's pupils follow the pointer inside their sockets with a soft follow, look at the button when the pointer is near it, and blink now and then; on a touch
//    screen they follow the scroll direction and come back to the button; with reduced motion they rest, centred, and nothing moves at all;
//  - the heading's colour block is drawn in and the parts settle as they come up the window.
// Everything is written through the CSSOM (transform, opacity and one custom property). Listeners and the frame loop run only while the section is on screen.
import { BLINK_MS, DRIFT_TURNS_PER_SECOND, RINGS, blinkGap, eyeOpen, follow, gaze, orbit, touchGaze } from './closing-math.ts';
import type { OrbitGeometry, Pt } from './closing-math.ts';
import { phase, FOLLOW_MS, FOLLOW_TOUCH_MS, markState, windowProgress } from './trust-math.ts';

const RISE = 14;
const num = (x: number): string => (Math.round(x * 1000) / 1000).toString();
const NARROW_QUERY = '(max-width: 47.99rem)';

export function startClosing(section: HTMLElement): () => void {
  const orbitEl = section.querySelector<HTMLElement>('[data-closing-orbit]');
  const inner = section.querySelector<HTMLElement>('.closing-inner');
  const watcher = section.querySelector<HTMLElement>('[data-closing-watcher]');
  const button = section.querySelector<HTMLElement>('.closing-actions .button');
  const marks = [...section.querySelectorAll<HTMLElement>('[data-trust-mark]')];
  const parts = [...section.querySelectorAll<HTMLElement>('[data-closing-part]')];
  if (orbitEl === null || inner === null) return () => undefined;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const touch = window.matchMedia('(pointer: coarse)');
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
  const narrow = window.matchMedia(NARROW_QUERY);

  // ---- the orbit's squares: created here, so that the served page carries nothing but an empty box
  const squares: HTMLElement[] = [];
  for (const [r, ring] of RINGS.entries()) {
    for (let i = 0; i < ring.count; i++) {
      const sq = document.createElement('i');
      sq.className = 'closing-sq';
      if (r === 0 && i === 0) sq.dataset.hot = '';
      orbitEl.appendChild(sq);
      squares.push(sq);
    }
  }
  // the last value written to each element's property, so that nothing is written twice
  const last = new Map<HTMLElement, string>();
  const written = new Map<HTMLElement, { transform?: string; opacity?: string }>();
  const put = (el: HTMLElement, prop: 'transform' | 'opacity', value: string): void => {
    const now = written.get(el) ?? {};
    if (now[prop] === value) return;
    now[prop] = value;
    written.set(el, now);
    el.style[prop] = value;
  };

  // ---- geometry: measured when the layout changes, never per frame
  let geometry: OrbitGeometry = { halfW: 300, halfH: 200, boxHalfW: 120, boxHalfH: 90, narrow: false };
  const measure = (): void => {
    const stage = section.getBoundingClientRect();
    const cx = stage.left + stage.width / 2;
    const cy = stage.top + stage.height / 2;
    let boxHalfW = 0;
    let boxHalfH = 0;
    for (const el of inner.querySelectorAll<HTMLElement>('.closing-label, .closing-heading, .closing-sentence, .closing-watcher, .closing-actions')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      boxHalfW = Math.max(boxHalfW, Math.abs(r.left - cx), Math.abs(r.right - cx));
      boxHalfH = Math.max(boxHalfH, Math.abs(r.top - cy), Math.abs(r.bottom - cy));
    }
    geometry = { halfW: stage.width / 2, halfH: stage.height / 2, boxHalfW, boxHalfH, narrow: narrow.matches };
  };

  // ---- the watcher
  const signal = watcher?.querySelector<HTMLElement>('.watcher-window') ?? null;
  const eyes = watcher === null ? [] : [...watcher.querySelectorAll<HTMLElement>('.watcher-eye')];
  const pupils = eyes.map((e) => e.querySelector<HTMLElement>('.watcher-pupil')).filter((p): p is HTMLElement => p !== null);
  const travelOf = (eye: HTMLElement, pupil: HTMLElement): number => Math.max(0, (eye.offsetWidth - pupil.offsetWidth) / 2 - 0.5);
  let pointer: Pt | undefined;
  let lastScrollY = window.scrollY;
  let scrollDir: -1 | 0 | 1 = 0;
  let lastScrollAt = -1e9;
  const look = { x: 0, y: 0.75 };
  let blinkN = 0;
  let blinkStart = -1e9;
  let nextBlink = 0;

  function paintWatcher(now: number, dt: number): void {
    if (watcher === null || eyes.length === 0) return;
    let target: Pt;
    if (reduce.matches) target = { x: 0, y: 0 };
    else if (fine.matches) {
      const b = button?.getBoundingClientRect();
      const r = b === undefined ? undefined : { left: b.left, top: b.top, width: b.width, height: b.height };
      const e = eyes[0]?.getBoundingClientRect();
      const eye = e === undefined ? { x: 0, y: 0 } : { x: e.left + e.width / 2, y: e.top + e.height / 2 };
      target = gaze(pointer, eye, r);
    } else target = touchGaze(scrollDir, now - lastScrollAt);
    // with reduced motion the eyes simply rest: no soft follow, nothing in between
    look.x = reduce.matches ? target.x : follow(look.x, target.x, dt, 110);
    look.y = reduce.matches ? target.y : follow(look.y, target.y, dt, 110);
    let open = 1;
    if (!reduce.matches) {
      if (nextBlink === 0) nextBlink = now + blinkGap(blinkN);
      if (now >= nextBlink && now - blinkStart > BLINK_MS) {
        blinkStart = now;
        blinkN += 1;
        nextBlink = now + BLINK_MS + blinkGap(blinkN);
      }
      open = eyeOpen(now - blinkStart);
    }
    // the signal light dims softly while the eyes are closed, in step with the blink (never with reduced motion: open is 1 then)
    if (signal !== null) put(signal, 'opacity', open >= 0.999 ? '' : (0.3 + 0.7 * open).toFixed(2));
    eyes.forEach((eye, i) => {
      const pupil = pupils[i];
      if (pupil === undefined) return;
      const t = travelOf(eye, pupil);
      put(pupil, 'transform', `translate3d(${(look.x * t).toFixed(2)}px, ${(look.y * t).toFixed(2)}px, 0)`);
      put(eye, 'transform', open >= 0.999 ? '' : `scaleY(${open.toFixed(3)})`);
    });
  }

  // ---- the frame
  let visible = false;
  let frame = 0;
  let cur = window.scrollY;
  let lastNow = 0;
  const reveal = (el: HTMLElement, v: number): void => {
    const value = v >= 0.999 ? '' : num(v);
    put(el, 'opacity', value);
    put(el, 'transform', value === '' ? '' : `translate3d(0, ${((1 - v) * RISE).toFixed(2)}px, 0)`);
  };
  const setMark = (el: HTMLElement, value: string): void => {
    if (last.get(el) === value) return;
    last.set(el, value);
    if (value === '') el.style.removeProperty('--mark-p');
    else el.style.setProperty('--mark-p', value);
  };
  const topOf = (el: HTMLElement, y: number): number => el.getBoundingClientRect().top + window.scrollY - y;

  function paint(y: number, now: number, dt: number): void {
    const vh = window.innerHeight;
    const secTop = topOf(section, y);
    const progress = (vh - secTop) / (vh + section.offsetHeight);
    const drift = reduce.matches ? 0 : (now / 1000) * DRIFT_TURNS_PER_SECOND;
    const list = orbit(reduce.matches ? 0.5 : progress, drift, geometry);
    for (let i = 0; i < list.length; i++) {
      const sq = squares[i];
      const s = list[i];
      if (sq === undefined || s === undefined) continue;
      put(sq, 'transform', `translate3d(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px, 0) scale(${(s.size / 8).toFixed(3)})`);
      put(sq, 'opacity', s.opacity < 0.01 ? '0' : s.opacity.toFixed(2));
    }
    if (!reduce.matches) {
      const p = (el: HTMLElement): number => windowProgress(topOf(el, y), vh, el.offsetHeight);
      for (const mark of marks) setMark(mark, markState(p(mark)) >= 0.999 ? '' : num(markState(p(mark))));
      for (const part of parts) reveal(part, phase(p(part), 0, 0.55));
    }
    paintWatcher(now, dt);
  }

  const tick = (now: number): void => {
    frame = 0;
    if (!visible) return;
    const dt = lastNow === 0 ? 16 : Math.min(64, now - lastNow);
    lastNow = now;
    const target = window.scrollY;
    const tau = touch.matches ? FOLLOW_TOUCH_MS : FOLLOW_MS;
    let next = cur + (target - cur) * (1 - Math.exp(-dt / tau));
    const lag = 0.4 * window.innerHeight;
    if (next < target - lag) next = target - lag;
    if (next > target + lag) next = target + lag;
    cur = Math.abs(target - next) < 0.4 ? target : next;
    paint(cur, now, dt);
    // the drift, the blink and the soft follow go on while the section is in view
    if (!reduce.matches) frame = requestAnimationFrame(tick);
  };
  const schedule = (): void => {
    if (frame === 0 && visible) frame = requestAnimationFrame(tick);
  };

  const onPointer = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    pointer = { x: e.clientX, y: e.clientY };
    schedule();
  };
  const onLeave = (e: MouseEvent): void => {
    if (e.relatedTarget === null) pointer = undefined;
  };
  const onScroll = (): void => {
    const y = window.scrollY;
    if (y !== lastScrollY) {
      scrollDir = y > lastScrollY ? 1 : -1;
      lastScrollY = y;
      lastScrollAt = performance.now();
    }
    schedule();
  };
  const onResize = (): void => {
    last.clear();
    written.clear();
    measure();
    cur = window.scrollY;
    schedule();
  };

  let listening = false;
  const listen = (on: boolean): void => {
    if (on === listening) return;
    listening = on;
    const add = on ? window.addEventListener.bind(window) : window.removeEventListener.bind(window);
    add('scroll', onScroll, { passive: true } as AddEventListenerOptions);
    add('resize', onResize);
    add('pointermove', onPointer as EventListener, { passive: true } as AddEventListenerOptions);
    add('mouseout', onLeave as EventListener);
  };
  const watcherOfView = new IntersectionObserver((entries) => {
    for (const entry of entries) visible = entry.isIntersecting;
    listen(visible);
    if (visible) {
      measure();
      cur = window.scrollY;
      lastNow = 0;
      schedule();
    }
  });
  watcherOfView.observe(section);
  measure();
  paint(cur, performance.now(), 16);
  if (document.fonts !== undefined) void document.fonts.ready.then(() => { measure(); paint(cur, performance.now(), 16); });
  const onMedia = (): void => {
    last.clear();
    written.clear();
    measure();
    schedule();
  };
  reduce.addEventListener('change', onMedia);
  narrow.addEventListener('change', onMedia);

  return () => {
    watcherOfView.disconnect();
    listen(false);
    if (frame !== 0) cancelAnimationFrame(frame);
    reduce.removeEventListener('change', onMedia);
    narrow.removeEventListener('change', onMedia);
    for (const sq of squares) sq.remove();
    for (const el of [...last.keys(), ...written.keys()]) {
      el.style.opacity = '';
      el.style.transform = '';
      el.style.removeProperty('--mark-p');
    }
    last.clear();
    written.clear();
  };
}
