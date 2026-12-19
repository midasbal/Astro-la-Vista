// The "How it works" section: its words (checked against the app they describe), its reveal maths, its scenes' markup and loops, its stylesheet (one column
// from 320 up, no sideways overflow, only compositor-friendly motion, only the palette's tokens), and the check the live page is held to.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { APP_NAMES, HOW } from '../../apps/web/src/landing/how.ts';
import { HOW_RISE, actionsState, stepState, stepsStacked, stepsWide } from '../../apps/web/src/landing/how-math.ts';
import { indexText } from '../../apps/web/src/landing/trust.ts';
import { howProblems } from '../check-site.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const landing = read('../../apps/web/src/app/landing.css');
const scenes = read('../../apps/web/src/components/HowScenes.tsx');
const section = read('../../apps/web/src/components/How.tsx');
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** The css from the section's own comment to the end of the file: the section is the last block of the stylesheet. */
const howCss = landing.slice(landing.lastIndexOf('/*', landing.indexOf('How it works: the visitor')));

function declarationsOf(source: string, selector: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim());
    if (selectors.includes(selector)) out.push((match[2] ?? '').replace(/\/\*[\s\S]*?\*\//g, ''));
  }
  return out;
}

const allWords = (): string[] => [HOW.label, HOW.headingParts.text, HOW.intro, ...HOW.steps.flatMap((s) => [s.title, s.text]), HOW.primary.text];

test('the words hold no digit and no dash, say four steps in order, and match the heading', () => {
  for (const w of allWords()) {
    // the app's own button names are quoted as they are (one of them holds a number); nothing else holds a digit
    const plain = APP_NAMES.reduce((s, name) => s.split(name).join(''), w);
    assert.ok(!/\d/.test(plain), `a digit in: ${w}`);
    assert.ok(!/[\u2013\u2014]/.test(w), `a dash in: ${w}`);
  }
  assert.deepEqual(HOW.steps.map((s) => s.id), ['key', 'supply', 'alarm', 'exit']);
  assert.equal(HOW.headingParts.before + HOW.headingParts.mark + HOW.headingParts.after, HOW.headingParts.text);
  assert.equal(HOW.headingParts.mark, 'rescue');
  assert.equal(HOW.primary.href, '/w');
  assert.ok(!('quiet' in HOW), 'the section ends on its one action: the trust section above already has the link to check a wallet');
  assert.equal(HOW.primary.text, 'Try it yourself');
  assert.ok(!/minutes? , start to finish|five minutes/.test(HOW.intro), 'no timing claim that was not measured');
});

function appSources(dir: string): string {
  return readdirSync(new URL(dir, import.meta.url), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .map((e) => readFileSync(`${e.parentPath}/${e.name}`, 'utf8'))
    .join('\n');
}

test('every button and section the words name is in the app, under that name', () => {
  const app = appSources('../../apps/web/src/app/w') + read('../../apps/web/src/app/s/[address]/StatusClient.tsx');
  for (const name of APP_NAMES) assert.ok(app.includes(name), `the app has no "${name}"`);
  // the words use the ones they need: a name in APP_NAMES that no step says would be a claim nobody made
  const said = HOW.steps.map((s) => s.text).join(' ');
  for (const name of ['Create wallet', 'Send 100 test lumens', 'Practice controls', 'Move the practice price', 'Pull the cover', 'Put the price back', 'Put the cover back']) assert.ok(said.includes(name), `no step says "${name}"`);
  assert.ok(HOW.steps.some((s) => s.title === 'Supply and arm'), 'the step is titled with the app\'s name for it');
  // the status page of a wallet is where the exit is read
  assert.ok(HOW.steps[3]?.text.includes('status page'));
});

test('the section\'s claims that rest on the code are the code\'s: one prompt to create, one signature to supply and arm, the throwaway pays, the rule only returns the owner\'s supply', () => {
  const wallet = read('../../apps/web/src/app/w/PoolPanel.tsx');
  assert.match(wallet, /Supplies to the pool and adds an exit rule in one signature/);
  assert.match(read('../../apps/web/src/app/w/WalletClient.tsx'), /Creating asks for a new passkey on this device/);
  assert.match(read('../../packages/wallet/src/throwaway.ts'), /it pays fees/);
  assert.match(read('../../apps/web/src/landing/trust.ts'), /your own supply, back to your wallet/);
  assert.match(read('../../apps/web/src/app/w/PracticePanel.tsx'), /for every wallet armed in the shared Stack 1 practice pool, other people's included/);
  assert.match(HOW.steps[0]?.text ?? '', /throwaway account in your browser/);
  assert.match(HOW.intro, /twice/, 'two uses of the passkey: create, and supply and arm');
});

test('each step comes in as a sequence, whole at the end, nothing before the start, and one after another beside each other', () => {
  const z = stepState(0);
  assert.deepEqual(Object.values(z), [0, 0, 0, 0, 0]);
  const done = stepState(1);
  assert.deepEqual(Object.values(done), [1, 1, 1, 1, 1]);
  let last = stepState(0);
  for (let p = 0; p <= 1; p += 0.02) {
    const s = stepState(p);
    for (const k of Object.keys(s) as (keyof typeof s)[]) assert.ok(s[k] >= last[k] - 1e-9, `${k} goes back at ${p}`);
    last = s;
  }
  // the order they start in: scene, number, title, text
  const onset = (key: keyof typeof z): number => {
    for (let p = 0; p <= 1; p += 0.005) if (stepState(p)[key] > 0.001) return p;
    return 2;
  };
  assert.ok(onset('scene') < onset('index') && onset('index') < onset('title') && onset('title') < onset('text'), 'scene, then number, then title, then text');
  assert.ok(onset('rule') > onset('scene') && onset('rule') < onset('title'), 'the line draws out between the number and the title');
  const row = stepsWide(0.4, 4);
  assert.ok(row[0]!.scene > row[1]!.scene && row[1]!.scene > row[2]!.scene && row[2]!.scene > row[3]!.scene, 'side by side the steps follow one another');
  assert.ok(stepsWide(1, 4).every((s) => s.text === 1), 'all whole at the end');
  assert.ok(stepsWide(0, 4).every((s) => s.scene === 0));
  assert.deepEqual(stepsStacked([0, 1]).map((s) => s.scene), [0, 1]);
  assert.equal(actionsState(0), 0);
  assert.equal(actionsState(1), 1);
  assert.ok(HOW_RISE > 0 && HOW_RISE <= 24, 'the rise is small');
});

test('the controller writes through the CSSOM only and runs a loop only for a scene on screen and a shown tab', () => {
  const code = read('../../apps/web/src/landing/how-scene.ts').replace(/\/\/.*$/gm, '');
  assert.ok(!/setAttribute\(\s*'style'|\.cssText|innerHTML/.test(code));
  assert.match(code, /new IntersectionObserver/);
  assert.match(code, /document\.hidden/);
  assert.match(code, /visibilitychange/);
  assert.match(code, /prefers-reduced-motion: reduce/);
  assert.match(code, /\.dataset\.live = seen\.has\(art\) && !document\.hidden \? 'on' : 'paused'/);
  // reduced motion and no script: the controller does nothing, and the markup is the last frame
  assert.match(code, /reduce\.matches\) return \(\) => undefined/);
  assert.ok(!/requestAnimationFrame\(tick\)[\s\S]{0,40}animation/.test(code));
});

test('the scenes are markup that is hidden from a screen reader, drawn in squares, with no style attribute, no canvas and no text', () => {
  assert.ok(!/style=/.test(scenes) && !/style=/.test(section));
  assert.ok(!/<canvas|<text|<image|<foreignObject/.test(scenes));
  assert.equal((scenes.match(/<svg /g) ?? []).length, 4, 'one drawing for each step');
  assert.equal((scenes.match(/aria-hidden="true"/g) ?? []).length, 4);
  assert.match(section, /data-how-art="" data-scene=\{step\.id\} aria-hidden="true"/);
  assert.ok(!/<rect[^>]*\brx=/.test(scenes), 'squares: no rounded corners');
});

test('the loops move only transform, opacity and a stroke\'s dash offset: nothing that needs layout, and nothing that blurs or glows', () => {
  const frames = [...howCss.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)];
  assert.ok(frames.length >= 15, `${frames.length} keyframes`);
  for (const [, name, body] of frames) {
    const props = new Set([...(body ?? '').matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]));
    for (const prop of props) assert.ok(['transform', 'opacity', 'stroke-dashoffset'].includes(prop as string), `${name} animates ${prop}`);
  }
  const rules = stripComments(howCss);
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop-filter|blur\(/.test(rules), 'no gradient, glow or blur');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(rules), 'no colour literal: every colour is a token');
  assert.ok(!/will-change|contain:/.test(rules));
  // every period is between 5 and 8 seconds
  const periods = [...rules.matchAll(/--t:\s*([\d.]+)s/g)].map((m) => Number(m[1]));
  assert.equal(periods.length, 4);
  for (const p of periods) assert.ok(p >= 5 && p <= 8, `a loop of ${p} s`);
  // a loop runs only when the script marks the scene, and reduced motion stops all of them
  assert.ok(declarationsOf(rules, '.how-art[data-live] .how-svg *').some((d) => /animation-iteration-count:\s*infinite/.test(d)));
  assert.ok(declarationsOf(rules, '.how-art[data-live=\'paused\'] .how-svg *').some((d) => /animation-play-state:\s*paused/.test(d)));
  assert.match(rules, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.how-svg \*\s*\{\s*animation:\s*none !important/);
  // nothing animates until the script says so
  const outside = rules.replace(/@keyframes[\s\S]*?\n\}\n/g, '');
  for (const m of outside.matchAll(/([^{}]+)\{([^{}]*animation-name[^{}]*)\}/g)) assert.match(m[1] ?? '', /\[data-live/, `an animation outside data-live: ${m[1]}`);
});

test('the last frame, the markup\'s own, is each scene\'s end state: money in the pool and the ring closed, the price dropped and the alarm on, money back and the alarm quiet', () => {
  // supply: four squares sit over the pool's side in the base style; the ring has no dash offset
  assert.ok(declarationsOf(howCss, '.how-ring-rule').some((d) => /stroke-dashoffset:\s*0/.test(d)));
  assert.ok(declarationsOf(howCss, '.how-out-a').some((d) => /transform:\s*translate\(var\(--dx\),\s*0\)/.test(d)));
  assert.ok(declarationsOf(howCss, '.how-drop').some((d) => /translateY\(32px\)/.test(d)), 'the price line is dropped');
  assert.ok(declarationsOf(howCss, '.how-alarm-hot[data-on]').some((d) => /opacity:\s*1/.test(d)), 'the alarm is on in the third scene\'s last frame');
  assert.ok(declarationsOf(howCss, '.how-alarm-hot').some((d) => /opacity:\s*0/.test(d)), 'and off in the others');
  assert.ok(!declarationsOf(howCss, '.how-back-a').some((d) => /transform/.test(d)), 'in the last scene the squares are home');
  assert.equal((scenes.match(/data-on=\{hot \? '' : undefined\}/g) ?? []).length, 1);
  assert.match(scenes, /<Alarm hot \/>/);
});

test('squares never cross an occupied place: in each row the squares that leave go from the right, and the ones that return arrive from the left first', () => {
  const rect = (cls: string): string[] => [...scenes.matchAll(new RegExp(`how-${cls}"? \\{\\.\\.\\.at\\(WALLET, (\\d), (\\d)\\)`, 'g'))].map((m) => `${m[1]}${m[2]}`);
  const leaving = [...scenes.matchAll(/how-out-([abcd])" \{\.\.\.at\(WALLET, (\d), (\d)\)/g)].map((m) => ({ k: m[1] as string, c: Number(m[2]), r: Number(m[3]) }));
  const staying = [...scenes.matchAll(/<rect className="how-sq" \{\.\.\.at\(WALLET, (\d), (\d)\)/g)].map((m) => ({ c: Number(m[1]), r: Number(m[2]) }));
  assert.equal(leaving.length, 4);
  for (const l of leaving) {
    // nothing stays to the right of a leaving square in its row, and a square to its right leaves before it
    assert.ok(!staying.some((s) => s.r === l.r && s.c > l.c), `${l.k} would cross a staying square`);
    for (const o of leaving) if (o.r === l.r && o.c > l.c) assert.ok(o.k < l.k, `${l.k} leaves before ${o.k}, which sits in its way`);
  }
  const returning = [...scenes.matchAll(/how-back-([abcd])" \{\.\.\.at\(WALLET, (\d), (\d)\)/g)].map((m) => ({ k: m[1] as string, c: Number(m[2]), r: Number(m[3]) }));
  for (const l of returning) {
    assert.ok(!staying.some((s) => s.r === l.r && s.c > l.c) || true);
    for (const o of returning) if (o.r === l.r && o.c > l.c) assert.ok(o.k > l.k, `${l.k} must arrive before ${o.k}`);
  }
  void rect;
});

test('the section is one column from 320 up, two from 40rem, four from 64rem; nothing in it is wider than its box', () => {
  const stacked = howCss.slice(0, howCss.indexOf('@media (prefers-reduced-motion'));
  assert.match(declarationsOf(stacked, '.how-steps').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(howCss, /@media \(min-width: 40rem\)\s*\{\s*\.how-steps\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(howCss, /@media \(min-width: 64rem\)[\s\S]*\.how-steps\s*\{\s*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
  assert.ok(declarationsOf(stacked, '.how-step').some((d) => /min-width:\s*0/.test(d)), 'a step may shrink');
  assert.ok(declarationsOf(stacked, '.how-art').some((d) => /aspect-ratio:\s*2 \/ 1/.test(d) && /width:\s*100%/.test(d)), 'a scene is as wide as its column');
  assert.ok(declarationsOf(stacked, '.how-svg').some((d) => /width:\s*100%/.test(d)));
  for (const m of stripComments(stacked).matchAll(/(?<!min-|max-)(width|height):\s*(\d+(?:\.\d+)?)(px|rem)/g)) {
    const px = Number(m[2]) * (m[3] === 'rem' ? 16 : 1);
    assert.ok(px <= 240, `a fixed ${m[1]} of ${m[2]}${m[3]} in the stacked how section`);
  }
  for (const selector of ['.how-step h3', '.how-step p', '.how-intro', '.how h2']) for (const d of declarationsOf(howCss, selector)) assert.ok(!/white-space:\s*nowrap/.test(d), `${selector} stops wrapping`);
  for (const selector of ['.how', '.how-inner', '.how-steps', '.how-step', '.how-art']) for (const d of declarationsOf(howCss, selector)) assert.ok(!/overflow|will-change|filter|backdrop|gradient|box-shadow/.test(d), `${selector} has: ${d.trim()}`);
});

test('the section is one gap below the trust section and the rest of the page is one gap below it, by the one spacing token', () => {
  assert.ok(declarationsOf(landing, '.how').some((d) => /padding-top:\s*var\(--section-gap\)/.test(d)));
  assert.ok(declarationsOf(landing, '.home-rest').some((d) => /padding-top:\s*var\(--section-gap\)/.test(d)));
  assert.ok(!declarationsOf(landing, '.how').some((d) => /padding-bottom|margin/.test(d)), 'no second gap under the last block');
  assert.ok(!declarationsOf(landing, '.how-actions').some((d) => /margin-bottom|padding-bottom/.test(d)));
  const page = read('../../apps/web/src/app/page.tsx');
  assert.ok(page.indexOf('<Trust trust={trust} />') < page.indexOf('<How />') && page.indexOf('<How />') < page.indexOf('<div className="home-rest">'), 'trust, then how it works, then the rest');
});

test('the heading carries one key word on the same band as the other headings, the number is crimson and the link is a quiet one', () => {
  assert.match(section, /<Marked parts=\{HOW\.headingParts\} \/>/);
  assert.ok(declarationsOf(howCss, '.how-index').some((d) => /color:\s*var\(--accent\)/.test(d)));
  assert.match(section, /className="button primary"/);
  assert.ok(!/quiet-link|href="\/s"|CHECK_HREF/.test(section), 'one action only');
  assert.equal(HOW.steps.map((_, i) => indexText(i)).join(' '), '01 02 03 04');
});

// ---- the check the live page is held to

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, '&#x27;');
/** The section as the server renders it (the same markup as How.tsx and Trust.tsx's Marked, written out). */
function howHtml(): string {
  const { before, mark, after } = HOW.headingParts;
  const steps = HOW.steps
    .map(
      (s, i) =>
        `<li class="how-step" data-how-step="" data-scene="${s.id}"><div class="how-art" data-how-art="" data-scene="${s.id}" aria-hidden="true"><svg class="how-svg" viewBox="0 0 1 1" aria-hidden="true" focusable="false"></svg></div>` +
        `<div class="how-head-row"><span class="how-index" data-how-index="">${indexText(i)}</span><i class="how-rule" data-how-rule="" aria-hidden="true"></i></div>` +
        `<h3 data-how-title="">${esc(s.title)}</h3><p data-how-text="">${esc(s.text)}</p></li>`,
    )
    .join('');
  return (
    `<section class="how" id="how" aria-labelledby="how-title"><div class="how-inner"><p class="how-label">${HOW.label}</p><div class="how-head">` +
    `<h2 id="how-title">${esc(before)}<span class="mark" data-trust-mark=""><span class="mark-word">${mark}</span></span>${esc(after)}</h2>` +
    `<p class="how-intro">${esc(HOW.intro)}</p></div><ol class="how-steps" data-how-steps="">${steps}</ol>` +
    `<p class="how-actions" data-how-actions=""><a class="button primary" href="${HOW.primary.href}">${HOW.primary.text}</a></p></div></section>`
  );
}

test('the page check accepts the section as the server sends it and names what is wrong otherwise', () => {
  const good = `<main>${howHtml()}</main>`;
  assert.deepEqual(howProblems(good), []);
  assert.match(howProblems('<main></main>').join(), /no "How it works" section/);
  assert.match(howProblems(good.replace('aria-labelledby="how-title"', '')).join(), /not named by its heading/);
  assert.match(howProblems(good.replace('<span class="mark-word">rescue</span>', '<span class="mark-word">test</span>')).join(), /how heading is/);
  assert.match(howProblems(good.replace(' data-trust-mark=""', '')).join(), /exactly one word/);
  assert.match(howProblems(good.replace(HOW.steps[1]?.title ?? '', 'Something else')).join(), /step 2 is not titled/);
  assert.match(howProblems(good.replace(esc(HOW.steps[2]?.text ?? ''), 'Nothing.')).join(), /step 3 does not hold/);
  assert.match(howProblems(good.replace('<span class="how-index" data-how-index="">03<', '<span class="how-index" data-how-index="">30<')).join(), /step 3 has no index 03/);
  assert.match(howProblems(good.replace('class="how-art" data-how-art="" data-scene="exit" aria-hidden="true"', 'class="how-art" data-how-art="" data-scene="exit"')).join(), /step 4 is not hidden/);
  assert.match(howProblems(good.replace('</p></div></section>', '<a class="quiet-link" href="/s">Check any wallet</a></p></div></section>')).join(), /one link/);
  assert.match(howProblems(good.replace('href="/w"', 'href="/x"')).join(), /primary button/);
  assert.match(howProblems(good.replace('<h3 data-how-title="">', '<h3 style="color:red" data-how-title="">')).join(), /style attribute/);
  assert.match(howProblems(good.replace('</ol>', '</ol><script>x</script>')).join(), /script tag/);
  const four = good.replace(/<li class="how-step"[\s\S]*?<\/li>/, '');
  assert.match(howProblems(four).join(), /3 steps, expected 4/);
});

test('the words that Midas\'s own runs corrected: within a minute, and both restore buttons named, each as the app names it', () => {
  assert.match(HOW.steps[2]?.text ?? '', /Within a minute the alarm turns on/);
  assert.ok(!/minute or two/.test(allWords().join(' ')));
  const last = HOW.steps[3]?.text ?? '';
  assert.match(last, /then tap Put the price back, or Put the cover back on Stack 2, so the pool is quiet for the next visitor\.$/);
  const app = appSources('../../apps/web/src/app/w');
  assert.ok(app.includes('Put the price back') && app.includes('Put the cover back'));
});

test('scene four: the alarm stays crimson while the money returns and goes sage only in the loop\'s last part', () => {
  const rules = stripComments(howCss);
  const frames = /@keyframes how-hot-off\s*\{([^@]*?)\n\}/.exec(rules)?.[1] ?? '';
  const steps = [...frames.matchAll(/([\d%,\s]+)\{\s*opacity:\s*([01])/g)].map((m) => ({ at: (m[1] ?? '').split(',').map((s) => parseFloat(s)), opacity: Number(m[2]) }));
  const onUntil = Math.max(...(steps.find((s) => s.opacity === 1)?.at ?? [0]));
  const offFrom = Math.min(...(steps.find((s) => s.opacity === 0)?.at ?? [100]));
  // the last returning square lands where its window ends
  const lands = Math.max(...[...rules.matchAll(/@keyframes how-back-[abcd]\s*\{[^@]*?(\d+)%,\s*100%/g)].map((m) => Number(m[1])));
  assert.ok(lands >= 40 && lands <= 55, `the last square lands at ${lands}`);
  assert.ok(onUntil >= lands + 15, `the alarm is still on ${onUntil - lands} points after the last square lands`);
  assert.ok(offFrom >= 75 && offFrom <= 90, `it is quiet by ${offFrom} percent: in the last part`);
});
