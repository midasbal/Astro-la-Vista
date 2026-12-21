// The site's header and footer: when the header turns into the pill and back (a threshold with hysteresis and a dwell), the morph's movement (critically damped, reversible, no
// overshoot), the menu's focus handling, the words and the links (only to pages and sections that exist), the stylesheet's guards (tokens only, no shadow, gradient or blur, every text
// pair on the footer's field at 4.5 or more), the sources' promises, the watcher's antenna, and check-site's checks of the served markup.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FOOTER, HEADER_CTA, HEADER_LINKS, REPOSITORY_URL, chromeHrefs, commitOf, isCurrent } from '../../apps/web/src/site/chrome.ts';
import { FOOTER_WAITING, FRESH_BOARD_MS, FRESH_LEDGER_MS, footerDelay, footerLine, isFresh } from '../../apps/web/src/site/footer-live.ts';
import { LIVE, botFact, ledgerId } from '../../apps/web/src/landing/live.ts';
import {
  MORPH_REST_FULL, PILL_DWELL_MS, PILL_ENTER_Y, PILL_EXIT_Y, PILL_UP_TRAVEL, effectiveState, morphAtRest, morphStep, navOpacity, nextHeaderState, pillOpacity, trapTarget, travelAfter,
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
  const pages = ['/', '/wallet', '/check', '/rescue', '/live', '/passkey-check', '/docs'];
  for (const href of chromeHrefs().filter((h) => !h.startsWith('https://'))) {
    const [path = '', hash = ''] = href.split('#');
    assert.ok(pages.includes(path), `${href} is a page of the site`);
    if (hash !== '') assert.ok((path === '/' && (CHROME_ANCHORS as readonly string[]).includes(hash)) || (path === '/rescue' && hash === 'verify'), `${href} is a section that exists`);
  }
  assert.deepEqual(HEADER_LINKS.map((l) => l.href), ['/', '/wallet', '/rescue', '/live', '/check']);
  assert.equal(HEADER_CTA.href, '/wallet');
  const home = HEADER_LINKS[0]!;
  const wallet = HEADER_LINKS[4]!;
  const live = HEADER_LINKS[3]!;
  assert.ok(isCurrent(live, '/live') && isCurrent(live, '/live/') && !isCurrent(live, '/') && !isCurrent(live, '/liver'), 'the live page is marked on /live');
  assert.ok(FOOTER.columns.some((col) => col.label === 'Product' && col.links.some((l) => l.href === '/live' && l.label === 'The live board')), 'the footer\'s Product column has The live board at /live');
  assert.ok(!chromeHrefs().includes('/#live'), 'the strip\'s anchor is no longer a footer link: the page has its own place');
  assert.ok(isCurrent(home, '/') && !isCurrent(home, '/wallet'));
  assert.ok(isCurrent(wallet, '/check') && isCurrent(wallet, '/check/GABC') && isCurrent(wallet, '/check/'));
  assert.ok(!isCurrent(wallet, '/sx'));
  assert.equal(REPOSITORY_URL, 'https://github.com/midasbal/Astro-la-Vista');
  assert.ok(FOOTER.columns.some((c) => c.label === 'Build' && c.links.some((l) => l.href === REPOSITORY_URL && l.external === true && l.label === 'Repository on GitHub')));
  assert.ok(!('cta' in FOOTER), 'the footer has no button of its own: the closing section and the header have one');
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
      assert.ok(['opacity', 'transform', 'text-decoration-color', 'background-color', 'border-color', 'visibility', 'stroke-dashoffset', 'none'].includes(prop), `a transition of ${prop}`);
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

const sampleBody = (over: { skip?: boolean; main?: boolean; copyright?: boolean; style?: boolean; href?: string; live?: boolean; liveText?: string; repo?: boolean; seam?: boolean; commit?: 'none' | 'bad' | 'unlinked' } = {}): string =>
  [
    '<html><body><div hidden=""></div>',
    over.skip === false ? '' : '<a class="skip-link" href="#main">Skip to main content</a>',
    `<header class="site-header"${over.style === true ? ' style="x"' : ''}><div class="hdr-bar"><a class="hdr-brand" href="/"><span class="hdr-brand-full"><span class="wordmark"><svg aria-hidden="true"></svg><span class="visually-hidden">Astro la Vista</span></span></span></a>`,
    `<nav class="hdr-nav" aria-label="Main"><ul>${HEADER_LINKS.map((l) => `<li><a href="${l.href}">${l.label}</a></li>`).join('')}</ul></nav>`,
    `<div class="hdr-actions"><a class="button primary hdr-cta" href="${HEADER_CTA.href}">${HEADER_CTA.label}</a></div></div></header>`,
    '<div class="menu-sheet" id="menu-sheet" role="dialog" aria-modal="true" aria-label="Menu" tabindex="-1" hidden=""><nav aria-label="Menu"><ul></ul></nav><a class="button primary menu-cta" href="/wallet">Enter the app</a></div>',
    over.main === false ? '<main>' : '<main id="main">',
    '</main>',
    over.seam === false ? '' : '<div class="seam" aria-hidden="true"><svg class="seam-svg" width="100%" height="80" focusable="false"><defs><pattern id="seam-tile" width="460" height="80"></pattern></defs></svg></div>',
    `<footer class="site-footer"><p class="foot-statement">${FOOTER.statement}</p>`,
    over.live === false ? '' : `<p class="foot-live" aria-live="polite" data-state="unread"><i class="foot-live-sq" aria-hidden="true"></i><span class="foot-live-ledger">${over.liveText ?? LIVE.waiting}</span></p>`,
    '<nav class="foot-cols" aria-label="Footer">',
    `<a href="${over.href ?? '/wallet'}">x</a><a href="/docs">Docs</a><a href="/#faq">Questions</a><a href="/rescue#verify">v</a>`,
    over.repo === false ? '' : `<a href="${REPOSITORY_URL}" rel="noopener noreferrer" target="_blank">Repository on GitHub</a>`,
    '</nav>',
    over.commit === 'none' ? '<p class="foot-build">Test network</p>' : over.commit === 'bad' ? '<p class="foot-build"><a class="foot-commit" href="https://example.org/c/abc" rel="noopener noreferrer" target="_blank">build abcdef1</a></p>' : over.commit === 'unlinked' ? '<p class="foot-build">Test network build abcdef1</p>' : `<p class="foot-build"><a class="foot-commit" href="${REPOSITORY_URL}/commit/abcdef1234567890" rel="noopener noreferrer" target="_blank">build abcdef1</a></p>`,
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
  assert.ok(chromeProblems(sampleBody({ live: false })).length > 0, 'no live line');
  assert.ok(chromeProblems(sampleBody({ liveText: 'Ledger 6338885' })).length > 0, 'a number served in the placeholder');
  assert.ok(chromeProblems(sampleBody({ repo: false })).length > 0, 'no repository link');
  assert.match(chromeProblems(sampleBody({ seam: false })).join(), /no seam of squares right above the footer/);
  assert.deepEqual(chromeProblems(sampleBody({ commit: 'none' })), [], 'a build without a commit shows no hash and no link');
  assert.ok(chromeProblems(sampleBody({ commit: 'bad' })).length > 0, 'a build link that is not a commit page of the repository');
  assert.ok(chromeProblems(sampleBody({ commit: 'unlinked' })).length > 0, 'a hash with no link');
  assert.ok(chromeProblems('<html><body></body></html>').length > 0);
  assert.deepEqual(anchorProblems(CHROME_ANCHORS.map((id) => `<section id="${id}">`).join('')), []);
  assert.equal(anchorProblems('<section id="how">').length, 2);
});

test('the layout guard from 320 up: the bar never wider than the screen less a margin, the columns shrink, the wordmark scales to the width, long strings break', () => {
  const css = stripComments(chromeCss);
  assert.match(css, /min\(var\(--hdr-pill-w\), 100% - 1\.5rem\)/, 'the pill leaves a margin on a narrow screen');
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

test('the keyboard: focus in the header shows the full header, and the scroll\'s own state comes back when it leaves', () => {
  assert.equal(effectiveState('pill', true), 'full');
  assert.equal(effectiveState('pill', false), 'pill');
  assert.equal(effectiveState('full', true), 'full');
  assert.equal(effectiveState('full', false), 'full');
  const scene = read('apps/web/src/site/header-scene.ts');
  assert.match(scene, /:focus-visible/, 'only keyboard focus opens it: a mouse click does not');
  assert.match(scene, /addEventListener\('focusin'/);
  assert.match(scene, /addEventListener\('focusout'/);
  assert.match(scene, /header\.contains\(to\)/, 'moving from one control of the header to another is not leaving it');
  assert.match(scene, /state === 'pill' && p >= 0\.5/, 'the links are in the tab order again the moment the header starts to open');
});

test('the wordmark in the pill is the one in the full header, scaled by a transform', () => {
  const header = read('apps/web/src/components/SiteHeader.tsx');
  const css = stripComments(chromeCss);
  assert.equal((header.match(/<Wordmark size="header" \/>/g) ?? []).length, 2, 'the header and the menu sheet; no second drawing for the pill');
  assert.ok(!/OrbitMark|hdr-brand-pill|hdr-brand-full/.test(header + chromeCss));
  assert.match(css, /\.hdr-brand \.wordmark\s*\{[^}]*transform:\s*scale\(calc\(1 - var\(--hp\) \* \(1 - var\(--wm-k\)\)\)\)/);
  assert.match(css, /\.hdr-brand\s*\{[^}]*width:\s*var\(--wm-w\)/);
  assert.match(css, /\.hdr-brand\s*\{[^}]*flex:\s*none/, 'the button cannot squeeze it');
  // the scale is the pill's width over the full wordmark's (1.5rem tall, 12.83rem wide)
  for (const m of css.matchAll(/--wm-w:\s*([0-9.]+)rem;\s*--wm-k:\s*([0-9.]+)/g)) assert.ok(Math.abs(Number(m[1]) / 12.83 - Number(m[2])) < 0.01, `--wm-k ${m[2]} for ${m[1]}rem`);
});

test('the footer live line: the strip\'s own words, no number before a read, a ledger that was not read is said not read', () => {
  assert.deepEqual(footerLine(FOOTER_WAITING), { state: 'unread', ledger: LIVE.waiting, look: '' });
  const report = { ledger: 6_338_885, stacks: [{}], bot: { state: 'ok', text: 'Exit bot: it last looked 14 ledgers ago (it records a look about every 5 minutes).' } } as never;
  const ok = footerLine({ status: 'ok', ledger: 6_338_885, ledgerOk: true, bot: report });
  assert.equal(ok.ledger, `Ledger ${ledgerId(6_338_885)}`);
  assert.equal(ok.look, botFact((report as { bot: never }).bot).text, 'the look is the strip\'s own sentence, not a new one');
  assert.equal(ok.state, 'quiet');
  const never = footerLine({ status: 'failed' });
  assert.equal(never.look, LIVE.neverRead);
  assert.equal(never.ledger, 'Ledger could not be read.');
  assert.equal(footerLine({ status: 'failed', bot: report, ledgerOk: false }).ledger, 'Ledger could not be read.');
  assert.match(footerLine({ status: 'failed', ledger: 6_338_800, ledgerOk: false, bot: report }).ledger, /^Last good ledger 6338800$/);
  assert.match(footerLine({ status: 'failed', ledger: 1, ledgerOk: true, bot: report }).look, /As of ledger 6338885\.$/);
  assert.equal(footerLine({ status: 'failed', ledger: 1 }).look, LIVE.neverRead);
  const bad = footerLine({ status: 'ok', ledger: 5, ledgerOk: true, bot: { ledger: 5, stacks: [{}], bot: { state: 'bad', text: 'x' } } as never });
  assert.equal(bad.state, 'alarm');
  assert.equal(footerLine({ status: 'ok', ledger: 5, ledgerOk: true, bot: { ledger: 5, stacks: [{}], bot: { state: 'unknown', text: 'x' } } as never }).state, 'unread');
  for (const l of [ok, bad, never]) assert.ok(!/[\u2013\u2014]/.test(`${l.ledger}${l.look}`));
});

test('the footer reads: shared reads are used while fresh, the wait is the strip\'s own rule, and the sources keep to the promises', () => {
  assert.ok(isFresh(1000, 1000 + FRESH_LEDGER_MS - 1, FRESH_LEDGER_MS) && !isFresh(1000, 1000 + FRESH_LEDGER_MS, FRESH_LEDGER_MS));
  assert.ok(!isFresh(undefined, 5, 100) && !isFresh(10, 5, 100), 'nothing from the future, nothing never read');
  assert.ok(FRESH_BOARD_MS < 20_000, 'less than the wait between reads, so the footer\'s own last read is never mistaken for the strip\'s');
  assert.equal(footerDelay(0, 0), 20_000);
  assert.equal(footerDelay(0, 6_000), 14_000);
  assert.equal(footerDelay(0, 99_000), 0);
  assert.equal(footerDelay(1, 0), 40_000);
  assert.equal(footerDelay(9, 0), 60_000);
  const live = read('apps/web/src/components/FooterLive.tsx');
  assert.match(live, /IntersectionObserver/);
  assert.match(live, /document\.hidden/);
  assert.match(live, /visibilitychange/);
  assert.match(live, /clearTimeout\(timer\)/);
  assert.match(live, /setRead\(held\)/);
  assert.equal((live.match(/setRead\(/g) ?? []).length, 1, 'one update per read, in one place');
  assert.match(live, /aria-live="polite"/);
  assert.ok(!/setInterval/.test(live));
  const feed = read('apps/web/src/components/LiveFeed.tsx');
  assert.match(feed, /shareLedger\(ledger\)/);
  assert.match(feed, /shareBoard\(body\)/);
  const reads = read('apps/web/src/site/live-reads.ts');
  assert.match(reads, /method: 'POST'[\s\S]*getLatestLedger/, 'the node is asked for the latest ledger only');
  assert.ok(!/localStorage|sessionStorage|document\.cookie/.test(reads), 'nothing is kept');
});

test('the commit link: a commit page of the repository when the build has a commit, nothing at all when it has not', () => {
  assert.deepEqual(commitOf('4181434516b7'), { short: '4181434', url: `${REPOSITORY_URL}/commit/4181434516b7` });
  assert.equal(commitOf('local build (no commit id)'), undefined);
  assert.equal(commitOf('unknown'), undefined);
  assert.equal(commitOf(''), undefined);
  assert.ok(!/[0-9a-f]{12}/.test(read('apps/web/src/site/chrome.ts').replace(/\/\/.*|\*.*/g, '')), 'no commit typed into the code');
});
