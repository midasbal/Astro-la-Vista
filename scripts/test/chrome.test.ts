// The site's header and footer: when the header turns into the pill and back (a threshold with hysteresis and a dwell), the morph's movement (critically damped, reversible, no
// overshoot), the menu's focus handling, the words and the links (only to pages and sections that exist), the stylesheet's guards (tokens only, no shadow, gradient or blur, every text
// pair on the footer's field at 4.5 or more), the sources' promises, the watcher's antenna, and check-site's checks of the served markup.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FOOTER, HEADER_CTA, HEADER_LINKS, REPOSITORY_URL, chromeHrefs, isCurrent } from '../../apps/web/src/site/chrome.ts';
import {
  MORPH_REST_FULL, PILL_DWELL_MS, PILL_ENTER_Y, PILL_EXIT_Y, PILL_UP_TRAVEL, morphAtRest, morphStep, navOpacity, nextHeaderState, pillOpacity, trapTarget, travelAfter,
} from '../../apps/web/src/site/header-math.ts';
import type { Morph } from '../../apps/web/src/site/header-math.ts';
import { CHROME_ANCHORS, anchorProblems, chromeProblems } from '../check-site.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const chromeCss = read('apps/web/src/app/chrome.css');
const tokens = read('apps/web/src/app/tokens.css');
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '');

test('the header: full near the top, the pill past the threshold going down, the full header again after an upward run or at the top, never flickering at the threshold', () => {
  assert.equal(nextHeaderState('full', 10, 5, 1000), 'full');
  assert.equal(nextHeaderState('full', PILL_ENTER_Y + 1, 30, 1000), 'pill');
  assert.equal(nextHeaderState('full', PILL_ENTER_Y + 1, -30, 1000), 'full', 'past the threshold but going up: stays full');
  assert.equal(nextHeaderState('full', PILL_ENTER_Y - 1, 30, 1000), 'full');
  assert.equal(nextHeaderState('pill', 800, 40, 1000), 'pill');
  assert.equal(nextHeaderState('pill', 800, -(PILL_UP_TRAVEL - 1), 1000), 'pill', 'a small step up changes nothing');
  assert.equal(nextHeaderState('pill', 800, -PILL_UP_TRAVEL, 1000), 'full');
  assert.equal(nextHeaderState('pill', PILL_EXIT_Y, 0, 0), 'full', 'back at the top: always, even inside the dwell');
  assert.equal(nextHeaderState('full', 500, 50, PILL_DWELL_MS - 1), 'full', 'a change is refused inside the dwell');
  assert.equal(nextHeaderState('pill', 500, -50, PILL_DWELL_MS - 1), 'pill');
  // a thumb wobbling across the threshold: no state change inside the dwell, so at most one change per dwell
  let state: 'full' | 'pill' = 'full';
  let changes = 0;
  let since = 1000;
  for (let i = 0; i < 40; i++) {
    const y = PILL_ENTER_Y + (i % 2 === 0 ? 6 : -6);
    const next = nextHeaderState(state, y, i % 2 === 0 ? 12 : -12, since);
    since += 16;
    if (next !== state) { state = next; changes += 1; since = 0; }
  }
  assert.ok(changes <= 1, `${changes} changes at the threshold`);
  assert.ok(PILL_EXIT_Y < PILL_ENTER_Y, 'a band between the two thresholds');
});

test('the travel: the same direction adds up, a change of direction starts again', () => {
  assert.equal(travelAfter(0, 10), 10);
  assert.equal(travelAfter(10, 5), 15);
  assert.equal(travelAfter(15, -4), -4);
  assert.equal(travelAfter(-4, -6), -10);
  assert.equal(travelAfter(7, 0), 7);
});

test('the morph: eases in and out without overshoot, settles, and turns smoothly when the target changes', () => {
  let m: Morph = MORPH_REST_FULL;
  let prev = 0;
  let steps = 0;
  while (!morphAtRest(m, 1) && steps < 200) {
    m = morphStep(m, 1, 16);
    assert.ok(m.p >= prev - 1e-9 && m.p <= 1, 'monotonic and never past the target');
    prev = m.p;
    steps += 1;
  }
  assert.ok(steps * 16 > 250 && steps * 16 < 1000, `settles in ${steps * 16} ms`);
  const first = morphStep(MORPH_REST_FULL, 1, 16);
  assert.ok(first.p < 0.05, 'a gentle start');
  // reversing half way: the position never jumps and the speed changes continuously
  let a: Morph = MORPH_REST_FULL;
  for (let i = 0; i < 12; i++) a = morphStep(a, 1, 16);
  const before = a;
  const after = morphStep(a, 0, 16);
  assert.ok(Math.abs(after.p - before.p) < 0.05, 'no jump in position');
  assert.ok(Math.abs(after.v - before.v) < 2.5, 'the speed changes by a bounded step (finite acceleration), it does not jump');
  assert.ok(morphStep(MORPH_REST_FULL, 1, 5000).p < 0.2, 'a long frame is capped');
  assert.ok(navOpacity(0) === 1 && navOpacity(0.5) === 0 && navOpacity(1) === 0);
  assert.ok(pillOpacity(0) === 0 && pillOpacity(1) === 1 && pillOpacity(0.45) === 0);
  for (let i = 1; i <= 20; i++) assert.ok(navOpacity(i / 20) <= navOpacity((i - 1) / 20) && pillOpacity(i / 20) >= pillOpacity((i - 1) / 20));
});

test('the menu: Tab wraps from the last control to the first and Shift+Tab the other way; focus outside the menu comes in', () => {
  assert.equal(trapTarget(5, 6, false), 0);
  assert.equal(trapTarget(0, 6, true), 5);
  assert.equal(trapTarget(2, 6, false), null);
  assert.equal(trapTarget(2, 6, true), null);
  assert.equal(trapTarget(-1, 6, false), 0);
  assert.equal(trapTarget(-1, 6, true), 5);
  assert.equal(trapTarget(0, 0, false), -1);
  assert.equal(trapTarget(0, 1, false), 0, 'one control: Tab stays on it');
});

test('the links: header and footer go only to pages and sections that exist; the current page is marked', () => {
  const pages = ['/', '/w', '/s', '/replay', '/gate'];
  for (const href of chromeHrefs()) {
    const [path = '', hash = ''] = href.split('#');
    assert.ok(pages.includes(path), `${href} is a page of the site`);
    if (hash !== '') assert.ok((path === '/' && (CHROME_ANCHORS as readonly string[]).includes(hash)) || (path === '/replay' && hash === 'verify'), `${href} is a section that exists`);
  }
  assert.deepEqual(HEADER_LINKS.map((l) => l.href), ['/', '/w', '/replay', '/s']);
  assert.equal(HEADER_CTA.href, '/w');
  const home = HEADER_LINKS[0]!;
  const wallet = HEADER_LINKS[3]!;
  assert.ok(isCurrent(home, '/') && !isCurrent(home, '/w'));
  assert.ok(isCurrent(wallet, '/s') && isCurrent(wallet, '/s/GABC') && isCurrent(wallet, '/s/'));
  assert.ok(!isCurrent(wallet, '/sx'));
  assert.ok(REPOSITORY_URL === undefined || /^https:\/\//.test(REPOSITORY_URL));
  for (const col of FOOTER.columns) for (const l of col.links) if (l.external === true) assert.ok(/^https:\/\//.test(l.href));
  const words = [FOOTER.statement, FOOTER.sentence, FOOTER.fine, ...FOOTER.columns.flatMap((c) => [c.label, ...c.links.map((l) => l.label), ...(c.plain ?? [])])];
  for (const w of words) {
    assert.ok(!/[\u2013\u2014]/.test(w), `a dash in "${w}"`);
    assert.ok(!/audit/i.test(w), `a claim of review in "${w}"`);
  }
  assert.ok(FOOTER.fine.startsWith('\u00a9 2026 Astro la Vista') && FOOTER.fine.includes('Not financial advice') && FOOTER.fine.includes('Build Your Bridge'));
});

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);
}
const token = (name: string): string => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokens)?.[1] ?? '';
const contrast = (a: string, b: string): number => {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('the footer field: every text pair is at 4.5 or more, and the details that are only drawn stay readable as shapes', () => {
  const field = token('crimson-block');
  assert.ok(contrast(token('text'), field) >= 4.5, `paper on the field ${contrast(token('text'), field).toFixed(2)}`);
  assert.ok(contrast(token('button-text'), token('text')) >= 4.5, 'the button label on its paper');
  assert.ok(contrast(token('oxblood'), field) >= 2.2, 'the wordmark details on the field (drawn shapes, 3 for graphics was not the aim: they are tone on tone)');
  assert.match(chromeCss, /--foot-ink:\s*var\(--text\)/);
  assert.match(chromeCss, /--foot-sub:\s*var\(--text\)/, 'every text is paper: the muted greys do not reach 4.5 on this field');
  assert.match(chromeCss, /--foot-bg:\s*var\(--crimson-block\)/);
});

test('the stylesheet: tokens only, no shadow, gradient, blur or will-change, transitions of transform, opacity and colour only, the narrow pill, reduced motion', () => {
  const css = stripComments(chromeCss);
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop|will-change/.test(css));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), 'every colour is a token');
  for (const m of css.matchAll(/color-mix\(([^;]*)\)/g)) assert.ok(/var\(--/.test(m[1] ?? ''), 'a mix of tokens');
  for (const m of css.matchAll(/transition:([^;]*);/g)) {
    for (const part of (m[1] ?? '').replace(/\([^)]*\)/g, '').split(',')) {
      const prop = part.trim().split(/\s+/)[0] ?? '';
      assert.ok(['opacity', 'transform', 'text-decoration-color', 'none'].includes(prop), `a transition of ${prop}`);
    }
  }
  assert.match(css, /@media \(max-width: 63\.99rem\)[\s\S]*--hp:\s*1/, 'below 64rem the pill is the header');
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /\.site-header\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /\.skip-link:focus\s*\{[^}]*transform:\s*none/);
  assert.match(css, /\.hdr-bar\s*\{[^}]*width:\s*calc\(/);
});

test('the sources: one number written to the header, listeners that are removed, the menu closes on Escape, content behind it is inert, reduced motion is instant', () => {
  const scene = read('apps/web/src/site/header-scene.ts');
  const header = read('apps/web/src/components/SiteHeader.tsx');
  assert.match(scene, /requestAnimationFrame/);
  assert.ok(!/setInterval/.test(scene));
  assert.match(scene, /setProperty\('--hp'/);
  assert.ok(!/\.style\.(left|top|width|height|margin|padding)\b/.test(scene), 'no layout property written');
  assert.match(scene, /passive: true/);
  assert.match(scene, /prefers-reduced-motion: reduce/);
  assert.match(scene, /reduce\.matches/);
  assert.match(scene, /e\.key === 'Escape'/);
  assert.match(scene, /\.inert = true/);
  assert.match(scene, /trapTarget/);
  assert.match(scene, /documentElement\.classList\.add\('menu-open'\)/);
  assert.match(scene, /removeEventListener\('scroll'/);
  assert.match(header, /class[N]ame="skip-link"|className="skip-link"/);
  assert.match(header, /aria-label="Main"/);
  assert.match(header, /aria-modal="true"/);
  assert.match(header, /aria-expanded="false"/);
  assert.match(header, /aria-controls="menu-sheet"/);
  assert.match(header, /aria-current/);
});

test('the watcher: a centred signal light on a thin stem, dimmed in step with the blink and never with reduced motion', () => {
  const landing = read('apps/web/src/app/landing.css');
  const scene = read('apps/web/src/landing/closing-scene.ts');
  const stem = /\.watcher-antenna\s*\{([^}]*)\}/.exec(landing)?.[1] ?? '';
  assert.match(stem, /left:\s*50%/);
  assert.match(stem, /width:\s*1px/);
  assert.match(stem, /background:\s*var\(--oxblood-line\)/);
  const light = /\.watcher-window\s*\{([^}]*)\}/.exec(landing)?.[1] ?? '';
  assert.match(light, /left:\s*50%/);
  assert.match(light, /margin-left:\s*-0\.25rem/, 'centred on its own width (0.5rem)');
  assert.match(light, /background:\s*var\(--accent\)/);
  assert.match(scene, /put\(signal, 'opacity'/);
  assert.match(read('apps/web/src/components/Closing.tsx'), /watcher-antenna/);
});

const sampleBody = (over: { skip?: boolean; main?: boolean; copyright?: boolean; style?: boolean; href?: string } = {}): string =>
  [
    '<html><body><div hidden=""></div>',
    over.skip === false ? '' : '<a class="skip-link" href="#main">Skip to main content</a>',
    `<header class="site-header"${over.style === true ? ' style="x"' : ''}><div class="hdr-bar"><a class="hdr-brand" href="/"><span class="hdr-brand-full"><span class="wordmark"><svg aria-hidden="true"></svg><span class="visually-hidden">Astro la Vista</span></span></span></a>`,
    `<nav class="hdr-nav" aria-label="Main"><ul>${HEADER_LINKS.map((l) => `<li><a href="${l.href}">${l.label}</a></li>`).join('')}</ul></nav>`,
    `<div class="hdr-actions"><a class="button primary hdr-cta" href="${HEADER_CTA.href}">${HEADER_CTA.label}</a></div></div></header>`,
    '<div class="menu-sheet" id="menu-sheet" role="dialog" aria-modal="true" aria-label="Menu" tabindex="-1" hidden=""><nav aria-label="Menu"><ul></ul></nav><a class="button primary menu-cta" href="/w">Enter the app</a></div>',
    over.main === false ? '<main>' : '<main id="main">',
    '</main>',
    `<footer class="site-footer"><p class="foot-statement">${FOOTER.statement}</p><nav class="foot-cols" aria-label="Footer">`,
    `<a href="${over.href ?? '/w'}">x</a><a href="/#faq">Questions</a><a href="/replay#verify">v</a></nav>`,
    `<p class="foot-fine">${over.copyright === false ? 'nothing' : FOOTER.fine}</p><div class="foot-mark" aria-hidden="true"></div></footer></body></html>`,
  ].join('');

test('check-site: header, menu and footer pass when right and fail when not', () => {
  const ok = sampleBody();
  assert.deepEqual(chromeProblems(ok), [], chromeProblems(ok).join('; '));
  assert.ok(chromeProblems(sampleBody({ skip: false })).length > 0, 'no skip link');
  assert.ok(chromeProblems(sampleBody({ main: false })).length > 0, 'no main to skip to');
  assert.ok(chromeProblems(sampleBody({ copyright: false })).length > 0, 'no copyright line');
  assert.ok(chromeProblems(sampleBody({ style: true })).length > 0, 'a style attribute');
  assert.ok(chromeProblems(sampleBody({ href: '/nowhere' })).length > 0, 'a link to a page that does not exist');
  assert.ok(chromeProblems(sampleBody({ href: '/#missing' })).length > 0, 'a link to a section that does not exist');
  assert.ok(chromeProblems(sampleBody({ href: 'https://example.org/' })).length > 0, 'an outside link without rel');
  assert.ok(chromeProblems('<html><body></body></html>').length > 0);
  assert.deepEqual(anchorProblems(CHROME_ANCHORS.map((id) => `<section id="${id}">`).join('')), []);
  assert.equal(anchorProblems('<section id="how">').length, 3);
});

test('the layout guard from 320 up: the bar never wider than the screen less a margin, the columns shrink, the wordmark scales to the width, long strings break', () => {
  const css = stripComments(chromeCss);
  assert.match(css, /min\(var\(--hdr-pill-w\), 100% - 2rem\)/, 'the pill leaves a margin on a narrow screen');
  assert.match(css, /\.foot-cols\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/, 'two shrinking columns on a phone');
  assert.match(css, /repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.foot-inner\s*\{[^}]*width:\s*min\(100%, var\(--wide-width\)\)/);
  const base = read('apps/web/src/app/base.css');
  assert.match(base, /\.wordmark-giant \.wordmark-drawing\s*\{[^}]*width:\s*100%/, 'the giant wordmark is as wide as the footer');
  assert.match(base, /\.site-footer\s*\{[^}]*overflow-wrap:\s*anywhere/);
  for (const m of css.matchAll(/(?:^|[;{\s])(?:width|min-width):\s*([0-9.]+)(px|rem)/g)) {
    const px = Number(m[1]) * (m[2] === 'rem' ? 16 : 1);
    assert.ok(px <= 320, `a fixed width of ${m[1]}${m[2]}`);
  }
  assert.match(css, /\.site-footer\s*\{[^}]*overflow:\s*clip/, 'the footer clips what the wordmark bleeds');
});
