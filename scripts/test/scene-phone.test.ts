// The landing's scenes on real phones and the tap on the hero's button. What a test without a browser can pin: the numbers the fit rule is made of, the style
// rules that keep every layer of the pinned stage from taking a tap, the short-screen hero, the picture's floor, and that no listener on the site cancels a touch. The browser side
// (the scenes ON at each review size, the topmost element at every primary button) is tools/review/scenes-guard.mjs, outside the repository like the rest of the review tooling.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fitReason, fitRows, smallestStage } from '../../apps/web/src/landing/scene-logic.ts';

const SRC = new URL('../../apps/web/src/', import.meta.url).pathname;
const read = (path: string): string => readFileSync(join(SRC, path), 'utf8');
const css = read('app/landing.css');
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string): string => {
  const at = code.indexOf(`${selector} {`);
  assert.ok(at >= 0, `no rule "${selector}"`);
  return code.slice(at, code.indexOf('}', at));
};
const files = (dir: string): string[] =>
  readdirSync(join(SRC, dir)).flatMap((name) => {
    const rel = join(dir, name);
    return statSync(join(SRC, rel)).isDirectory() ? files(rel) : /\.(ts|tsx)$/.test(name) ? [rel] : [];
  });

test('the fit rows: the hero, the second section and the story (with its room) against the stage, and the smallest stage that holds them all', () => {
  const rows = fitRows(640, 541, 616);
  assert.deepEqual(rows.map((r) => [r.scene, r.need, r.have, r.ok]), [['hero', 541, 640, true], ['recorded rescue', 616, 640, true]]);
  assert.equal(smallestStage(rows), 616);
  const tight = fitRows(600, 541, 616);
  assert.equal(tight[1]?.ok, false, 'the story needs its room');
  assert.equal(smallestStage(tight), 616);
  assert.deepEqual(fitRows(700, undefined, undefined), [], 'a part that was not measured says nothing');
  assert.equal(smallestStage([]), undefined);
  assert.equal(fitRows(800.5, 800, undefined)[0]?.ok, true, 'a pixel of rounding is not a failure');
  // the rows and the rule the scene uses agree
  assert.equal(fitReason(541, 640, 640), undefined);
  assert.notEqual(fitReason(541, 641.5, 640), undefined);
  assert.deepEqual(rows.map((r) => [r.need, r.ok]), [[541, true], [616, true]]);
});

test('measured in Chromium: every upright phone from 640 tall holds the hero and the story; the numbers behind it are pinned in the style sheet', () => {
  // the story's picture starts at a floor the script grows to the room left, so the composition is 592 tall at 360 wide and needs a 616 stage
  assert.match(code, /grid-template-rows: auto var\(--visual-h, clamp\(11rem, 25svh, 21rem\)\) auto var\(--text-h\) auto;/);
  assert.match(read('landing/story-scene.ts'), /if \(!\(w >= 240 && h >= 170\)\)/, 'the picture may not be smaller than 240 by 170');
  assert.ok(11 * 16 - 2 >= 170, 'the floor (11rem less its two hairlines) is not below the picture\'s own minimum of 170');
  // the second section keeps its content below the floating pill: the story's fit and the picture's growth use that real padding
  assert.match(read('landing/story-scene.ts'), /sectionStyle\.paddingTop/);
  assert.match(code, /padding-block: calc\(var\(--hdr-pill-top\) \+ var\(--hdr-pill-h\) \+ 0\.75rem\) 0\.75rem;/);
  // the short-screen hero: a narrow and short screen sets the same words tighter, and drops none of them
  const media = /@media \(max-width: 40rem\) and \(max-height: 50rem\) \{([\s\S]*?)\n\}\n/.exec(code)?.[1] ?? '';
  assert.match(media, /\.hero-label \{[^}]*font-size: 0\.625rem;[^}]*letter-spacing: 0\.05em;/);
  assert.match(media, /\.hero-plain \{[^}]*font-size: 0\.875rem;[^}]*line-height: 1\.4;/);
  assert.match(media, /\.hero-note \{[^}]*font-size: 0\.8125rem;/);
  assert.ok(!/display:\s*none|visibility:\s*hidden/.test(media), 'nothing is hidden on a short screen');
  assert.match(read('landing/copy.ts'), /plain: 'A smoke alarm for your savings: if an attack shows in time, your money can leave first\. It can also come too late\.'/, 'the approved wording is unchanged');
  assert.match(read('landing/copy.ts'), /note: 'In the recorded rescue, our bot was out within seconds\. A staged replay, with play money\.'/);
  assert.match(read('landing/copy.ts'), /label: 'Testnet · A passkey savings wallet on Stellar'/);
});

test('taps: no layer of the pinned stage takes a hit by itself, the live parts say so, and the hero\'s buttons stand above every layer while the hero shows', () => {
  for (const sel of ['.scene[data-dissolve=\'on\'] .hero,\n.scene[data-dissolve=\'on\'] .reveal,\n.scene[data-dissolve=\'on\'] .reveal-inner,\n.scene[data-dissolve=\'on\'] .story-steps,\n.scene[data-dissolve=\'on\'] .story-visual,\n.scene[data-dissolve=\'on\'] .story-progress']) {
    assert.match(rule(sel), /pointer-events: none;/);
  }
  const heroRest = rule(".scene[data-dissolve='on'] .hero-rest");
  assert.match(heroRest, /position: relative;/);
  assert.match(heroRest, /z-index: 2;/);
  assert.match(heroRest, /pointer-events: auto;/);
  assert.match(rule(".scene[data-dissolve='on']:not([data-phase='hero']) .hero-rest"), /pointer-events: none;/, 'a faded hero takes no tap');
  assert.match(rule(".scene[data-dissolve='on'] .story-step[data-on='1'],\n.scene[data-dissolve='on'] .story-end[data-on='1']"), /pointer-events: auto;/, 'the step and the end that show are live');
  assert.match(rule('.scene[data-dissolve=\'on\'] .scene-canvas'), /pointer-events: none;/);
  // the stage itself and the second section keep their sizes: nothing above moved
  assert.match(rule(".scene[data-dissolve='on'] .scene-stage"), /height: 100svh;/);
  assert.ok(!/z-index:\s*[3-9]/.test(rule(".scene[data-dissolve='on'] .hero-rest")), 'one step above the layers, no arms race');
});

test('no listener cancels a touch: every touch listener is passive, no pointer or mouse listener calls preventDefault, and each preventDefault left is named with its reason', () => {
  // the only preventDefault calls on the site, each with why it is not a touch on a link or button
  const NAMED: Record<string, string> = {
    'site/header-scene.ts': 'keydown only: Escape closes the menu and Tab is kept inside it while it is open',
    'docs/scene.ts': 'keydown only: Escape closes the menu and the search, the arrows and Enter move through the results, Ctrl or Cmd K opens the search and Tab is kept inside the open sheet; no touch, pointer or click',
    'landing/faq-scene.ts': 'click on a question summary: the item opens and closes by script so that it can animate; no link is inside a summary',
    'app/wallet/shell.tsx': 'click on a link that points at a section of this page: the section opens first and the page moves to it gently; a click on a link, not a touch listener',
    'app/check/StatusLookup.tsx': 'submit of the lookup form: the page goes to /check/<address> itself',
  };
  const found: string[] = [];
  for (const file of files('')) {
    const source = read(file);
    if (/preventDefault/.test(source)) found.push(file);
    // a touch listener must say it is passive (it may never cancel the scroll or the click that follows)
    for (const m of source.matchAll(/addEventListener\(\s*'(touchstart|touchmove|touchend|touchcancel)'[^;]*?\)/g)) assert.match(m[0], /passive: true/, `${file}: a ${m[1]} listener that is not passive`);
    for (const m of source.matchAll(/\bon(touchstart|touchmove|touchend|pointerdown|pointerup|mousedown)=/gi)) assert.fail(`${file}: an inline ${m[1]} handler`);
    for (const m of source.matchAll(/\.on(touchstart|touchmove|touchend)\s*=/g)) assert.fail(`${file}: a ${m[1]} property handler`);
  }
  assert.deepEqual(found.filter((f) => !f.includes('test')).sort(), Object.keys(NAMED).sort(), 'a preventDefault that is not named here');
  // and the named ones are on the events the reasons say
  const header = read('site/header-scene.ts');
  assert.match(header, /const onKey = \(e: KeyboardEvent\)/);
  assert.ok(!/(touch|pointer|mouse)\w*[^\n]*preventDefault|preventDefault[^\n]*(touch|pointer|mouse)/i.test(header));
  assert.match(read('landing/faq-scene.ts'), /const click = \(event: Event\): void => \{\n\s+event\.preventDefault\(\);/);
  // capture on document or window: the scene's own listeners are scroll, resize and focusin on its parts; none captures
  for (const file of files('')) {
    const source = read(file);
    for (const m of source.matchAll(/(document|window)\.addEventListener\([^;]*\{[^}]*capture:\s*true/g)) assert.fail(`${file}: a capturing listener on ${m[1]}`);
  }
});

test('the magnetic buttons lean only toward a fine pointer that can hover, never toward a touch', () => {
  const magnetic = read('landing/magnetic.ts');
  assert.match(magnetic, /window\.matchMedia\('\(hover: hover\) and \(pointer: fine\)'\)/);
  assert.match(magnetic, /!fine\.matches \|\| reduce\.matches\) return \(\) => undefined/);
  assert.match(magnetic, /if \(e\.pointerType === 'touch'\) return;/);
  assert.ok(!/preventDefault|touchstart|pointerdown/.test(magnetic));
  // the hero's button is a plain link: nothing wraps it that intercepts a click
  const landing = read('components/Landing.tsx');
  assert.match(landing, /<a className="button primary" href="\/wallet" data-magnetic="">/);
  assert.ok(!/onClick|onPointer|onTouch/.test(landing));
});
