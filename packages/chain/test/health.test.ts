import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEPLOYER_ADDRESS } from '../src/deployer.ts';
import { ledgersText } from '../src/format.ts';
import { HEALTH_LIMITS, judgeDeployer, judgeKeeper, judgeLiveness, judgeMarket, readDeployerFacts, readHealth } from '../src/health.ts';
import type { Chain } from '../src/chain.ts';

const account = (over: Partial<{ balance: bigint; signers: number; thresholds: number[]; flags: number }> = {}) => ({ account: { balance: 108_000_000_000n, signers: 0, thresholds: [1, 0, 0, 0], flags: 0, ...over } });

test('the deployer is intact only when it is exactly as friendbot made it', () => {
  const good = judgeDeployer(account());
  assert.equal(good.ok, true);
  assert.match(good.reason, /as it was made \(10,800 lumens\)/);
  assert.equal(good.low, false);
});

test('each way the public deployer can be changed fails the check, and the reason names it', () => {
  const missing = judgeDeployer({});
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /does not exist/);
  const signer = judgeDeployer(account({ signers: 1 }));
  assert.equal(signer.ok, false);
  assert.match(signer.reason, /1 extra signer/);
  const master = judgeDeployer(account({ thresholds: [0, 0, 0, 0] }));
  assert.equal(master.ok, false);
  assert.match(master.reason, /master key weight 0/);
  const master2 = judgeDeployer(account({ thresholds: [2, 0, 0, 0] }));
  assert.equal(master2.ok, false);
  assert.match(master2.reason, /master key weight 2/);
  const thresholds = judgeDeployer(account({ thresholds: [1, 1, 2, 3] }));
  assert.equal(thresholds.ok, false);
  assert.match(thresholds.reason, /thresholds 1\/2\/3/);
  const flags = judgeDeployer(account({ flags: 1 }));
  assert.equal(flags.ok, false);
  assert.match(flags.reason, /account flags 1/);
  const several = judgeDeployer(account({ signers: 2, flags: 4 }));
  assert.match(several.reason, /2 extra signer\(s\); account flags 4/);
  const unreadable = judgeDeployer(account({ thresholds: [] }));
  assert.equal(unreadable.ok, false, 'thresholds that cannot be read are not intact');
  assert.match(unreadable.reason, /thresholds that could not be read/);
});

test('a low balance is a remark, not a failure, and the balance does not decide anything else', () => {
  const low = judgeDeployer(account({ balance: 50n * 10_000_000n }));
  assert.equal(low.ok, true);
  assert.equal(low.low, true);
  assert.match(low.reason, /under 100/);
  const edge = judgeDeployer(account({ balance: BigInt(HEALTH_LIMITS.deployerLowLumens) * 10_000_000n }));
  assert.equal(edge.low, false);
});

test('the deployer facts are read from one ledger entry, whichever way the SDK shapes the thresholds', async () => {
  const entry = (thresholds: unknown) => async () => ({ liveUntil: 0, value: { type: 'account', account: { balance: 5n, signers: [], thresholds, flags: 0 } } });
  const read = (thresholds: unknown) => readDeployerFacts({ entry: entry(thresholds) } as unknown as Chain, DEPLOYER_ADDRESS);
  assert.deepEqual((await read('01000000')).account?.thresholds, [1, 0, 0, 0]);
  assert.deepEqual((await read(Uint8Array.from([1, 0, 0, 0]))).account?.thresholds, [1, 0, 0, 0]);
  assert.deepEqual((await read(Buffer.from([1, 2, 3, 4]))).account?.thresholds, [1, 2, 3, 4]);
  // the SDK's own wrapper class (a `value` and a text form), as the network gives it
  class Thresholds {
    value = Uint8Array.from([1, 0, 0, 0]);
    toString(): string {
      return '01000000';
    }
  }
  assert.deepEqual((await read(new Thresholds())).account?.thresholds, [1, 0, 0, 0]);
  class TextOnly {
    toString(): string {
      return '01000000';
    }
  }
  assert.deepEqual((await read(new TextOnly())).account?.thresholds, [1, 0, 0, 0]);
  const gone = await readDeployerFacts({ entry: async () => undefined } as unknown as Chain, DEPLOYER_ADDRESS);
  assert.deepEqual(gone, {});
  await assert.rejects(readDeployerFacts({ entry: async () => ({ value: { type: 'contractData' } }) } as unknown as Chain, DEPLOYER_ADDRESS), /not an account/);
});

test('a count of ledgers is written in the singular for one', () => {
  assert.equal(ledgersText(1), '1 ledger');
  assert.equal(ledgersText(0), '0 ledgers');
  assert.equal(ledgersText(2), '2 ledgers');
  assert.match(judgeLiveness(1000, 999).reason, /is 1 ledger old/);
  assert.match(judgeLiveness(1000, 990).reason, /is 10 ledgers old/);
  assert.match(judgeKeeper(1000, [{ label: 'a', ledger: 999 }]).reason, /within 1 ledger \(/);
  assert.match(judgeKeeper(1000, [{ label: 'a', ledger: 990 }, { label: 'b', ledger: 995 }]).reason, /within 10 ledgers \(/);
});

test('the practice market: drift from 5 percent is a warning that passes, stuck (more than 10 percent for 16 rounds) fails', () => {
  const reference = 1_000_000n;
  const rounds = (price: bigint) => Array.from({ length: HEALTH_LIMITS.marketRounds }, () => price);
  const near = judgeMarket(rounds(1_020_000n), reference);
  assert.equal(near.ok, true);
  assert.equal(near.warn, undefined);
  const drifting = judgeMarket(rounds(1_062_500n), reference);
  assert.equal(drifting.ok, true);
  assert.equal(drifting.warn, true);
  assert.match(drifting.reason, /6\.25% above the reference price/);
  assert.equal(judgeMarket(rounds(1_110_000n), reference).ok, false);
});

test('the health items: a read that fails once is read again, and a second failure names what was read and the node\'s words, not "[object Object]"', async () => {
  let calls = 0;
  const chain = {
    latestLedger: async () => {
      calls += 1;
      throw { code: -32603, message: 'could not query captive core' };
    },
  } as unknown as Chain;
  const report = await readHealth(chain, [], {});
  assert.equal(calls, 2, 'read again once');
  assert.equal(report.items.length, 4);
  for (const item of report.items) {
    assert.equal(item.status, 'unknown');
    assert.match(item.text, /could not read the latest ledger \(tried twice\): RPC error -32603: could not query captive core/);
    assert.doesNotMatch(item.text, /\[object/);
  }
});
