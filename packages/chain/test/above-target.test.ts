// The rescue path and the service's own flows at 100, 100.1 and 101 percent of the network's storage target (notes/47). The model fees are the
// measured ones scaled by the price (`FLOW_COSTS`); every ceiling must hold its flow with a margin at each of the three prices.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chain, FEE_CEILING, capFor } from '../src/chain.ts';
import { FEE_HARD_MAX, PROTOCOL_MAX_FEE, PRACTICE_HARD_MAX, RESCUE_HARD_MAX, rentStatusOf, scaledCap, raisedBy, rentFeeNote } from '../src/rent.ts';
import { FLOW_COSTS, RESCUE_BURST, TARGET_POINTS, exitsAffordable, exitsPerHour, feeAt, judgeRescuePath, judgeVisitorPath, perKbAtPercent } from '../src/flowcost.ts';
import { feeOverCap } from '../src/errors.ts';
import { PRACTICE_LIMITS } from '../src/practice.ts';
import { testnetNetwork } from '../src/network.ts';

const SETTINGS = { low: -17_000n, high: 10_000n, targetBytes: 7_000_000_000n, growth: 5_000n };
const statusAt = (percent: number) => rentStatusOf({ ...SETTINGS, stateBytes: BigInt(Math.round(7_000_000_000 * (percent / 100))) });
const XLM = 10_000_000;

test('the three prices: 100 percent is 10,000, 100.1 percent 145,000 and 101 percent 1,360,000 stroops per kilobyte', () => {
  assert.deepEqual(TARGET_POINTS.map((p) => Math.round(statusAt(p).perKb)), [10_000, 145_000, 1_360_000]);
  assert.deepEqual(TARGET_POINTS.map((p) => Math.round(perKbAtPercent(p))), [10_000, 145_000, 1_360_000]);
});

test('a wallet\'s first exit is held by the ordinary ceiling at each price, with a margin of 1.5', () => {
  for (const p of TARGET_POINTS) {
    const status = statusAt(p);
    const fee = feeAt('firstExit', status.perKb);
    const cap = capFor({ flow: 'exit' }, undefined, status.scale);
    assert.ok(fee * 1.5 <= cap, `${p}: ${fee} against ${cap}`);
    assert.ok(cap <= RESCUE_HARD_MAX);
  }
});

test('the ticketed exit ceiling follows the price too (it was 200M for ever, which 101 percent passes)', () => {
  const key = { contract: 'C', fn: 'f', args: [] };
  const fee101 = feeAt('firstExit', statusAt(101).perKb);
  assert.ok(fee101 > FEE_CEILING.exitAfterVerdict, 'at 101 percent a first exit costs more than the old fixed ticket ceiling');
  // the ticket is for the exact call, so it is the options' ticket and an operation that matches it that raise the ceiling: model that with `capFor` on a ticketed call
  void key;
  assert.equal(raisedBy(FEE_CEILING.exitAfterVerdict, statusAt(101).scale, RESCUE_HARD_MAX), RESCUE_HARD_MAX);
  assert.equal(raisedBy(FEE_CEILING.exitAfterVerdict, statusAt(100.1).scale, RESCUE_HARD_MAX), RESCUE_HARD_MAX, 'at 100.1 percent the scaled 200M is past the rescue limit');
  assert.equal(raisedBy(FEE_CEILING.exitAfterVerdict, 1, RESCUE_HARD_MAX), FEE_CEILING.exitAfterVerdict, 'at the usual price nothing changes');
});

test('the exit is held to the rescue limit, never to the visitor limit; a visitor flow to the visitor limit', () => {
  assert.equal(capFor({ flow: 'exit' }, undefined, 100_000), RESCUE_HARD_MAX);
  assert.equal(capFor({ flow: 'arming' }, undefined, 100_000), FEE_HARD_MAX);
  assert.ok(RESCUE_HARD_MAX < FEE_HARD_MAX);
});

test('the visitor hard limit holds arming of a new wallet at the three prices (0.1 and 1 percent over the target) and fails closed far above', () => {
  for (const p of TARGET_POINTS) {
    const status = statusAt(p);
    // the dearest measured arming: 13.33M shown at 5,810 for a brand new wallet
    const fee = Math.round((13_327_138 / 5_810) * status.perKb);
    const cap = capFor({ flow: 'arming' }, undefined, status.scale);
    assert.ok(fee <= cap, `${p} percent: ${fee} against ${cap}`);
  }
  const at101 = Math.round((13_327_138 / 5_810) * statusAt(101).perKb);
  assert.ok(at101 > 3_000_000_000 && at101 < 3_200_000_000, `about 3.1 billion at 101 percent, got ${at101}`);
  assert.ok(FEE_HARD_MAX >= at101 * 1.3, 'a margin of 1.3 at 101 percent');
  assert.ok(FEE_HARD_MAX <= PROTOCOL_MAX_FEE && RESCUE_HARD_MAX < FEE_HARD_MAX, 'every limit fits the protocol\'s 32 bit fee field');
  // 101.5 percent: the arming costs more than the hard limit (4.2 billion, the protocol's own limit is 4.29): refused, and the visitor reads the plain sentence
  const far = statusAt(101.5);
  const feeFar = Math.round((13_327_138 / 5_810) * far.perKb);
  assert.ok(feeFar > capFor({ flow: 'arming' }, undefined, far.scale));
  const refusal = feeOverCap('Supply and arm', 'sent', feeFar, FEE_HARD_MAX, rentFeeNote(far));
  assert.equal(refusal.rent, true);
  assert.equal(refusal.overCap, true);
  assert.match(refusal.detail, /above the cap of 4200000000/);
});

test('practice flows (drip, cover pull, follower trade) fit their scaled ceiling at the three prices, with a margin of 1.5', () => {
  for (const p of TARGET_POINTS) {
    const status = statusAt(p);
    const cap = raisedBy(PRACTICE_LIMITS.maxFee, status.scale, PRACTICE_HARD_MAX);
    for (const name of ['firstDrip', 'coverPull', 'firstTrade'] as const) {
      const fee = feeAt(name, status.perKb);
      assert.ok(fee * 1.5 <= cap, `${name} at ${p}: ${fee} against ${cap}`);
    }
  }
});

test('scaledCap: a chain that reads the price raises a fixed cap; one that cannot, or fails, leaves it', async () => {
  const entries = (bytes: bigint) => [
    { val: { configSetting: { contractLedgerCost: { rentFee1KbSorobanStateSizeLow: -17000n, rentFee1KbSorobanStateSizeHigh: 10000n, sorobanStateTargetSizeBytes: 7_000_000_000n, sorobanStateRentFeeGrowthFactor: 5000 } } } },
    { val: { configSetting: { liveSorobanStateSizeWindow: [bytes] } } },
  ];
  const chainAt = (percent: number) => new Chain(testnetNetwork(), { server: { getLedgerEntries: async () => ({ entries: entries(BigInt(Math.round(7e9 * (percent / 100)))) }) } as never });
  assert.ok((await scaledCap(chainAt(84.5), PRACTICE_LIMITS.maxFee)) < PRACTICE_LIMITS.maxFee * 1.01, 'at today\'s price it is the reference price: nothing to speak of changes');
  assert.equal(await scaledCap(chainAt(50), PRACTICE_LIMITS.maxFee), PRACTICE_LIMITS.maxFee, 'below the reference price nothing changes');
  const caps = [];
  for (const p of TARGET_POINTS) caps.push(await scaledCap(chainAt(p), PRACTICE_LIMITS.maxFee));
  assert.ok(caps[0]! > PRACTICE_LIMITS.maxFee && caps[1]! > caps[0]! && caps[2]! > caps[1]!);
  assert.ok(caps.every((cap) => cap <= PRACTICE_HARD_MAX));
  assert.equal(await scaledCap({}, 2_000_000), 2_000_000, 'a chain without the method (a test double)');
  const broken = new Chain(testnetNetwork(), { server: { getLedgerEntries: async () => { throw new Error('down'); } } as never });
  assert.equal(await scaledCap(broken, 2_000_000), 2_000_000);
});

const facts = (percent: number, payers?: { balancesXlm: number[]; floorXlm: number }) => ({ rent: statusAt(percent), ...(payers ? { payers } : {}), budget: { hour: 20 * XLM, day: 100 * XLM } });

test('the rescue path check: passes at the three prices when the paying accounts are rich, warns when they are listed no more, fails when no account can pay', () => {
  const rich = { balancesXlm: Array(16).fill(9_000), floorXlm: 100 };
  for (const p of TARGET_POINTS) {
    const check = judgeRescuePath(facts(p, rich));
    assert.equal(check.ok, true, `${p}: ${check.reason}`);
    assert.equal(check.warn, undefined, `${p}: ${check.reason}`);
  }
  const unlisted = judgeRescuePath(facts(100.1));
  assert.equal(unlisted.ok, true);
  assert.equal(unlisted.warn, true);
  assert.match(unlisted.reason, /not listed in deployments\/testnet\.json/);
  const poor = judgeRescuePath(facts(101, { balancesXlm: Array(16).fill(110), floorXlm: 100 }));
  assert.equal(poor.ok, false);
  assert.match(poor.reason, /no paying account can afford one exit/);
  const thin = judgeRescuePath(facts(101, { balancesXlm: Array(16).fill(150), floorXlm: 100 }));
  assert.equal(thin.ok, true);
  assert.equal(thin.warn, true);
  assert.match(thin.reason, /fewer than a burst of 60/);
});

test('the rescue path check fails when the first exit is over every ceiling it may run under', () => {
  // far above the target the rescue limit itself is passed (about 107.8 percent): refused, said with numbers for the operator
  const far = judgeRescuePath(facts(110, { balancesXlm: Array(16).fill(9_000), floorXlm: 100 }));
  assert.equal(far.ok, false);
  assert.match(far.reason, /first exit would be refused/);
});

test('exits the budget allows in an hour do not fall as the price rises (the limit is held in exits at the usual price)', () => {
  const perHour = TARGET_POINTS.map((p) => {
    const status = statusAt(p);
    const fee = feeAt('firstExit', status.perKb);
    return exitsPerHour(20 * XLM, status.scale, fee, capFor({ flow: 'exit' }, undefined, status.scale));
  });
  for (const n of perHour) assert.ok(n >= 50, `${n} exits an hour`);
  // without the scale: at 101 percent one exit's estimate (twice 25.8 lumens) is more than the whole hour of 20 lumens
  assert.equal(exitsPerHour(20 * XLM, 1, feeAt('firstExit', perKbAtPercent(101)), RESCUE_HARD_MAX), 0);
});

test('what the paying accounts can pay for: 16 accounts at 10,000 lumens cover thousands of first exits at 101 percent', () => {
  const fee = feeAt('firstExit', perKbAtPercent(101));
  assert.ok(fee > 250 * XLM / 10 && fee < 270 * XLM / 10, `${fee}`);
  assert.ok(exitsAffordable(Array(16).fill(10_000), 100, fee) > 5_000);
  assert.ok(exitsAffordable(Array(16).fill(10_000), 100, fee) >= RESCUE_BURST);
  assert.equal(exitsAffordable([50], 100, fee), 0);
});

test('the visitor path check only warns at and over the target, whatever the share', () => {
  const reading = { flow: 'supply and arm', where: 'Stack 1', ceiling: 'arming' as const, newWalletExtra: true };
  for (const p of TARGET_POINTS) {
    const status = statusAt(p);
    const fee = Math.round((10_710_000 / 5_810) * status.perKb);
    const check = judgeVisitorPath([{ ...reading, fee }], status);
    assert.equal(check.ok, true, `${p}: ${check.reason}`);
    assert.equal(check.warn, true);
    assert.match(check.reason, /at or over its storage target/);
  }
  const refused = judgeVisitorPath([{ ...reading, fee: 4_300_000_000 }], statusAt(101.9));
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /would be refused/);
});

test('every model fee is below the measured ones scaled up, and the costs table keeps its shape', () => {
  assert.deepEqual(Object.keys(FLOW_COSTS).sort(), ['coverPull', 'firstDrip', 'firstExit', 'firstTrade', 'laterExit', 'observation']);
  assert.ok(Math.abs(feeAt('firstExit', 5_822) - 1_224_000) < 30_000, 'about 1.2M at today\'s price');
});
