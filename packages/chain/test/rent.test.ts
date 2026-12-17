import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chain, FEE_CEILING, capFor } from '../src/chain.ts';
import { testnetNetwork } from '../src/network.ts';
import { FEE_HARD_MAX, PROTOCOL_MAX_FEE, REFERENCE_RENT_PER_1KB, againstReference, readRentStatus, rentPer1Kb, rentSentence, rentSettingsFrom, rentStatusOf } from '../src/rent.ts';

/** The testnet's settings on Dec 17 (read from the network's config setting entries). */
const SETTINGS = { low: -17_000n, high: 10_000n, targetBytes: 7_000_000_000n, growth: 5_000n };

test('the price per kilobyte follows the host formula at the two points measured (Dec 11 and Dec 17)', () => {
  // ledger 6200438, the Dec 11 arming: the ledger's own total of live Soroban state was 5,091,284,693 bytes
  assert.equal(rentPer1Kb(5_091_284_693n, SETTINGS), 2_638);
  // today's window average, 5,913,035,208 bytes (84.5 percent of the target)
  assert.equal(rentPer1Kb(5_913_035_208n, SETTINGS), 5_808);
  // the rise that tripled the arming fee: 2.2 times the price per kilobyte, on the same bytes and the same ledgers
  assert.ok(rentPer1Kb(5_913_035_208n, SETTINGS) / rentPer1Kb(5_091_284_693n, SETTINGS) > 2.2);
});

test('the price has a floor, rises in a line to the target, and climbs steeply above it', () => {
  assert.equal(rentPer1Kb(0n, SETTINGS), 1_000, 'the network never charges less than 1,000');
  assert.equal(rentPer1Kb(7_000_000_000n, SETTINGS), 10_000, 'at the target it is the high price');
  // 1 percent over the target: 10,000 + 27,000 * 0.01 * 5,000 = 1,360,000, 136 times the price at the target
  assert.equal(rentPer1Kb(7_070_000_000n, SETTINGS), 1_360_000);
  assert.ok(rentPer1Kb(6_999_999_999n, SETTINGS) < 10_001);
});

test('the settings are read from the two config entries, and the window is averaged', () => {
  const entries = [
    { val: { configSetting: { contractLedgerCost: { rentFee1KbSorobanStateSizeLow: -17000n, rentFee1KbSorobanStateSizeHigh: 10000n, sorobanStateTargetSizeBytes: 7_000_000_000n, sorobanStateRentFeeGrowthFactor: 5000 } } } },
    { val: { configSetting: { liveSorobanStateSizeWindow: [5_000_000_000n, 6_000_000_000n, 7_000_000_000n] } } },
  ];
  const settings = rentSettingsFrom(entries);
  assert.equal(settings.stateBytes, 6_000_000_000n);
  const status = rentStatusOf(settings);
  assert.equal(status.perKb, 6_143, '27,000 * 6 / 7 rounded up, less 17,000');
  assert.ok(status.scale > 1.05 && status.scale < 1.07);
  assert.ok(Math.abs(status.percentOfTarget - 85.714) < 0.01);
  assert.throws(() => rentSettingsFrom([entries[0] as { val: unknown }]), /not found/);
});

test('the fee ceilings are raised with the price, never lowered, and stop at the hard limit; the ticketed exit stays as it is', () => {
  assert.equal(capFor({ flow: 'arming' }), FEE_CEILING.arming);
  assert.equal(capFor({ flow: 'arming' }, undefined, 1), FEE_CEILING.arming);
  assert.equal(capFor({ flow: 'arming' }, undefined, 0.4), FEE_CEILING.arming, 'a lower price does not lower a ceiling');
  assert.equal(capFor({ flow: 'arming' }, undefined, 2), 43_000_000);
  assert.equal(capFor({ flow: 'observation' }, undefined, 3), 6_000_000);
  assert.equal(capFor({ flow: 'arming' }, undefined, 1_000), FEE_HARD_MAX, 'a price far above the target is refused at the hard limit');
  assert.equal(capFor({ flow: 'arming', maxFee: 5_000_000 }, undefined, 2), 5_000_000, 'an explicit lower cap is still honoured');
  assert.equal(capFor({ maxFee: 1_234 }, undefined, 5), 1_234, 'a call without a flow has no ceiling to raise');
  assert.equal(FEE_CEILING.exitAfterVerdict, 200_000_000);
});

test('the arming ceiling holds at the price just before the target and is out of reach just after it', () => {
  const at = (stateBytes: bigint): number => rentStatusOf({ ...SETTINGS, stateBytes }).scale;
  assert.ok(capFor({ flow: 'arming' }, undefined, at(6_860_000_000n)) < 40_000_000, '98 percent of the target: about 1.6 times');
  assert.equal(capFor({ flow: 'arming' }, undefined, at(7_000_000_000n)), 37_068_966, 'at the target the price is 1.72 times the reference');
  // 0.1 percent over the target the price is 25 times the reference: the ceiling follows it, as far as the hard limit
  assert.equal(capFor({ flow: 'arming' }, undefined, at(7_007_000_000n)), 537_500_000, '0.1 percent over the target: the ceiling is 25 times higher');
  assert.equal(capFor({ flow: 'arming' }, undefined, at(7_070_000_000n)), FEE_HARD_MAX, '1 percent over the target: 21.5M times 234 is 5.04 billion, held to the visitor limit');
  assert.ok(FEE_HARD_MAX <= PROTOCOL_MAX_FEE, 'no transaction can carry more than an unsigned 32 bit fee');
});

test('Chain.raisedCap reads the price once, raises the ceiling and says why; an unreadable price keeps the base ceiling', async () => {
  const entries = [
    { val: { configSetting: { contractLedgerCost: { rentFee1KbSorobanStateSizeLow: -17000n, rentFee1KbSorobanStateSizeHigh: 10000n, sorobanStateTargetSizeBytes: 7_000_000_000n, sorobanStateRentFeeGrowthFactor: 5000 } } } },
    { val: { configSetting: { liveSorobanStateSizeWindow: [6_580_000_000n] } } },
  ];
  let reads = 0;
  const server = { getLedgerEntries: async () => { reads += 1; return { entries }; } };
  const chain = new Chain(testnetNetwork(), { server: server as never });
  const raised = await chain.raisedCap({ flow: 'arming' });
  assert.ok(raised.cap > FEE_CEILING.arming && raised.cap < FEE_HARD_MAX);
  assert.match(raised.note, /storage is nearly full/);
  assert.doesNotMatch(raised.note, /\d/, 'a visitor reads no number');
  await chain.raisedCap({ flow: 'arming' });
  assert.equal(reads, 1, 'the price is kept for a minute');
  const blind = new Chain(testnetNetwork(), { server: { getLedgerEntries: async () => { throw new Error('down'); } } as never });
  assert.deepEqual(await blind.raisedCap({ flow: 'arming' }), { cap: FEE_CEILING.arming, note: '', feeNote: '' });
  const status = await readRentStatus(server as never);
  assert.ok(status.scale > 1);
});

test('the words about the price', () => {
  assert.equal(againstReference(REFERENCE_RENT_PER_1KB), 'about the price our limits were set at');
  assert.equal(againstReference(11_600), '2 times the price our limits were set at');
  assert.match(rentSentence(rentStatusOf({ ...SETTINGS, stateBytes: 7_100_000_000n })), /storage is full, so anything that stores data costs far more than usual right now, for everyone on it\. Try again later\.$/);
  assert.match(rentSentence(rentStatusOf({ ...SETTINGS, stateBytes: 6_580_000_000n })), /storage is nearly full/);
});
