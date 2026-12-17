import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS, checkCover, judgeDays, splitServed, judgeKeeper, judgeLiveness, judgeMarket, judgeRescues, errorClass, readTwice, render, attempt, setRetryPause } from '../check-live.ts';

test('the bot counts as alive only with a recent record, and never when there is none', () => {
  assert.equal(judgeLiveness(1000, 950).ok, true);
  assert.equal(judgeLiveness(1000, 1000 - LIMITS.livenessLedgers).ok, true);
  const old = judgeLiveness(1000, 1000 - LIMITS.livenessLedgers - 1);
  assert.equal(old.ok, false);
  assert.match(old.reason, /the bot is not running/);
  assert.equal(judgeLiveness(1000, undefined).ok, false);
  assert.equal(judgeLiveness(1000, 1003).ok, true);
});

test('the keeper counts as running when every reserve was observed recently', () => {
  const fresh = [{ label: 'a', ledger: 900 }, { label: 'b', ledger: 100 }];
  assert.equal(judgeKeeper(1000, fresh).ok, true);
  assert.equal(judgeKeeper(1000 + LIMITS.keeperLedgers, fresh).ok, false);
  assert.equal(judgeKeeper(1000, [...fresh, { label: 'c', ledger: undefined }]).ok, false);
  assert.equal(judgeKeeper(1000, []).ok, false);
});

test('the practice market is stuck only when every recent round is far from the reference', () => {
  const ref = 1_000_000n;
  const far = Array.from({ length: LIMITS.marketRounds }, () => 1_300_000n);
  assert.equal(judgeMarket(far, ref).ok, false);
  assert.equal(judgeMarket([...far.slice(1), 1_050_000n].reverse(), ref).ok, true);
  assert.equal(judgeMarket([1_050_000n, ...far.slice(1)], ref).ok, true);
  assert.equal(judgeMarket(far.slice(0, 5), ref).ok, false, 'too few rounds to judge');
  assert.equal(judgeMarket(far, 0n).ok, false);
});

test('entries pass with enough days; a missing armed record is a disarmed wallet, any other missing entry fails', () => {
  assert.equal(judgeDays([{ label: 'x', days: 40 }]).ok, true);
  assert.equal(judgeDays([{ label: 'x', days: 29.9 }]).ok, false);
  assert.equal(judgeDays([{ label: 'x', days: 40 }, { label: 'stack 1: armed record of CAAAAA rule 1', days: undefined }]).ok, true);
  assert.equal(judgeDays([{ label: 'x', days: 40 }, { label: 'stack 1: observer pool debt record', days: undefined }]).ok, false);
  assert.equal(judgeDays([{ label: 'stack 1: armed record of CAAAAA rule 1', days: 10 }]).ok, false);
  assert.equal(judgeDays([]).ok, false);
});

test('a wallet still in alarm after the grace time is reported; the output has one line per check and a verdict', () => {
  assert.equal(judgeRescues([], 5).ok, true);
  const unread = judgeRescues([], 5, [{ wallet: 'CB5X...Q5A rule 3', kind: 'timeout' }]);
  assert.equal(unread.ok, false, 'a wallet that cannot be read is a failure, never a pass');
  assert.match(unread.reason, /1 armed wallet\(s\) could not be read.*second try.*CB5X\.\.\.Q5A rule 3 \(timeout\)/);
  assert.equal(judgeRescues([], 0, [], 1).ok, false, 'no armed wallet found at all means the list is incomplete');
  assert.equal(judgeLiveness(1000, Number.NaN).ok, false);
  const bad = judgeRescues(['CABCDEFGHIJ:1'], 5);
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /the bot did not rescue them/);
  const lines = render([judgeRescues([], 5), bad]);
  assert.equal(lines.length, 3);
  assert.match(lines[2] ?? '', /1 of 2 checks FAILED/);
});

test('a wallet read is tried once more after a pause; a second failure is thrown and named by kind', async () => {
  let calls = 0;
  const pauses: number[] = [];
  const sleep = async (ms: number): Promise<void> => void pauses.push(ms);
  assert.equal(await readTwice(async () => (++calls === 1 ? Promise.reject(new Error('fetch failed')) : 'ok'), { pauseMs: 1500, sleep }), 'ok');
  assert.deepEqual([calls, pauses], [2, [1500]]);
  calls = 0;
  await assert.rejects(readTwice(async () => Promise.reject(new Error(`try ${++calls}: timeout of 10000ms exceeded`)), { sleep }), /try 2/);
  assert.equal(calls, 2, 'exactly two tries');
  assert.equal(errorClass(new Error('timeout of 10000ms exceeded')), 'timeout');
  assert.equal(errorClass(new Error('fetch failed')), 'transport');
  assert.equal(errorClass(Object.assign(new Error('x'), { codes: [4] })), 'not found');
  assert.equal(errorClass(new Error('Unexpected token < in JSON')), 'decode');
  assert.equal(errorClass(new Error('something else')), 'other');
});

test('a funded wallet on a pool that no bot serves fails the rescues check at once, named with its run and amount', () => {
  const bad = judgeRescues([], 63, [], 1, [{ wallet: 'CDZS...4QZ rule 1', run: 1, amount: '1000.00' }]);
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /1 armed wallet\(s\) hold a position on a pool that no bot or keeper serves.*CDZS\.\.\.4QZ rule 1 on run 1 holds 1000\.00/);
  assert.match(judgeRescues([], 63, [], 1, [{ wallet: 'CAAA...BBB rule 2', run: undefined, amount: '5.00' }]).reason, /on a pool that is not one of the stack's runs holds 5\.00/);
  assert.equal(judgeRescues([], 63, [], 1, []).ok, true);
  assert.equal(judgeRescues([], 63, [{ wallet: 'CAAA...BBB rule 2', kind: 'timeout' }], 1, [{ wallet: 'CDZS...4QZ rule 1', run: 1, amount: '1.00' }]).reason.includes('could not be read'), true, 'an unreadable wallet is reported first');
});

test('entries: only the wallets the keeper is responsible for are counted, and the OK line says how many were left out and why', () => {
  const served = new Set(['POOL_A', 'POOL_B']);
  const split = splitServed(
    [
      { ref: 'w1', pool: 'POOL_A' },
      { ref: 'w2', pool: 'POOL_UNSERVED_2' },
      { ref: 'w3', pool: 'POOL_UNSERVED_3' },
      { ref: 'w4', pool: undefined }, // not armed any more: its record is simply absent
      { ref: 'w5', pool: 'POOL_B' },
    ],
    served,
  );
  assert.deepEqual(split, { kept: ['w1', 'w4', 'w5'], skipped: 2 });
  // an unserved record that is about to run out does not fail the check; the same record counted would
  const readings = [{ label: 'x', days: 85 }];
  const counted = judgeDays([...readings, { label: 'stack 2: armed record of CAZV rule 1', days: 20 }]);
  assert.equal(counted.ok, false);
  const skipped = judgeDays(readings, undefined, 2);
  assert.equal(skipped.ok, true);
  assert.match(skipped.reason, /1 entries, the shortest has 85\.0 days left \(minimum 30\); 2 armed records on pools the keeper does not serve were not counted, because the keeper does not extend them/);
  assert.match(judgeDays(readings, undefined, 1).reason, /1 armed record on pools the keeper does not serve was not counted, because the keeper does not extend it/);
  assert.doesNotMatch(judgeDays(readings).reason, /not counted/);
});

test('the cover check passes with no second cover and with no queue, and fails on a queue that stood longer than 150 plus 60 ledgers', async () => {
  const BACKSTOP = 'CAX5Q5SMHLT264TJ3BEAPCIU7XMQ53RZBHLN7XRVK25VW5DFVTYZFLSD';
  const POOL = 'CAZ73SIAPU3O5Y4TYLLRBBJFYUPFBS5BTFSYTZKGYKNZNEHMKUPD5SGH';
  const WHO = 'GDMBBYAQRZYWNH6TW6LAY4DRLFTJLY2652PRQXLTM6LVUHVOTM52RAQE';
  const chainWith = (queued: bigint, lastChange: number | undefined) => ({
    latestLedger: async () => 5_000,
    read: async (_c: string, fn: string) => (fn === 'pool_data' ? { shares: 2_000_000_000n, q4w_pct: 0n } : { shares: 1_000_000_000n, q4w: queued > 0n ? [{ amount: queued, exp: 1 }] : [] }),
    server: { getLedgerEntries: async () => ({ entries: lastChange === undefined ? [] : [{ lastModifiedLedgerSeq: lastChange }] }) },
  });
  const ctx = (practiceControls: unknown, queued = 0n, lastChange: number | undefined = undefined) => ({ chain: chainWith(queued, lastChange), manifest: { practiceControls }, stacks: [{ id: 'stack2', backstop: BACKSTOP, pool: POOL }], views: [], latest: 5_000 }) as never;
  assert.equal((await checkCover(ctx(undefined))).ok, true);
  assert.equal((await checkCover(ctx({ cover2: WHO }))).ok, true);
  assert.equal((await checkCover(ctx({ cover2: WHO }, 8n, 5_000 - 200))).ok, true);
  const stuck = await checkCover(ctx({ cover2: WHO }, 8n, 5_000 - 211));
  assert.equal(stuck.ok, false);
  assert.match(stuck.reason, /has stood 211 ledgers \(limit 210\)/);
});

test('attempt: a check whose first read failed runs once more; a second failure names the reading and the code and message, never "[object Object]"', async () => {
  setRetryPause(0);
  let calls = 0;
  const good = await attempt('entries', 'the lifetime of every entry', async () => {
    if (++calls === 1) throw { code: -32603, message: 'could not query captive core' };
    return { name: 'entries', ok: true, reason: 'fine' };
  });
  assert.equal(good.ok, true);
  assert.equal(calls, 2);
  const objectError = await attempt('entries', 'the lifetime of every entry', async () => {
    throw { code: -32603, message: 'could not query captive core: http request failed with non-200 status code (404)' };
  });
  assert.equal(objectError.ok, false);
  assert.equal(objectError.reason, 'could not read the lifetime of every entry (tried twice): RPC error -32603: could not query captive core: http request failed with non-200 status code (404)');
  const thrownString = await attempt('keeper', 'the observer records', async () => Promise.reject('connection reset'));
  assert.equal(thrownString.ok, false);
  assert.match(thrownString.reason, /could not read the observer records \(tried twice\): connection reset/);
  assert.doesNotMatch(`${objectError.reason}${thrownString.reason}`, /\[object/);
});

test('render: a check that passed with a warning is shown as WARN, a failure as FAIL', () => {
  const lines = render([
    { name: 'a', ok: true, reason: 'fine' },
    { name: 'practice market', ok: true, warn: true, reason: 'drifting' },
    { name: 'c', ok: false, reason: 'bad' },
  ]).join('\n');
  assert.match(lines, /OK   a: fine/);
  assert.match(lines, /WARN practice market: drifting/);
  assert.match(lines, /FAIL c: bad/);
});

test('the keeper limit in check-live is the derived one', () => {
  assert.equal(LIMITS.keeperLedgers, 1_400);
});
