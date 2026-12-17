import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CONTRACT_OBSERVATION_LEDGERS, KEEPER_TIMING, maxAgeLedgers, noticeLedgers, periodLedgers, worstHealthyLedgers } from '../src/keeper-timing.ts';
import { HEALTH_LIMITS } from '../src/health.ts';

const LEDGER_SECONDS = 5;
const ledgers = (seconds: number): number => Math.ceil(seconds / LEDGER_SECONDS);

test('the check limit sits above the keeper\'s own worst healthy case by the stated margin, and inside what the contract needs', () => {
  // the worst healthy case: skipped once, a full period, a restart, a pass that runs to its timeout
  assert.equal(worstHealthyLedgers, KEEPER_TIMING.skipWindow + ledgers(KEEPER_TIMING.periodSec) + ledgers(KEEPER_TIMING.restartShiftSec) + ledgers(KEEPER_TIMING.passTimeoutSec));
  assert.ok(maxAgeLedgers >= Math.ceil(worstHealthyLedgers * (1 + KEEPER_TIMING.marginPercent / 100)), 'the margin is kept');
  assert.equal(HEALTH_LIMITS.keeperLedgers, maxAgeLedgers, 'the checks use the derived limit');
  assert.ok(maxAgeLedgers + noticeLedgers <= CONTRACT_OBSERVATION_LEDGERS, 'the limit leaves room below the contract\'s own limit');
});

test('one failed pass followed by the retry stays inside the limit, and so does the failed pass running to its timeout', () => {
  const afterOneFailure = periodLedgers + ledgers(KEEPER_TIMING.retrySec) + ledgers(KEEPER_TIMING.passTimeoutSec);
  assert.ok(afterOneFailure < maxAgeLedgers, `${afterOneFailure} < ${maxAgeLedgers}`);
  assert.ok(KEEPER_TIMING.retrySec < KEEPER_TIMING.periodSec);
  assert.ok(KEEPER_TIMING.passTimeoutSec < KEEPER_TIMING.periodSec, 'a pass cannot overlap the next');
});

test('the contract constant this relies on is still 2,520 (a bad debt record older than that is dropped)', () => {
  const rust = readFileSync(new URL('../../../contracts/exit-policy/src/alarm.rs', import.meta.url), 'utf8');
  const found = /pub const BAD_DEBT_MAX_AGE_LEDGERS: u32 = ([0-9_]+);/.exec(rust);
  assert.ok(found, 'the constant is in alarm.rs');
  assert.equal(Number((found as RegExpExecArray)[1]?.replaceAll('_', '')), CONTRACT_OBSERVATION_LEDGERS);
});
