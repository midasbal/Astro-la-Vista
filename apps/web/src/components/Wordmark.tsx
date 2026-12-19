import { WORDMARK_BOX, WORDMARK_GLYPHS, WORDMARK_SHAPES } from '../brand/wordmark-data.ts';

/**
 * The wordmark "Astro la Vista": the orbit through the o and "la" in the italic serif, drawn from outlines, so it needs no font file
 * and looks the same everywhere. Colours come from the classes in base.css (the letters take the text colour, the details the accent);
 * the size comes from the size class: "header" for the bar at the top, "large" for a hero. Nothing is styled inline.
 *
 * Accessibility: the drawing is hidden from screen readers, and the name is given as text that only they read, so a link around the
 * wordmark is announced as "Astro la Vista".
 */
export function Wordmark({ size = 'header', className }: { size?: 'header' | 'large' | 'giant'; className?: string }) {
  return (
    <span className={`wordmark wordmark-${size}${className === undefined ? '' : ` ${className}`}`}>
      <svg className="wordmark-drawing" viewBox={WORDMARK_BOX.join(' ')} aria-hidden="true" focusable="false">
        {WORDMARK_SHAPES.map((shape, i) =>
          shape.t === 'g' ? (
            <path
              key={i}
              className={`wordmark-${shape.k}`}
              d={WORDMARK_GLYPHS[shape.g] ?? ''}
              transform={`translate(${shape.x} ${shape.y})${shape.s === undefined ? '' : ` scale(${shape.s})`}`}
            />
          ) : (
            <path key={i} className={`wordmark-${shape.k}`} d={shape.d} strokeWidth={shape.w} />
          ),
        )}
      </svg>
      <span className="visually-hidden">Astro la Vista</span>
    </span>
  );
}

/**
 * The orbit mark (the favicon's form): the o of the wordmark with its ring, cropped square. Decorative: the name is given by the text next to it.
 */
export function OrbitMark({ className }: { className?: string }) {
  const back = WORDMARK_SHAPES[0];
  const front = WORDMARK_SHAPES[WORDMARK_SHAPES.length - 1];
  const o = WORDMARK_SHAPES.find((s) => s.t === 'g' && s.g === 'o');
  return (
    <svg className={`orbit-mark${className === undefined ? '' : ` ${className}`}`} viewBox="3400 -900 1140 1140" aria-hidden="true" focusable="false">
      {back?.t === 'd' && <path className="wordmark-as" d={back.d} strokeWidth={back.w * 1.4} />}
      {o?.t === 'g' && <path className="wordmark-p" d={WORDMARK_GLYPHS[o.g] ?? ''} transform={`translate(${o.x} ${o.y})`} />}
      {front?.t === 'd' && <path className="wordmark-as" d={front.d} strokeWidth={front.w * 1.4} />}
    </svg>
  );
}
