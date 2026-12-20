// The landing's closing section and the back-to-top button: the words, the pure parts (the orbit's places from progress, the eyes' offsets from the pointer, the magnet's lean
// and spring, the scroll's duration, curve and cancel), the sources' promises (listeners only while in view, writes only of transform, opacity and a custom property, the
// events that cancel the scroll, reduced motion and touch), the stylesheet's guards and the served markup's checks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CLOSING } from '../../apps/web/src/landing/closing.ts';
import {
  BLINK_MS, CLEAR_MARGIN, MAGNET, NEAR_BUTTON, RINGS, SPRING_REST, blinkGap, clearOf, eyeOpen, follow, gaze, labelOffset, magnetTarget, orbit, ringRadii, springAtRest, springStep, touchGaze,
} from '../../apps/web/src/landing/closing-math.ts';
import type { OrbitGeometry } from '../../apps/web/src/landing/closing-math.ts';
import { TOP_MAX_MS, TOP_MIN_MS, pageProgress, scrollAt, scrollDuration, scrollEase, topVisible } from '../../apps/web/src/landing/to-top.ts';
import { closingProblems, topProblems } from '../check-site.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const css = read('apps/web/src/app/landing.css');
const chromeAll = read('apps/web/src/app/chrome.css');
// the back-to-top button's rules live in chrome.css now (it is on every page that ends in the footer), after the closing section's in landing.css
const closingCss = css.slice(css.lastIndexOf('/*', css.indexOf('The closing section: on an oxblood band'))) + chromeAll.slice(chromeAll.lastIndexOf('/*', chromeAll.indexOf('The back-to-top button')));
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '');
const G: OrbitGeometry = { halfW: 720, halfH: 330, boxHalfW: 260, boxHalfH: 180, narrow: false };

test('the words: a short heading with one key word, one sentence, no dash, no figure', () => {
  const all = [CLOSING.label, CLOSING.headingParts.text, CLOSING.sentence, CLOSING.primary.text, CLOSING.quiet.text];
  for (const w of all) {
    assert.ok(!/[\u2013\u2014]/.test(w), `a dash in "${w}"`);
    assert.ok(!/\d/.test(w), `a figure in "${w}"`);
    assert.ok(!/audit/i.test(w), `a claim of review in "${w}"`);
  }
  assert.equal((CLOSING.sentence.match(/[.!?]/g) ?? []).length, 1, 'one sentence');
  assert.equal(CLOSING.primary.href, '/wallet');
  assert.notEqual(CLOSING.quiet.href, '/rescue', 'the hero already links to the replay');
});

test('the orbit: a pure function of progress and drift, reversible, one crimson square, none inside the content', () => {
  const total = RINGS.reduce((n, r) => n + r.count, 0);
  const a = orbit(0.4, 0, G);
  assert.equal(a.length, total);
  assert.deepEqual(orbit(0.4, 0, G), a, 'the same progress gives the same places');
  const there = orbit(0.7, 0, G);
  const back = orbit(0.4, 0, G);
  assert.deepEqual(back, a, 'going on and coming back gives the places back');
  assert.notDeepEqual(there, a, 'the squares turn with the progress');
  assert.equal(a.filter((s) => s.hot).length, 1, 'one crimson square');
  assert.notDeepEqual(orbit(0.4, 0.01, G), a, 'the drift moves them a little');
  for (const s of orbit(0.5, 0, G)) {
    assert.ok(s.opacity >= 0 && s.opacity <= 1);
    if (Math.abs(s.x) < G.boxHalfW + CLEAR_MARGIN && Math.abs(s.y) < G.boxHalfH + CLEAR_MARGIN) assert.equal(s.opacity, 0, 'a square that would cross the content is not drawn');
  }
  assert.equal(clearOf(0, 0, 100, 50), 0);
  assert.equal(clearOf(1000, 0, 100, 50), 1);
  const calm = orbit(0, 0, G).filter((s) => s.opacity > 0).length;
  assert.ok(calm === 0 || calm <= total, 'before the section arrives the ring is faint or absent');
});

test('the orbit on a narrow screen is wider than the screen so that only arcs show; the rings stay inside the stage vertically', () => {
  const narrow: OrbitGeometry = { halfW: 192, halfH: 380, boxHalfW: 170, boxHalfH: 300, narrow: true };
  const { rx, ry } = ringRadii(narrow);
  assert.ok(rx > narrow.halfW, 'wider than the screen');
  assert.ok(ry <= narrow.halfH, 'no taller than the stage');
  const wide = ringRadii(G);
  assert.ok(wide.rx > G.boxHalfW && wide.rx <= G.halfW);
});

test('the watcher: the eyes rest on the button without a pointer, look at it when the pointer is near it, and otherwise follow the pointer within the socket', () => {
  const eye = { x: 700, y: 300 };
  const button = { left: 640, top: 420, width: 180, height: 60 };
  const rest = gaze(undefined, eye, button);
  assert.ok(rest.y > 0.5 && Math.abs(rest.x) < 0.01, 'no pointer: on the button');
  const near = gaze({ x: button.left - NEAR_BUTTON / 2, y: button.top + 30 }, eye, button);
  assert.ok(near.y >= 0.55, 'near the button: down toward it');
  const left = gaze({ x: 0, y: 300 }, eye, button);
  const right = gaze({ x: 1400, y: 300 }, eye, button);
  assert.ok(left.x < -0.5 && right.x > 0.5, 'a far pointer: the pupils go to its side');
  for (const p of [left, right, near, rest, gaze({ x: 10, y: 10 }, eye, button), gaze({ x: 5000, y: 5000 }, eye, undefined)]) {
    assert.ok(Math.hypot(p.x, p.y) <= 1.0001 + 0.3 && Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1, 'within the socket');
  }
  assert.ok(touchGaze(1, 0).y > 0.5 && touchGaze(-1, 0).y < -0.5, 'touch: the eyes follow the scroll direction');
  assert.deepEqual(touchGaze(1, 5000), { x: 0, y: 0.75 }, 'touch: after a while they come back to the button');
  assert.equal(follow(0, 1, 10_000, 110) > 0.999, true);
  assert.ok(follow(0, 1, 16, 110) < 0.2, 'a soft follow, not a jump');
});

test('the blink: a gap of a few seconds that varies but is the same each time, and an eye that closes and opens within BLINK_MS', () => {
  const gaps = Array.from({ length: 30 }, (_, n) => blinkGap(n));
  for (const g of gaps) assert.ok(g >= 2600 && g < 6000);
  assert.ok(new Set(gaps).size > 10, 'not a metronome');
  assert.deepEqual(Array.from({ length: 30 }, (_, n) => blinkGap(n)), gaps);
  assert.equal(eyeOpen(-5), 1);
  assert.equal(eyeOpen(BLINK_MS + 1), 1);
  assert.ok(eyeOpen(BLINK_MS / 2) < 0.15, 'closed at the middle');
});

test('the magnet: nothing outside the radius, a lean toward the pointer inside it, never more than the limit, the label less than the button', () => {
  const rect = { left: 500, top: 400, width: 200, height: 56 };
  assert.deepEqual(magnetTarget(undefined, rect), { x: 0, y: 0 });
  assert.deepEqual(magnetTarget({ x: 500 + 200 + MAGNET.radius + 20, y: 428 }, rect), { x: 0, y: 0 }, 'outside the radius');
  const t = magnetTarget({ x: 740, y: 428 }, rect);
  assert.ok(t.x > 0 && Math.hypot(t.x, t.y) <= MAGNET.max + 1e-9, 'toward the pointer and within the limit');
  assert.ok(Math.abs(magnetTarget({ x: 100000, y: 428 }, rect).x) === 0);
  const over = magnetTarget({ x: 690, y: 440 }, rect);
  assert.ok(Math.hypot(over.x, over.y) <= MAGNET.max + 1e-9);
  const weak = magnetTarget({ x: 700 + MAGNET.radius * 0.9, y: 428 }, rect);
  const strong = magnetTarget({ x: 700 + MAGNET.radius * 0.2, y: 428 }, rect);
  assert.ok(Math.hypot(weak.x, weak.y) < Math.hypot(strong.x, strong.y), 'smoother near the edge of the radius than close to the button');
  const l = labelOffset({ x: 10, y: -4 });
  assert.ok(Math.abs(l.x) < 10 && Math.abs(l.y) < 4 && l.x < 0, 'the label moves less, and against');
});

test('the spring: reaches its target, comes to rest, and does not run away on a long frame', () => {
  let s = SPRING_REST;
  for (let i = 0; i < 200; i++) s = springStep(s, { x: 8, y: -3 }, 16);
  assert.ok(springAtRest(s, { x: 8, y: -3 }), `at ${s.x}, ${s.y}`);
  const jump = springStep(SPRING_REST, { x: 8, y: 0 }, 5000);
  assert.ok(Math.abs(jump.x) < 20, 'a long frame is capped');
  for (let i = 0; i < 300; i++) s = springStep(s, { x: 0, y: 0 }, 16);
  assert.ok(Math.abs(s.x) < 0.05 && Math.abs(s.y) < 0.05, 'springs back');
});

test('the scroll to the top: capped duration however far, an eased curve from the start to the top, shown after a window and hidden before it', () => {
  assert.equal(scrollDuration(0), TOP_MIN_MS);
  assert.equal(scrollDuration(1e9), TOP_MAX_MS);
  assert.ok(TOP_MAX_MS <= 1200 && TOP_MAX_MS >= 900);
  let last = 0;
  for (let d = 0; d <= 30000; d += 500) { const x = scrollDuration(d); assert.ok(x >= last); last = x; }
  assert.equal(scrollEase(0), 0);
  assert.equal(scrollEase(1), 1);
  for (let i = 1; i <= 20; i++) assert.ok(scrollEase(i / 20) >= scrollEase((i - 1) / 20));
  assert.equal(scrollAt(9000, 0, 1000), 9000);
  assert.equal(scrollAt(9000, 1000, 1000), 0);
  assert.equal(scrollAt(9000, 5000, 1000), 0, 'never past the top');
  assert.ok(scrollAt(9000, 500, 1000) > 0 && scrollAt(9000, 500, 1000) < 9000);
  assert.equal(topVisible(10, 800, false), false);
  assert.equal(topVisible(900, 800, false), true);
  assert.equal(topVisible(700, 800, true), true, 'hysteresis: stays shown between 0.8 and 1.0 windows');
  assert.equal(topVisible(700, 800, false), false);
  assert.equal(topVisible(500, 800, true), false);
  assert.ok(pageProgress(0, 5000, 800) === 0 && pageProgress(4200, 5000, 800) === 1 && pageProgress(99999, 5000, 800) === 1);
});

test('the sources: listeners only while in view, writes only transform and opacity and the mark property, every cancel event, reduced motion and touch branches', () => {
  const scene = read('apps/web/src/landing/closing-scene.ts');
  const magnet = read('apps/web/src/landing/magnetic.ts');
  const top = read('apps/web/src/components/BackToTop.tsx');
  for (const src of [scene, magnet]) {
    assert.match(src, /IntersectionObserver/);
    assert.match(src, /requestAnimationFrame/);
    assert.ok(!/setInterval/.test(src), 'no interval');
    assert.match(src, /prefers-reduced-motion: reduce/);
    assert.ok(!/\.style\.(left|top|width|height|margin)\b/.test(src), 'no layout property written');
  }
  assert.match(scene, /listen\(visible\)/, 'the section listens only while it is on screen');
  assert.match(scene, /\(pointer: coarse\)/);
  assert.match(magnet, /\(hover: hover\) and \(pointer: fine\)/);
  assert.match(magnet, /listen\(onScreen\.size > 0\)/);
  assert.match(magnet, /!fine\.matches \|\| reduce\.matches/, 'no effect on touch or with reduced motion');
  for (const type of ['wheel', 'touchstart', 'keydown']) assert.ok(top.includes(`'${type}'`), `${type} cancels the scroll`);
  assert.match(top, /behavior: 'instant'/);
  assert.match(top, /reduce\.matches/);
  assert.match(top, /focusin/);
  assert.match(top, /preventScroll: true/);
  assert.match(top, /aria-label="Back to top"/);
  assert.match(top, /<button type="button"/);
});

test('the stylesheet: tokens only, no gradient, glow, blur, shadow or will-change, transitions only of transform, opacity, colours and the frame, the gaps in the page language', () => {
  const body = stripComments(closingCss);
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop|will-change/.test(body));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(body), 'every colour is a token');
  for (const m of body.matchAll(/transition:([^;]*);/g)) {
    for (const part of (m[1] ?? '').replace(/\([^)]*\)/g, '').split(',')) {
      const prop = part.trim().split(/\s+/)[0] ?? '';
      assert.ok(['opacity', 'transform', 'background-color', 'border-color', 'visibility', 'stroke-dashoffset', 'none'].includes(prop), `a transition of ${prop}`);
    }
  }
  assert.match(body, /\.closing\s*\{[^}]*margin-top:\s*var\(--section-gap\)/);
  assert.match(body, /\.closing\s*\{[^}]*overflow:\s*clip/, 'the band clips: the ring never makes the page wider');
  assert.match(body, /safe-area-inset-right/);
  assert.match(body, /safe-area-inset-bottom/);
  assert.match(body, /position:\s*fixed/);
  assert.match(body, /prefers-reduced-motion: reduce/);
  assert.ok(!/button\.to-top[^{]*\{[^}]*outline:\s*none/.test(body), 'the button keeps the global focus ring');
});

const sample = (over: Partial<Record<string, string>> = {}): string =>
  [
    '<section class="closing" id="closing" aria-labelledby="closing-title">',
    '<div class="closing-orbit" aria-hidden="true" data-closing-orbit=""></div>',
    '<div class="closing-inner">',
    `<p class="closing-label" data-closing-part="">${CLOSING.label}</p>`,
    `<h2 class="closing-heading" id="closing-title">${CLOSING.headingParts.before}<span class="mark" data-trust-mark="">${CLOSING.headingParts.mark}</span>${CLOSING.headingParts.after}</h2>`,
    `<p class="closing-sentence">${over['sentence'] ?? CLOSING.sentence}</p>`,
    '<div class="closing-watcher" aria-hidden="true" data-closing-watcher=""></div>',
    `<p class="closing-actions"><a class="button primary" href="${over['href'] ?? CLOSING.primary.href}" data-magnetic=""><span class="button-label">${CLOSING.primary.text}</span></a><a class="quiet-link" href="${CLOSING.quiet.href}">${CLOSING.quiet.text}</a></p>`,
    '</div></section>',
    '<button type="button" class="to-top" aria-label="Back to top"><svg aria-hidden="true"></svg></button>',
  ].join('');

test('check-site: the closing section and the button pass when right and fail when not', () => {
  const ok = sample();
  assert.deepEqual(closingProblems(ok), [], closingProblems(ok).join('; '));
  assert.deepEqual(topProblems(ok), []);
  assert.ok(closingProblems(sample({ href: '/x' })).length > 0, 'the wrong link');
  assert.ok(closingProblems(sample({ sentence: 'Something else.' })).length > 0, 'the wrong sentence');
  assert.ok(closingProblems(ok.replace('aria-hidden="true" data-closing-watcher', 'data-closing-watcher')).length > 0, 'a watcher read aloud');
  assert.ok(closingProblems(ok.replace('data-closing-orbit=""></div>', 'data-closing-orbit=""><i></i></div>')).length > 0, 'squares served');
  assert.ok(closingProblems(ok.replace('<h2 ', '<h2 style="x" ').replace('id="closing"', 'id="closing" style="y"')).length > 0, 'a style attribute');
  assert.ok(closingProblems('<main></main>').length > 0);
  assert.ok(topProblems(ok.replace('aria-label="Back to top"', '')).length > 0, 'no label');
  assert.ok(topProblems(ok.replace('type="button" ', '')).length > 0, 'not a button type');
  assert.ok(topProblems(ok.replace('<svg aria-hidden="true">', '<svg>')).length > 0, 'an icon read aloud');
  assert.ok(topProblems(ok.replace('class="to-top"', 'class="to-top" data-visible="true"')).length > 0, 'served visible');
  assert.ok(topProblems('<main></main>').length > 0);
});
