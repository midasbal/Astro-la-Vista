'use client';

import { useEffect, useRef } from 'react';
import { TOP_MAX_MS, pageProgress, scrollAt, scrollDuration, topVisible } from '../landing/to-top.ts';

/**
 * The back-to-top button: fixed at the bottom right (on the footer's small-print row at the end of the page), hidden near the top and shown once the visitor is a window below it, with a square frame that fills as the page is read.
 * A click scrolls to the top along a sine curve that never takes longer than TOP_MAX_MS however far it is, stops at once if the visitor scrolls, touches a key or the screen,
 * and is an instant jump with reduced motion. Afterwards focus moves to the main region (or the element marked data-top-focus). It works on any page: nothing in it knows the landing.
 */
export function BackToTop() {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = ref.current;
    if (button === null) return undefined;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    let shown = false;
    let typing = false;
    let lastProgress = -1;
    let lastLift = -1;
    let dock: HTMLElement | null | undefined;
    let frame = 0;
    let run = 0;
    const update = (): void => {
      frame = 0;
      const y = window.scrollY;
      const vh = window.innerHeight;
      // where the page ends in a footer, the button rides up with the element marked data-top-dock (the footer's small-print row) and docks at its right end, centred on it;
      // while the footer is arriving and the row has not yet reached the button's place, the button waits out of sight instead of lying over the footer's text
      if (dock === undefined) dock = document.querySelector<HTMLElement>('[data-top-dock]');
      let lift = 0;
      let waiting = false;
      if (dock !== null) {
        const row = dock.getBoundingClientRect();
        const rest = vh - (parseFloat(getComputedStyle(button).bottom) || 0);
        lift = Math.max(0, Math.round((rest - (row.top + row.height / 2 + button.offsetHeight / 2)) * 2) / 2);
        const footerTop = dock.closest('footer')?.getBoundingClientRect().top ?? vh;
        waiting = lift === 0 && footerTop < vh;
      }
      const next = topVisible(y, vh, shown) && !typing && !waiting;
      if (next !== shown) {
        shown = next;
        button.dataset.visible = shown ? 'true' : 'false';
      }
      if (lift !== lastLift) {
        lastLift = lift;
        button.style.setProperty('--lift', String(lift));
      }
      if (shown) {
        const p = Math.round(pageProgress(y, document.documentElement.scrollHeight, vh) * 200) / 200;
        if (p !== lastProgress) {
          lastProgress = p;
          button.style.setProperty('--p', String(p));
        }
      }
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(update);
    };
    const isField = (el: EventTarget | null): boolean => el instanceof HTMLElement && (el.matches('input, textarea, select') || el.isContentEditable);
    const onFocusIn = (e: FocusEvent): void => {
      if (isField(e.target)) {
        typing = true;
        schedule();
      }
    };
    const onFocusOut = (e: FocusEvent): void => {
      if (isField(e.target)) {
        typing = false;
        schedule();
      }
    };

    /** Whatever marks itself as the place to land, else the page's main region (the landing's hero scrolls itself into view when its heading takes focus, which would undo the jump). */
    const focusTop = (): void => {
      const target = document.querySelector<HTMLElement>('[data-top-focus]') ?? document.querySelector<HTMLElement>('main') ?? document.querySelector<HTMLElement>('h1');
      if (target === null) return;
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    };

    const stop = (): void => {
      run += 1;
      for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.removeEventListener(type, stop);
    };
    const onClick = (): void => {
      const from = window.scrollY;
      if (from <= 0) {
        focusTop();
        return;
      }
      if (reduce.matches) {
        window.scrollTo({ top: 0, behavior: 'instant' });
        focusTop();
        return;
      }
      const mine = ++run;
      const duration = Math.min(TOP_MAX_MS, scrollDuration(from));
      const began = performance.now();
      // any move of the visitor's own ends it at once (a click on the button itself does not: it is what started this)
      for (const type of ['wheel', 'touchstart', 'keydown'] as const) window.addEventListener(type, stop, { once: true, passive: true });
      const step = (now: number): void => {
        if (mine !== run) return;
        const elapsed = now - began;
        window.scrollTo({ top: scrollAt(from, elapsed, duration), behavior: 'instant' });
        if (elapsed < duration) requestAnimationFrame(step);
        else {
          window.scrollTo({ top: 0, behavior: 'instant' });
          stop();
          focusTop();
        }
      };
      requestAnimationFrame(step);
    };

    // the page can grow or shrink without a scroll (a panel that fills in): the dock position is judged again then
    const grown = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    grown?.observe(document.body);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    button.addEventListener('click', onClick);
    update();
    return () => {
      grown?.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      button.removeEventListener('click', onClick);
      if (frame !== 0) cancelAnimationFrame(frame);
      stop();
    };
  }, []);
  return (
    <button type="button" className="to-top" ref={ref} aria-label="Back to top">
      <svg className="to-top-frame" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <rect x="1" y="1" width="38" height="38" pathLength="1" />
      </svg>
      <svg className="to-top-arrow" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
      </svg>
    </button>
  );
}
