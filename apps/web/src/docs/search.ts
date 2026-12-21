// The docs search: pure, so it runs in the browser from the static index and in the tests. Words are matched as prefixes, every word of the query must match, a match in
// a heading counts more than one in the text, and a page's own entry comes before its sections.
import type { SearchEntry } from './types.ts';

export const normal = (text: string): string => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const words = (text: string): string[] => normal(text).split(/[^a-z0-9]+/).filter((w) => w !== '');

export interface Hit {
  readonly entry: SearchEntry;
  readonly score: number;
}

export function search(index: readonly SearchEntry[], query: string, limit = 8): Hit[] {
  const terms = words(query);
  if (terms.length === 0) return [];
  const hits: Hit[] = [];
  for (const entry of index) {
    const head = words(entry.heading);
    const page = words(entry.page);
    const body = words(entry.text);
    let score = 0;
    let all = true;
    for (const term of terms) {
      const inHead = head.some((w) => w === term) ? 6 : head.some((w) => w.startsWith(term)) ? 4 : 0;
      const inPage = page.some((w) => w.startsWith(term)) ? 2 : 0;
      const inBody = body.some((w) => w === term) ? 2 : body.some((w) => w.startsWith(term)) ? 1 : 0;
      const got = inHead + inPage + inBody;
      if (got === 0) {
        all = false;
        break;
      }
      score += got;
    }
    if (all) hits.push({ entry, score: score + (entry.path.includes('#') ? 0 : 1) });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** A short piece of the entry's text around the first word that matched, for the result's second line. */
export function snippet(entry: SearchEntry, query: string, length = 110): string {
  const text = entry.text;
  const terms = words(query);
  const lower = normal(text);
  let at = -1;
  for (const term of terms) {
    const found = lower.indexOf(term);
    if (found >= 0 && (at < 0 || found < at)) at = found;
  }
  if (at < 0) return text.slice(0, length).trim();
  const start = Math.max(0, at - 30);
  const cut = text.slice(start, start + length).trim();
  return `${start > 0 ? '...' : ''}${cut}${start + length < text.length ? '...' : ''}`;
}
