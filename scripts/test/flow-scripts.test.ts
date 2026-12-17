import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROBE_INCLUSION_BID, UserError } from '@astro/chain';
import { INCLUSION_BID } from '@astro/wallet';
import { checkVisitorPath } from '../check-live.ts';
import { parseArgs as measureArgs } from '../measure-flows.ts';
import { parseArgs as armingArgs } from '../phase410-arming-proof.ts';
import { PROBE_HOLDS, parseArgs as probeArgs } from '../setup-probe-wallet.ts';

test('the three scripts of this round take no arguments, and say so', () => {
  for (const parse of [measureArgs, armingArgs, probeArgs]) {
    assert.doesNotThrow(() => parse([]));
    assert.throws(() => parse(['--help']), (error: unknown) => error instanceof UserError && /takes no arguments/.test(error.message));
  }
});

test('the probe check uses the same inclusion bid as the site', () => {
  assert.equal(PROBE_INCLUSION_BID, INCLUSION_BID);
});

test('the probe wallet is topped up well above the supplies the check simulates', () => {
  assert.ok(PROBE_HOLDS.xlmAtLeast >= 10n * 10_000_000n && PROBE_HOLDS.pusdcAtLeast >= 100n * 10_000_000n);
});

test('check-live fails, in words, when no probe wallet is recorded (it never says OK on something it did not try)', async () => {
  const check = await checkVisitorPath({ manifest: { practice: {} }, stacks: [] } as never);
  assert.equal(check.ok, false);
  assert.match(check.reason, /no probe wallet is recorded/);
});
