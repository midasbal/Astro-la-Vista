import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Address, Keypair, StrKey } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import { observePools } from '../keeper.ts';
import { newTally } from '../lib/keeper-summary.ts';
import { readManifest, servedRunsIn, servedRunsOf } from '../lib/manifest.ts';
import type { Stack2Record } from '../lib/manifest.ts';
import { buildAppConfig } from '../make-app-config.ts';
import { stackViews } from '../ttl-keeper.ts';

const real = readManifest();
const stack2 = (changes: Partial<Stack2Record>): Stack2Record => ({ ...structuredClone(real?.stack2 as Stack2Record), ...changes });

test('the served list is checked: present, a list of known runs, no repeats, the default run in it', () => {
  assert.deepEqual(servedRunsOf(stack2({})), [4, 5, 6, 7], 'the deployment record as committed');
  assert.throws(() => servedRunsOf(stack2({ served: undefined })), /names no served Stack 2 runs/);
  assert.throws(() => servedRunsOf(stack2({ served: [] })), /names no served Stack 2 runs/);
  assert.throws(() => servedRunsOf(stack2({ served: [4, 5, 5] })), /run 5 twice/);
  assert.throws(() => servedRunsOf(stack2({ served: [4, 9] })), /run 9, which has no pool/);
  assert.throws(() => servedRunsOf(stack2({ served: [5, 6] })), /default Stack 2 run 4 is not among the served runs \(5, 6\)/);
  assert.throws(() => servedRunsOf(stack2({ served: [4, 1.5] as number[] })), /not a run number/);
  assert.deepEqual(servedRunsIn(stack2({ served: undefined })), [4], 'a record held in memory without the list serves only its default run');
});

test('the generated app config marks the runs: 4 to 7 served, 1 to 3 known but never served, the default pool unchanged', () => {
  const config = buildAppConfig(real as NonNullable<typeof real>, { commit: 'x', builtAt: 'x' });
  const two = config.stacks.find((s) => s.id === 'stack2');
  assert.equal(two?.run, 4);
  assert.deepEqual(two?.runs?.map((r) => [r.run, r.served]), [[1, false], [2, false], [3, false], [4, true], [5, true], [6, true], [7, true]]);
  assert.equal(two?.runs?.find((r) => r.run === 4)?.pool, two?.pool);
  assert.throws(() => buildAppConfig({ ...(real as NonNullable<typeof real>), stack2: stack2({ served: [5, 6] }) }, { commit: 'x', builtAt: 'x' }), /default Stack 2 run 4 is not among the served runs/);
});

test('the keeper sees every served pool of Stack 2, the default first, and none of the damaged runs', () => {
  const views = stackViews(real as NonNullable<typeof real>);
  const two = views.find((v) => v.name === 'stack 2');
  assert.deepEqual(two?.pools.map((p) => p.run), [4, 5, 6, 7]);
  assert.equal(two?.pool, two?.pools[0]?.id);
  assert.deepEqual(views.find((v) => v.name === 'stack 1')?.pools.map((p) => p.run), [undefined]);
});

test('the keeper observes every reserve of every served pool, skips what was observed recently, and holds each to the ceiling', async () => {
  const ids = (n: number): string => StrKey.encodeContract(Buffer.alloc(32, n));
  const nameOf = (value: xdr.ScVal): string => Address.fromScVal(value).toString();
  const sent: Array<{ pool: string; asset: string; maxFee: number }> = [];
  const recent = new Set<string>();
  const chain = {
    latestLedger: async () => 10_000,
    view: async (_viewer: string, _observer: string, fn: string, args: xdr.ScVal[]) => {
      assert.equal(fn, 'reading');
      return recent.has(`${nameOf(args[0] as xdr.ScVal)}/${nameOf(args[1] as xdr.ScVal)}`) ? { ledger: 9_900 } : null;
    },
    invoke: async (_payer: unknown, _observer: string, fn: string, args: xdr.ScVal[], options: { maxFee: number }) => {
      assert.equal(fn, 'observe');
      sent.push({ pool: nameOf(args[0] as xdr.ScVal), asset: nameOf(args[1] as xdr.ScVal), maxFee: options.maxFee });
      return { hash: 'h'.repeat(64), instructions: 1, feeCharged: 100_000 };
    },
  };
  const view = { name: 'stack 2' as const, observer: ids(2), pools: [4, 5, 6].map((run) => ({ run, id: ids(run), reserves: [] })) };
  const lists = new Map<string, string[]>(view.pools.map((p) => [p.id, [ids(7), ids(8)]]));
  const payer = Keypair.random();
  const options = { dry: false, force: false, minGap: 600, allowRestore: () => true };
  assert.equal(await observePools(chain as never, view as never, payer, lists, options), 6, 'two reserves of each of three pools');
  assert.deepEqual([...new Set(sent.map((s) => s.pool))].sort(), [ids(4), ids(5), ids(6)].sort());
  assert.ok(sent.every((s) => s.maxFee === 5_000_000));
  // a reserve observed a moment ago is left alone; --force observes it anyway; a dry run sends nothing
  sent.length = 0;
  recent.add(`${ids(5)}/${ids(7)}`);
  assert.equal(await observePools(chain as never, view as never, payer, lists, options), 5);
  assert.equal(await observePools(chain as never, view as never, payer, lists, { ...options, force: true }), 6);
  sent.length = 0;
  assert.equal(await observePools(chain as never, view as never, payer, lists, { ...options, dry: true }), 0);
  assert.equal(sent.length, 0);
  // the pass keeps count for its summary line: reserves looked at, fresh now, sent, and the fees charged
  const tally = newTally();
  recent.add(`${ids(5)}/${ids(7)}`);
  assert.equal(await observePools(chain as never, view as never, payer, lists, { ...options, tally }), 5);
  assert.deepEqual([tally.reserves, tally.fresh, tally.sent, tally.feeStroops], [6, 6, 5, 500_000]);
  const dry = newTally();
  await observePools(chain as never, view as never, payer, lists, { ...options, dry: true, tally: dry });
  assert.deepEqual([dry.reserves, dry.fresh, dry.sent], [6, 1, 0], 'a dry run sends nothing and only the one recent reserve is fresh');
});
