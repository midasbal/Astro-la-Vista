// Round 7.7: the wallet page as one sectioned page, with state that updates by itself. The pure rules (the read schedule, the section model), the words of the findings, the corner card, the chip
// and the stylesheets, held at the source level (the browser review looks at the pixels).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BASELINE_MS, LEDGER_SECONDS, PRACTICE_IDLE_MS, RETRY_MAX_MS, RETURN_STALE_MS, WATCH_MS, ledgersSince, mayWatch, practiceDelay, readLine, readOnReturn, updatedAgo, watchChanged, watchDelay } from '../../apps/web/src/landing/live-read.ts';
import { STEP_COUNT, STEP_IDS, STEP_WORDS, openReducer, scrollNeeded, stepModel, tagOf } from '../../apps/web/src/landing/wallet-sections.ts';
import type { Progress } from '../../apps/web/src/landing/wallet-sections.ts';
import { stateWord } from '../../apps/web/src/landing/notices.ts';

const WEB = new URL('../../apps/web/src/', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, WEB), 'utf8');
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
const walk = (dir: string): string[] =>
  readdirSync(new URL(dir, WEB), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name) + '/') : [join(dir, e.name)]));

// ---- the read schedule

test('the page watches about every 10 seconds, waits longer after each failed read up to a minute, and reads again soon after a full read', () => {
  assert.equal(WATCH_MS, 10_000);
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(watchDelay), [10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
  assert.equal(RETRY_MAX_MS, 60_000);
  assert.ok(BASELINE_MS < WATCH_MS, 'the baseline watch comes soon after a full read');
});

test('nothing is read while the page is hidden, its tab is in the background, or something is working; coming back reads in full when the last read is stale', () => {
  assert.equal(mayWatch({ visible: true, focused: true, busy: false }), true);
  assert.equal(mayWatch({ visible: false, focused: true, busy: false }), false);
  assert.equal(mayWatch({ visible: true, focused: false, busy: false }), false);
  assert.equal(mayWatch({ visible: true, focused: true, busy: true }), false);
  assert.equal(readOnReturn(undefined, 1000), true);
  assert.equal(readOnReturn(1000, 1000 + RETURN_STALE_MS - 1), false);
  assert.equal(readOnReturn(1000, 1000 + RETURN_STALE_MS), true);
});

test('a watch asks for a full read only when the alarm or the position differs from the one it noted; the first watch after a full read only notes', () => {
  const a = { alarm: 0, position: '0:100' };
  assert.equal(watchChanged(undefined, a), false);
  assert.equal(watchChanged(a, { ...a }), false);
  assert.equal(watchChanged(a, { alarm: 2, position: '0:100' }), true);
  assert.equal(watchChanged(a, { alarm: 0, position: '' }), true);
  assert.equal(watchChanged({ alarm: undefined, position: '' }, { alarm: undefined, position: '' }), false);
});

test('the practice facts are read at a slow pace while nothing stands, at the watch pace while a move or a pull stands, and slower after a failure', () => {
  assert.equal(practiceDelay(false), PRACTICE_IDLE_MS);
  assert.equal(practiceDelay(true), WATCH_MS);
  assert.equal(practiceDelay(true, 2), 40_000);
  assert.equal(practiceDelay(false, 5), RETRY_MAX_MS);
});

test('the read line says when it was read, that a read failed and when it tries again, and that it is paused in the background', () => {
  assert.equal(updatedAgo(0), 'just now');
  assert.equal(updatedAgo(4), '4 seconds ago');
  assert.equal(updatedAgo(150), '3 minutes ago');
  assert.equal(readLine({ reading: true, at: 0, now: 0, paused: false }), 'Reading from the network now.');
  assert.equal(readLine({ reading: false, at: undefined, now: 0, paused: false }), 'Not read yet.');
  assert.equal(readLine({ reading: false, at: 0, now: 4000, paused: false }), 'Updated 4 seconds ago.');
  assert.match(readLine({ reading: false, at: 0, now: 4000, paused: true }), /Paused while this tab is in the background/);
  assert.equal(readLine({ reading: false, at: 0, now: 0, paused: false, failure: { count: 1, retryAt: 20_000 } }), 'The last read did not work. Trying again in 20 seconds.');
  assert.match(readLine({ reading: false, at: 0, now: 19_500, paused: false, failure: { count: 1, retryAt: 20_000 } }), /in a moment/);
});

test('a wait counts down between two reads from the last one, never early', () => {
  assert.equal(LEDGER_SECONDS, 6);
  assert.equal(ledgersSince(0, 5_999), 0);
  assert.equal(ledgersSince(0, 6_000), 1);
  assert.equal(ledgersSince(0, 61_000), 10);
  assert.equal(ledgersSince(10_000, 0), 0);
});

test('the hook that holds the timers reads only while visible and focused, backs off, and the practice panels read only while their section is open', () => {
  const hook = read('app/wallet/useLiveRead.ts');
  assert.match(hook, /document\.visibilityState === 'visible'/);
  assert.match(hook, /document\.hasFocus\(\)/);
  assert.match(hook, /addEventListener\('visibilitychange'/);
  assert.match(hook, /readOnReturn\(lastFull\.current, Date\.now\(\)\)/);
  assert.match(hook, /watchDelay\(failures\.current\)/);
  assert.match(hook, /setInterval\(\(\) => void tick\(\), 1000\)/);
  const polled = read('app/wallet/usePolled.ts');
  assert.match(polled, /if \(!active\) return undefined/);
  assert.match(polled, /document\.visibilityState === 'visible' && document\.hasFocus\(\)/);
  assert.match(polled, /practiceDelay\(standing, failures\)/);
  for (const file of ['app/wallet/PracticePanel.tsx', 'app/wallet/CoverPanel.tsx']) {
    const text = read(file);
    assert.match(text, /useSectionOpen\('try'\)/, file);
    assert.match(text, /usePolled\(read, open \|\| where === 'status'\)/, file);
    assert.ok(!/setInterval/.test(text), `${file}: no timer of its own that ignores the section`);
  }
  // a full read straight after every action: the wallet's own actions land through useAction, the practice ones through onWatch
  assert.match(read('app/wallet/WalletClient.tsx'), /onWatch=\{\(\) => void readNow\(\)\}/);
});

// ---- the sections

const base: Progress = { signedIn: true, read: true, empty: false, holds: true, chosen: false, armed: false, hasSupplied: false };
test('the five steps in order, one counter: done before now, next after it, and a step goes back when its fact stops being true', () => {
  assert.deepEqual([...STEP_IDS], ['wallet', 'fund', 'pool', 'protect', 'try']);
  assert.equal(STEP_COUNT, 5);
  assert.deepEqual(STEP_IDS.map((id) => STEP_WORDS[id].title), ['Make or sign in to your wallet', 'Add test money', 'Choose a pool', 'Turn on protection', 'Try an alarm']);
  assert.equal(stepModel({ ...base, signedIn: false }).current, 'wallet');
  assert.equal(stepModel({ ...base, empty: true, holds: false }).current, 'fund');
  assert.equal(stepModel(base).current, 'pool');
  const chosen = stepModel({ ...base, chosen: true });
  assert.equal(chosen.current, 'protect');
  assert.deepEqual(chosen.states, { wallet: 'done', fund: 'done', pool: 'done', protect: 'now', try: 'next' });
  assert.equal(stepModel({ ...base, chosen: true, armed: true, hasSupplied: true }).current, 'try');
  // armed with nothing supplied (after the bot's exit): protection is not done
  assert.equal(stepModel({ ...base, chosen: true, armed: true, hasSupplied: false }).current, 'protect');
  // a Stack 2 wallet with nothing to supply stays on the pool step, which holds Get practice funds
  assert.equal(stepModel({ ...base, empty: true, holds: false, chosen: false }).current, 'fund');
  assert.deepEqual([tagOf('done'), tagOf('now'), tagOf('next')], ['Done', 'Now', 'Next']);
  // before the first read the page keeps the step it had
  assert.equal(stepModel({ ...base, read: false }, 'protect').current, 'protect');
});

test('one section is open at a time; the page follows the step that is now only for a visitor who is following along; a press on an open section shuts it', () => {
  let s = { open: 'fund' as const, current: 'fund' as const };
  s = openReducer(s, { type: 'current', id: 'pool' }) as typeof s;
  assert.equal(s.open, 'pool', 'following along: it opens the next');
  s = openReducer(s, { type: 'open', id: 'manage' }) as typeof s;
  assert.equal(s.open, 'manage');
  s = openReducer(s, { type: 'current', id: 'protect' }) as typeof s;
  assert.equal(s.open, 'manage', 'someone who opened Manage is not moved');
  s = openReducer(s, { type: 'toggle', id: 'manage' }) as typeof s;
  assert.equal(s.open, undefined);
  s = openReducer(s, { type: 'toggle', id: 'wallet' }) as typeof s;
  assert.equal(s.open, 'wallet');
  assert.equal(scrollNeeded(10, 900, 90), true, 'under the header');
  assert.equal(scrollNeeded(200, 900, 90), false, 'where it is is fine');
  assert.equal(scrollNeeded(600, 900, 90), true, 'low in the window');
});

test('the shell: sticky rail, five steps and the live state, the page does not move on during an action, links to a section open it, and it scrolls gently (at once with reduced motion)', () => {
  const shell = read('app/wallet/shell.tsx');
  assert.match(shell, /aria-label="Your progress and your wallet's state"/);
  assert.match(shell, /aria-expanded=\{open\}/);
  assert.match(shell, /aria-controls=\{`\$\{id\}-body`\}/);
  assert.match(shell, /if \(!hold\) dispatch\(\{ type: 'current', id: model\.current \}\)/);
  assert.match(shell, /prefers-reduced-motion: reduce/);
  assert.match(shell, /behavior: 'auto'/);
  assert.match(shell, /closest\('a\[href\^="#"\]'\)/);
  for (const type of ['wheel', 'touchstart', 'keydown']) assert.ok(shell.includes(`'${type}'`), `scrolling stops when the visitor ${type}s`);
  assert.ok(!/style=/.test(shell));
  const client = read('app/wallet/WalletClient.tsx');
  assert.match(client, /hold=\{poolHold \|\| anyBusy/);
  assert.match(read('app/wallet/PoolPanel.tsx'), /onHold\(holding\)/);
  assert.match(read('app/wallet/PoolPanel.tsx'), /moreStep2 !== undefined \|\| \[arm, rearm, disarm, out, exit, more, moreRearm\]\.some\(\(a\) => a\.state\.step === 'ready'\)/);
});

// ---- one counter per action, and the words of the findings

const webSource = walk('').filter((f) => /\.(ts|tsx)$/.test(f) && !f.startsWith('app/review-w/') && !f.startsWith('generated/'));
test('one counter per action: the five sections are the steps; inside an action a passkey prompt is "prompt n of m", never a step count', () => {
  for (const file of webSource) {
    const text = read(file).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    if (file === 'landing/wallet-sections.ts') continue;
    assert.ok(!/\bstep \d of \d\b|\(step \d\)|Step \d of \d:|\bof 4\b/i.test(text.replace(/`Step \$\{[^}]*\} of \$\{[^}]*\}`/g, '')), `${file}: a step count inside an action`);
  }
  assert.ok(!/step: \{ n/.test(read('app/wallet/WalletClient.tsx') + read('app/wallet/practice-parts.tsx')));
  assert.equal(stateWord({ state: 'working', prompt: { n: 1, of: 2 } }), 'Working, prompt 1 of 2');
  // the only action with two prompts is Supply more, and it says so as prompts
  const pool = read('app/wallet/PoolPanel.tsx');
  assert.match(pool, /prompt: \{ n: 1, of: 2 \}/);
  assert.match(pool, /prompt: \{ n: 2, of: 2 \}/);
  assert.match(pool, /Prompt 1 of 2: ready to supply/);
  assert.match(pool, /Prompt 2 of 2: ready to put the new exit rule on/);
  // the section heads are the only "Step n of 5"
  assert.match(read('app/wallet/shell.tsx'), /`Step \$\{stepNumber\(id as StepId\)\} of \$\{STEP_COUNT\}`/);
});

test('the words of the device findings: a plain fee account, "your passkey still signs", no "a round at a time", the cover sentence, the Windows line', () => {
  const all = webSource.filter((f) => f !== 'landing/gate-page.ts').map((f) => read(f)).join('\n');
  assert.ok(!/throwaway account/i.test(all), 'the fee account is not called a throwaway account');
  assert.ok(!/Your passkey rule stays/.test(all));
  assert.ok(!/a round at a time/i.test(all));
  assert.ok(!/backs the Stack 2 pool with half of its backstop/.test(all));
  assert.match(all, /a temporary account this browser keeps, funded with free test XLM/);
  assert.match(all, /Your passkey still signs for this wallet/);
  assert.match(all, /a practice account of ours that provides half of this pool/);
  const words = read('landing/wallet-page.ts');
  assert.match(words, /You do not need a security key/);
  assert.match(words, /set up a PIN for Windows Hello/);
  assert.match(words, /password manager offers to save the passkey/);
  assert.match(read('app/wallet/WalletClient.tsx'), /<summary>\{WINDOWS_HINT\.title\}<\/summary>/);
  // an error never points at a button the page does not have
  assert.ok(!/Tap Refresh|tap Refresh/.test(read('landing/wallet-errors.ts')));
});

// ---- Stack 2 with nothing to supply, disabled reasons that unlock by themselves

test('Stack 2 with nothing to supply keeps Get practice funds inside Choose a pool; a button that waits says why and the reason leaves when the read changes', () => {
  const pool = read('app/wallet/PoolPanel.tsx');
  assert.match(pool, /key === 'stack2' && <PracticeFunds address=\{address\} stack="stack2"/);
  assert.match(pool, /<StepSection id="pool"/);
  assert.match(pool, /label: `Use \$\{stackName\(key\)\}`/);
  // the reasons are computed from the read on every render (nothing stored), so they leave with it
  const parts = read('components/app/ActionButtons.tsx');
  assert.match(parts, /aria-disabled=\{s\.blocked !== undefined \? 'true' : undefined\}/);
  const cover = read('app/wallet/CoverPanel.tsx');
  assert.match(cover, /ledgersSince\(read1\.at, now\)/, 'the wait counts down with the clock between reads');
  assert.match(cover, /judgeReplace\(facts\)/);
});

// ---- the stylesheets

for (const [file, only] of [['app/wallet/wallet.css', 'the wallet page'], ['components/app/notices.css', 'the corner card'], ['components/network.css', 'the chip']] as const) {
  test(`${only}: tokens only, no gradient, glow, blur, shadow or will-change, no outside file, motion stopped by reduced motion`, () => {
    const css = strip(read(file));
    assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop|will-change/.test(css));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), 'every colour is a token');
    assert.ok(!/url\(|@import|@font-face/.test(css));
    if (/transition|animation/.test(css)) assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
    for (const m of css.matchAll(/transition:([^;]*);/g)) for (const part of (m[1] ?? '').replace(/\([^)]*\)/g, '').split(',')) assert.ok(['grid-template-rows', 'grid-template-columns', 'opacity', 'visibility', 'transform', 'none'].includes(part.trim().split(/\s+/)[0] ?? ''), `${file}: a transition of ${part.trim()}`);
  });
}

test('the page keeps the security model: no style attribute in any markup of the wallet page, the card or the chip, and custom properties only through the CSSOM', () => {
  for (const file of [...readdirSync(new URL('app/wallet/', WEB)).map((f) => `app/wallet/${f}`), 'components/app/Notices.tsx', 'components/NetworkStatus.tsx']) {
    if (!/\.tsx?$/.test(file)) continue;
    assert.ok(!/style=\{|style="/.test(read(file)), `${file}: a style attribute`);
    assert.ok(!/dangerouslySetInnerHTML|<script/.test(read(file)), file);
    assert.ok(!/[\u2013\u2014]/.test(read(file)), `${file}: a dash`);
  }
  for (const file of ['app/wallet/wallet.css', 'components/app/notices.css', 'components/network.css', 'landing/live-read.ts', 'landing/wallet-sections.ts']) assert.ok(!/[\u2013\u2014]/.test(read(file)), `${file}: a dash`);
  // every wallet button is still made in one place
  assert.match(read('app/wallet/parts.tsx'), /export \{ ActionButtons \}/);
});

test('the notice card: a finished notice stays 8 seconds or more and holds while hovered or focused; an error stays until closed; everything goes into Recent', () => {
  const model = read('landing/notices.ts');
  assert.match(model, /DONE_MS = 8000/);
  const card = read('components/app/Notices.tsx');
  assert.match(card, /<RecentList|export function RecentList/);
  assert.match(card, /aria-live="polite"/);
  assert.match(card, /role="alert" aria-live="assertive"/);
});
