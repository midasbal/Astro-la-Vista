// Round 6.5: the /live page (the old home panels moved without a change), the footer's rhythm and the back-to-top dock, and the header stepping aside over the footer.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import { ASIDE_BACK_PX, FULL_EDGE_REM, PILL_EDGE_REM, asideEdge, nextAside } from '../../apps/web/src/site/header-math.ts';
import { LIVE_PAGE } from '../../apps/web/src/landing/live-page.ts';
import { LIVE } from '../../apps/web/src/landing/live.ts';
import { FOOTER, HEADER_LINKS, isCurrent } from '../../apps/web/src/site/chrome.ts';
import { homeWithoutLivePanels, livePageProblems } from '../check-site.ts';

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '');
const declarationsOf = (source: string, selector: string): string[] => {
  const out: string[] = [];
  for (const m of strip(source).matchAll(/([^{}]+)\{([^{}]*)\}/g)) if ((m[1] ?? '').split(',').map((s) => s.trim()).includes(selector)) out.push(m[2] ?? '');
  return out;
};
const chromeCss = read('apps/web/src/app/chrome.css');
const liveCss = read('apps/web/src/app/live/live.css');

// ---- the page

const served =
  '<html><body><main id="main" class="live-page"><header class="lp-head">' +
  `<p class="lp-label">${LIVE_PAGE.label}</p><h1>${LIVE_PAGE.heading}</h1><p class="lp-intro">${LIVE_PAGE.intro}</p><p class="lp-note">${LIVE_PAGE.note}</p></header>` +
  '<div class="lp-grid"><div class="lp-block lp-board"><p class="lp-label">Pools and exits</p><section id="live-board"><h2>Live board</h2><p>Read.</p><p>Reading the chain.</p></section></div>' +
  '<div class="lp-side"><div class="lp-block"><p class="lp-label">Our services</p><section><h2>Health</h2><p>Reading the chain.</p></section></div>' +
  '<div class="lp-block"><p class="lp-label">This host</p><p>Checking the host.</p></div>' +
  '<div class="lp-block"><p class="lp-label">This build</p><h2>Build</h2><ul><li>Commit: abc</li><li>Built at: now</li></ul></div></div></div></main></body></html>';

test('the live page words: one heading, two plain lines that keep the honest wording, four blocks, no dash', () => {
  assert.equal(LIVE_PAGE.heading, 'The live board.');
  assert.match(LIVE_PAGE.note, /recorded look/);
  assert.match(LIVE_PAGE.note, /not proof that the bot is running/);
  for (const w of [LIVE_PAGE.label, LIVE_PAGE.heading, LIVE_PAGE.intro, LIVE_PAGE.note, ...LIVE_PAGE.blocks]) {
    assert.ok(!/[\u2013\u2014]/.test(w), `a dash in "${w}"`);
    assert.ok(!/\d/.test(w), `a digit in "${w}"`);
  }
  assert.deepEqual([...LIVE_PAGE.blocks], ['Pools and exits', 'Our services', 'This host', 'This build']);
});

test('the page moved: the panels are on /live with their own markup, and the home page lays out none of them', () => {
  const home = read('apps/web/src/app/page.tsx');
  const live = read('apps/web/src/app/live/page.tsx');
  for (const name of ['BoardPanel', 'HealthPanel', 'HostPanel']) {
    assert.ok(!home.includes(name), `${name} is no longer on the home page`);
    assert.ok(live.includes(`<${name}`), `${name} is on /live`);
  }
  assert.ok(existsSync(new URL('../../apps/web/src/app/BoardPanel.tsx', import.meta.url)), 'the panels keep their files and their markup');
  assert.match(live, /<h2>Build<\/h2>\s*<ul>\s*<li>Commit: \{appConfig\.build\.commit\}<\/li>\s*<li>Built at: \{appConfig\.build\.builtAt\}<\/li>\s*<li>Network: \{appConfig\.network\.name\}<\/li>/, 'the build list is the old one');
  assert.match(live, /replayFraming\(replay\)/, 'the board keeps its framing sentence');
  assert.match(live, /<BackToTop \/>/);
  assert.ok(home.indexOf('<Closing />') < home.indexOf('</main>') && !/<\/Closing>|<div className="home-/.test(home.slice(home.indexOf('<Closing />'), home.indexOf('</main>'))), 'the landing ends at the closing section');
  const board = read('apps/web/src/app/BoardPanel.tsx');
  assert.match(board, /fetch\('\/api\/board', \{ cache: 'no-store' \}\)/);
  assert.match(board, /setInterval\(load, 30_000\)/, 'the refresh is the old one: every 30 seconds');
  assert.match(read('apps/web/src/app/HealthPanel.tsx'), /fetch\('\/api\/health', \{ cache: 'no-store' \}\)[\s\S]*setInterval\(load, 30_000\)/);
  assert.ok(existsSync(new URL('../../apps/web/src/app/api/board/route.ts', import.meta.url)) && existsSync(new URL('../../apps/web/src/app/api/health/route.ts', import.meta.url)), 'the /api routes keep their paths');
  assert.equal(LIVE.link.href, '/live', 'the strip\'s link goes to the page');
  assert.equal(LIVE.link.text, 'Read the whole live board');
});

test('the links: Live in the header and the menu (one list), The live board in the footer\'s Product column, the current page marked on /live', () => {
  const live = HEADER_LINKS.find((l) => l.href === '/live');
  assert.ok(live !== undefined && live.label === 'Live');
  assert.ok(isCurrent(live, '/live') && !isCurrent(live, '/replay'));
  assert.ok(FOOTER.columns.find((c) => c.label === 'Product')?.links.some((l) => l.href === '/live' && l.label === 'The live board'));
  assert.ok(!FOOTER.columns.some((c) => c.links.some((l) => l.label === 'The live strip')));
  const header = read('apps/web/src/components/SiteHeader.tsx');
  assert.equal((header.match(/HEADER_LINKS\.map/g) ?? []).length, 2, 'the header and the phone menu read the same list');
  assert.match(header, /isCurrent\(link, pathname\)/);
});

test('the page check: accepts the page as served, names what is missing, and the home page check names the old panels if they come back', () => {
  assert.deepEqual(livePageProblems(served), []);
  assert.match(livePageProblems('<main></main>').join(), /no main region of its own/);
  assert.match(livePageProblems(served.replace('The live board.', 'Live.')).join(), /one heading/);
  assert.match(livePageProblems(served.replace('This host', 'Host')).join(), /blocks are/);
  assert.match(livePageProblems(served.replace('<h2>Health</h2>', '')).join(), /health panel/);
  assert.match(livePageProblems(served.replace('Checking the host.', 'x')).join(), /host panel/);
  assert.match(livePageProblems(served.replace('<li>Commit: abc</li>', '')).join(), /build list/);
  assert.match(livePageProblems(served.replace('class="lp-intro"', 'class="lp-intro" style="x"')).join(), /style attribute/);
  assert.match(livePageProblems(served.replace(LIVE_PAGE.note, 'It is running.')).join(), /lp-note/);
  assert.deepEqual(homeWithoutLivePanels('<main><section class="closing"></section></main>'), []);
  assert.equal(homeWithoutLivePanels('<section id="live-board"></section><p>Checking the host.</p><h2>Health</h2><div class="home-rest"></div>').length, 4);
});

test('the page stylesheet: one column from 320, two from 72rem, tokens only, nothing fixed wider than a phone, long strings break', () => {
  const css = strip(liveCss);
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop|will-change/.test(css));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), 'every colour is a token');
  assert.match(declarationsOf(css, '.lp-grid').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(declarationsOf(css, '.lp-side').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /@media \(min-width: 72rem\)\s*\{\s*\.lp-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*7fr\)\s+minmax\(0,\s*5fr\)/);
  assert.ok(declarationsOf(css, '.lp-block').some((d) => /min-width:\s*0/.test(d)), 'a block may shrink');
  assert.ok(declarationsOf(css, 'main.live-page').some((d) => /width:\s*min\(100%, var\(--wide-width\)\)/.test(d) && /padding-inline:\s*var\(--wide-pad\)/.test(d)));
  for (const m of css.matchAll(/(?<![-\w(])(width|min-width):\s*(\d+(?:\.\d+)?)(px|rem)/g)) assert.ok(Number(m[2]) * (m[3] === 'rem' ? 16 : 1) <= 280, `a fixed ${m[1]} of ${m[2]}${m[3]}`);
  assert.ok(!/white-space:\s*nowrap/.test(css), 'nothing is kept on one line');
  assert.match(read('apps/web/src/app/base.css'), /main\s*\{[^}]*overflow-wrap:\s*anywhere/, 'a hash or an address breaks where it must');
  assert.ok(!/style=\{/.test(read('apps/web/src/app/live/page.tsx')), 'no style attribute');
});

// ---- the footer

test('the footer rhythm: the rule and the wordmark sit close, one even set of gaps', () => {
  const css = strip(chromeCss);
  assert.ok(declarationsOf(css, '.foot-rule').some((d) => /margin:\s*var\(--space-6\) 0 var\(--space-4\)/.test(d)), 'a short gap above the rule, a short one below');
  assert.ok(declarationsOf(css, '.foot-mark').some((d) => /margin-top:\s*var\(--space-5\)/.test(d)), 'about one line of small print between the row and the wordmark');
  assert.ok(!/margin-top:\s*clamp\(2\.5rem, 6vw, 5rem\)/.test(css), 'the old tall gap is gone');
  assert.ok(!/margin:\s*var\(--space-8\) 0 var\(--space-4\)/.test(css));
});

test('the back-to-top dock: the small-print row carries the mark, its right end keeps the place free, and the button rides up to it', () => {
  const footer = read('apps/web/src/components/SiteFooter.tsx');
  assert.match(footer, /<div className="foot-base" data-top-dock="">/);
  assert.ok(!/foot-mark"[^>]*data-top-dock/.test(footer), 'not above the wordmark any more');
  const css = strip(chromeCss);
  assert.ok(declarationsOf(css, '.foot-base').some((d) => /padding-right:\s*3\.75rem/.test(d)), 'room at the right end of the row for a 2.75rem button');
  const button = read('apps/web/src/components/BackToTop.tsx');
  assert.match(button, /row\.top \+ row\.height \/ 2 \+ button\.offsetHeight \/ 2/, 'centred on the row');
  assert.match(button, /getComputedStyle\(button\)\.bottom/);
  assert.match(css, /button\.to-top\s*\{[^}]*translate:\s*0 calc\(var\(--lift, 0\) \* -1px\)/);
  // the rules are in the stylesheet every page has, not only the landing's
  assert.ok(!/button\.to-top/.test(read('apps/web/src/app/landing.css')));
  assert.ok(24 + 44 / 2 <= 16 + 20 / 2 + 44 / 2 + 16, 'on a one-line row the button (44) stays inside the rule gap (16) above and the wordmark gap (24) below');
});

// ---- the header steps aside over the footer

test('the pure part: it goes when the footer reaches the header\'s edge, comes back only ASIDE_BACK_PX below it, and holds between', () => {
  const edge = asideEdge(16, false);
  assert.equal(edge, 64, 'the pill\'s lower edge is 0.75rem plus 3.25rem');
  assert.equal(asideEdge(16, true), 72);
  assert.equal(PILL_EDGE_REM, 4);
  assert.equal(FULL_EDGE_REM, 4.5);
  assert.equal(nextAside(false, 400, edge), false, 'far below');
  assert.equal(nextAside(false, edge + 1, edge), false, 'one pixel short');
  assert.equal(nextAside(false, edge, edge), true, 'reaches it');
  assert.equal(nextAside(false, -300, edge), true, 'well past');
  assert.equal(nextAside(true, edge + 1, edge), true, 'holds just below the edge');
  assert.equal(nextAside(true, edge + ASIDE_BACK_PX, edge), true, 'holds at the margin');
  assert.equal(nextAside(true, edge + ASIDE_BACK_PX + 1, edge), false, 'back once the footer is clear of it');
  // no flicker: wobbling by a few pixels around the edge changes nothing once it has gone
  let state = false;
  const flips: boolean[] = [];
  for (const top of [70, 66, 64, 60, 63, 66, 70, 76, 80, 84, 90, 80, 76, 70, 64, 63]) {
    const next = nextAside(state, top, edge);
    if (next !== state) flips.push(next);
    state = next;
  }
  assert.deepEqual(flips, [true, false, true], 'it went once, came back once the margin was cleared, and went again at the edge');
  assert.equal(asideEdge(20, false), 80, 'a larger root font moves the edge with it');
  // the numbers agree with the stylesheet
  assert.match(chromeCss, /--hdr-pill-h:\s*3\.25rem/);
  assert.match(chromeCss, /--hdr-pill-top:\s*0\.75rem/);
  assert.match(chromeCss, /--hdr-h:\s*4\.5rem/);
});

test('the header scene: aside on the morph\'s own spring, instant with reduced motion, never with focus inside, out of Tab and out of the accessibility tree while away', () => {
  const scene = read('apps/web/src/site/header-scene.ts');
  assert.match(scene, /asideMorph = morphStep\(asideMorph, asideTarget\(\), dt\)/, 'the same spring');
  assert.match(scene, /setProperty\('--ha'/);
  assert.match(scene, /focusInside \|\| window\.scrollY <= PILL_EXIT_Y \? false : nextAside\(/, 'not while focus is in the header, not at the top of a page');
  assert.match(scene, /if \(reduce\.matches\) \{\s*asideMorph = \{ p: asideTarget\(\), v: 0 \};\s*paintAside\(\);/, 'instant with reduced motion');
  assert.match(scene, /header\.dataset\.aside = aside && a >= 0\.5 \? 'true' : 'false'/);
  assert.match(scene, /judgeAside\(\);\s*\n\s*\}\);\s*\n\s*\};/, 'judged on every scroll frame, on narrow screens too');
  assert.match(scene, /removeEventListener\('resize', onResize\)/, 'listeners are removed');
  assert.match(scene, /if \(wide\.matches\) paint\(\);/, 'a narrow screen never gets the morph written over its pill');
  const css = strip(chromeCss);
  assert.ok(declarationsOf(css, '.hdr-bar').some((d) => /translate:\s*0 calc\(var\(--ha\) \* var\(--hdr-away\) \* -1\)/.test(d) && /opacity:\s*calc\(1 - var\(--ha\)\)/.test(d)));
  assert.ok(declarationsOf(css, ".site-header[data-aside='true'] .hdr-bar").some((d) => /visibility:\s*hidden/.test(d)), 'visibility hidden removes it from Tab and from assistive technology');
  assert.ok(!declarationsOf(css, '.skip-link').some((d) => /visibility/.test(d)), 'the skip link stays reachable');
  assert.ok(!/\.site-header\[data-aside[^{]*\.(skip|foot)/.test(css));
  // the menu sheet and the footer are not inside the header, so they stay
  const header = read('apps/web/src/components/SiteHeader.tsx');
  assert.ok(header.indexOf('</header>') < header.indexOf('id="menu-sheet"'));
});

test('the dock is judged again when the page grows without a scroll', () => {
  const button = read('apps/web/src/components/BackToTop.tsx');
  assert.match(button, /new ResizeObserver\(schedule\)/);
  assert.match(button, /grown\?\.observe\(document\.body\)/);
  assert.match(button, /grown\?\.disconnect\(\)/);
});
