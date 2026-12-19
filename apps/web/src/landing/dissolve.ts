// The browser side of the dissolve: measures the two real headings, turns their letters into squares on a canvas, and draws the squares for the
// scroll position. The arithmetic is in dissolve-math.ts (pure, tested); this file only reads the page, rasterises the outlines and draws.
//
// Nothing here changes how the page reads: both headings are real text in the document all the time. This code switches the section from its plain
// layout to the pinned one (data-dissolve="on") only when it can do the whole job, and switches it back ("off") when it cannot any more.
// Styles are set only through the CSSOM (element.style.setProperty on a custom property, which the content security policy allows), never as markup.
import { GLYPHS, GLYPH_UPM, SPACE_ADVANCE } from './glyph-data.ts';
import { canvasAlpha, COLOUR_STEPS, fillFrame, makePlan, newFrame, progressOf, scrollAt, smoothstep, sampleCells, sourceAlpha, targetAlpha } from './dissolve-math.ts';
import type { Cell, Frame, Plan } from './dissolve-math.ts';

/** Settings of the page side. Cells per em of the type: how fine the squares are (fewer, larger squares on a phone). */
export const SETTINGS = {
  cellsPerEm: (width: number): number => (width < 640 ? 10 : width < 1000 ? 15 : 20),
  /** the dissolve is not offered on a screen smaller than this (a phone held sideways, a tiny window) */
  minWidth: 320,
  minHeight: 520,
  /** the pixel ratio the canvas is drawn at is at most this */
  maxPixelRatio: 2,
  /** how quickly the drawn progress follows the scroll position, in milliseconds (a wheel that jumps by a hundred pixels still moves smoothly) */
  followMs: 70,
  /** a measured letter pitch may differ this much from the outlines' before the page decides the font is not the one drawn here */
  pitchTolerance: 0.03,
} as const;

interface Line {
  chars: { ch: string; x: number }[];
  baseline: number;
  fontSize: number;
  spacing: number;
}

function measureLine(el: HTMLElement, origin: DOMRect): Line | undefined {
  const style = getComputedStyle(el);
  const fontSize = parseFloat(style.fontSize);
  const spacing = Number.parseFloat(style.letterSpacing) || 0;
  const mark = el.querySelector('.baseline');
  if (mark === null || !(fontSize > 0)) return undefined;
  const range = document.createRange();
  const chars: Line['chars'] = [];
  // every letter of the line, wherever its text node sits (an accent word is a node of its own): its left edge is where its outline is drawn
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node as Text;
    for (let i = 0; i < text.length; i++) {
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      chars.push({ ch: text.data.charAt(i), x: range.getBoundingClientRect().left - origin.left });
    }
  }
  return { chars, baseline: mark.getBoundingClientRect().bottom - origin.top, fontSize, spacing };
}

const advanceOf = (ch: string): number | undefined => (ch === ' ' ? SPACE_ADVANCE : GLYPHS[ch]?.a);

/** True when the display face the heading names has been loaded (so the letters on the page are the ones traced, not a stand-in). */
function faceLoaded(el: HTMLElement): boolean {
  const first = getComputedStyle(el).fontFamily.split(',')[0]?.replace(/["']/g, '').trim();
  return first !== undefined && first !== '' && [...document.fonts].some((face) => face.family.replace(/["']/g, '') === first && face.status === 'loaded');
}

/** True when every letter has an outline and the letters sit about where the outlines' own widths say (so the font on the page is the one traced). */
function matchesOutlines(line: Line): boolean {
  if (line.chars.length < 2) return false;
  let expected = 0;
  for (let i = 0; i < line.chars.length - 1; i++) {
    const a = advanceOf((line.chars[i] as Line['chars'][number]).ch);
    if (a === undefined) return false;
    expected += (a / GLYPH_UPM) * line.fontSize + line.spacing;
  }
  if (advanceOf((line.chars[line.chars.length - 1] as Line['chars'][number]).ch) === undefined) return false;
  const actual = (line.chars[line.chars.length - 1] as Line['chars'][number]).x - (line.chars[0] as Line['chars'][number]).x;
  return Math.abs(actual - expected) <= SETTINGS.pitchTolerance * expected;
}

const paths = new Map<string, Path2D>();
const pathOf = (ch: string): Path2D | undefined => {
  const glyph = GLYPHS[ch];
  if (glyph === undefined) return undefined;
  let path = paths.get(ch);
  if (path === undefined) {
    path = new Path2D(glyph.d);
    paths.set(ch, path);
  }
  return path;
};

/** Draws a line's outlines on a scratch canvas and returns the cells they cover, in stage pixels. */
function cellsOf(line: Line, cell: number): Cell[] {
  const pad = Math.ceil(line.fontSize * 0.12);
  const first = (line.chars[0] as Line['chars'][number]).x;
  const last = line.chars[line.chars.length - 1] as Line['chars'][number];
  const right = last.x + ((advanceOf(last.ch) ?? 0) / GLYPH_UPM) * line.fontSize;
  const ox = Math.floor(first - pad);
  const oy = Math.floor(line.baseline - 0.82 * line.fontSize - pad);
  const w = Math.ceil(right - ox + pad);
  const h = Math.ceil(1.15 * line.fontSize + 2 * pad);
  const scratch = document.createElement('canvas');
  scratch.width = w;
  scratch.height = h;
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  if (ctx === null) return [];
  ctx.fillStyle = '#000';
  const k = line.fontSize / GLYPH_UPM;
  for (const { ch, x } of line.chars) {
    const path = pathOf(ch);
    if (path === undefined) continue;
    ctx.setTransform(k, 0, 0, k, x - ox, line.baseline - oy);
    ctx.fill(path);
  }
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const alpha = new Uint8Array(w * h);
  for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3] as number;
  return sampleCells(alpha, w, h, cell, ox, oy);
}

const hex = (value: string): [number, number, number] | undefined => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value.trim());
  return m === null ? undefined : [parseInt(m[1] as string, 16), parseInt(m[2] as string, 16), parseInt(m[3] as string, 16)];
};

/** Starts the dissolve on a scene. Returns a function that stops it and leaves the plain layout. */
export function startDissolve(scene: HTMLElement): () => void {
  const stage = scene.querySelector<HTMLElement>('.scene-stage');
  const canvas = scene.querySelector<HTMLCanvasElement>('.scene-canvas');
  const source = scene.querySelector<HTMLElement>('[data-dissolve-role="source"]');
  const target = scene.querySelector<HTMLElement>('[data-dissolve-role="target"]');
  const hero = scene.querySelector<HTMLElement>('.hero');
  const reveal = scene.querySelector<HTMLElement>('.reveal');
  const ctx = canvas?.getContext('2d') ?? null;
  if (stage === null || canvas === null || source === null || target === null || hero === null || reveal === null || ctx === null) return () => undefined;

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let on = false;
  let stopped = false;
  let plan: Plan | undefined;
  let frame: Frame | undefined;
  let colours: string[] = [];
  let width = 0;
  let height = 0;
  let ratio = 1;
  let cur = 0;
  let target01 = 0;
  let visible = true;
  let raf = 0;
  let lastTime = 0;
  let drawnAlpha = 0;
  let phase = '';
  let rebuildTimer = 0;
  let fontsReady = false;
  const shown = new Map<string, string>();

  const setVar = (name: string, value: number): void => {
    const text = value.toFixed(3);
    if (shown.get(name) === text) return;
    shown.set(name, text);
    scene.style.setProperty(name, text);
  };
  const clearVars = (): void => {
    for (const name of shown.keys()) scene.style.removeProperty(name);
    shown.clear();
  };

  const allowed = (): boolean => !motion.matches && window.innerWidth >= SETTINGS.minWidth && window.innerHeight >= SETTINGS.minHeight;

  /** Measures the headings, makes the squares and sizes the canvas. False when something is not as expected (then the plain layout stays). */
  function build(): boolean {
    const stageRect = stage?.getBoundingClientRect();
    if (stageRect === undefined || canvas === null || source === null || target === null || ctx === null) return false;
    width = stageRect.width;
    height = stageRect.height;
    ratio = Math.min(window.devicePixelRatio || 1, SETTINGS.maxPixelRatio);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const measure = (root: HTMLElement): Line[] | undefined => {
      const lines = [...root.querySelectorAll<HTMLElement>('.line')].map((el) => measureLine(el, stageRect));
      return lines.length > 0 && lines.every((l): l is Line => l !== undefined && matchesOutlines(l)) ? lines : undefined;
    };
    if (!faceLoaded(source)) return false;
    const from = measure(source);
    const to = measure(target);
    if (from === undefined || to === undefined) return false;
    const k = SETTINGS.cellsPerEm(width);
    const srcCell = (from[0] as Line).fontSize / k;
    const dstCell = (to[0] as Line).fontSize / k;
    const accentEl = target.querySelector<HTMLElement>('.accent');
    const ar = accentEl?.getBoundingClientRect();
    const windowAt = ar === undefined ? undefined : { x: ar.left - stageRect.left + ar.width / 2, y: ar.top - stageRect.top + ar.height / 2 };
    const srcLines = from.map((l) => cellsOf(l, srcCell));
    const dstLines = to.map((l) => cellsOf(l, dstCell));
    const accents = [...source.querySelectorAll<HTMLElement>('.line')].map((el) => el.classList.contains('accent'));
    plan = makePlan(srcLines, dstLines, srcCell, dstCell, accents, windowAt);
    if (plan.count < 50) return false;
    frame = newFrame(plan.count);
    const root = getComputedStyle(document.documentElement);
    const paper = hex(root.getPropertyValue('--text'));
    const accent = hex(root.getPropertyValue('--accent'));
    if (paper === undefined || accent === undefined) return false;
    colours = Array.from({ length: COLOUR_STEPS + 1 }, (_, s) => {
      const f = s / COLOUR_STEPS;
      return `rgb(${[0, 1, 2].map((c) => Math.round((accent[c] as number) + ((paper[c] as number) - (accent[c] as number)) * f)).join(',')})`;
    });
    drawnAlpha = 1;
    return true;
  }

  function paint(p: number): void {
    setVar('--src-a', sourceAlpha(p));
    setVar('--rest-a', 1 - smoothstep(0, 0.08, p));
    setVar('--dst-a', targetAlpha(p));
    setVar('--late-a', smoothstep(0.94, 1, p));
    const next = p < 0.06 ? 'hero' : p >= 0.94 ? 'reveal' : 'moving';
    if (next !== phase) {
      phase = next;
      scene.dataset.phase = next;
    }
    if (plan === undefined || frame === undefined || ctx === null) return;
    const a = canvasAlpha(p);
    if (a <= 0.001) {
      if (drawnAlpha > 0) ctx.clearRect(0, 0, canvas?.width ?? 0, canvas?.height ?? 0);
      drawnAlpha = 0;
      return;
    }
    fillFrame(plan, p, width, height, frame);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas?.width ?? 0, canvas?.height ?? 0);
    ctx.globalAlpha = a;
    // squares are snapped to device pixels by their edges, so neighbours in a heading meet without seams
    const add = (i: number): void => {
      const x0 = Math.round((frame?.x[i] as number) * ratio);
      const y0 = Math.round((frame?.y[i] as number) * ratio);
      const x1 = Math.round(((frame?.x[i] as number) + (frame?.size[i] as number)) * ratio);
      const y1 = Math.round(((frame?.y[i] as number) + (frame?.size[i] as number)) * ratio);
      ctx.rect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
    };
    for (let step = 0; step <= COLOUR_STEPS; step++) {
      let any = false;
      ctx.beginPath();
      for (let i = 0; i < plan.count; i++) {
        if (frame.mix[i] !== step || i === plan.windowIndex) continue;
        any = true;
        add(i);
      }
      if (any) {
        ctx.fillStyle = colours[step] as string;
        ctx.fill();
      }
    }
    // the window is drawn last, so that no neighbour covers it
    if (plan.windowIndex >= 0) {
      ctx.beginPath();
      add(plan.windowIndex);
      ctx.fillStyle = colours[0] as string;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    drawnAlpha = a;
  }

  const progress = (): number => {
    const rect = scene.getBoundingClientRect();
    return progressOf(rect.top, rect.height, stage.offsetHeight);
  };

  function tick(now: number): void {
    raf = 0;
    if (!on) return;
    const dt = Math.min(64, lastTime === 0 ? 16 : now - lastTime);
    lastTime = now;
    target01 = progress();
    cur += (target01 - cur) * (1 - Math.exp(-dt / SETTINGS.followMs));
    if (Math.abs(target01 - cur) < 0.0004) cur = target01;
    paint(cur);
    if (cur !== target01) schedule();
    else lastTime = 0;
  }
  function schedule(): void {
    if (raf === 0 && on && visible) raf = requestAnimationFrame(tick);
  }

  function enable(): void {
    if (on || stopped || !fontsReady || !allowed()) return;
    scene.dataset.dissolve = 'on';
    // the pinned layout needs a frame to settle before the headings can be measured
    requestAnimationFrame(() => {
      if (stopped || !allowed()) return void disable();
      let ok = false;
      try {
        ok = build();
      } catch {
        ok = false;
      }
      if (!ok) return void disable();
      on = true;
      cur = target01 = progress();
      paint(cur);
    });
  }
  function disable(): void {
    on = false;
    plan = undefined;
    frame = undefined;
    if (raf !== 0) cancelAnimationFrame(raf);
    raf = 0;
    scene.dataset.dissolve = 'off';
    delete scene.dataset.phase;
    phase = '';
    clearVars();
    ctx?.clearRect(0, 0, canvas?.width ?? 0, canvas?.height ?? 0);
  }

  const onScroll = (): void => schedule();
  const onResize = (): void => {
    window.clearTimeout(rebuildTimer);
    rebuildTimer = window.setTimeout(() => {
      if (stopped || !fontsReady) return;
      // only a change of the stage's size matters (enabling the pinned layout changes it once, and the squares were made after that)
      const rect = stage?.getBoundingClientRect();
      if (on && rect !== undefined && Math.abs(rect.width - width) < 1 && Math.abs(rect.height - height) < 1) return;
      if (!allowed()) return void disable();
      if (!on) return void enable();
      let ok = false;
      try {
        ok = build();
      } catch {
        ok = false;
      }
      if (!ok) return void disable();
      cur = target01 = progress();
      paint(cur);
    }, 150);
  };
  const onMotion = (): void => (motion.matches ? disable() : enable());
  // a keyboard user who tabs into a part that is faded out is taken to where that part shows
  const onFocusHero = (): void => {
    if (on && cur > 0.06) window.scrollTo({ top: scrollAt(window.scrollY + scene.getBoundingClientRect().top, scene.offsetHeight, stage.offsetHeight, 0) });
  };
  const onFocusReveal = (): void => {
    if (on && cur < 0.94) window.scrollTo({ top: scrollAt(window.scrollY + scene.getBoundingClientRect().top, scene.offsetHeight, stage.offsetHeight, 1) });
  };
  const observer = new IntersectionObserver((entries) => {
    visible = entries.some((e) => e.isIntersecting);
    if (visible) schedule();
  }, { rootMargin: '100px' });
  const resizer = new ResizeObserver(onResize);

  observer.observe(scene);
  resizer.observe(stage);
  window.addEventListener('scroll', onScroll, { passive: true });
  motion.addEventListener('change', onMotion);
  hero.addEventListener('focusin', onFocusHero);
  reveal.addEventListener('focusin', onFocusReveal);
  // the font has to be there before the letters are measured
  void document.fonts.ready.then(() => {
    fontsReady = true;
    if (!stopped) enable();
  });

  return () => {
    stopped = true;
    window.clearTimeout(rebuildTimer);
    observer.disconnect();
    resizer.disconnect();
    window.removeEventListener('scroll', onScroll);
    motion.removeEventListener('change', onMotion);
    hero.removeEventListener('focusin', onFocusHero);
    reveal.removeEventListener('focusin', onFocusReveal);
    disable();
  };
}
