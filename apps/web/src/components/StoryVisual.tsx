import { fontFor, layoutScene, staticState } from '../landing/replay-math.ts';
import type { Primitive } from '../landing/replay-math.ts';
import type { Story } from '../landing/story.ts';

/** The size the timeline is drawn at in the served page and for visitors without script (it scales to its box; the script draws a canvas of its own at the size shown). */
const WIDTH = 360;
const HEIGHT = 470;
const r = (n: number): number => Math.round(n * 100) / 100;

function Mark({ p }: { p: Primitive }) {
  if (p.kind === 'rect') {
    const cls = p.outline ? 'tl-outline' : p.accent >= 0.5 ? 'tl-accent' : 'tl-paper';
    return <rect className={cls} x={r(p.x)} y={r(p.y)} width={r(p.w)} height={r(p.h)} opacity={p.alpha < 0.999 ? r(p.alpha) : undefined} />;
  }
  if (p.kind === 'line') return <line className={`tl-line tl-${p.role}`} x1={r(p.x1)} y1={r(p.y1)} x2={r(p.x2)} y2={r(p.y2)} opacity={p.alpha < 0.999 ? r(p.alpha) : undefined} />;
  return (
    <text className={`tl-text tl-${p.role}`} x={r(p.x)} y={r(p.y)} fontSize={p.size} textAnchor={p.align} opacity={p.alpha < 0.999 ? r(p.alpha) : undefined}>
      {p.text}
    </text>
  );
}

/** The whole timeline drawn once, every label and every bar showing: what a visitor without script, with reduced motion, or on a screen the pinned story does not fit, sees. */
export function StoryVisual({ story }: { story: Story }) {
  const layout = layoutScene(story.timeline, staticState(story.timeline, story.slots), { width: WIDTH, height: HEIGHT, font: fontFor(WIDTH), ratio: 1, snap: false, clampLabels: true });
  return (
    <svg className="story-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} focusable="false">
      {layout.primitives.map((p, i) => (
        <Mark key={i} p={p} />
      ))}
    </svg>
  );
}
