// What the wallet page (/wallet) and the status page (/check) do, held at the source level (the pages need the chain, which no test reaches): one snapshot, the
// holdings read again after funding, no stale line or answer, the Done line of Disarm, the empty boxes, and the words that follow the state.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string): string => readFileSync(new URL(`../../apps/web/src/${path}`, import.meta.url), 'utf8');
const wallet = read('app/wallet/WalletClient.tsx');
const pool = read('app/wallet/PoolPanel.tsx');
const statusClient = read('app/check/[address]/StatusClient.tsx');
const status = statusClient + read('app/check/[address]/StatusView.tsx');
const ask = read('app/check/[address]/StrangerAsk.tsx');
const practice = read('app/wallet/PracticePanel.tsx');
const cover = read('app/wallet/CoverPanel.tsx');

test('one snapshot: the wallet block, its rules and the pool of the chosen stack are read together, at one ledger, and the page says which', () => {
  const api = read('app/wallet/wallet-api.tsx');
  assert.match(api, /readSnapshot\(chain\(\), async \(c\) => \{\s*const \[view, rule, pool\] = await Promise\.all\(/);
  assert.match(api, /loadPoolState\(poolRead\(c, stack\), address\)|loadPoolState\(poolRead\(c, id\), address\)/);
  // the wallet page says when it was read, from the one snapshot, in the live state beside the sections
  assert.match(wallet, /<ReadFull reading=\{reading\} at=\{live\.at\}/);
  assert.match(status, /<ReadLine reading=\{reading\} at=\{readAt\} ledger=\{status\?\.ledger\} consistent=\{status\?\.consistent !== false\}/);
  // the status page reads every stack of the site at once, each as one snapshot (readPoolStatus), and shows the one the wallet is on
  assert.match(statusClient, /Promise\.allSettled\(ids\.map\(\(id\) => readPoolStatus\(poolRead\(chain, id\), address\)\)\)/);
  // the pool panel reads nothing of its own: what it shows is what the page read
  assert.ok(!/heldAssets\(|readRule\(|suppliedSymbols\(/.test(pool));
});

test('after any action the page reads until the result shows, and after sign-in it reads from the newest ledger it can know', () => {
  assert.match(wallet, /await api\.noteLatest\(\)/);
  assert.match(read('app/wallet/wallet-api.tsx'), /latestLedger\(\)\.then\(noteLedger/);
  assert.match(read('app/wallet/wallet-api.tsx'), /noteLedger\(result\.ledger\)/);
  assert.match(read('app/wallet/useAction.ts'), /noteLedger\(done\.ledger\)/);
  for (const action of ['arm', 'rearm', 'disarm', 'out', 'more', 'moreRearm']) assert.match(pool, new RegExp(`const ${action} = useAction\\(\\s*async \\(hash\\) => \\{[\\s\\S]*?await load\\(`));
});

test('funds that arrive (the test lumens, practice funds) and a changed stack read the holdings again, so the asset list is filled without a reload', () => {
  assert.match(wallet, /const fundsCame = useCallback/);
  assert.match(wallet, /onFunded=\{\(\) => void fundsCame\(\)\}/);
  assert.match(wallet, /\[stack, sessionAddress, refresh\]/);
  const parts = read('app/wallet/practice-parts.tsx');
  assert.match(parts, /useCallback\(\(ok: boolean\) => ok && after\(\), \[after\]\)/);
  assert.match(practice, /<PracticeFunds address=\{address\} stack="stack1" after=\{\(\) => onFunded\?\.\(\)\}/);
  assert.match(cover, /<PracticeFunds address=\{address\} stack="stack2" after=\{\(\) => onFunded\?\.\(\)\}/);
  assert.match(pool, /<PracticeFunds address=\{address\} stack="stack2" after=\{onFunded\}/);
  assert.match(status, /onFunded=\{\(\) => void load\(\)\}/);
});

test('a line about an earlier transaction is shown only while the state agrees with it', () => {
  assert.match(pool, /resultStillTrue\(msgs\.result\.action/);
  assert.match(pool, /resultShown && msgs\.result !== undefined/);
});

test('Disarm ends with a Done line and its transaction, kept where the page goes on after it', () => {
  // the result line of the last action stands at the top of the section the page goes on in (the card that did it may be gone: Supply and arm becomes the exit rule)
  assert.match(pool, /\{result\(\['arm', 'rearm', 'more', 'moreRearm'\]\)\}/);
  assert.match(pool, /\{result\(\['withdraw', 'exit', 'disarm'\]\)\}/);
  assert.match(read('app/wallet/parts.tsx'), /Transaction \{state\.hash\.slice\(0, 8\)\}/);
});

test('an emptied pool says so in one sentence in every box, and a trace of dust is not shown as a position', () => {
  const words = read('landing/wallet-page.ts');
  assert.equal((words.match(/Nothing is supplied in this pool, so there is nothing to take out\./g) ?? []).length, 1, 'one sentence for an emptied pool, used by Withdraw and Exit now');
  assert.equal((pool.match(/WHY\.nothingSupplied/g) ?? []).length, 2, 'Withdraw and Exit now say it, with their reason');
  assert.match(status, /status\.position !== undefined && status\.position\.value >= EXIT_DUST/);
});

test('the stranger\'s answer is cleared when the status it was asked on changes, and a new answer says the ledger it was asked at', () => {
  assert.match(ask, /answerIsCurrent\(current, status\)/);
  assert.match(ask, /answer !== undefined && answerIsCurrent\(answer, status\)/);
  assert.match(ask, /Asked on the status read at ledger/);
});

test('the status page explains only the alarm that is on, and says what it is reading while it reads', () => {
  assert.ok(!/About alarm 3/.test(status));
  assert.match(status, /alarmNote\(status\?\.alarm\)/);
  const words = read('landing/wallet-status.ts');
  assert.match(words, /alarm === 2 \? ALARM_2_NOTE : alarm === 3 \? ALARM_3_NOTE : alarm === 6 \? ALARM_6_NOTE : undefined/);
  assert.match(status, /STATUS_PAGE\.reading\(names\)/);
  assert.match(statusClient, /only the newest read may write to the screen/);
});

test('the practice panels word their next step from the wallet\'s state', () => {
  assert.ok(!/Arm your wallet on Stack 2 first/.test(cover));
  assert.match(cover, /<NextStep stackName="Stack 2" action="pull the cover" wallet=\{wallet\} where=\{where\}/);
  assert.match(practice, /<NextStep stackName="Stack 1" action="move the price" wallet=\{wallet\} where=\{where\}/);
  assert.match(wallet, /wallet: \{ armed: pool\.rule !== undefined, hasSupplied: pool\.supplied\.length > 0 \}/);
  assert.match(status, /hasSupplied: status\.position !== undefined && status\.position\.value >= EXIT_DUST/);
});

test('with the rule armed and nothing supplied, Supply more is offered, and the page says why it is two prompts', () => {
  assert.match(pool, /title="Supply more"/);
  assert.match(pool, /\{SUPPLY_MORE_TEXT\}/);
  assert.match(pool, /supplyMoreOffer\(\{ rule: rule \?\? null, held: held \?\? \[\] \}\)/);
  assert.match(pool, /flows\.prepareRearm\(stack, wallet, keep, \{ progress, observe: fresh, symbol: assetSymbol \}\)/);
  // Re-arm has nothing to do over an empty position and says to use Supply more
  assert.match(pool, /There is nothing supplied to re-arm over\. Supply more puts money in and re-arms in the same go\./);
});
