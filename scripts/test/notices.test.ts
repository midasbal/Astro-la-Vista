import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DONE_MS, MAX_LIVE, MAX_RECENT, agoText, clockFraction, liveRole, noNotices, notices, stateWord } from '../../apps/web/src/landing/notices.ts';
import type { NoticeEvent, NoticeInput, Notices } from '../../apps/web/src/landing/notices.ts';

const input = (over: Partial<NoticeInput> = {}): NoticeInput => ({ id: 'arm', state: 'working', action: 'Supply and arm', text: 'Checking.', ...over });
const run = (events: NoticeEvent[], from: Notices = noNotices): Notices => events.reduce(notices, from);
const show = (n: NoticeInput, now = 1000): NoticeEvent => ({ type: 'show', notice: n, now });

test('one notice per action: a new step of the same action updates its notice in place and never stacks', () => {
  const s = run([show(input({ prompt: { n: 1, of: 2 } })), show(input({ text: 'Ready.', prompt: { n: 2, of: 2 } })), show(input({ text: 'Confirming.', prompt: { n: 2, of: 2 } }))]);
  assert.equal(s.live.length, 1);
  assert.equal(s.live[0]?.text, 'Confirming.');
  assert.equal(s.recent.length, 0, 'a notice that is still working is not in Recent');
  assert.equal(s.live[0]?.run, 1);
});

test('working says what is happening and which passkey prompt, never a step count; done and failed have their own words', () => {
  assert.equal(stateWord({ state: 'working', prompt: { n: 2, of: 2 } }), 'Working, prompt 2 of 2');
  assert.ok(!/step \d/i.test(stateWord({ state: 'working', prompt: { n: 1, of: 2 } })), 'a prompt is not a step'); 
  assert.equal(stateWord({ state: 'working' }), 'Working');
  assert.equal(stateWord({ state: 'working', label: 'Ready to confirm' }), 'Ready to confirm');
  assert.equal(stateWord({ state: 'done' }), 'Done');
  assert.equal(stateWord({ state: 'failed' }), 'Did not work');
});

test('a notice that went through stays at least 8 seconds, is held while hovered or focused, and then leaves', () => {
  assert.ok(DONE_MS >= 8000);
  let s = run([show(input({ state: 'done', text: 'Done.', tx: 'abcd', ledger: 5 }))]);
  assert.equal(s.live[0]?.left, DONE_MS);
  s = run([{ type: 'tick', ms: 7900 }], s);
  assert.equal(s.live[0]?.leaving, false, 'still there at 7.9 seconds');
  s = run([{ type: 'hold', id: 'arm', held: true }, { type: 'tick', ms: 60_000 }], s);
  assert.equal(s.live[0]?.leaving, false, 'held: the clock does not run');
  assert.equal(s.live[0]?.left, DONE_MS - 7900);
  s = run([{ type: 'hold', id: 'arm', held: false }, { type: 'tick', ms: 200 }], s);
  assert.equal(s.live[0]?.leaving, true);
  s = run([{ type: 'gone', id: 'arm' }], s);
  assert.equal(s.live.length, 0);
});

test('an error stays until it is dismissed, and a working notice cannot be dismissed (it would hide what is going on)', () => {
  let s = run([show(input({ state: 'failed', text: 'No.', next: 'Try again.' })), { type: 'tick', ms: 10 * 60_000 }]);
  assert.equal(s.live[0]?.leaving, false);
  s = run([{ type: 'dismiss', id: 'arm' }], s);
  assert.equal(s.live[0]?.leaving, true);
  const w = run([show(input()), { type: 'dismiss', id: 'arm' }]);
  assert.equal(w.live[0]?.leaving, false);
  const taken = run([{ type: 'drop', id: 'arm' }], w);
  assert.equal(taken.live[0]?.leaving, true, 'a working notice of an action that was taken back leaves');
  assert.equal(taken.recent.length, 0, 'and leaves nothing in Recent');
});

test('everything that finished is in Recent, once, newest first, with its ledger and transaction, and the list is bounded', () => {
  let s = run([show(input({ state: 'working' })), show(input({ state: 'done', text: 'Supplied.', tx: 'abcd1234', ledger: 77 }), 5000)]);
  assert.deepEqual(s.recent.map((r) => [r.action, r.ok, r.text, r.ledger, r.tx]), [['Supply and arm', true, 'Supplied.', 77, 'abcd1234']]);
  s = run([show(input({ id: 'x', action: 'Disarm', state: 'failed', text: 'Refused.' }), 6000)], s);
  assert.deepEqual(s.recent.map((r) => r.action), ['Disarm', 'Supply and arm']);
  for (let i = 0; i < MAX_RECENT + 5; i++) s = run([show(input({ id: `a${i}`, state: 'done' }))], s);
  assert.equal(s.recent.length, MAX_RECENT);
  // the same run shown done twice is one line; a new run of the action is a new line
  const twice = run([show(input({ state: 'done', text: 'one' })), show(input({ state: 'done', text: 'two' }))]);
  assert.equal(twice.recent.length, 2, 'a finished notice shown again is a new run');
});

test('a new run of an action replaces its old notice, and at most three are shown: the oldest finished one gives way, never a working or failed one', () => {
  let s = run([show(input({ id: 'a', state: 'done' })), show(input({ id: 'b', state: 'failed' })), show(input({ id: 'c', state: 'working' })), show(input({ id: 'd', state: 'working' }))]);
  assert.equal(s.live.length, MAX_LIVE);
  assert.deepEqual(s.live.map((n) => n.id).sort(), ['b', 'c', 'd']);
  s = run([show(input({ id: 'b', state: 'working' }))], s);
  assert.equal(s.live.filter((n) => n.id === 'b').length, 1);
});

test('failures are read out at once, everything else in its turn; the clock bar and the times are plain', () => {
  assert.equal(liveRole('failed'), 'alert');
  assert.equal(liveRole('done'), 'status');
  assert.equal(liveRole('working'), 'status');
  assert.equal(clockFraction({ left: DONE_MS }), 1);
  assert.equal(clockFraction({ left: 0 }), 0);
  assert.equal(agoText(1000, 1000 + 5000), 'just now');
  assert.equal(agoText(0, 40_000), '40 seconds ago');
  assert.equal(agoText(0, 5 * 60_000), '5 minutes ago');
});

// ---- the component, at the source level (the browser review looks at the pixels)
const read = (path: string): string => readFileSync(new URL(`../../apps/web/src/${path}`, import.meta.url), 'utf8');

test('the corner card: two live regions (polite and assertive), a close that is a real button, focus never moved, the header\'s spring, instant with reduced motion', () => {
  const c = read('components/app/Notices.tsx');
  assert.match(c, /aria-live="polite"/);
  assert.match(c, /role="alert" aria-live="assertive"/);
  assert.match(c, /<button type="button" onClick=\{onDismiss\}>\s*Close<span className="visually-hidden"> the notice: /);
  assert.ok(!/\.focus\(/.test(c), 'a notice never moves focus');
  assert.match(c, /morphStep\(spring\.current, target/);
  assert.match(c, /from '\.\.\/\.\.\/site\/header-math\.ts'/);
  assert.match(c, /reduce\.matches/);
  assert.match(c, /onFocus=\{\(\) => onHold\(true\)\}/);
  assert.match(c, /event\.pointerType === 'mouse'/);
  // no style attribute is ever written as markup, only custom properties through the CSSOM
  assert.ok(!/style=\{/.test(c));
  assert.match(c, /style\.setProperty\('--np'/);
  // one line by default; the details (and the transaction link) open on a press, and an error opens them by itself
  assert.match(c, /aria-expanded=\{more\}/);
  assert.match(c, /useState\(notice\.state === 'failed'\)/);
  assert.match(c, /rel="noopener noreferrer"/);
});

test('the corner card sits at the bottom right from 40rem and along the foot of the window below it, never at the top, never over the safe area, and the back-to-top button rides above it', () => {
  const css = read('components/app/notices.css');
  assert.match(css, /\.ap-dock \{[^}]*right: max\(var\(--space-5\), env\(safe-area-inset-right\)\)/);
  assert.match(css, /\.ap-dock \{[^}]*bottom: max\(var\(--space-5\), env\(safe-area-inset-bottom\)\)/);
  assert.ok(!/\.ap-dock \{[^}]*\btop:/.test(css), 'never at the top: the header pill is there');
  assert.match(css, /\.ap-dock \{[^}]*width: min\(26rem/);
  assert.match(css, /@media \(max-width: 40rem\) \{\s*\.ap-dock \{[^}]*left: max\(var\(--space-3\), env\(safe-area-inset-left\)\)[^}]*bottom: max\(var\(--space-3\), env\(safe-area-inset-bottom\)\)/);
  assert.match(css, /max-height: min\(42svh/, 'on a phone it never takes more than the lower part of the window');
  assert.match(read('app/chrome.css'), /bottom: calc\(max\(var\(--space-4\), env\(safe-area-inset-bottom\)\) \+ var\(--notice-h, 0px\)\)/);
  assert.match(css, /z-index: 36/);
  // solid surface and hairline, no dashed bar, no shadow, tokens only, the squares stop with reduced motion
  assert.ok(!/dashed|box-shadow|gradient|filter:|backdrop|will-change|transition/.test(css));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), 'every colour is a token');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /\.ap-ncard\[data-state='done'\] \.ap-ncard-marks i \{[^}]*var\(--state-quiet\)/, 'a sage square when it is done');
  assert.match(css, /\.ap-ncard\[data-state='failed'\] \.ap-ncard-marks i \{[^}]*var\(--state-alarm\)/, 'a crimson square when it did not work');
  assert.ok(!/ap-dock|ap-ncard/.test(read('app/app.css').replace(/\/\*[\s\S]*?\*\//g, '')), 'the old dock rules are gone from the app stylesheet');
});
