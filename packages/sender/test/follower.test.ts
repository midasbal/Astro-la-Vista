import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { FOLLOWER_LIMITS, spotOf } from '@astro/chain';
import type { Chain, FollowerFacts } from '@astro/chain';
import { followerFor, followerKeyFrom, makeFollower } from '../src/follower.ts';
import { makeLogger } from '../src/log.ts';

const key = Keypair.random();
const jumper = Keypair.random().publicKey();
const C = (n: number): string => `C${String(n).padStart(55, 'A')}`;
const target = { market: C(1), prac: C(2), qusd: C(3), trader: key.publicKey(), jumper };
const TOKEN = 6_450_418n;
const QUOTE = 15_503_035n;
const REF = 226_188_463_177_168n;

const factsOf = (over: Partial<FollowerFacts> = {}): FollowerFacts => ({
  latest: 100_000, moved: false, jumperChange: 50_000, traderChange: 90_000, token: TOKEN, quote: QUOTE, closed: spotOf(TOKEN, QUOTE),
  reference: { price: REF, timestamp: 1_000_000 }, nowSeconds: 1_000_050, traderPrac: 3_549_582n, traderQusd: 9_994_496_981n, ...over,
});

function fake(heldByJumper = 0n) {
  const sent: { fn: string; label?: string; maxFee?: number }[] = [];
  const chain = {
    read: async () => heldByJumper,
    invoke: async (_key: Keypair, _contract: string, fn: string, _args: unknown[], options: { label?: string; maxFee?: number }) => {
      sent.push({ fn, ...options });
      return { hash: 'ab'.repeat(32), ledger: 100_001, feeCharged: '14321' };
    },
  } as unknown as Chain;
  return { chain, sent };
}

test('a due step is one swap by the trader, held to the fee ceiling, and leaves one plain line with the prices', async () => {
  const { chain, sent } = fake();
  const said: string[] = [];
  const follower = makeFollower({ chain, key, target, say: (r) => said.push(r), readFacts: async () => factsOf(), readUse: async () => ({ steps: 0, notional: 0n }) });
  assert.equal(await follower.tick(), 'stepped');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.fn, 'swap');
  assert.equal(sent[0]?.maxFee, FOLLOWER_LIMITS.maxFee);
  assert.match(said[0] ?? '', /^practice market: 2\.4034 to 2\.3794, reference 2\.2619, drift now 5\.2 percent$/);
});

test('nothing is sent inside the dead band, while a visitor\'s move stands, or right after a step; a wait is said once, not at every look', async () => {
  const said: string[] = [];
  const near = factsOf({ reference: { price: spotOf(TOKEN, QUOTE), timestamp: 1_000_000 } });
  const mk = (facts: FollowerFacts, held = 0n) => {
    const { chain, sent } = fake(held);
    return { sent, follower: makeFollower({ chain, key, target, say: (r) => said.push(r), readFacts: async () => facts, readUse: async () => ({ steps: 0, notional: 0n }) }) };
  };
  const quiet = mk(near);
  assert.equal(await quiet.follower.tick(), 'quiet');
  const moved = mk(factsOf({ moved: true }));
  assert.equal(await moved.follower.tick(), 'waiting');
  assert.equal(await moved.follower.tick(), 'waiting');
  assert.equal(said.filter((s) => /visitor has moved the price/.test(s)).length, 1, 'said once');
  const justStepped = mk(factsOf({ traderChange: 99_990 }));
  assert.equal(await justStepped.follower.tick(), 'waiting');
  // the same wait with other numbers is not said again
  const before = said.length;
  const later = mk(factsOf({ traderChange: 99_988, latest: 100_001 }));
  await justStepped.follower.tick();
  assert.equal(said.length, before, 'one wait, said once');
  assert.equal(await later.follower.tick(), 'waiting');
  // a jump that landed after the first read is caught by the read just before the send
  const late = mk(factsOf(), 60_000_000n);
  assert.equal(await late.follower.tick(), 'waiting');
  assert.equal(quiet.sent.length + moved.sent.length + justStepped.sent.length + late.sent.length, 0);
});

test('the daily caps stop the loop from sending and say so', async () => {
  const { chain, sent } = fake();
  const said: string[] = [];
  const follower = makeFollower({ chain, key, target, say: (r) => said.push(r), readFacts: async () => factsOf(), readUse: async () => ({ steps: FOLLOWER_LIMITS.stepsPerDay, notional: 0n }) });
  assert.equal(await follower.tick(), 'waiting');
  assert.equal(sent.length, 0);
  assert.match(said[0] ?? '', /not stepping, the daily cap of 60 steps/);
});

test('a failed read says so and does not stop the loop; it sends nothing', async () => {
  const { chain, sent } = fake();
  const said: string[] = [];
  const follower = makeFollower({ chain, key, target, say: (r) => said.push(r), readFacts: async () => Promise.reject({ code: -32603, message: 'busy' }), readUse: async () => ({ steps: 0, notional: 0n }) });
  assert.equal(await follower.tick(), 'failed');
  assert.match(said[0] ?? '', /^practice follower: could not look or step: RPC error -32603: busy$/);
  assert.equal(sent.length, 0);
});

test('without PRACTICE_TRADER_SECRET the service warns once and runs without the loop; a wrong key is refused; the right key gives a follower', () => {
  const app = { stacks: [{ id: 'stack1', practiceMarket: target.market, assets: { PRAC: target.prac, QUSD: target.qusd } }] as never, practiceControls: { trader: key.publicKey(), jumper } };
  const { chain } = fake();
  const warnings: string[] = [];
  assert.equal(followerFor(app, chain, {}, () => undefined, (w) => warnings.push(w)), undefined);
  assert.equal(followerFor(app, chain, { PRACTICE_TRADER_SECRET: '' }, () => undefined, (w) => warnings.push(w)), undefined);
  assert.equal(followerFor(app, chain, { PRACTICE_TRADER_SECRET: Keypair.random().secret() }, () => undefined, (w) => warnings.push(w)), undefined);
  assert.equal(warnings.length, 3);
  assert.match(warnings[0] ?? '', /^PRACTICE_TRADER_SECRET is not set, so this service will not make the practice price follow the real XLM price; everything else runs as usual$/);
  assert.match(warnings[2] ?? '', /is not the key of the practice trader account/);
  assert.ok(followerFor(app, chain, { PRACTICE_TRADER_SECRET: key.secret() }, () => undefined, () => assert.fail('no warning with the right key')));
  assert.deepEqual(followerKeyFrom({ PRACTICE_TRADER_SECRET: 'not a key' }, key.publicKey()), { problem: 'wrong' });
  // a site without the practice market or the trader has nothing to follow and says nothing
  assert.equal(followerFor({ stacks: app.stacks }, chain, {}, () => undefined, () => assert.fail('no warning')), undefined);
});

test('the log: a step is information, a missing key and a refusal are warnings, and no line carries a secret key', () => {
  const lines: Record<string, string>[] = [];
  const logger = makeLogger((line) => lines.push(JSON.parse(line) as Record<string, string>));
  logger.log('practice', { reason: 'practice market: 2.3712 to 2.3478, reference 2.2620, drift now 3.8 percent', ledger: 100_001, hash: 'ab'.repeat(32) });
  logger.log('practice', { reason: 'PRACTICE_TRADER_SECRET is not set, so this service will not make the practice price follow the real XLM price; everything else runs as usual' });
  logger.log('practice', { reason: 'practice follower: not stepping, the daily cap of 60 steps is used up' });
  logger.log('practice', { reason: 'practice follower: waiting, a visitor has moved the price; waiting until it is put back' });
  logger.log('practice', { reason: `oops ${key.secret()}` });
  assert.deepEqual(lines.slice(0, 4).map((l) => l['level']), ['info', 'warn', 'warn', 'info']);
  assert.match(lines[0]?.['message'] ?? '', /^practice market: 2\.3712 to 2\.3478, reference 2\.2620, drift now 3\.8 percent at ledger 100001, transaction abab\.\.\.bab$/);
  assert.doesNotMatch(JSON.stringify(lines), /S[A-Z2-7]{55}/);
});
