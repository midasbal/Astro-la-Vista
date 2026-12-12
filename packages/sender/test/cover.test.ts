import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { COVER_LIMITS } from '@astro/chain';
import type { Chain, CoverTarget } from '@astro/chain';
import { coverGuardFor, coverKeyFrom, makeCoverGuard } from '../src/cover.ts';
import { makeLogger } from '../src/log.ts';

const POOL = 'CAZ73SIAPU3O5Y4TYLLRBBJFYUPFBS5BTFSYTZKGYKNZNEHMKUPD5SGH';
const BACKSTOP = 'CAX5Q5SMHLT264TJ3BEAPCIU7XMQ53RZBHLN7XRVK25VW5DFVTYZFLSD';
const key = Keypair.random();
const target: CoverTarget = { backstop: BACKSTOP, pool: POOL, who: key.publicKey() };

/** A chain that knows the ledger, the queue and when it was made, and records what is sent. */
function fake(state: { latest: number; queued: bigint; lastChange: number | undefined; readFails?: boolean }) {
  const sent: { fn: string }[] = [];
  const chain = {
    latestLedger: async () => state.latest,
    read: async (_c: string, fn: string) => {
      if (state.readFails) throw new Error('rpc down');
      return fn === 'pool_data' ? { shares: 2_000_000_000n, q4w_pct: 0n } : { shares: 1_000_000_000n - state.queued, q4w: state.queued > 0n ? [{ amount: state.queued, exp: 1 }] : [] };
    },
    server: { getLedgerEntries: async () => ({ entries: state.lastChange === undefined ? [] : [{ lastModifiedLedgerSeq: state.lastChange }] }) },
    invoke: async (_source: unknown, _contract: string, fn: string) => {
      sent.push({ fn });
      state.queued = 0n;
      return { hash: 'ab'.repeat(32), ledger: state.latest + 2 };
    },
  } as unknown as Chain;
  return { chain, sent };
}

test('nothing is sent while no queue stands or while a queue is younger than H; an older queue is dequeued once', async () => {
  const said: string[] = [];
  const state = { latest: 10_000, queued: 0n, lastChange: undefined as number | undefined };
  const { chain, sent } = fake(state);
  const guard = makeCoverGuard({ chain, key, target, say: (reason) => said.push(reason) });
  assert.equal(await guard.tick(), 'quiet');
  state.queued = 800_000_000n;
  state.lastChange = 10_000 - COVER_LIMITS.maxStanding;
  assert.equal(await guard.tick(), 'waiting', 'a queue that stood exactly H ledgers is not yet dequeued');
  assert.equal(await guard.tick(), 'waiting');
  assert.equal(said.length, 1, 'the waiting queue is noted once');
  assert.equal(sent.length, 0);
  state.latest = 10_001;
  assert.equal(await guard.tick(), 'put-back');
  assert.deepEqual(sent.map((entry) => entry.fn), ['dequeue_withdrawal']);
  assert.match(said.at(-1) ?? '', /put the second cover back: a queue had stood 151 ledgers/);
  assert.equal(await guard.tick(), 'quiet');
  assert.equal(sent.length, 1);
});

test('when the start of the queue cannot be read, the guard counts from the first ledger it saw the queue', async () => {
  const state = { latest: 20_000, queued: 800_000_000n, lastChange: undefined as number | undefined };
  const { chain, sent } = fake(state);
  const guard = makeCoverGuard({ chain, key, target, say: () => undefined });
  assert.equal(await guard.tick(), 'waiting');
  state.latest = 20_000 + COVER_LIMITS.maxStanding;
  assert.equal(await guard.tick(), 'waiting');
  state.latest += 1;
  assert.equal(await guard.tick(), 'put-back');
  assert.equal(sent.length, 1);
});

test('a failed read says so and does not stop the loop; it sends nothing', async () => {
  const said: string[] = [];
  const state = { latest: 1, queued: 8n, lastChange: 1, readFails: true };
  const { chain, sent } = fake(state);
  const guard = makeCoverGuard({ chain, key, target, say: (reason) => said.push(reason) });
  assert.equal(await guard.tick(), 'failed');
  assert.match(said[0] ?? '', /^could not check or put back the second cover: rpc down/);
  assert.equal(sent.length, 0);
});

test('without COVER2_SECRET the service warns once and runs without the loop; a wrong key is refused; the right key gives a guard', () => {
  const app = { stacks: [{ id: 'stack2', backstop: BACKSTOP, pool: POOL }] as never, practiceControls: { cover2: key.publicKey() } };
  const { chain } = fake({ latest: 1, queued: 0n, lastChange: undefined });
  const warnings: string[] = [];
  assert.equal(coverGuardFor(app, chain, {}, () => undefined, (w) => warnings.push(w)), undefined);
  assert.equal(coverGuardFor(app, chain, { COVER2_SECRET: '' }, () => undefined, (w) => warnings.push(w)), undefined);
  assert.equal(coverGuardFor(app, chain, { COVER2_SECRET: Keypair.random().secret() }, () => undefined, (w) => warnings.push(w)), undefined);
  assert.equal(warnings.length, 3);
  assert.match(warnings[0] ?? '', /^COVER2_SECRET is not set, so this service will not put the second cover back by itself/);
  assert.match(warnings[2] ?? '', /is not the key of the second cover account/);
  assert.ok(coverGuardFor(app, chain, { COVER2_SECRET: key.secret() }, () => undefined, () => assert.fail('no warning with the right key')));
  assert.deepEqual(coverKeyFrom({ COVER2_SECRET: 'not a key' }, key.publicKey()), { problem: 'wrong' });
  // a site without a second cover has nothing to guard and says nothing
  assert.equal(coverGuardFor({ stacks: app.stacks }, chain, {}, () => undefined, () => assert.fail('no warning')), undefined);
});

test('the log line for the cover is a plain sentence, a warning for a missing key, and never carries a secret key', () => {
  const lines: Record<string, string>[] = [];
  const logger = makeLogger((line) => lines.push(JSON.parse(line) as Record<string, string>));
  logger.log('cover', { reason: 'COVER2_SECRET is not set, so this service will not put the second cover back by itself; everything else runs as usual' });
  logger.log('cover', { reason: 'put the second cover back: a queue had stood 151 ledgers (limit 150)', ledger: 10_002, hash: 'ab'.repeat(32) });
  logger.log('cover', { reason: `oops ${key.secret()}` });
  assert.equal(lines[0]?.['level'], 'warn');
  assert.equal(lines[1]?.['level'], 'info');
  assert.match(lines[1]?.['message'] ?? '', /^second cover: put the second cover back: a queue had stood 151 ledgers \(limit 150\) at ledger 10002, transaction abab\.\.\.bab$/);
  assert.doesNotMatch(JSON.stringify(lines), /S[A-Z2-7]{55}/);
});
