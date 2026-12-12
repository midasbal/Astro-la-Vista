import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Address, scValToNative } from '@stellar/stellar-sdk';
import { COVER_LIMITS, coverCall, coverTargetOf, judgeCover, judgePull, judgeReplace, pullAmount, readCoverFacts, staleQueue, standingFor } from '../src/cover.ts';
import type { CoverFacts, CoverTarget } from '../src/cover.ts';
import { readHealth } from '../src/health.ts';
import type { Chain } from '../src/chain.ts';

const WHO = 'GDMBBYAQRZYWNH6TW6LAY4DRLFTJLY2652PRQXLTM6LVUHVOTM52RAQE';
const POOL = 'CAZ73SIAPU3O5Y4TYLLRBBJFYUPFBS5BTFSYTZKGYKNZNEHMKUPD5SGH';
const BACKSTOP = 'CAX5Q5SMHLT264TJ3BEAPCIU7XMQ53RZBHLN7XRVK25VW5DFVTYZFLSD';
const target: CoverTarget = { backstop: BACKSTOP, pool: POOL, who: WHO };
const TOTAL = 2_000_000_000n;
const facts = (over: Partial<CoverFacts> = {}): CoverFacts => ({ latest: 10_000, totalShares: TOTAL, available: 1_000_000_000n, queued: 0n, queuedPct: 0n, lastChange: undefined, pullsToday: 0, ...over });

test('a pull queues 40 percent of all shares, which is 10 points over the 30 percent limit and 80 percent of cover2; it needs 35 percent at least', () => {
  assert.equal(pullAmount(facts()), 800_000_000n);
  assert.ok((pullAmount(facts()) * 10_000_000n) / TOTAL >= COVER_LIMITS.queueLimit + 1_000_000n);
  assert.equal(pullAmount(facts({ available: 800_000_000n })), 800_000_000n);
  assert.equal(pullAmount(facts({ available: 700_000_000n })), 700_000_000n);
  assert.equal(pullAmount(facts({ available: 699_999_999n })), 0n, 'below 35 percent of all shares nothing is queued');
});

test('a pull is allowed when nothing is queued, 30 ledgers after the last replace, and under the daily ceiling', () => {
  assert.deepEqual(judgePull(facts()), { ok: true });
  const standing = judgePull(facts({ queued: 800_000_000n, lastChange: 9_990 }));
  assert.equal((standing as { limit: string }).limit, 'already pulled');
  const early = judgePull(facts({ lastChange: 9_990 }));
  assert.equal((early as { limit: string }).limit, 'after a replace');
  assert.equal((early as { freeInLedgers: number }).freeInLedgers, COVER_LIMITS.pullAfter - 10);
  assert.match((early as { text: string }).text, /in about \d+ (seconds|minutes)\./);
  assert.deepEqual(judgePull(facts({ lastChange: 10_000 - COVER_LIMITS.pullAfter })), { ok: true });
  assert.equal((judgePull(facts({ pullsToday: COVER_LIMITS.pullsPerDay })) as { limit: string }).limit, 'daily ceiling');
  assert.deepEqual(judgePull(facts({ pullsToday: COVER_LIMITS.pullsPerDay - 1 })), { ok: true });
  assert.equal((judgePull(facts({ available: 1n })) as { limit: string }).limit, 'too small');
});

test('a replace needs a queue and waits 30 ledgers after the pull', () => {
  assert.equal((judgeReplace(facts()) as { limit: string }).limit, 'not pulled');
  const early = judgeReplace(facts({ queued: 8n, lastChange: 9_980 }));
  assert.equal((early as { limit: string }).limit, 'after a pull');
  assert.equal((early as { freeInLedgers: number }).freeInLedgers, COVER_LIMITS.replaceAfter - 20);
  assert.deepEqual(judgeReplace(facts({ queued: 8n, lastChange: 10_000 - COVER_LIMITS.replaceAfter })), { ok: true });
  assert.deepEqual(judgeReplace(facts({ queued: 8n, lastChange: 1 })), { ok: true });
});

test('the call of each route is fixed: cover2, the default pool, the amount from the chain, nothing from a request', () => {
  const pull = coverCall('pull', target, facts());
  assert.deepEqual([pull.contract, pull.fn], [BACKSTOP, 'queue_withdrawal']);
  assert.deepEqual(pull.args.map((arg) => scValToNative(arg)), [WHO, POOL, 800_000_000n]);
  const back = coverCall('replace', target, facts({ queued: 800_000_000n }));
  assert.deepEqual([back.contract, back.fn], [BACKSTOP, 'dequeue_withdrawal']);
  assert.deepEqual(back.args.map((arg) => scValToNative(arg)), [WHO, POOL, 800_000_000n]);
  assert.equal(Address.fromScVal(pull.args[0] as never).toString(), WHO);
});

test('how long a queue has stood, when it is stale, and when check-live fails it', () => {
  assert.equal(standingFor(facts()), undefined);
  assert.equal(standingFor(facts({ queued: 1n, lastChange: 9_900 })), 100);
  assert.equal(staleQueue(facts({ queued: 1n, lastChange: 10_000 - COVER_LIMITS.maxStanding })), false);
  assert.equal(staleQueue(facts({ queued: 1n, lastChange: 10_000 - COVER_LIMITS.maxStanding - 1 })), true);
  assert.equal(judgeCover(facts()).ok, true);
  assert.equal(judgeCover(facts({ queued: 1n, lastChange: 10_000 - COVER_LIMITS.maxStanding })).ok, true);
  const limit = COVER_LIMITS.maxStanding + COVER_LIMITS.failMargin;
  assert.equal(judgeCover(facts({ queued: 1n, lastChange: 10_000 - limit })).ok, true);
  const failed = judgeCover(facts({ queued: 1n, lastChange: 10_000 - limit - 1 }));
  assert.equal(failed.ok, false);
  assert.match((failed as { reason: string }).reason, /has stood 211 ledgers \(limit 210\)/);
  assert.equal(judgeCover(facts({ queued: 1n })).ok, false, 'a queue whose start cannot be read is a failure, never an OK');
});

/** A chain with only what readCoverFacts and readHealth need. */
export function fakeCover(state: { latest: number; queued: bigint; lastChange: number | undefined; shares?: bigint }): Chain {
  return {
    latestLedger: async () => state.latest,
    read: async (_contract: string, fn: string) =>
      fn === 'pool_data' ? { shares: TOTAL, q4w_pct: 0n } : { shares: state.shares ?? 1_000_000_000n - state.queued, q4w: state.queued > 0n ? [{ amount: state.queued, exp: 1 }] : [] },
    server: { getLedgerEntries: async () => ({ entries: state.lastChange === undefined ? [] : [{ lastModifiedLedgerSeq: state.lastChange }] }) },
  } as unknown as Chain;
}

test('the facts are read from the chain: free and queued shares, the ledger of the last change', async () => {
  const read = await readCoverFacts(fakeCover({ latest: 500, queued: 800_000_000n, lastChange: 450 }), target, { pulls: false });
  assert.deepEqual([read.latest, read.available, read.queued, read.lastChange, read.pullsToday], [500, 200_000_000n, 800_000_000n, 450, 0]);
});

test('coverTargetOf needs the default pool of the stack', () => {
  assert.deepEqual(coverTargetOf({ backstop: BACKSTOP, pool: POOL }, WHO), target);
  assert.equal(coverTargetOf({ backstop: BACKSTOP }, WHO), undefined);
});

test('the health read gets a cover line: ok with no queue, failed when a queue stood too long, unknown when it cannot be read', async () => {
  const stacks = [] as never;
  const item = async (chain: Chain) => (await readHealth(chain, stacks, { cover: target })).items.find((entry) => entry.name === 'cover');
  const quiet = await item(fakeCover({ latest: 500, queued: 0n, lastChange: 450 }));
  assert.equal(quiet?.status, 'ok');
  assert.match(quiet?.text ?? '', /^Second cover \(Stack 2\): /);
  const stuck = await item(fakeCover({ latest: 5_000, queued: 8n, lastChange: 100 }));
  assert.equal(stuck?.status, 'bad');
  assert.match(stuck?.text ?? '', /has stood 4,?900 ledgers/);
  const broken = await item({ latestLedger: async () => 500, read: async () => { throw new Error('rpc down'); }, server: {} } as unknown as Chain);
  assert.equal(broken?.status, 'unknown');
  assert.equal((await readHealth({ latestLedger: async () => 500 } as unknown as Chain, stacks)).items.find((entry) => entry.name === 'cover'), undefined, 'no second cover configured, no cover line');
});
