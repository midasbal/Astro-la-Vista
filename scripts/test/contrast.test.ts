import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../../apps/web/src/app/tokens.css', import.meta.url), 'utf8');
const tokens = new Map<string, string>();
for (const m of css.matchAll(/(--[a-z-]+):\s*([^;]+);/g)) tokens.set(m[1] as string, (m[2] as string).replace(/\/\*[\s\S]*?\*\//g, '').trim());
/** A token's colour as hex, following var() aliases. */
function colour(name: string): string {
  let value = tokens.get(name);
  for (let i = 0; i < 5 && value?.startsWith('var('); i++) value = tokens.get(/var\((--[a-z-]+)\)/.exec(value)?.[1] ?? '');
  if (value === undefined || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${name} is not a plain colour: ${value}`);
  return value;
}
const linear = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const lum = (hex: string): number => {
  const [r, g, b] = linear(hex) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

test('every text on a supporting colour passes WCAG AA (4.5 to 1)', () => {
  // [text, surface]: each pair is a use in the landing sections (a card's words, a numbered tab, a heading's key word, a quiet state)
  const pairs: [string, string][] = [
    ['--text', '--oxblood'],
    ['--read', '--oxblood'],
    ['--muted', '--oxblood'],
    ['--accent', '--oxblood'],
    ['--sage', '--oxblood'],
    ['--text', '--oxblood-raised'],
    ['--read', '--oxblood-raised'],
    ['--muted', '--oxblood-raised'],
    ['--accent', '--oxblood-raised'],
    ['--text', '--crimson-block'],
    ['--button-text', '--accent'],
    ['--sage', '--sage-deep'],
    ['--text', '--sage-deep'],
    ['--muted', '--sage-deep'],
    ['--accent', '--ground'],
    ['--sage', '--ground'],
    ['--muted', '--ground'],
    ['--read', '--ground'],
    ['--text', '--ground'],
    // the app pages: the states' words on the page ground and on the surfaces, the raised ground, the footer's pair, a primary button
    ['--state-back', '--ground'],
    ['--state-back', '--oxblood'],
    ['--state-quiet', '--ground'],
    ['--state-unread', '--ground'],
    ['--text', '--raised'],
    ['--read', '--raised'],
    ['--muted', '--raised'],
    ['--accent', '--raised'],
    ['--button-text', '--paper'],
  ];
  for (const [text, surface] of pairs) assert.ok(ratio(colour(text), colour(surface)) >= 4.5, `${text} on ${surface} is ${ratio(colour(text), colour(surface)).toFixed(2)}`);
});

test('the heading treatment is one pair of tokens, and the supporting colours stay in the palette\'s hues (reds and the sage), not new ones', () => {
  assert.equal(colour('--mark-bg'), colour('--crimson-block'));
  assert.equal(colour('--mark-ink'), colour('--text'));
  const hue = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    if (d === 0) return 0;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return Math.round(((h * 60) + 360) % 360);
  };
  for (const name of ['--oxblood', '--oxblood-raised', '--oxblood-line', '--crimson-block']) {
    const h = hue(colour(name));
    assert.ok(h <= 360 && (h <= 360 && h >= 345 || h <= 12), `${name} is hue ${h}, outside the accent's red`);
  }
  const sage = hue(colour('--sage-deep'));
  assert.ok(Math.abs(sage - hue(colour('--sage'))) <= 20, `--sage-deep is hue ${sage}, not the sage's`);
  // the one spacing token of the landing is defined once
  assert.match(tokens.get('--section-gap') ?? '', /^clamp\(/);
});

test('the colour rules for later sections are written where the tokens are', () => {
  assert.match(css, /supporting colours, all derived from the palette/);
  assert.match(css, /rules for using them are pinned by scripts\/test\/contrast\.test\.ts/);
});
