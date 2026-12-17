// The measured costs of every flow, pinned (notes/46). A ceiling that a measured fee comes within 20 percent of, or a measured fee that a ceiling
// no longer holds with a margin, fails here, so a rise is caught by a test and not by a visitor.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FEE_CEILING } from '../src/chain.ts';
import { MEASURED_FEES, NEW_WALLET_FACTOR, PROBE_INCLUSION_BID, WARN_SHARE, judgeVisitorPath } from '../src/flowcost.ts';
import type { FlowReading } from '../src/flowcost.ts';
import { PRACTICE_LIMITS } from '../src/practice.ts';

/** What the site showed (resource fee plus the inclusion bid), measured on Dec 17 at 5,741 to 5,810 stroops per kilobyte of rent. */
const MEASURED = [
  { flow: 'supply and arm, a brand new wallet (real, tx fb8e476b)', fee: 13_327_138, ceiling: FEE_CEILING.arming },
  { flow: 'supply and arm, the probe wallet (simulated)', fee: MEASURED_FEES.armingWarmWallet, ceiling: FEE_CEILING.arming },
  { flow: 'supply and arm, Stack 2 (simulated)', fee: 7_950_000, ceiling: FEE_CEILING.arming },
  { flow: 'observation, dearest reserve (simulated)', fee: 115_000, ceiling: FEE_CEILING.observation },
  { flow: 'deploy a wallet (real, tx 43d191eb)', fee: 742_162, ceiling: FEE_CEILING.basic },
  { flow: 'fund a wallet (real, tx 0bb3a445)', fee: 736_148, ceiling: FEE_CEILING.basic },
  { flow: 'payment to an address that holds no XLM yet (simulated)', fee: 1_340_000, ceiling: FEE_CEILING.basic },
  { flow: 'disarm (simulated, as the site shows it)', fee: 719_205, ceiling: FEE_CEILING.basic },
  { flow: 'withdraw (simulated, as the site shows it)', fee: 721_751, ceiling: FEE_CEILING.basic },
  { flow: 'first drip to a wallet (real, tx 734d53d5)', fee: 737_320, ceiling: PRACTICE_LIMITS.maxFee },
] as const;

test('no measured flow is within 20 percent of its ceiling', () => {
  for (const row of MEASURED) assert.ok(row.fee <= row.ceiling * WARN_SHARE, `${row.flow}: ${row.fee} against ${row.ceiling}`);
});

test('the dearest arming (a new wallet, 14.1M asked for) has a margin of at least 1.5 under its ceiling', () => {
  assert.ok(MEASURED_FEES.armingNewWallet * 1.5 <= FEE_CEILING.arming, `${MEASURED_FEES.armingNewWallet} * 1.5 against ${FEE_CEILING.arming}`);
  assert.equal(PROBE_INCLUSION_BID, 100_000);
});

test('the new-wallet factor covers the measured difference between a new wallet and the probe wallet', () => {
  assert.ok(NEW_WALLET_FACTOR >= (13_327_138 + 0) / (MEASURED_FEES.armingWarmWallet - 0) - 0.01, 'the factor is at least the measured ratio');
});

test('the Dec 11 arming (4.44M) and the Dec 17 arming (14.09M) differ only in rent', () => {
  // same instructions (54.1M and 54.0M), the same 51 + 12 entries and 5,056 written bytes; non-refundable 49,837 and 49,744; rent 3.81M and 12.20M
  assert.ok(Math.abs(49_837 - 49_744) < 200);
  assert.ok(12_204_026 / 3_813_048 > 3.1 && 12_204_026 / 3_813_048 < 3.3);
});

const reading = (over: Partial<FlowReading>): FlowReading => ({ flow: 'supply and arm', where: 'Stack 1', ceiling: 'arming', fee: 10_000_000, newWalletExtra: true, ...over });
const rent = { perKb: 5_810, percentOfTarget: 84.5, scale: 1.0017, stateBytes: 5.9e9, targetBytes: 7e9 };

test('the visitor path check: passes with its numbers, warns near a ceiling, fails on a refusal, a failed simulation, no probe, or a full network that only warns', () => {
  const ok = judgeVisitorPath([reading({})], rent);
  assert.equal(ok.ok, true);
  assert.equal(ok.warn, undefined);
  assert.match(ok.reason, /supply and arm on Stack 1: 1\.00 lumens, up to 1\.30 for a new wallet, of 2\.15 allowed/);
  assert.match(ok.reason, /84\.5 percent of its target/);

  const near = judgeVisitorPath([reading({ fee: 13_500_000 })], rent); // 13.5M * 1.3 = 17.55M, over 80 percent of 21.5M, under the ceiling
  assert.equal(near.ok, true);
  assert.equal(near.warn, true);
  assert.match(near.reason, /within 20 percent of its ceiling/);

  const over = judgeVisitorPath([reading({ fee: 17_000_000 })], rent); // 22.1M for a new wallet
  assert.equal(over.ok, false);
  assert.match(over.reason, /would be refused/);

  const broken = judgeVisitorPath([reading({}), reading({ flow: 'observation', where: 'Stack 2', ceiling: 'observation', fee: undefined, error: 'HostError: Error(Contract, #5)', newWalletExtra: false })], rent);
  assert.equal(broken.ok, false);
  assert.match(broken.reason, /observation on Stack 2 does not simulate: HostError/);

  assert.equal(judgeVisitorPath([], rent).ok, false);

  const crowded = judgeVisitorPath([reading({})], { ...rent, percentOfTarget: 91 });
  assert.equal(crowded.ok, true);
  assert.equal(crowded.warn, true);
  assert.match(crowded.reason, /91 percent of its storage target/);
  // at or over the target the network's price is not ours to change: a warning, and a failure only when a flow really is refused
  const full = judgeVisitorPath([reading({ fee: 8_000_000 })], { ...rent, percentOfTarget: 100.4, scale: 40, perKb: 232_000 });
  assert.equal(full.ok, true);
  assert.equal(full.warn, true);
  assert.match(full.reason, /at or over its storage target/);

  const blind = judgeVisitorPath([reading({})], undefined);
  assert.equal(blind.warn, true);
  assert.match(blind.reason, /could not be read/);
});

test('a ceiling that follows the price is what the check holds a fee to', () => {
  // a fee that is over the base ceiling passes when the network's price has risen in proportion
  const dear = judgeVisitorPath([reading({ fee: 20_000_000 })], { ...rent, perKb: 11_600, scale: 2, percentOfTarget: 95 });
  assert.equal(dear.ok, true);
  assert.match(dear.reason, /of 4\.30 allowed/);
});
