// The browser side of the recorded rescue that follows the heading in the landing scene: it writes the texts' opacity and shift and draws the timeline
// on a canvas for the story's scroll progress. The scene's controller (dissolve.ts) owns the pinned layout, the scroll position and the frames; this
// file only draws what it is told, and every call draws everything from the pure functions in replay-math.ts (nothing is skipped because the last
// frame wrote the same). Styles are set only through the CSSOM; the picture is a canvas, so it holds no style at all.
import { layoutScene, sceneAt, fontFor } from './replay-math.ts';
import type { Primitive, Role, Timeline } from './replay-math.ts';

export interface StoryDriver {
  /** Measures the pinned layout and sizes the canvas. Returns why the story cannot be shown on this screen, or undefined. */
  build(stageHeight: number): string | undefined;
  /** Draws the story at progress p2 (0 to 1 through the story). `intro` is how much of the introduction the dissolve has brought in. `rest` is true when the page is at rest. */
  paint(p2: number, intro: number, rest: boolean): void;
  /** Takes every mark the script made off the page. */
  clear(): void;
  /** A few lines for the debug readout. */
  debug(): { tab: string; body: string };
  /** The smallest stage height the story can live in at the last measure (its composition at the picture's floor, with the room the second section keeps below the pill), or undefined before one. */
  height(): number | undefined;
}

/** How much of the last part's half-slot of rest is cut: the last composition is held for 0.15 of a part, not half of one. */
const END_TRIM = 0.35;

const hex = (value: string): [number, number, number] | undefined => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value.trim());
  return m === null ? undefined : [parseInt(m[1] as string, 16), parseInt(m[2] as string, 16), parseInt(m[3] as string, 16)];
};

export function createStoryDriver(scene: HTMLElement, timeline: Timeline, slots: number): StoryDriver | undefined {
  const inner = scene.querySelector<HTMLElement>('.reveal-inner');
  const intro = scene.querySelector<HTMLElement>('[data-story-intro]');
  const label = scene.querySelector<HTMLElement>('[data-story-label]');
  const steps = [...scene.querySelectorAll<HTMLElement>('[data-step]')];
  const ticks = [...scene.querySelectorAll<HTMLElement>('[data-tick]')];
  const count = scene.querySelector<HTMLElement>('[data-count]');
  const end = scene.querySelector<HTMLElement>('[data-story-end]');
  const visual = scene.querySelector<HTMLElement>('.story-visual');
  const stack = scene.querySelector<HTMLElement>('.story-steps');
  const canvas = scene.querySelector<HTMLCanvasElement>('canvas[data-story-canvas]');
  const ctx = canvas?.getContext('2d') ?? null;
  if (inner === null || intro === null || label === null || end === null || visual === null || stack === null || canvas === null || ctx === null || steps.length !== slots - 1) return undefined;

  let width = 0;
  let height = 0;
  let ratio = 1;
  let font = 12;
  let family = 'monospace';
  let colours: Record<Role, [number, number, number]> | undefined;
  let frames = 0;
  let lastMs: number | undefined;
  let lastU = 0;
  let lastSlot = 0;
  let lastView: readonly [number, number] = timeline.views[0] as readonly [number, number];
  let drawn = 0;
  let measured: number | undefined;

  const rgb = (c: [number, number, number], alpha: number): string => `rgba(${c[0]},${c[1]},${c[2]},${alpha.toFixed(3)})`;

  function build(stageHeight: number): string | undefined {
    const box = inner?.getBoundingClientRect();
    if (box === undefined || canvas === null) return 'the story is missing a part';
    // the text's place is as tall as the tallest step and no taller, so that the picture beside it is as tall as the composition needs
    inner?.style.removeProperty('--text-h');
    const tallest = Math.max(...steps.map((li) => li.scrollHeight), (intro as HTMLElement).scrollHeight);
    (inner as HTMLElement).style.setProperty('--text-h', `${Math.ceil(tallest)}px`);
    // on a narrow screen the picture is stacked above the text and takes the room that is left over (on a wide one it is as tall as the text beside it)
    inner?.style.removeProperty('--visual-h');
    const stacked = (visual as HTMLElement).getBoundingClientRect().left <= (stack as HTMLElement).getBoundingClientRect().left + 2;
    const natural = (inner as HTMLElement).getBoundingClientRect();
    // the second section keeps its top clear of the floating pill and a little air below (landing.css): the composition lives in what is left
    const sectionStyle = getComputedStyle(scene.querySelector('.reveal') as HTMLElement);
    const pad = (parseFloat(sectionStyle.paddingTop) || 0) + (parseFloat(sectionStyle.paddingBottom) || 0);
    measured = natural.height + pad;
    if (stacked) {
      const room = stageHeight - pad - natural.height;
      if (room > 8) {
        const visualHeight = (visual as HTMLElement).getBoundingClientRect().height;
        (inner as HTMLElement).style.setProperty('--visual-h', `${Math.floor(Math.min(visualHeight + room, stageHeight * 0.55))}px`);
      }
    }
    const after = (inner as HTMLElement).getBoundingClientRect();
    // what the stage holds below the composition: the next section is drawn up into it (the stylesheet reads --scene-tail), so the scene hands over at once
    const stageBox = scene.querySelector('.scene-stage')?.getBoundingClientRect();
    if (stageBox !== undefined) scene.style.setProperty('--scene-tail', `${Math.max(0, Math.floor(stageBox.bottom - after.bottom))}px`);
    if (after.height > stageHeight - pad + 1) return `the story is ${Math.round(after.height)} tall and the stage ${Math.round(stageHeight)} with ${Math.round(pad)} kept clear of the header: its end would be cut off`;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!(w >= 240 && h >= 170)) return `the timeline would be ${Math.round(w)} by ${Math.round(h)}, smaller than 240 by 170`;
    width = w;
    height = h;
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    font = fontFor(w);
    const root = getComputedStyle(document.documentElement);
    const paper = hex(root.getPropertyValue('--text'));
    const read = hex(root.getPropertyValue('--read'));
    const muted = hex(root.getPropertyValue('--muted'));
    const accent = hex(root.getPropertyValue('--accent'));
    const ground = hex(root.getPropertyValue('--ground'));
    if (paper === undefined || read === undefined || muted === undefined || accent === undefined || ground === undefined) return 'the colours could not be read';
    colours = { paper, read, muted, accent, ground };
    family = getComputedStyle(label as HTMLElement).fontFamily;
    warm();
    return undefined;
  }

  /** Sets every string of the picture once, nearly invisible, so that the first frame the visitor sees does not wait for the browser to shape the letters. */
  function warm(): void {
    if (ctx === null) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.font = `400 ${font}px ${family}`;
    ctx.globalAlpha = 0.01;
    for (const m of timeline.markers) {
      ctx.fillText(m.name, 0, font);
      ctx.fillText(m.number, 0, font);
    }
    for (const s of timeline.spans) ctx.fillText(s.text, 0, font);
    for (const k of timeline.kept) {
      ctx.fillText(k.name, 0, font);
      ctx.fillText(k.amount, 0, font);
    }
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, width, height);
  }

  function draw(list: readonly Primitive[]): void {
    if (ctx === null || colours === undefined) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1;
    ctx.font = `400 ${font}px ${family}`;
    for (const p of list) {
      if (p.kind === 'rect') {
        if (p.outline) {
          ctx.strokeStyle = rgb(colours[p.role], p.alpha);
          ctx.strokeRect(p.x + 0.5, p.y + 0.5, p.w - 1, p.h - 1);
        } else {
          const c = colours.paper;
          const a = colours.accent;
          const mix: [number, number, number] = [c[0] + (a[0] - c[0]) * p.accent, c[1] + (a[1] - c[1]) * p.accent, c[2] + (a[2] - c[2]) * p.accent].map(Math.round) as [number, number, number];
          ctx.fillStyle = rgb(mix, p.alpha);
          ctx.fillRect(p.x, p.y, p.w, p.h);
        }
      } else if (p.kind === 'line') {
        ctx.strokeStyle = rgb(colours[p.role], p.alpha);
        ctx.beginPath();
        ctx.moveTo(p.x1, p.y1);
        ctx.lineTo(p.x2, p.y2);
        ctx.stroke();
      } else {
        ctx.fillStyle = rgb(colours[p.role], p.alpha);
        ctx.textAlign = p.align === 'start' ? 'left' : p.align === 'end' ? 'right' : 'center';
        ctx.fillText(p.text, p.x, p.y);
      }
    }
  }

  function paint(p2: number, introIn: number, rest: boolean): void {
    const started = performance.now();
    // the last part is reached a little before the end of the scroll and held for a short rest only (a long hold of an unchanging screen reads as a gap)
    const state = sceneAt(timeline, slots, Math.min(1, (p2 * (slots - END_TRIM)) / slots));
    const put = (el: HTMLElement, alpha: number, shift: number): void => {
      el.style.setProperty('opacity', alpha.toFixed(3));
      el.style.setProperty('transform', `translate3d(0, ${shift.toFixed(2)}px, 0)`);
      el.dataset.on = alpha > 0.5 ? '1' : '';
    };
    const t0 = state.texts[0];
    if (t0 !== undefined) put(intro as HTMLElement, introIn * t0.alpha, t0.shift);
    steps.forEach((li, j) => {
      const t = state.texts[j + 1];
      if (t !== undefined) put(li, t.alpha, t.shift);
    });
    put(end as HTMLElement, state.kept, (1 - state.kept) * 10);
    (label as HTMLElement).style.setProperty('opacity', state.frame.toFixed(3));
    (visual as HTMLElement).style.setProperty('opacity', state.frame.toFixed(3));
    const current = Math.max(1, Math.min(steps.length, state.slot));
    ticks.forEach((tick, j) => tick.style.setProperty('opacity', (state.frame * (1 - state.kept) * (0.22 + 0.78 * (state.texts[j + 1]?.alpha ?? 0))).toFixed(3)));
    if (count !== null) {
      const text = `${String(current).padStart(2, '0')} / ${String(steps.length).padStart(2, '0')}`;
      if (count.textContent !== text) count.textContent = text;
      count.style.setProperty('opacity', (state.frame * (1 - state.kept)).toFixed(3));
    }
    const layout = layoutScene(timeline, state, { width, height, font, ratio, snap: rest });
    draw(layout.primitives);
    lastU = state.u;
    lastSlot = state.slot;
    lastView = state.view;
    drawn = layout.primitives.length;
    frames++;
    lastMs = performance.now() - started;
  }

  function clear(): void {
    scene.style.removeProperty('--scene-tail');
    for (const el of [intro, label, count, end, visual, ...steps, ...ticks]) {
      if (el === null) continue;
      el.style.removeProperty('opacity');
      el.style.removeProperty('transform');
      delete el.dataset.on;
    }
    if (ctx !== null && canvas !== null) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  function debug(): { tab: string; body: string } {
    const shown = steps.map((li) => Number(getComputedStyle(li).opacity).toFixed(2)).join(' ');
    const v = lastView;
    return {
      tab: `story s${lastSlot}`,
      body: `STORY: slot ${lastSlot} of ${slots - 1}, u ${lastU.toFixed(3)}; view ${v[0].toFixed(1)} to ${v[1].toFixed(1)}; picture ${Math.round(width)} by ${Math.round(height)} at ${ratio}x, font ${font}\nmarks ${drawn}; frames ${frames}; last frame ${lastMs === undefined ? '-' : lastMs.toFixed(2)} ms\nstep text opacity as the browser reports it: ${shown}`,
    };
  }

  return { build, paint, clear, debug, height: () => measured };
}
