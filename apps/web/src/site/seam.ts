// The seam above the footer: a few rows of crimson squares that step up into whatever is above the footer (the closing section's oxblood on the landing, the page's ink on every
// other page), thicker toward the footer, sparse at the top and whole in the last row (so the footer's own edge has no holes). Static: nothing moves. The squares are one tile of a repeating pattern (an SVG pattern, so no CSS gradient is used);
// the tile is an odd number of squares wide so that its repeat is not seen as a rhythm. Which squares are filled is fixed by a small hash of their place, never by chance at render time.
export const SEAM = { size: 20, cols: 23, rows: 4, density: [0.12, 0.34, 0.62, 1] as readonly number[] } as const;

/** A number from 0 up to but not including 1, fixed by the place (column, row). */
export function seamNoise(col: number, row: number): number {
  let h = Math.imul(col + 1, 0x9e3779b1) ^ Math.imul(row + 7, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export interface SeamSquare {
  readonly x: number;
  readonly y: number;
}

/** The filled squares of the tile, in user units of the SVG (one unit is one pixel). */
export function seamSquares(): SeamSquare[] {
  const out: SeamSquare[] = [];
  for (let row = 0; row < SEAM.rows; row++)
    for (let col = 0; col < SEAM.cols; col++) if (seamNoise(col, row) < (SEAM.density[row] ?? 0)) out.push({ x: col * SEAM.size, y: row * SEAM.size });
  return out;
}

export const SEAM_HEIGHT = SEAM.rows * SEAM.size;
export const SEAM_TILE = SEAM.cols * SEAM.size;
