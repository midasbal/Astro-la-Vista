// The wallet page (/wallet): its words and decisions (pure), and the rules its sources keep.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { judgeRestore } from '@astro/chain';
import { BRIEFS, FEE_BEFORE, MOVE_ALARMS_WHY, SECTIONS, SETTLING, WALLET_PAGE, amountProblem, exitRoundWords, guide, practiceNextWords, restoreBlocked, standingStats, withdrawWords } from '../../apps/web/src/landing/wallet-page.ts';
import type { Standing } from '../../apps/web/src/landing/wallet-page.ts';
import { feeWords, readyLine } from '../../apps/web/src/lib/format.ts';

const WEB = join(import.meta.dirname, '../../apps/web/src');
const read = (path: string): string => readFileSync(join(WEB, path), 'utf8');
const W = (name: string): string => read(`app/wallet/${name}`);
const wFiles = readdirSync(join(WEB, 'app/wallet')).filter((f) => /\.tsx?$/.test(f));

const base: Standing = { stack: 'stack1', xlm: 1_000_000_000n, held: [{ symbol: 'XLM', balance: 1_000_000_000n }], supplied: [], rule: undefined };

test('the page says where the wallet stands in one sentence, and the one next step, at every moment', () => {
  assert.equal(guide(undefined).stage, 'reading');
  assert.equal(guide({ ...base, xlm: 0n, held: [] }).stage, 'fund');
  assert.equal(guide({ ...base, stack: 'stack2', held: [] }).stage, 'practice-funds');
  assert.match(guide({ ...base, stack: 'stack2', held: [] }).next, /practice USDC/);
  assert.equal(guide(base).stage, 'arm');
  const armed: Standing = { ...base, supplied: [{ symbol: 'XLM', value: 100_000_000n }], rule: { rule: 1, level: 0, guarded: [1], alarm: 0 } };
  const g = guide(armed);
  assert.equal(g.stage, 'try');
  assert.equal(g.tone, 'quiet');
  assert.equal(g.headline, 'Protected on Stack 1: 10 XLM supplied, Standard exit rule, alarm quiet.', 'no padded zeros');
  assert.equal(guide({ ...armed, rule: { rule: 1, level: 0, guarded: [1], alarm: 4 } }).tone, 'alarm');
  assert.equal(guide({ ...armed, supplied: [] }).stage, 'fill');
  assert.equal(guide({ ...armed, rule: undefined }).stage, 'unarmed-position');
  for (const s of [undefined, base, armed]) assert.ok(guide(s).next.length > 20);
});

test('the figures at the top follow the chosen stack, and a stack with nothing says so', () => {
  const stats = standingStats({ ...base, stack: 'stack2' });
  assert.equal(stats.find((s) => s.id === 'supplied')?.label, 'Supplied on Stack 2');
  assert.equal(stats.find((s) => s.id === 'xlm')?.value, '100');
  assert.equal(stats.find((s) => s.id === 'rule')?.value, 'Not armed');
  assert.equal(stats.find((s) => s.id === 'alarm')?.value, 'None');
});

test('the wallet panel follows the selected stack: no "State on Stack 1" text, the read is for the stack chosen, and acting on a stack selects it', () => {
  const wallet = W('WalletClient.tsx');
  assert.ok(!/State on Stack 1/.test(wallet) && !/view\.state/.test(wallet), 'the state of Stack 1 is no longer printed for every stack');
  assert.match(wallet, /snapshot\.pool\.stack === stack \? snapshot\.pool : undefined/);
  assert.match(W('wallet-api.tsx'), /loadPoolState\(poolRead\(c, stack\), address\)|loadPoolState\(poolRead\(c, id\), address\)/);
  assert.match(wallet, /\[stack, sessionAddress, refresh\]/);
  const pool = W('PoolPanel.tsx');
  assert.match(pool, /const begin = \(name: ActionName\) => \{[\s\S]*?onStack\(stack\);/, 'an action selects the stack it acts on');
  assert.match(pool, /stackName\(key\)/);
});

test('no button on the wallet page can be unavailable without a reason: every button is made by ActionButtons or is a plain available one', () => {
  for (const file of wFiles) {
    const text = W(file);
    for (const m of text.matchAll(/<button\b[^>]*>/g)) assert.ok(!/(?<![-\w])disabled\b/.test(m[0]), `${file}: a button with the disabled attribute: ${m[0].slice(0, 80)}`);
  }
  // the one component that draws the buttons keeps them reachable and ties the reason to them
  const parts = read('components/app/ActionButtons.tsx');
  assert.match(W('parts.tsx'), /export \{ ActionButtons \}/);
  assert.match(parts, /aria-disabled=\{s\.blocked !== undefined \? 'true' : undefined\}/);
  assert.match(parts, /aria-describedby=\{s\.blocked !== undefined \? `\$\{base\}-\$\{s\.key\}` : undefined\}/);
  assert.match(parts, /if \(s\.blocked === undefined\) s\.onClick\(\)/);
  // the cards pass a reason for every state in which a button waits
  assert.match(W('parts.tsx'), /const secondBlocked = action\.state\.step === 'ready' \? undefined :/);
  assert.match(W('parts.tsx'), /const firstBlocked = blocked \?\? \(own \?/);
});

test('amounts: the reason an amount cannot be used is in plain words, with the real balance', () => {
  assert.equal(amountProblem('', 5n, 'XLM'), 'Type an amount first.');
  assert.match(amountProblem('abc', 5n, 'XLM') ?? '', /plain number/);
  assert.match(amountProblem('0', 5n, 'XLM') ?? '', /more than 0/);
  assert.equal(amountProblem('20', 100_000_000n, 'XLM'), 'You typed 20 XLM, but the wallet holds 10 XLM.');
  assert.equal(amountProblem('1', 100_000_000n, 'XLM'), undefined);
  assert.equal(amountProblem('1', undefined, 'XLM'), undefined);
});

test('"Put the price back" says why it waits and for how long, in ledgers and in seconds, from the real rule (finding d)', () => {
  const facts = { moved: true, latest: 1004, lastJumpLedger: 1000, lastRestoreLedger: undefined, jumpsToday: 1 } as never;
  const text = restoreBlocked(judgeRestore(facts), 4) as string;
  assert.match(text, /moved 4 ledgers ago/);
  assert.match(text, /30 ledgers after the move/);
  assert.match(text, /Available in 26 ledgers, about 3 minutes\./);
  assert.equal(restoreBlocked(judgeRestore({ ...(facts as object), latest: 1030 } as never), 30), undefined);
  assert.match(restoreBlocked(judgeRestore({ ...(facts as object), moved: false } as never), undefined) ?? '', /nothing to put back/);
  assert.match(restoreBlocked(undefined, undefined) ?? '', /still being read/);
});

test('why moving the price sets off alarms 3 and 4, and why the alarm changes while it settles, are said from the code (findings e and f)', () => {
  const market = readFileSync(join(WEB, '../../../contracts/practice-market/src/lib.rs'), 'utf8');
  assert.match(market, /A round that has not closed yet has no price/);
  assert.match(market, /A round without trades repeats the previous one/);
  const said = MOVE_ALARMS_WHY.text.join(' ');
  assert.match(said, /one price per one-minute round/);
  assert.match(said, /alarm 3/);
  assert.match(said, /alarm 4/);
  assert.match(SETTLING.text, /about two minutes/);
  const alarm = readFileSync(join(WEB, '../../../contracts/exit-policy/src/alarm.rs'), 'utf8');
  assert.match(alarm, /Reason::NoPrice/);
  assert.match(alarm, /OutsideBand/);
  assert.match(read('app/wallet/PracticePanel.tsx'), /MOVE_ALARMS_WHY\.title/);
  assert.match(read('app/wallet/PracticePanel.tsx'), /SETTLING\.title/);
});

test('every action says before it is confirmed what it does, how many passkey prompts, the fee in the same words, and whether it can be undone', () => {
  for (const key of ['fund', 'arm', 'more', 'rearm', 'disarm', 'exit', 'withdraw', 'pay']) {
    const b = BRIEFS[key];
    assert.ok(b && b.what.length > 20 && b.prompts.length > 3 && b.undo.length > 3, key);
  }
  assert.match(FEE_BEFORE, /Shown once it is checked, before anything is signed/);
  assert.equal(feeWords({ fee: 850_000, cap: 2_000_000 }), 'Network fee: about 0.09 XLM, at most 0.2 XLM: the limit we set so a fee can never surprise you.');
  assert.match(readyLine('Ready.', { fee: 850_000, cap: 2_000_000, prompts: 2 }), /Confirming shows 2 passkey prompts\.$/);
  // Disarm and Exit now ask first, and say what they take away
  assert.match(BRIEFS['disarm']?.confirm?.text ?? '', /nobody can take your money out of this pool for you/);
  assert.match(BRIEFS['exit']?.confirm?.text ?? '', /moves everything you have supplied/);
  assert.match(W('parts.tsx'), /onClick: ask !== undefined \? \(\) => setAsking\(true\) : onPrepare/);
});

test('the three Supply more issues (finding k)', () => {
  const pool = W('PoolPanel.tsx');
  // 1. the wallet page never sends a visitor to "your wallet page" from itself
  assert.ok(!/on your wallet page/.test(practiceNextWords('not-armed', 'Stack 1', 'move the price', 'wallet').before + practiceNextWords('not-armed', 'Stack 1', 'move the price', 'wallet').after));
  assert.equal(practiceNextWords('not-armed', 'Stack 1', 'move the price', 'wallet').link?.href, '#protect');
  assert.equal(practiceNextWords('not-armed', 'Stack 1', 'move the price', 'status').link?.href, '/wallet');
  assert.equal(practiceNextWords('not-armed', 'Stack 1', 'move the price', 'status').link?.label, 'on your wallet page');
  // 2. no standalone Re-arm while step 2 of Supply more is open
  assert.match(pool, /\{moreStep2 === undefined && \(\s*<ActionCard\s+id="re-arm"/);
  // 3. step 2's text is gone once it is done
  assert.match(pool, /async \(hash\) => \{\s*msg\(\{ type: 'done', action: 'moreRearm', hash \}\);\s*setMoreStep2\(undefined\);/);
});

test('Exit now and Withdraw speak in the page\'s numbers, and rounds are mentioned only when several are really needed, with the reason', () => {
  const whole = { amount: 100_000_000n, position: 100_000_000n, symbol: 'XLM', partial: false };
  assert.equal(exitRoundWords(whole, 1), 'Taking out all 10 XLM.');
  assert.equal(withdrawWords(whole), 'Taking out all 10 XLM.');
  const part = { amount: 60_000_000n, position: 100_000_000n, symbol: 'XLM', partial: true };
  assert.match(exitRoundWords(part, 1), /^Round 1: taking out 6 of 10 XLM\. Blend lets out only what keeps the pool under its limit/);
  assert.match(exitRoundWords(whole, 2, { amount: 60_000_000n, symbol: 'XLM' }), /^6 XLM is back in your wallet\. One more passkey prompt takes the rest: all 10 XLM\.$/);
  assert.ok(!/\d\.\d*0\b/.test(exitRoundWords(part, 1)));
});

test('words: one name for the coin on the wallet page (XLM), explained once; no lumens, no raw codes, no "paid by the throwaway account" left unexplained, no "remove exit rule 2"', () => {
  const all = [...wFiles.map(W), read('landing/wallet-page.ts')].join('\n').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal((all.match(/\blumens\b/gi) ?? []).length, 1, 'the other name is in the opening, once');
  assert.equal((WALLET_PAGE.small.match(/lumens/g) ?? []).length, 1);
  assert.ok(!/remove exit rule \$\{|Ready to remove exit rule/.test(all));
  assert.match(W('PoolPanel.tsx'), /Ready to remove your exit rule\./);
  assert.ok(!/Round \$\{[^}]*\}: taking out all of the/.test(all));
  assert.ok(!/replacing rule \$\{/.test(all), 'rule numbers mean nothing to a visitor');
  assert.ok(!/\[limit: /.test(all), 'a limit code is never shown');
  assert.ok(!/Rules: \{|Rules:/.test(W('WalletClient.tsx')), 'the rule count is not shown');
  assert.match(W('PoolPanel.tsx'), /The fee account \(a temporary account this browser keeps, funded with free test XLM\) paid for it/);
});

test('a wallet that is about to be created says where the passkey may be kept and that it needs a screen lock (finding a)', () => {
  assert.match(read('landing/wallet-page.ts'), /password manager, or on another device by scanning a code \(a QR code\)/);
  assert.match(read('landing/wallet-page.ts'), /needs a screen lock on the device/);
  assert.match(W('WalletClient.tsx'), /\{CREATE_PASSKEY_LINE\}/);
});

test('a Stack 2 wallet with no practice USDC is told why the list is empty, with the button right there (finding b)', () => {
  const pool = W('PoolPanel.tsx');
  assert.match(pool, /this pool lends practice USDC, and the wallet holds none\./);
  assert.match(pool, /key === 'stack2' && <PracticeFunds address=\{address\} stack="stack2"/);
});

test('every action of the page says itself as a notice, and the Recent list is on the page; the sources keep the security model', () => {
  const hook = W('useAction.ts');
  for (const phase of ["state: 'working'", "state: 'failed'", "state: 'done'", "label: 'Ready to confirm'", "label: 'Checking again'"]) assert.ok(hook.includes(phase), phase);
  assert.match(hook, /explain\(error, m\.known\)/);
  const wallet = W('WalletClient.tsx');
  for (const id of ["'create'", "'sign-in'", "'fund'"]) assert.ok(wallet.includes(`id: ${id}`), id);
  assert.match(wallet, /id: 'pay'/);
  assert.match(wallet, /<RecentList \/>/);
  assert.match(W('practice-parts.tsx'), /notify\(\{ id, action: name, state: 'working'/);
  assert.match(read('app/wallet/page.tsx'), /<NoticeProvider>/);
  assert.match(read('app/check/[address]/StatusClient.tsx'), /<NoticeProvider>/);
  for (const file of [...wFiles.map((f) => `app/wallet/${f}`), 'components/app/Notices.tsx', 'app/check/[address]/StatusView.tsx']) {
    const text = read(file);
    assert.ok(!/style=\{|style="/.test(text), `${file}: a style attribute`);
    assert.ok(!/dangerouslySetInnerHTML|<script/.test(text), `${file}: markup the CSP would refuse`);
    assert.ok(!/[\u2013\u2014]/.test(text), `${file}: a dash`);
    for (const m of text.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) assert.match(m[0], /rel="noopener noreferrer"/, `${file}: an outside link`);
  }
  for (const file of ['landing/wallet-page.ts', 'landing/wallet-errors.ts', 'landing/notices.ts', 'lib/numbers.ts', 'lib/format.ts']) assert.ok(!/[\u2013\u2014]/.test(read(file)), `${file}: a dash`);
});

test('the sections are named once, in order, and the opening says what the page is', () => {
  assert.deepEqual(Object.keys(SECTIONS), ['wallet', 'fund', 'pool', 'protect', 'try', 'manage', 'recent']);
  assert.equal(WALLET_PAGE.heading.text, 'Your wallet, on test money.');
  assert.match(WALLET_PAGE.lead, /passkey instead of a seed phrase/);
});
