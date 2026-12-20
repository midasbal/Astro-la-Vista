import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../../apps/web/src/app/base.css', import.meta.url), 'utf8');
const landing = readFileSync(new URL('../../apps/web/src/app/landing.css', import.meta.url), 'utf8');
const markCss = readFileSync(new URL('../../apps/web/src/app/mark.css', import.meta.url), 'utf8');

/** The declarations of every rule whose selector list contains `selector` exactly. */
function declarationsOf(source: string, selector: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim());
    if (selectors.includes(selector)) out.push((match[2] ?? '').replace(/\/\*[\s\S]*?\*\//g, ''));
  }
  return out;
}
const breaks = (source: string, selector: string): boolean => declarationsOf(source, selector).some((d) => /overflow-wrap:\s*anywhere/.test(d));

test('long unbroken strings (contract addresses, transaction hashes) break wherever they must, in the page column and in every element that holds text', () => {
  // the page column and the header: every paragraph, link and label inside them inherits it
  assert.ok(breaks(css, 'main'), 'main breaks long strings');
  assert.ok(breaks(css, '.site-header'), 'the header breaks long strings');
  for (const selector of ['code', 'li', 'td', 'label', 'h1']) assert.ok(breaks(css, selector), `${selector} breaks long strings`);
});

test('no rule makes the page itself scroll sideways or hides its overflow (that would break the pinned stage), and wide things scroll in their own box', () => {
  for (const selector of ['html', 'body', 'main', 'main.landing']) {
    for (const d of [...declarationsOf(css, selector), ...declarationsOf(landing, selector)]) assert.ok(!/overflow(-x|-y)?:/.test(d), `${selector} sets overflow: ${d.trim()}`);
  }
  assert.ok(declarationsOf(css, 'pre').some((d) => /overflow-x:\s*auto/.test(d)), 'a pre scrolls inside itself');
  assert.ok(declarationsOf(css, '.table-scroll').some((d) => /overflow-x:\s*auto/.test(d)), 'a table scrolls inside its box');
  assert.ok(declarationsOf(css, 'textarea').length > 0 && declarationsOf(css, 'input').some((d) => /max-width:\s*100%/.test(d)), 'a form field is never wider than the page');
  // the landing scene's ancestors keep sticky working: nothing around the stage has overflow, a transform or containment
  // the same for the replay section: its sections and the scene around its sticky stage (the stage itself clips, as the hero's does)
  for (const selector of ['.reveal', '.reveal-inner', '.story-steps', '.story-visual'])
    for (const d of declarationsOf(landing, selector)) assert.ok(!/overflow|transform|contain:|will-change/.test(d), `${selector} has: ${d.trim()}`);
  for (const d of [...declarationsOf(landing, '.scene')]) assert.ok(!/overflow|transform|contain:|will-change/.test(d), `an ancestor of the stage has: ${d.trim()}`);
});

test('the pages built on the app kit show no table at all: a record stacks on a phone, and any table left is in a box that scrolls', () => {
  for (const file of ['../../apps/web/src/app/rescue/page.tsx', '../../apps/web/src/app/rescue/VerifyReplay.tsx', '../../apps/web/src/app/check/[address]/StatusView.tsx', '../../apps/web/src/app/check/[address]/StatusClient.tsx', '../../apps/web/src/app/check/page.tsx']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/<table/.test(source), `${file} has a table`);
  }
});

test('the recorded rescue fits any width from 320: one shrinking column, a picture never wider than its box, text that wraps', () => {
  const plain = declarationsOf(landing, '.reveal-inner').join(' ');
  assert.match(plain, /grid-template-columns:\s*minmax\(0,\s*1fr\)/, 'one column that may shrink');
  assert.ok(declarationsOf(landing, '.story-svg').some((d) => /width:\s*100%/.test(d) && /display:\s*block/.test(d)), 'the drawing fills its box and no more');
  assert.ok(declarationsOf(landing, '.story-visual').some((d) => /width:\s*100%/.test(d)), 'the picture is the width of its column');
  assert.match(landing, /@media \(min-width: 56rem\) and \(min-height: 38rem\)/, 'two columns only where there is room');
  for (const selector of ['.story-step', '.story-step h3', '.story-step p', '.story-links a', '.story-end']) for (const d of declarationsOf(landing, selector)) assert.ok(!/white-space:\s*nowrap|overflow-wrap:\s*normal/.test(d), `${selector} stops wrapping`);
  // nothing in the section is fixed wider than a 320 screen
  for (const m of landing.slice(landing.indexOf('The recorded rescue, in the same stage')).matchAll(/(?<![-\w(])(width|min-width):\s*(\d+(?:\.\d+)?)(px|rem)/g)) {
    const px = Number(m[2]) * (m[3] === 'rem' ? 16 : 1);
    assert.ok(m[1] === 'width' ? px <= 320 : px <= 280, `a fixed ${m[1]} of ${m[2]}${m[3]} in the recorded rescue`);
  }
});

test('the trust section fits any width from 320: one shrinking column, a card never wider than its box, notes that wrap, lines only where there is room', () => {
  const trustCss = landing.slice(landing.lastIndexOf('/*', landing.indexOf('What you are trusting: a wallet card')));
  const beside = trustCss.indexOf('@media (min-width: 64rem)');
  assert.ok(beside > 0, 'there is a beside layout');
  const stacked = trustCss.slice(0, beside);
  // stacked: one column that may shrink, a card at most as wide as its box
  assert.match(declarationsOf(stacked, '.trust-figure').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(declarationsOf(stacked, '.trust-still').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.ok(declarationsOf(stacked, '.trust-cardwrap').some((d) => /width:\s*100%/.test(d) && /max-width:\s*26rem/.test(d)));
  assert.match(declarationsOf(stacked, '.trust-deps').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/, 'the dependency cards are one column on a phone');
  assert.match(declarationsOf(stacked, '.trust-dep').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\) auto/);
  assert.ok(declarationsOf(stacked, '.trust-dep').some((d) => /min-width:\s*0/.test(d)), 'a card may shrink');
  assert.ok(declarationsOf(stacked, '.trust-head').some((d) => /display:\s*flex/.test(d)));
  assert.ok(declarationsOf(stacked, '.trust-text').some((d) => /min-width:\s*0/.test(d)), 'a note\'s text column may shrink');
  assert.ok(declarationsOf(stacked, '.trust-part').some((d) => /min-width:\s*0/.test(d)));
  // nothing is fixed wider than a 320 screen leaves (320 less the page's side space), and no text is kept from wrapping
  for (const m of stacked.matchAll(/(?<![-\w(])(width|min-width):\s*(\d+(?:\.\d+)?)(px|rem)/g)) {
    const px = Number(m[2]) * (m[3] === 'rem' ? 16 : 1);
    assert.ok(px <= 240, `a fixed ${m[1]} of ${m[2]}${m[3]} in the stacked trust section`);
  }
  for (const selector of ['.trust-text', '.trust-text h3', '.trust-text p', '.trust-dep h3', '.trust-dep p', '.trust-part dd', '.trust-caption', '.trust-check p', '.trust h2', '.trust-intro']) {
    for (const d of declarationsOf(trustCss, selector)) assert.ok(!/white-space:\s*nowrap|text-wrap:\s*nowrap/.test(d), `${selector} stops wrapping`);
  }
  // beside: columns that shrink, lines level and short, the stacked marks hidden, and every fixed size small enough for 1024
  const besideCss = trustCss.slice(beside);
  assert.match(besideCss, /grid-template-columns:\s*minmax\(0,\s*1fr\) minmax\(19rem,\s*22rem\) minmax\(0,\s*1fr\)/);
  assert.ok(declarationsOf(trustCss, '.trust-line').some((d) => /height:\s*1px/.test(d)), 'a line is a hairline');
  assert.match(besideCss, /\.trust-deps\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/, 'three cards to a row beside');
  // the section and its parts keep the page's rules: no overflow, no containment, no transform in the stylesheet (the script writes the moving ones)
  for (const selector of ['.trust', '.trust-inner', '.trust-figure', '.trust-cardwrap', '.trust-card', '.trust-note', '.trust-still', '.trust-deps', '.trust-dep']) {
    for (const d of declarationsOf(trustCss, selector)) assert.ok(!/overflow|transform|contain:|will-change|filter|backdrop|gradient|box-shadow|text-shadow/.test(d), `${selector} has: ${d.trim()}`);
  }
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop-filter/.test(trustCss.replace(/\/\*[\s\S]*?\*\//g, '')), 'no gradient, glow or blur in the trust section');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(trustCss.replace(/\/\*[\s\S]*?\*\//g, '')), 'no colour literal in the trust section');
});

test('the landing\'s sections are one space apart: the scene hands over into the trust section, and that into the rest, by the one spacing token', () => {
  const tokens = readFileSync(new URL('../../apps/web/src/app/tokens.css', import.meta.url), 'utf8');
  assert.match(tokens, /--section-gap:\s*clamp\(/);
  assert.ok(declarationsOf(landing, '.trust').some((d) => /padding-top:\s*var\(--section-gap\)/.test(d)), 'the trust section starts one gap below what is above it');
  assert.ok(!/\.home-rest/.test(landing), 'the old home content is not on the landing any more: the page ends in the closing section and the footer');
  assert.ok(declarationsOf(landing, '.trust-figure').some((d) => /margin:[^;]*var\(--section-gap\)/.test(d)), 'the dependencies start one gap below the card');
  // the pinned scene lets its empty lower part go: the stage's tail is drawn into by what follows
  assert.ok(declarationsOf(landing, ".scene[data-dissolve='on']").some((d) => /margin-bottom:\s*calc\(-1 \* var\(--scene-tail, 0px\)\)/.test(d)));
  assert.ok(!declarationsOf(landing, '.trust-still').some((d) => /padding-bottom/.test(d)), 'no second gap under the last block');
  const story = readFileSync(new URL('../../apps/web/src/landing/story-scene.ts', import.meta.url), 'utf8');
  assert.match(story, /--scene-tail/);
});

test('the heading block encloses the whole word: ink of the tallest ascender to the lowest descender, even padding, a soft corner, taking no room', () => {
  const band = declarationsOf(markCss, '.mark::before').join(' ');
  const mark = declarationsOf(markCss, '.mark').join(' ');
  const em = (name: string): number => Number(new RegExp(`${name}:\\s*([0-9.]+)em`).exec(mark)?.[1]);
  const pad = em('--mark-pad');
  const padL = em('--mark-pad-l');
  const padR = em('--mark-pad-r');
  const radius = em('--mark-r');
  // measured in the heading font (Anybody 800, 125 percent wide) on a line of height 1: the baseline is 0.767em from the top, the face's tallest ink
  // (l, d) 0.797em above it, its lowest (g, y) 0.25em under it, so the ink runs from 0.03em above the line to 0.017em under it
  const ascender = 0.797;
  const descender = 0.25;
  const baseline = 0.767;
  assert.match(band, /top:\s*calc\(-0\.03em - var\(--mark-pad\)\)/, 'the block starts the padding above the tallest ink');
  assert.match(band, /bottom:\s*calc\(-0\.017em - var\(--mark-pad\)\)/, 'and ends it under the lowest');
  assert.ok(Math.abs(baseline - ascender + 0.03) < 1e-9 && Math.abs(baseline + descender - 1 - 0.017) < 1e-9, 'the offsets are the measured ink');
  assert.ok(pad >= 0.07 && pad <= 0.1, `padding of ${pad}em above and below the ink`);
  // the sides: the padding plus the letters' bearings (about 0.03em) is near the vertical padding, a little more on the right for the stop
  assert.ok(padL + 0.03 >= pad - 0.06 && padL + 0.03 <= pad + 0.03, `left ${padL}`);
  assert.ok(padR >= padL, 'at least as much room on the right, where a full stop or question mark ends the word');
  assert.ok(radius >= 0.06 && radius <= 0.14, `a corner of ${radius}em: soft, not a pill`);
  assert.match(mark, /padding:\s*0 var\(--mark-pad-r\) 0 var\(--mark-pad-l\)/);
  assert.match(mark, /margin:\s*0 calc\(-1 \* var\(--mark-pad-r\)\) 0 calc\(-1 \* var\(--mark-pad-l\)\)/, 'the word keeps its place: the margin takes back the padding');
  // a heading that carries a block needs a line pitch of at least ink + padding for the block not to touch a neighbouring line
  for (const selector of ['.trust h2', '.how h2', '.live h2', '.faq h2', '.closing h2']) {
    const lh = Number(/line-height:\s*([0-9.]+)/.exec(declarationsOf(landing, selector).join(' '))?.[1]);
    assert.ok(lh >= 0.03 + 1 + 0.017 + pad, `${selector} has a line height of ${lh}`);
  }
  assert.ok(!/(^|[^-])(padding|margin)[^;]*[0-9]em/.test(band), 'the block is positioned only, it takes no room');
  assert.match(band, /position:\s*absolute/);
  // drawn in from the left by clipping, so that the radius stays and the drawing edge is as soft as the finished one
  assert.match(band, /clip-path:\s*inset\(0 calc\(\(1 - var\(--mark-p, 1\)\) \* 100%\) 0 0 round var\(--mark-r\)\)/);
  assert.ok(!/transform/.test(band), 'no scaling: a scaled corner is a squashed corner');
  assert.ok(declarationsOf(markCss, '.mark').some((d) => /line-height:\s*1;/.test(d)), 'the band is measured for a line height of 1');
  assert.ok(declarationsOf(markCss, '.mark-stop').some((d) => /color:\s*var\(--mark-ink\)/.test(d)), 'the full stop is paper over the band, like the word');
  assert.ok(declarationsOf(markCss, '.mark').some((d) => /white-space:\s*nowrap/.test(d)), 'a word and its stop are never split across lines');
});
