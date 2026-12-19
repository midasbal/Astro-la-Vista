import { MARKS, type Shape } from './marks-data.ts';

/**
 * The name as outlines (kind "word") or its square favicon form (kind "icon"), for a display face and a treatment.
 * Colours come from classes (see lab.css), so the same drawing works in every palette and mode; nothing is styled inline.
 */
export function Mark({ type, mark, kind, className }: { type: string; mark: string; kind: 'word' | 'icon'; className?: string }) {
  const face = MARKS[type];
  const drawing = kind === 'word' ? face?.marks[mark] : face?.favicons[mark];
  if (face === undefined || drawing === undefined) return null;
  const shape = (s: Shape, i: number) => {
    if (s.t === 'g') {
      const transform = `translate(${s.x} ${s.y})${s.s === undefined ? '' : ` scale(${s.s})`}`;
      return <path key={i} className={s.k} d={face.glyphs[s.g] ?? ''} transform={transform} />;
    }
    if (s.t === 'r') return <rect key={i} className={s.k} x={s.x} y={s.y} width={s.w} height={s.h} />;
    return <path key={i} className={s.k} d={s.d} strokeWidth={s.w} />;
  };
  return (
    <svg className={`lab-mk${className === undefined ? '' : ` ${className}`}`} viewBox={drawing.box.join(' ')} role="img" aria-label="Astro la Vista" focusable="false">
      {drawing.shapes.map(shape)}
    </svg>
  );
}
