import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { TARGET_POINTS, feeAt, judgeRescuePath, perKbAtPercent, rentStatusOf } from '@astro/chain';
import { checkRescuePath } from '../check-live.ts';
import { keysIn, parseArgs, planTopUp } from '../topup-bot-sources.ts';
import { readyLine } from '../../apps/web/src/lib/format.ts';

const a = Keypair.random().publicKey();
const b = Keypair.random().publicKey();

test('topup-bot-sources: nothing is sent without --send, an unknown flag is an error, the accounts file is required, the target is bounded', () => {
  assert.deepEqual(parseArgs(['--accounts', 'x.txt']), { accounts: 'x.txt', target: 1000, from: 'operator', record: false, send: false });
  assert.equal(parseArgs(['--accounts', 'x.txt', '--send', '--record', '--target', '2000', '--from', 'filler']).send, true);
  assert.throws(() => parseArgs([]), /--accounts FILE is required/);
  assert.throws(() => parseArgs(['--accounts', 'x', '--help']), /Unknown argument --help/);
  assert.throws(() => parseArgs(['--accounts', 'x', '--target', '50']), /from 100 to 9000/);
  assert.throws(() => parseArgs(['--accounts', 'x', '--from', 'deployer']), /must be one of/);
  assert.throws(() => parseArgs(['--accounts']), /needs a value/);
});

test('topup-bot-sources: public keys are read out of any text, once each; the plan tops up to the target and leaves a missing account out', () => {
  assert.deepEqual(keysIn(`{"event":"keys","source":"${a}"}\n${b} ${a} S-not-a-key`), [a, b]);
  const plan = planTopUp(new Map<string, number | undefined>([[a, 120.4], [b, undefined]]), 1000);
  assert.deepEqual(plan.map((p) => p.send), [880, undefined]);
  assert.equal(planTopUp(new Map([[a, 1500]]), 1000)[0]?.send, 0);
});

test('check-live "rescue path": at the three prices it reads the price, lists no secret, and sends nothing', async () => {
  const reads: string[] = [];
  const mk = (percent: number, listed?: string[]) => ({
    manifest: { practice: listed ? { botSources: listed } : {} },
    chain: { rentStatus: async () => rentStatusOf({ low: -17_000n, high: 10_000n, targetBytes: 7_000_000_000n, growth: 5_000n, stateBytes: BigInt(Math.round(7e9 * (percent / 100))) }), xlmBalance: async (k: string) => { reads.push(k); return 9_000; } },
  });
  for (const p of TARGET_POINTS) {
    const check = await checkRescuePath(mk(p, [a, b]) as never);
    assert.equal(check.ok, true, `${p}: ${check.reason}`);
    assert.match(check.reason, /first exit costs about/);
    assert.match(check.reason, /2 paying accounts hold 18,000 lumens/);
  }
  const unlisted = await checkRescuePath(mk(100.1) as never);
  assert.equal(unlisted.warn, true);
  assert.match(unlisted.reason, /practice\.botSources/);
  assert.ok(reads.every((k) => k === a || k === b));
  assert.ok(feeAt('firstExit', perKbAtPercent(101)) > 200_000_000);
  assert.equal(judgeRescuePath({ rent: undefined, budget: { hour: 1, day: 1 } }).warn, true);
});

test('the ready line carries the plain sentence about the network when there is one, and nothing else changes', () => {
  const note = "The test network's storage is nearly full, so this fee is higher than usual for everyone on it.";
  assert.match(readyLine('Ready.', { fee: 3_000_000_000, cap: 4_200_000_000, prompts: 1, note }), /at most 420 XLM: the limit we set so a fee can never surprise you\. The test network's storage is nearly full, so this fee is higher than usual for everyone on it\. Confirming shows 1 passkey prompt\.$/);
  assert.equal(readyLine('Ready.', { fee: 1, cap: 2, prompts: 1 }), readyLine('Ready.', { fee: 1, cap: 2, prompts: 1, note: '' }));
});
