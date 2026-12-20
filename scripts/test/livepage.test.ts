// The /live page (the old home panels moved without a change), the footer's rhythm and the back-to-top dock, and the header stepping aside over the footer.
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

// ---- the page

const served =
  '<html><body><main id="main" class="ap-page"><header class="ap-open">' +
  `<p class="ap-label">${LIVE_PAGE.label}</p><h1 class="ap-title">The <span class="mark" data-trust-mark=""><span class="mark-word">live</span></span> board.</h1><p class="ap-lead">${LIVE_PAGE.lead}</p></header>` +
  '<section class="ap-summary" aria-labelledby="now-title"><p class="ap-label" id="now-title">Right now</p><p class="ap-verdict" data-tone="unread" aria-live="polite"><i class="ap-mark" data-tone="unread" aria-hidden="true"></i><span>Reading the chain.</span></p><dl class="ap-stats">' +
  ['Latest ledger', 'Last recorded look', 'Pools read', 'Exit alarms on'].map((l) => `<div class="ap-stat" data-tone="unread"><dt>${l}</dt><dd><span class="ap-figure ap-figure-word">Not read yet.</span></dd></div>`).join('') +
  `</dl><p class="ap-small">${LIVE_PAGE.small}</p></section>` +
  [LIVE_PAGE.pools, LIVE_PAGE.exits, LIVE_PAGE.services, LIVE_PAGE.about]
    .map((s) => `<section class="ap-section" id="${s.id}" aria-labelledby="${s.id}-title"><header class="ap-section-head"><p class="ap-label">${s.label}</p><h2 class="ap-section-title" id="${s.id}-title">${s.title}</h2></header><div class="ap-section-body">${s.id === 'about' ? '<p class="ap-status">Checking the host.</p><dl class="ap-facts"><div class="ap-fact"><dt>Commit</dt><dd>abc</dd></div><div class="ap-fact"><dt>Built at</dt><dd>now</dd></div><div class="ap-fact"><dt>Network</dt><dd>testnet</dd></div></dl>' : '<p class="ap-status">Reading the chain.</p>'}</div></section>`)
    .join('') +
  `<section class="ap-closing" aria-labelledby="closing-label"><p class="ap-label" id="closing-label">${LIVE_PAGE.closing.label}</p><nav class="ap-links" aria-label="Related pages">${LIVE_PAGE.closing.links.map((l) => `<a href="${l.href}">${l.text}</a>`).join('')}</nav></section></main></body></html>`;

test('the live page words: one heading with one key word, a plain lead and small print that keep the honest wording, no dash', () => {
  assert.equal(LIVE_PAGE.heading, 'The live board.');
  assert.equal(LIVE_PAGE.headingParts.before + LIVE_PAGE.headingParts.mark + LIVE_PAGE.headingParts.after, LIVE_PAGE.heading);
  assert.match(LIVE_PAGE.small, /recorded look/);
  assert.match(LIVE_PAGE.small, /not proof that the bot is running/);
  for (const w of [LIVE_PAGE.label, LIVE_PAGE.heading, LIVE_PAGE.lead, LIVE_PAGE.small, LIVE_PAGE.pools.lead, LIVE_PAGE.pools.poolWide, LIVE_PAGE.exits.distance, LIVE_PAGE.services.lead]) {
    assert.ok(!/[\u2013\u2014]/.test(w), `a dash in "${w}"`);
    assert.ok(!/\d/.test(w.replace(/Alarms 4 and 7/, '')), `a digit in "${w}"`);
  }
  assert.deepEqual([LIVE_PAGE.pools.id, LIVE_PAGE.exits.id, LIVE_PAGE.services.id, LIVE_PAGE.about.id], ['pools', 'exits', 'services', 'about']);
});

test('the honest words of the old panels are kept word for word', () => {
  assert.equal(LIVE_PAGE.pools.lead, 'Read from the chain a moment ago, not from a record of ours. Where a reading does not come back, it says so; where a record is too old or missing, it says the condition is not judged.');
  assert.equal(LIVE_PAGE.pools.failed, 'The board: could not be read, the board did not come back. Wait a minute and try again; it also reads again on its own.');
  assert.equal(LIVE_PAGE.exits.unread, 'Recent exits: could not be read, the events did not come back. Wait a minute and try again; they also read again on their own.');
  assert.equal(LIVE_PAGE.services.failed, 'Health: unknown (the health check could not be reached). Wait a minute and try again.');
  assert.equal(LIVE_PAGE.reading, 'Reading the chain.');
  assert.equal(LIVE_PAGE.hostWait, 'Checking the host.');
  assert.match(LIVE_PAGE.pools.poolWide, /^These conditions are pool-wide\. Alarms 4 and 7 depend on when a wallet armed/);
  const board = read('apps/web/src/app/live/LiveBoard.tsx');
  assert.match(board, /Read only\. This is not the official host, so passkeys and wallets are switched off here\. Use/);
  assert.match(board, /May create wallets here/);
});

test('the page moved and was rebuilt on the shared kit: the same reads and the same refresh, the old panels gone', () => {
  const home = read('apps/web/src/app/page.tsx');
  const live = read('apps/web/src/app/live/page.tsx');
  const board = read('apps/web/src/app/live/LiveBoard.tsx');
  for (const name of ['BoardPanel', 'HealthPanel', 'HostPanel']) {
    assert.ok(!home.includes(name), `${name} is not on the home page`);
    assert.ok(!existsSync(new URL(`../../apps/web/src/app/${name}.tsx`, import.meta.url)), `${name} is gone: LiveBoard replaced it`);
  }
  assert.match(live, /<Opening /);
  assert.match(live, /<LiveBoard /);
  assert.match(live, /import '\.\.\/app\.css'/);
  assert.match(live, /replayFraming\(replay\)/, 'the framing sentence is kept');
  assert.match(live, /<BackToTop \/>/);
  assert.match(board, /fetch\(url, \{ cache: 'no-store' \}\)/);
  assert.match(board, /useFeed<Board>\('\/api\/board'\)/);
  assert.match(board, /useFeed<HealthReport>\('\/api\/health'\)/);
  assert.match(board, /setInterval\(load, 30_000\)/, 'the refresh is the old one: every 30 seconds');
  assert.match(board, /clearInterval\(timer\)/);
  assert.ok(existsSync(new URL('../../apps/web/src/app/api/board/route.ts', import.meta.url)) && existsSync(new URL('../../apps/web/src/app/api/health/route.ts', import.meta.url)), 'the /api routes keep their paths');
  assert.ok(home.indexOf('<Closing />') < home.indexOf('</main>') && !/<div className="home-/.test(home), 'the landing ends at the closing section');
  assert.equal(LIVE.link.href, '/live');
  assert.equal(LIVE.link.text, 'Read the whole live board');
  assert.ok(!/style=\{/.test(board + live), 'no style attribute');
  assert.ok(!/dangerouslySetInnerHTML/.test(board), 'no raw markup');
});

test('the links: Live in the header and the menu (one list), The live board in the footer\'s Product column, the current page marked on /live', () => {
  const live = HEADER_LINKS.find((l) => l.href === '/live');
  assert.ok(live !== undefined && live.label === 'Live');
  assert.ok(isCurrent(live, '/live') && !isCurrent(live, '/rescue'));
  assert.ok(FOOTER.columns.find((c) => c.label === 'Product')?.links.some((l) => l.href === '/live' && l.label === 'The live board'));
  const header = read('apps/web/src/components/SiteHeader.tsx');
  assert.equal((header.match(/HEADER_LINKS\.map/g) ?? []).length, 2, 'the header and the phone menu read the same list');
});

test('the page check: accepts the page as served, names what is missing, and the home page check names the old panels if they come back', () => {
  assert.deepEqual(livePageProblems(served), []);
  assert.match(livePageProblems('<main></main>').join(), /no main region of its own/);
  assert.match(livePageProblems(served.replace('<span class="mark-word">live</span>', 'live').replace(' data-trust-mark=""', '')).join(), /exactly one word on the block/);
  assert.match(livePageProblems(served.replace('<span>Reading the chain.</span>', '<span>All quiet.</span>')).join(), /waiting state/);
  assert.match(livePageProblems(served.replace('Not read yet.', '6,340,200')).join(), /no number before a read/);
  assert.match(livePageProblems(served.replace('Pools read', 'Pools')).join(), /figures are/);
  assert.match(livePageProblems(served.replace(`>${LIVE_PAGE.services.title}<`, '>Health<')).join(), /sections are/);
  assert.match(livePageProblems(served.replace('<p class="ap-status">Checking the host.</p>', '')).join(), /Checking the host/);
  assert.match(livePageProblems(served.replace('<dt>Commit</dt>', '<dt>Hash</dt>')).join(), /build fact/);
  assert.match(livePageProblems(served.replace('<a href="/check">', '<a href="/passkey-check">')).join(), /closing block links/);
  assert.match(livePageProblems(served.replace('class="ap-lead"', 'class="ap-lead" style="x"')).join(), /style attribute/);
  assert.match(livePageProblems(served.replace(LIVE_PAGE.small, 'It is running.')).join(), /ap-small/);
  // the small print is not in the opening (a phone's first screen holds the sentence and the figures)
  assert.match(livePageProblems(served.replace('</header>', `<p class="ap-small">${LIVE_PAGE.small}</p></header>`)).join(), /small print is in the opening/);
  // and the bot's recorded look is said once in the exits, as a pointer to where it is
  assert.match(LIVE_PAGE.exits.botLook, /under Right now and under Our services/);
  assert.deepEqual(homeWithoutLivePanels('<main><section class="closing"></section></main>'), []);
  assert.equal(homeWithoutLivePanels('<section id="live-board"></section><p>Checking the host.</p><h2>Health</h2><div class="home-rest"></div>').length, 4);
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
