import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scValToNative } from '@stellar/stellar-sdk';
import { EXIT_MARGIN, buildExit, describeVerdict, exitCandidates, sizeExit } from '../src/exit.ts';
import { POLICY_ERRORS } from '../src/reasons.ts';

// a small deterministic generator, so the property runs are the same every time
function rng(seed: number): () => bigint {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return BigInt(state) * BigInt(state % 7 + 1);
  };
}

test('sizeExit never asks for more than the position or more than can be withdrawn less the margin', () => {
  const next = rng(7);
  for (let i = 0; i < 2000; i++) {
    const position = next();
    const withdrawable = next();
    const size = sizeExit({ position, withdrawable });
    assert.ok(size >= 0n && size <= position, 'not above the position');
    assert.ok(size <= (withdrawable > EXIT_MARGIN ? withdrawable - EXIT_MARGIN : 0n), 'not above what can be withdrawn less the margin');
    assert.ok(size === position || size === (withdrawable > EXIT_MARGIN ? withdrawable - EXIT_MARGIN : 0n), 'it is one of the two limits');
  }
});

test('sizeExit is monotone in both arguments', () => {
  const next = rng(11);
  for (let i = 0; i < 1000; i++) {
    const a = next();
    const b = next();
    const extra = next() % 1000n;
    assert.ok(sizeExit({ position: a + extra, withdrawable: b }) >= sizeExit({ position: a, withdrawable: b }));
    assert.ok(sizeExit({ position: a, withdrawable: b + extra }) >= sizeExit({ position: a, withdrawable: b }));
  }
});

test('sizeExit edge cases: nothing to withdraw, a tiny room, a partial exit', () => {
  assert.equal(sizeExit({ position: 10_000n, withdrawable: 0n }), 0n);
  assert.equal(sizeExit({ position: 10_000n, withdrawable: EXIT_MARGIN }), 0n);
  assert.equal(sizeExit({ position: 10_000n, withdrawable: 100n }), 98n);
  assert.equal(sizeExit({ position: 50n, withdrawable: 1_000_000n }), 50n);
  assert.equal(sizeExit({ position: -5n, withdrawable: 100n }), 0n);
});

test('exit candidates: largest first, none above the request, none empty, no repeats', () => {
  const list = exitCandidates(10_000n, 1_000n);
  assert.deepEqual(list, [10_000n, 998n, 900n, 500n]);
  assert.deepEqual(exitCandidates(500n, 1_000n), [500n]);
  assert.deepEqual(exitCandidates(10_000n, 0n), [10_000n]);
  const next = rng(3);
  for (let i = 0; i < 500; i++) {
    const amount = next();
    const found = exitCandidates(amount, next());
    assert.equal(new Set(found).size, found.length);
    for (const value of found) assert.ok(value > 0n && value <= amount);
  }
});

test('buildExit makes a withdrawal request of the pool for the wallet', () => {
  const wallet = 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU';
  const pool = 'CDHBLO2BSYTP2E43RNG5ZJBU4KSS7YUZMUWGP6S4FSUS5CYRUWMS2W5Z';
  const asset = 'CBBHBP5V4UVP6NID2PM3Q425F5743G5XZF56IM7UCJJJK5LURFORDNLX';
  const call = buildExit(wallet, pool, asset, 123n);
  assert.equal(call.contract, pool);
  assert.equal(call.function, 'submit');
  const [from, spender, to, requests] = call.args.map((arg) => scValToNative(arg)) as [string, string, string, Array<{ address: string; amount: bigint; request_type: number }>];
  assert.deepEqual([from, spender, to], [wallet, wallet, wallet]);
  assert.deepEqual(requests, [{ address: asset, amount: 123n, request_type: 1 }]);
});

test('describeVerdict: 0 always carries the caveat; every error number has its own plain text', () => {
  assert.match(describeVerdict(0), /not a promise that the transaction will succeed/);
  for (const number of Object.keys(POLICY_ERRORS)) assert.ok(!describeVerdict(Number(number)).includes('Unknown'), String(number));
  assert.match(describeVerdict(11), /Unknown policy error number 11/);
});
