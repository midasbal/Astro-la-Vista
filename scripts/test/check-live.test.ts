import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS, judgeDays, judgeKeeper, judgeLiveness, judgeMarket, judgeRescues, render } from '../check-live.ts';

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
  assert.equal(judgeRescues([], 5, 1).ok, false, 'a wallet that cannot be read is a failure, never a pass');
  assert.equal(judgeRescues([], 0, 0, 1).ok, false, 'no armed wallet found at all means the list is incomplete');
  assert.equal(judgeLiveness(1000, Number.NaN).ok, false);
  const bad = judgeRescues(['CABCDEFGHIJ:1'], 5);
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /the bot did not rescue them/);
  const lines = render([judgeRescues([], 5), bad]);
  assert.equal(lines.length, 3);
  assert.match(lines[2] ?? '', /1 of 2 checks FAILED/);
});
