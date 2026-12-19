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
