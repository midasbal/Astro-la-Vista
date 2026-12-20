// The browser side of the dissolve: measures the two real headings, turns their letters into squares on a canvas, and draws the squares for the
// scroll position. The arithmetic is in dissolve-math.ts (pure, tested); this file only reads the page, rasterises the outlines and draws.
//
// Nothing here changes how the page reads: both headings are real text in the document all the time. This code switches the section from its plain
// layout to the pinned one (data-dissolve="on") only when it can do the whole job, and switches it back ("off") when it cannot any more.
// Styles are set only through the CSSOM (element.style.setProperty on a custom property, which the content security policy allows), never as markup.
import { GLYPHS, GLYPH_UPM } from './glyph-data.ts';
import { COLOUR_STEPS, clamp01, fillFrame, makePlan, newFrame, sampleCells, scrollAt, visibilityAt } from './dissolve-math.ts';
import type { Cell, Frame, Plan } from './dissolve-math.ts';
import { advanceOf, directionOf, fitReason, fitRows, needsFrame, pitchReport, placeAfterSwitch, smallestStage, stickyState } from './scene-logic.ts';
import { formatDebug } from './scene-debug.ts';
import { createStoryDriver } from './story-scene.ts';
import type { Timeline } from './replay-math.ts';
import { viewWidth } from './viewport.ts';
import type { LineReport, TraceRow } from './scene-debug.ts';

/** Settings of the page side. Cells per em of the type: how fine the squares are (fewer, larger squares on a phone). */
export const SETTINGS = {
  cellsPerEm: (width: number): number => (width < 640 ? 10 : width < 1000 ? 15 : 20),
  /** the dissolve is not offered on a screen smaller than this (a phone held sideways, a tiny window) */
  minWidth: 320,
  minHeight: 520,
  // Round 5.3c raised this to 481 (plain headings on every upright phone) while the first downward pass on Android Chrome was unexplained; the page's sideways
  // overflow was the cause and is fixed (notes/62, 63), so phones run the effect again. The debug page keeps its own limit so that a smaller screen can still be tried.
  minWidthDebug: 320,
  /** the pixel ratio the canvas is drawn at is at most this */
  maxPixelRatio: 2,
  /** how quickly the drawn scroll position follows the real one, in milliseconds (a wheel that jumps by a hundred pixels still moves smoothly); a touch screen follows a little faster, so that a finger on the glass is not left behind */
  followMs: 85,
  followTouchMs: 55,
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

/** True when the display face the heading names has been loaded (so the letters on the page are the ones traced, not a stand-in). */
function faceLoaded(el: HTMLElement): boolean {
  const first = getComputedStyle(el).fontFamily.split(',')[0]?.replace(/["']/g, '').trim();
  return first !== undefined && first !== '' && [...document.fonts].some((face) => face.family.replace(/["']/g, '') === first && face.status === 'loaded');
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

export interface DissolveOptions {
  /** the debug readout's element (present only for ?scene=debug); its text is rewritten as the scene changes */
  readonly debug?: HTMLElement | null;
  /** the recorded rescue that follows the heading in the same pinned stage (the timeline it is drawn on, and the number of texts it walks through) */
  readonly story?: { readonly timeline: Timeline; readonly slots: number };
}

const TRACE_LENGTH = 12;
const EVENT_LENGTH = 4;

/**
 * Starts the dissolve on a scene. Returns a function that stops it and leaves the plain layout.
 *
 * What the visitor sees is a pure function of the scroll position: every frame writes all four custom properties, the phase, the whole canvas and the
 * whole story from `visibilityAt(p)`, `fillFrame(plan, p)` and `sceneAt(timeline, p2)`, and nothing is skipped because the last frame wrote the same
 * thing. The only state that survives from frame to frame is `curS`, the drawn scroll position, which follows the real one a little behind it. The
 * pinned distance has two parts: the dissolve (progress p, over `d1` pixels) and then the recorded rescue (progress p2, over `d2` pixels) in the same stage.
 */
export function startDissolve(scene: HTMLElement, options: DissolveOptions = {}): () => void {
  const stage = scene.querySelector<HTMLElement>('.scene-stage');
  const canvas = scene.querySelector<HTMLCanvasElement>('.scene-canvas');
  const source = scene.querySelector<HTMLElement>('[data-dissolve-role="source"]');
  const target = scene.querySelector<HTMLElement>('[data-dissolve-role="target"]');
  const hero = scene.querySelector<HTMLElement>('.hero');
  const reveal = scene.querySelector<HTMLElement>('.reveal');
  const story = options.story === undefined ? undefined : createStoryDriver(scene, options.story.timeline, options.story.slots);
  const ctx = canvas?.getContext('2d') ?? null;
  const debugRoot = options.debug ?? null;
  const debugBody = debugRoot?.querySelector<HTMLElement>('.scene-debug-body') ?? null;
  const debugTab = debugRoot?.querySelector<HTMLButtonElement>('.scene-debug-tab') ?? null;
  if (stage === null || canvas === null || source === null || target === null || hero === null || reveal === null || ctx === null) {
    if (debugBody !== null) debugBody.textContent = 'scene debug: the scene is missing a part (stage, canvas, headings, hero or second section), so nothing can start';
    return () => undefined;
  }

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  // the drawn scroll position follows the real one a little behind it, on every device (a finger gets a slightly quicker follow than a wheel)
  const follow = window.matchMedia('(pointer: coarse)').matches ? SETTINGS.followTouchMs : SETTINGS.followMs;
  const minWidth = debugRoot !== null ? SETTINGS.minWidthDebug : SETTINGS.minWidth;
  let on = false;
  let building = false;
  let stopped = false;
  let plan: Plan | undefined;
  let frame: Frame | undefined;
  let colours: string[] = [];
  let width = 0;
  let height = 0;
  let ratio = 1;
  let curS = 0;
  let targetS = 0;
  let d1 = 1;
  let d2 = 0;
  let raf = 0;
  let lastTime = 0;
  let lastScrollAt = -1e9;
  let lastY = window.scrollY;
  let direction: 'down' | 'up' | '-' = '-';
  let rebuildTimer = 0;
  let failedAt = '';
  let builtKey = '';
  const VARS = ['--src-a', '--rest-a', '--dst-a', '--late-a'] as const;

  // what the debug readout tells
  let state: 'waiting' | 'on' | 'off' = 'waiting';
  let reason = 'the script has started and has not tried yet';
  let attempts = 0;
  let builds = 0;
  let lastBuildMs: number | undefined;
  let frames = 0;
  let lastFrameMs: number | undefined;
  let scrollEvents = 0;
  let ticks = 0;
  let reports: LineReport[] = [];
  let heroBottom: number | undefined;
  let revealBottom: number | undefined;
  let errors = 0;
  let lastError = '';
  let resizes = 0;
  let rebuilds = 0;
  const trace: TraceRow[] = [];
  const events: string[] = [];
  const note = (text: string): void => {
    events.push(`${Math.round(performance.now())} ms: ${text}`);
    if (events.length > EVENT_LENGTH) events.shift();
  };

  const clearVars = (): void => {
    for (const name of VARS) scene.style.removeProperty(name);
  };

  const faceName = (): string => getComputedStyle(source).fontFamily.split(',')[0]?.replace(/["']/g, '').trim() ?? '';
  /** How far into the scene the page is scrolled, in pixels (0 until the stage is pinned). */
  const scrolled = (): number => Math.max(0, -scene.getBoundingClientRect().top);
  /** The dissolve's progress and the story's, for a scroll distance into the scene. */
  const p1Of = (s: number): number => clamp01(s / d1);
  const p2Of = (s: number): number => (d2 > 0 ? clamp01((s - d1) / d2) : 0);
  const progress = (): number => p1Of(scrolled());
  /** Reads where the dissolve ends and the story ends, from two markers the stylesheet places at those distances. */
  const measureDistances = (): void => {
    const a = scene.querySelector<HTMLElement>('[data-pin="dissolve"]')?.offsetTop;
    const b = scene.querySelector<HTMLElement>('[data-pin="story"]')?.offsetTop;
    const whole = Math.max(1, scene.offsetHeight - stage.offsetHeight);
    d1 = a !== undefined && a > 0 ? a : whole;
    d2 = story !== undefined && b !== undefined && b > d1 ? b - d1 : 0;
  };

  const snapshot = () => {
    const rect = stage.getBoundingClientRect();
    const sceneRect = scene.getBoundingClientRect();
    const p = progress();
    const vv = window.visualViewport;
    return {
      state,
      reason,
      attempts,
      builds,
      lastBuildMs,
      motionReduce: motion.matches,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      minWidth,
      minHeight: SETTINGS.minHeight,
      visualWidth: vv?.width,
      visualHeight: vv?.height,
      visualScale: vv?.scale,
      dpr: window.devicePixelRatio || 1,
      ratio,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      stageWidth: rect.width,
      stageHeight: rect.height,
      stageTop: rect.top,
      sceneWidth: sceneRect.width,
      sceneHeight: sceneRect.height,
      scrollY: window.scrollY,
      p,
      drawn: p1Of(curS),
      phase: scene.dataset.phase ?? '',
      visible: sceneRect.bottom > 0 && sceneRect.top < window.innerHeight,
      sticky: stickyState(on, clamp01(scrolled() / Math.max(1, d1 + d2)), rect.top),
      squares: plan?.count ?? 0,
      frames,
      lastFrameMs,
      scrollEvents,
      ticks,
      face: faceName(),
      faceLoaded: faceLoaded(source),
      heroBottom,
      revealBottom,
      layout: scene.dataset.dissolve ?? '-',
      lines: reports,
      errors,
      lastError,
      direction,
      trace: [...trace].reverse(),
      resizes,
      rebuilds,
      events,
      viewWidth: viewWidth(),
      limitLifted: debugRoot !== null,
      visibleHeight: Math.min(window.innerHeight, vv?.height ?? Infinity),
      fit: fitRows(rect.height, heroBottom, story?.height()),
    };
  };
  const readoutOpen = (): boolean => debugBody !== null && !debugBody.hidden;
  const show = (): void => {
    if (debugBody === null) return;
    // the tab always says the verdict and the position; the body, when open, says everything
    const s = snapshot();
    const notes = story === undefined ? [] : [story.debug()];
    const need = smallestStage(s.fit);
    if (debugTab !== null) debugTab.textContent = `debug: ${s.state === 'on' ? 'ON' : s.state === 'off' ? 'OFF' : 'WAITING'} ${s.direction.toUpperCase()} p${s.p.toFixed(2)} d${s.drawn.toFixed(2)}${s.sticky === 'NOT HOLDING' ? ' NOT STICKY' : ''}${notes.map((n) => ` | ${n.tab}`).join('')} | vis ${Math.round(s.visibleHeight)}${need === undefined ? '' : ` need ${need}`} (tap)`;
    if (readoutOpen()) debugBody.textContent = [formatDebug(s), ...notes.map((n) => n.body)].join('\n\n');
  };

  /** Why the effect is not offered on this screen right now, or undefined. */
  const screenProblem = (): string | undefined => {
    if (motion.matches) return 'reduced motion is on: the system asks for less movement';
    const w = viewWidth();
    if (w < minWidth || window.innerHeight < SETTINGS.minHeight) {
      return `the screen, ${Math.round(w)} wide by ${window.innerHeight} high, is smaller than ${minWidth} by ${SETTINGS.minHeight}: the plain headings are shown`;
    }
    return undefined;
  };

  /**
   * Reads both headings' letters. Returns why they cannot be used (the face is not the traced one, a line's letters are off the traced widths), or
   * undefined with the lines. `origin` is the point the letters' positions are measured from.
   */
  function inspect(origin: DOMRect): { problem?: string; from?: Line[]; to?: Line[] } {
    reports = [];
    const take = (root: HTMLElement): Line[] | undefined => {
      const lines = [...root.querySelectorAll<HTMLElement>('.line')].map((el) => measureLine(el, origin));
      let ok = lines.length > 0;
      const out: Line[] = [];
      for (const l of lines) {
        if (l === undefined) {
          ok = false;
          continue;
        }
        const r = pitchReport(l.chars, l.fontSize, l.spacing, SETTINGS.pitchTolerance);
        reports.push({ text: l.chars.map((c) => c.ch).join(''), chars: l.chars.length, expected: r.expected, actual: r.actual, delta: r.delta, ok: r.ok, why: r.why });
        if (!r.ok) ok = false;
        out.push(l);
      }
      return ok ? out : undefined;
    };
    if (source === null || target === null) return { problem: 'a heading is missing' };
    if (!faceLoaded(source)) return { problem: `the display face "${faceName()}" is not loaded yet` };
    const from = take(source);
    const to = take(target);
    if (from === undefined || to === undefined) {
      const bad = reports.find((r) => !r.ok);
      return { problem: bad !== undefined ? `line "${bad.text}": ${bad.why}` : 'a heading line could not be measured' };
    }
    return { from, to };
  }

  /** Where the stage and both headings are, to the pixel: if this changes after a build, the squares no longer lie on the letters. */
  function layoutKey(): string {
    const s = stage?.getBoundingClientRect();
    const a = source?.getBoundingClientRect();
    const b = target?.getBoundingClientRect();
    if (s === undefined || a === undefined || b === undefined || source === null) return '';
    const r = (v: number): number => Math.round(v);
    return [r(s.width), r(s.height), r(a.left - s.left), r(a.top - s.top), r(a.width), r(b.left - s.left), r(b.top - s.top), r(b.width), parseFloat(getComputedStyle(source).fontSize).toFixed(1)].join(',');
  }

  /** Measures the headings, makes the squares and sizes the canvas. Returns why not, or undefined when the scene is ready. */
  function build(): string | undefined {
    const started = performance.now();
    builds++;
    const stageRect = stage?.getBoundingClientRect();
    if (stageRect === undefined || canvas === null || source === null || target === null || ctx === null || hero === null || reveal === null) return 'a part of the scene is missing';
    width = stageRect.width;
    height = stageRect.height;
    ratio = Math.min(window.devicePixelRatio || 1, SETTINGS.maxPixelRatio);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    heroBottom = hero.getBoundingClientRect().bottom - stageRect.top;
    revealBottom = reveal.getBoundingClientRect().bottom - stageRect.top;
    const fit = fitReason(heroBottom, revealBottom, height);
    if (fit !== undefined) return fit;
    measureDistances();
    const storyProblem = story?.build(height);
    if (storyProblem !== undefined) return storyProblem;
    const seen = inspect(stageRect);
    if (seen.problem !== undefined || seen.from === undefined || seen.to === undefined) return seen.problem ?? 'the headings could not be read';
    const { from, to } = seen;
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
    if (plan.count < 50) return `only ${plan.count} squares came out of the headings`;
    frame = newFrame(plan.count);
    const root = getComputedStyle(document.documentElement);
    const paper = hex(root.getPropertyValue('--text'));
    const accent = hex(root.getPropertyValue('--accent'));
    if (paper === undefined || accent === undefined) return 'the paper and accent colours could not be read';
    colours = Array.from({ length: COLOUR_STEPS + 1 }, (_, s) => {
      const f = s / COLOUR_STEPS;
      return `rgb(${[0, 1, 2].map((c) => Math.round((accent[c] as number) + ((paper[c] as number) - (accent[c] as number)) * f)).join(',')})`;
    });
    builtKey = layoutKey();
    lastBuildMs = performance.now() - started;
    return undefined;
  }
  const buildSafe = (): string | undefined => {
    try {
      return build();
    } catch (e) {
      return `error while building: ${e instanceof Error ? e.message : String(e)}`;
    }
  };

  /** Draws progress p: every visible thing, from the one pure function, every time. */
  function paint(s: number, rest: boolean): void {
    const p = p1Of(s);
    const v = visibilityAt(p);
    scene.style.setProperty('--src-a', v.src.toFixed(3));
    scene.style.setProperty('--rest-a', v.rest.toFixed(3));
    scene.style.setProperty('--dst-a', v.dst.toFixed(3));
    scene.style.setProperty('--late-a', v.late.toFixed(3));
    if (scene.dataset.phase !== v.phase) scene.dataset.phase = v.phase;
    story?.paint(p2Of(s), v.late, rest);
    if (plan === undefined || frame === undefined || ctx === null || canvas === null) return;
    const started = performance.now();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (v.canvas > 0.001) {
      fillFrame(plan, p, width, height, frame);
      ctx.globalAlpha = v.canvas;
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
    }
    frames++;
    lastFrameMs = performance.now() - started;
    if (debugRoot !== null) {
      // what the browser says is on screen, not what was meant
      trace.push({
        dir: direction,
        p: progress(),
        drawn: p,
        canvas: getComputedStyle(canvas).opacity,
        h1: getComputedStyle(source as HTMLElement).opacity,
        h2: getComputedStyle(target as HTMLElement).opacity,
        innerHeight: window.innerHeight,
        visualHeight: window.visualViewport?.height,
      });
      if (trace.length > TRACE_LENGTH) trace.shift();
    }
  }

  /** Draws the scroll position as it is now. */
  const repaint = (): void => {
    if (!on) return;
    targetS = scrolled();
    curS = targetS;
    paint(curS, true);
  };

  function tick(now: number): void {
    raf = 0;
    if (!on) return;
    ticks++;
    const dt = Math.min(64, lastTime === 0 ? 16 : now - lastTime);
    lastTime = now;
    targetS = scrolled();
    // the drawn position trails the real one, but never by more than part of a screen (a jump of thousands of pixels does not take a second to arrive)
    const lag = 0.4 * window.innerHeight;
    curS = Math.min(targetS + lag, Math.max(targetS - lag, curS));
    curS += (targetS - curS) * (1 - Math.exp(-dt / follow));
    if (Math.abs(targetS - curS) < 0.4) curS = targetS;
    const resting = curS === targetS && now - lastScrollAt > 140;
    paint(curS, resting);
    if (needsFrame(now, lastScrollAt, curS, targetS)) schedule();
    else {
      lastTime = 0;
      // a scroll has come to rest: the squares must still lie on the letters (nothing moved under them while the page was moving)
      checkLayout('after a scroll');
    }
  }
  function schedule(): void {
    if (raf === 0 && on) raf = requestAnimationFrame(tick);
  }

  /** If the headings or the stage have moved since the squares were made, make them again, and draw at once. */
  function checkLayout(why: string): void {
    if (!on || building || builtKey === '') return;
    if (layoutKey() === builtKey) return;
    rebuilds++;
    note(`rebuild (${why}): the layout moved`);
    const problem = screenProblem() ?? buildSafe();
    if (problem !== undefined) {
      failedAt = `${viewWidth()}x${window.innerHeight}`;
      note(`rebuild failed: ${problem}`);
      return void disable(problem);
    }
    repaint();
  }

  /**
   * Changes the scene between its plain and pinned layouts without moving what the visitor sees. A visitor who has already scrolled past the scene
   * (the script is ready late, or the browser restored their place) keeps their place by the difference in height; the browser's own scroll
   * anchoring is held off for the moment so that it does not do the same a second time.
   */
  function switchLayout(to: 'on' | 'off'): void {
    if (scene.dataset.dissolve === to) return;
    const root = document.documentElement;
    const y = window.scrollY;
    const top = y + scene.getBoundingClientRect().top;
    const before = scene.offsetHeight;
    root.style.setProperty('overflow-anchor', 'none');
    scene.dataset.dissolve = to;
    const after = scene.offsetHeight;
    const next = placeAfterSwitch(y, top, before, after);
    if (Math.abs(next - y) >= 1) window.scrollTo(0, next);
    requestAnimationFrame(() => root.style.removeProperty('overflow-anchor'));
  }

  /** Tries to switch the dissolve on. Cheap when it cannot: the checks that need no pinned layout run first, in the plain one. */
  function attempt(force = false): void {
    if (on || building || stopped) return;
    const key = `${viewWidth()}x${window.innerHeight}`;
    if (!force && failedAt === key) return;
    attempts++;
    let problem = screenProblem();
    if (problem === undefined) {
      try {
        problem = inspect(new DOMRect(0, 0, 0, 0)).problem;
      } catch (e) {
        problem = `error while measuring: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    if (problem !== undefined) {
      state = 'off';
      reason = problem;
      return;
    }
    failedAt = '';
    state = 'waiting';
    reason = 'the pinned layout is being measured';
    building = true;
    switchLayout('on');
    // the pinned layout needs a frame to settle before the headings can be measured
    requestAnimationFrame(() => {
      building = false;
      if (stopped) return;
      const why = screenProblem() ?? buildSafe();
      if (why !== undefined) {
        failedAt = key;
        note(`first build failed: ${why}`);
        return void disable(why);
      }
      on = true;
      state = 'on';
      reason = 'running';
      note('on: first frame drawn');
      repaint();
    });
  }
  function disable(why: string): void {
    on = false;
    plan = undefined;
    frame = undefined;
    builtKey = '';
    if (raf !== 0) cancelAnimationFrame(raf);
    raf = 0;
    switchLayout('off');
    delete scene.dataset.phase;
    story?.clear();
    clearVars();
    ctx?.clearRect(0, 0, canvas?.width ?? 0, canvas?.height ?? 0);
    state = 'off';
    reason = why;
  }

  const onScroll = (): void => {
    scrollEvents++;
    const y = window.scrollY;
    const d = directionOf(lastY, y);
    if (d !== '-') direction = d;
    lastY = y;
    lastScrollAt = performance.now();
    schedule();
  };
  /** Any change of the window or the visual viewport (the mobile toolbar hiding fires these): check the layout and draw at once at the current position. */
  const onViewport = (kind: string): void => {
    resizes++;
    note(`${kind}: window ${window.innerWidth} by ${window.innerHeight}, visual ${Math.round(window.visualViewport?.width ?? 0)} by ${Math.round(window.visualViewport?.height ?? 0)}`);
    if (!on) return;
    checkLayout(kind);
    repaint();
  };
  const onWindowResize = (): void => onViewport('window resize');
  const onVisualResize = (): void => onViewport('visual viewport resize');
  const onStageResize = (): void => {
    window.clearTimeout(rebuildTimer);
    rebuildTimer = window.setTimeout(() => {
      if (stopped || building) return;
      if (!on) return void attempt();
      // only a change of the stage's size matters here; a smaller change is caught by the layout check
      const rect = stage?.getBoundingClientRect();
      if (rect !== undefined && Math.abs(rect.width - width) < 1 && Math.abs(rect.height - height) < 1) return;
      rebuilds++;
      note(`rebuild (stage resized to ${Math.round(rect?.width ?? 0)} by ${Math.round(rect?.height ?? 0)})`);
      const why = screenProblem() ?? buildSafe();
      if (why !== undefined) {
        failedAt = `${viewWidth()}x${window.innerHeight}`;
        note(`rebuild failed: ${why}`);
        return void disable(why);
      }
      repaint();
    }, 100);
  };
  const onMotion = (): void => {
    if (motion.matches) disable('reduced motion is on: the system asks for less movement');
    else attempt(true);
  };
  // a face that finishes loading after the first try gives the effect another chance (a failed try leaves the plain layout, which costs nothing)
  const onFonts = (): void => attempt();
  // a keyboard user who tabs into a part that is faded out is taken to where that part shows
  const onFocusHero = (): void => {
    if (on && p1Of(curS) > 0.06) window.scrollTo({ top: scrollAt(window.scrollY + scene.getBoundingClientRect().top, scene.offsetHeight, stage.offsetHeight, 0) });
  };
  const onFocusReveal = (): void => {
    if (on && curS < d1 + d2 - 2) window.scrollTo({ top: scrollAt(window.scrollY + scene.getBoundingClientRect().top, scene.offsetHeight, stage.offsetHeight, 1) });
  };
  const resizer = new ResizeObserver(onStageResize);
  const onError = (e: ErrorEvent | PromiseRejectionEvent): void => {
    errors++;
    lastError = e instanceof ErrorEvent ? e.message : String((e as PromiseRejectionEvent).reason);
  };
  const onTab = (): void => {
    if (debugBody === null || debugTab === null) return;
    debugBody.hidden = !debugBody.hidden;
    debugTab.setAttribute('aria-expanded', String(!debugBody.hidden));
    show();
  };

  resizer.observe(stage);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onWindowResize);
  window.visualViewport?.addEventListener('resize', onVisualResize);
  motion.addEventListener('change', onMotion);
  hero.addEventListener('focusin', onFocusHero);
  reveal.addEventListener('focusin', onFocusReveal);
  document.fonts.addEventListener('loadingdone', onFonts);
  window.addEventListener('load', onFonts);
  let readout = 0;
  if (debugRoot !== null) {
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onError);
    debugTab?.addEventListener('click', onTab);
    readout = window.setInterval(show, 250);
  }
  void document.fonts.ready.then(onFonts);
  attempt(true);
  show();

  return () => {
    stopped = true;
    window.clearTimeout(rebuildTimer);
    window.clearInterval(readout);
    resizer.disconnect();
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onWindowResize);
    window.visualViewport?.removeEventListener('resize', onVisualResize);
    window.removeEventListener('load', onFonts);
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onError);
    debugTab?.removeEventListener('click', onTab);
    document.fonts.removeEventListener('loadingdone', onFonts);
    motion.removeEventListener('change', onMotion);
    hero.removeEventListener('focusin', onFocusHero);
    reveal.removeEventListener('focusin', onFocusReveal);
    disable('stopped');
  };
}
