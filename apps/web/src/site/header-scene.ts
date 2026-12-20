// The header in the browser: the morph from the full header to the floating pill and back, and the phone menu. On a screen narrower than 64rem the pill is the header all
// the time (the stylesheet says so by itself) and only the menu runs. With reduced motion the morph is instant. The scroll is read once per frame; the morph is one number
// (--hp, 0 the full header, 1 the pill) written to the header, and the stylesheet derives width, height, corner, padding and the parts' opacity from it. Over the footer the header
// (pill or full) steps aside: a second number (--ha, 0 shown, 1 aside) on the same spring slides it up and fades it out, and while it is out it is hidden from Tab and from assistive technology.
import { MORPH_REST_FULL, PILL_EXIT_Y, asideEdge, effectiveState, morphAtRest, morphStep, nextAside, nextHeaderState, travelAfter, trapTarget } from './header-math.ts';
import type { HeaderState, Morph } from './header-math.ts';

const WIDE = '(min-width: 64rem)';
const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';
const MENU_MS = 380;

export function startHeader(header: HTMLElement): () => void {
  const sheet = document.getElementById('menu-sheet');
  const opener = header.querySelector<HTMLButtonElement>('[data-menu-open]');
  const closer = sheet?.querySelector<HTMLButtonElement>('[data-menu-close]') ?? null;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const wide = window.matchMedia(WIDE);
  const cleanups: Array<() => void> = [];

  // ---- the morph
  let scrollState: HeaderState = 'full';
  let focusInside = false;
  let state: HeaderState = 'full';
  let morph: Morph = MORPH_REST_FULL;
  let lastY = window.scrollY;
  let travel = 0;
  let changedAt = -1e9;
  let scrollChangedAt = -1e9;
  let frame = 0;
  let lastNow = 0;
  let written = '';
  let aside = false;
  let asideMorph: Morph = MORPH_REST_FULL;
  let writtenAside = '';
  let rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const footer = document.querySelector<HTMLElement>('.site-footer');
  const asideTarget = (): number => (aside ? 1 : 0);
  const target = (): number => (state === 'pill' ? 1 : 0);
  const paint = (): void => {
    const p = Math.round(morph.p * 10000) / 10000;
    const key = `${p}`;
    if (key === written) return;
    written = key;
    header.style.setProperty('--hp', String(p));
    // the links are hidden from Tab only once the header has become a pill, and are back the moment it starts to open
    header.dataset.pill = state === 'pill' && p >= 0.5 ? 'true' : 'false';
  };
  const paintAside = (): void => {
    const a = Math.round(asideMorph.p * 10000) / 10000;
    const key = `${a}|${aside}`;
    if (key === writtenAside) return;
    writtenAside = key;
    header.style.setProperty('--ha', String(a));
    // out of Tab and out of the accessibility tree (the stylesheet hides it) from the middle of the move out until it starts to come back
    header.dataset.aside = aside && a >= 0.5 ? 'true' : 'false';
  };
  const tick = (now: number): void => {
    frame = 0;
    const dt = lastNow === 0 ? 16 : now - lastNow;
    lastNow = now;
    morph = morphStep(morph, target(), dt);
    if (morphAtRest(morph, target())) morph = { p: target(), v: 0 };
    asideMorph = morphStep(asideMorph, asideTarget(), dt);
    if (morphAtRest(asideMorph, asideTarget())) asideMorph = { p: asideTarget(), v: 0 };
    if (wide.matches) paint();
    paintAside();
    if (morph.p !== target() || morph.v !== 0 || asideMorph.p !== asideTarget() || asideMorph.v !== 0) frame = requestAnimationFrame(tick);
    else lastNow = 0;
  };
  const kick = (): void => {
    if (frame === 0) frame = requestAnimationFrame(tick);
  };
  const decide = (now: number): void => {
    const y = window.scrollY;
    travel = travelAfter(travel, y - lastY);
    lastY = y;
    const next = nextHeaderState(scrollState, y, travel, now - scrollChangedAt);
    if (next !== scrollState) {
      scrollState = next;
      scrollChangedAt = now;
      travel = 0;
    }
    show(now);
  };
  /** Shows the state the scroll asks for, or the full one while keyboard focus is in the header; a change is refused inside the dwell, like the scroll's own. */
  const show = (now: number): void => {
    const next = effectiveState(scrollState, focusInside);
    if (next === state) return;
    state = next;
    changedAt = now;
    if (reduce.matches) {
      morph = { p: target(), v: 0 };
      paint();
    } else kick();
  };
  /** Steps aside over the footer, comes back below it; never while keyboard focus is in the header, and never at the very top of a page. */
  const judgeAside = (): void => {
    if (footer === null) return;
    const next = focusInside || window.scrollY <= PILL_EXIT_Y ? false : nextAside(aside, footer.getBoundingClientRect().top, asideEdge(rootPx, wide.matches && state === 'full'));
    if (next === aside) return;
    aside = next;
    if (reduce.matches) {
      asideMorph = { p: asideTarget(), v: 0 };
      paintAside();
    } else kick();
  };
  let scrollFrame = 0;
  const onScroll = (): void => {
    if (scrollFrame !== 0) return;
    scrollFrame = requestAnimationFrame((now) => {
      scrollFrame = 0;
      if (wide.matches) decide(now);
      judgeAside();
    });
  };
  const onResize = (): void => {
    rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    judgeAside();
  };
  const applyMode = (): void => {
    if (!wide.matches) {
      // the pill is the header: the stylesheet sets it; nothing is written
      header.style.removeProperty('--hp');
      header.removeAttribute('data-pill');
      written = '';
      return;
    }
    scrollState = window.scrollY > 96 ? 'pill' : 'full';
    state = effectiveState(scrollState, focusInside);
    morph = { p: target(), v: 0 };
    travel = 0;
    lastY = window.scrollY;
    written = '';
    paint();
  };
  // keyboard focus in the header opens it (a mouse click does not: only focus that :focus-visible calls the keyboard's)
  const onFocusIn = (e: FocusEvent): void => {
    if (!wide.matches || focusInside) return;
    const target = e.target as HTMLElement;
    if (!target.matches(':focus-visible')) return;
    focusInside = true;
    judgeAside();
    show(performance.now());
  };
  const onFocusOut = (e: FocusEvent): void => {
    if (!focusInside) return;
    const to = e.relatedTarget as Node | null;
    if (to !== null && header.contains(to)) return;
    focusInside = false;
    judgeAside();
    // the way back is judged like any other change: not before the dwell is over
    const wait = Math.max(0, 320 - (performance.now() - changedAt));
    if (wait === 0) show(performance.now());
    else window.setTimeout(() => { if (!focusInside) show(performance.now()); }, wait);
  };
  applyMode();
  judgeAside();
  wide.addEventListener('change', applyMode);
  window.addEventListener('resize', onResize);
  header.addEventListener('focusin', onFocusIn);
  header.addEventListener('focusout', onFocusOut);
  window.addEventListener('scroll', onScroll, { passive: true });
  cleanups.push(() => {
    wide.removeEventListener('change', applyMode);
    header.removeEventListener('focusin', onFocusIn);
    header.removeEventListener('focusout', onFocusOut);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onResize);
    header.style.removeProperty('--ha');
    header.removeAttribute('data-aside');
    if (frame !== 0) cancelAnimationFrame(frame);
    if (scrollFrame !== 0) cancelAnimationFrame(scrollFrame);
    header.style.removeProperty('--hp');
    header.removeAttribute('data-pill');
  });

  // ---- the menu
  if (sheet !== null && opener !== null && closer !== null) {
    const behind = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('main, .site-footer, .to-top, .skip-link, .site-header .hdr-bar')];
    let open = false;
    let timer = 0;
    const controls = (): HTMLElement[] => [...sheet.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
    const setOpen = (on: boolean): void => {
      if (on === open) return;
      open = on;
      window.clearTimeout(timer);
      opener.setAttribute('aria-expanded', String(on));
      if (on) {
        sheet.hidden = false;
        document.documentElement.classList.add('menu-open');
        for (const el of behind()) el.inert = true;
        sheet.inert = false;
        // one frame with the sheet in its closed look, then the open one, so that it animates in
        requestAnimationFrame(() => requestAnimationFrame(() => { sheet.dataset.open = 'true'; }));
        closer.focus({ preventScroll: true });
      } else {
        sheet.dataset.open = 'false';
        for (const el of behind()) el.inert = false;
        document.documentElement.classList.remove('menu-open');
        opener.focus({ preventScroll: true });
        const done = (): void => { if (!open) sheet.hidden = true; };
        if (reduce.matches) done();
        else timer = window.setTimeout(done, MENU_MS + 60);
      }
    };
    const onOpen = (): void => setOpen(true);
    const onClose = (): void => setOpen(false);
    const onKey = (e: KeyboardEvent): void => {
      if (!open) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const list = controls();
      const at = list.indexOf(document.activeElement as HTMLElement);
      const to = trapTarget(at, list.length, e.shiftKey);
      if (to === null) return;
      e.preventDefault();
      (to < 0 ? sheet : list[to])?.focus({ preventScroll: true });
    };
    // a link in the menu to a section of this page closes it; a link to another page leaves anyway
    const onLink = (e: Event): void => {
      if ((e.target as HTMLElement).closest('a') !== null) setOpen(false);
    };
    // widening the window past the menu's width closes it
    const onWide = (): void => { if (wide.matches) setOpen(false); };
    opener.addEventListener('click', onOpen);
    closer.addEventListener('click', onClose);
    sheet.addEventListener('click', onLink);
    document.addEventListener('keydown', onKey);
    wide.addEventListener('change', onWide);
    cleanups.push(() => {
      window.clearTimeout(timer);
      opener.removeEventListener('click', onOpen);
      closer.removeEventListener('click', onClose);
      sheet.removeEventListener('click', onLink);
      document.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', onWide);
      for (const el of behind()) el.inert = false;
      document.documentElement.classList.remove('menu-open');
    });
  }
  return () => {
    for (const fn of cleanups) fn();
  };
}
