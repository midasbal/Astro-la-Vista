import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPublicReplay } from '@astro/chain/replay';
import { HERO } from '../../apps/web/src/landing/copy.ts';
import { LEDGER_GLOSS, revealCopy, windowFacts } from '../../apps/web/src/landing/facts.ts';
import { HOW } from '../../apps/web/src/landing/how.ts';
import { EARLY_ALARMS, STORY_WORDS, buildStory } from '../../apps/web/src/landing/story.ts';
import { TRUST_WORDS } from '../../apps/web/src/landing/trust.ts';
import { FOOTER } from '../../apps/web/src/site/chrome.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const record: unknown = JSON.parse(read('../../apps/web/src/replay/published.json'));
if (!isPublicReplay(record)) throw new Error('the committed replay record is not a public replay');
const story = buildStory(record);
if (story === undefined) throw new Error('no story');
const css = read('../../apps/web/src/app/landing.css');

test('the plain line says what it is and what it guards against, as a hope with its limit: may, can, never a promise', () => {
  assert.equal(HERO.plain, 'A smoke alarm for your savings: if an attack shows in time, your money can leave first. It can also come too late.');
  assert.equal(HERO.sentence, 'Your savings sit in a Blend lending pool, a pot others borrow from. If an exit alarm trips, anyone may send the one allowed move: your money back to your wallet.');
  assert.match(HERO.plain, /attack/);
  assert.match(HERO.plain, /\bcan\b/);
  assert.match(HERO.plain, /\bcan also come too late\b/);
  const all = [HERO.sentence, HERO.plain, HERO.note, FOOTER.sentence, ...HOW.steps.map((s) => s.text)].join(' ');
  assert.ok(!/\b(will|always|guarantee[ds]?|never fails|safe)\b/i.test(all.replace(/\bwill\b(?= be)/g, '')), 'no promise in the hero, the footer or the steps');
  assert.ok(!/[\u2013\u2014]/.test(all));
});

test('the hero\'s claim about the bot is about the recording, and the same care is taken in How step 4', () => {
  assert.match(HERO.note, /^In the recorded rescue, our bot was out within seconds\. A staged replay, with play money\.$/);
  assert.ok(!/Our bot sends it within seconds/.test(JSON.stringify(HERO)));
  const step4 = HOW.steps.find((s) => s.id === 'exit')?.text ?? '';
  assert.match(step4, /^In our practice runs the bot has sent the exit within a few ledgers of the alarm, and anyone can send it\./);
  assert.ok(!/\bOur bot sends the exit within/.test(step4));
});

test('each term is explained where it first appears in the text of the page: the pool and the alarm in the hero, the rule, the collateral, the thin market and the early alarm in the rescue, the ledger under its heading, the passkey, the stacks and the oracle further down', () => {
  assert.match(HERO.sentence, /Blend lending pool, a pot others borrow from/);
  assert.match(HERO.plain, /smoke alarm for your savings/);
  const steps = story.steps.map((s) => s.text).join(' ');
  assert.match(steps, /armed the exit rule, which lets anyone move their supply back to their wallet while an alarm is on/);
  assert.match(steps, /PUSDC \(play dollars\)/);
  assert.match(steps, new RegExp(`PCOL \\(${STORY_WORDS.collateral}\\) to 100 on a thin market of ours, one with so few trades that a single buyer can move the price`));
  assert.match(steps, /alarm 3, an early one: no usable price/);
  assert.deepEqual([...EARLY_ALARMS], [3, 4, 5], 'early alarms read the price; the late ones are 2, 6 and 7');
  const facts = windowFacts(record);
  assert.ok(facts !== undefined && revealCopy(facts).line.endsWith(LEDGER_GLOSS));
  assert.match(TRUST_WORDS.passkey.text, /^Only your passkey, your device's own unlock,/);
  assert.match(TRUST_WORDS.stillItems.find((i) => i.id === 'code')?.text ?? '', /OpenZeppelin smart account, an open-source wallet contract/);
  assert.match(TRUST_WORDS.stillItems.find((i) => i.id === 'feeds')?.text ?? '', /independent price feed from Reflector/);
  const how = HOW.steps.map((s) => s.text).join(' ');
  assert.match(how, /passkey prompt: your device's own unlock, or your password manager's/);
  assert.match(how, /Stack 1, Blend's own test pool with our practice market/);
  assert.match(how, /Stack 2, our own copy of Blend with practice tokens/);
  assert.match(how, /Blend pool, a pot that others borrow from/);
  // the explanations are asides in the sentence, never boxes that open
  assert.ok(!/<details|aria-expanded|<dialog/.test(read('../../apps/web/src/components/RulePanel.tsx') + read('../../apps/web/src/components/Verify.tsx')));
});

test('the footer sentence says the move only ever returns the money to the wallet', () => {
  assert.equal(FOOTER.sentence, 'A passkey wallet whose exit rule lets anyone move your savings out of a lending pool and back to your wallet when an alarm trips, on the test network with play money.');
});

test('the layout from 320 up: the hero grows by one line at most, the band and the panel never widen the page', () => {
  assert.match(css, /\.hero-plain \{[^}]*font-size:\s*var\(--step--1\)/, 'a smaller line');
  assert.match(css, /\.hero-sentence \{[^}]*font-size:\s*clamp\(1rem,/, 'the sentence is 16 px on a phone');
  assert.ok(!/\.hero-plain \{[^}]*(?<![-\w])width:\s*\d/.test(css));
  assert.match(css, /\.rule-code \{[^}]*min-width:\s*0/, 'a grid child that may shrink below its code');
  assert.match(css, /\.rule-code pre \{[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.verify-check \{[^}]*min-width:\s*0/);
  assert.match(css, /\.verify-code \{[^}]*max-width:\s*100%/);
  // no fixed width above 320 px anywhere in the new rules
  const part = css.slice(css.indexOf('"Check it yourself"'));
  for (const m of part.matchAll(/(?<![-\w(])(width|min-width):\s*(\d+(?:\.\d+)?)(px|rem)/g)) {
    const px = Number(m[2]) * (m[3] === 'rem' ? 16 : 1);
    assert.ok(px <= 320 || m[1] === 'min-width' && px <= 320, `${m[0]}`);
  }
});
