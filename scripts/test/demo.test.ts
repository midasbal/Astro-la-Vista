import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type { Chain } from '../lib/chain.ts';
import { Divergence, Recorder, bidMod, borrowRate, fmt, json, lotMod, requirePristine, swapMarketTo } from '../lib/demo.ts';
import type { Stack2Context } from '../lib/demo.ts';
import { stackFilter } from '../keeper.ts';

const nowhere = '/nonexistent';
const chain = { latestLedger: async () => 77, network: { secretsDir: nowhere } } as unknown as Chain;
const dir = (): string => mkdtempSync(join(tmpdir(), 'demo-test-'));

test('recorder: a recorded step is not run again, the file is private, and bigints survive', async () => {
  const where = dir();
  const first = new Recorder(chain, 'replay', 3, 'CPOOL', where);
  let runs = 0;
  await first.step('a', 'step a', async () => {
    runs += 1;
    return { txs: ['h1'], data: { amount: 10n ** 20n } };
  });
  const second = new Recorder(chain, 'replay', 3, 'CPOOL', where);
  const data = await second.step('a', 'step a', async () => {
    runs += 1;
    return {};
  });
  assert.equal(runs, 1);
  assert.equal(data['amount'], (10n ** 20n).toString());
  assert.equal(statSync(second.path).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(second.path, 'utf8')).steps[0].ledger, 77);
  assert.equal(second.has('a'), true);
  assert.equal(second.has('b'), false);
});

test('recorder: a record of another run or pool is refused, not overwritten', () => {
  const where = dir();
  const first = new Recorder(chain, 'replay', 3, 'CPOOL', where);
  first.save();
  writeFileSync(first.path, readFileSync(first.path, 'utf8').replace('"CPOOL"', '"COTHER"'));
  assert.throws(() => new Recorder(chain, 'replay', 3, 'CPOOL', where), /another demo, run or pool/);
});

test("recorder: a failed step is not recorded, so the next run does it again", async () => {
  const where = dir();
  const first = new Recorder(chain, 'borrowing', 2, 'CPOOL', where);
  await assert.rejects(first.step('x', 'x', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(new Recorder(chain, 'borrowing', 2, 'CPOOL', where).has('x'), false);
});

test("Blend's auction curve: the lot grows 0.5 percent a block to 200, the bid falls the same way from 200 to 400", () => {
  assert.equal(lotMod(0), 0);
  assert.equal(lotMod(100), 0.5);
  assert.equal(lotMod(200), 1);
  assert.equal(lotMod(399), 1);
  assert.equal(bidMod(0), 1);
  assert.equal(bidMod(200), 1);
  assert.equal(bidMod(300), 0.5);
  assert.ok(Math.abs(bidMod(390) - 0.05) < 1e-9);
  assert.equal(bidMod(400), 0);
  assert.equal(bidMod(900), 0);
});

test('borrow rate: the curve of the reserve configuration, as the chain showed it (173 percent at 98.9 percent utilization)', () => {
  const config = { index: 0, max_util: 9_900_000, util: 7_500_000, r_base: 100_000, r_one: 500_000, r_two: 5_000_000, r_three: 15_000_000 };
  assert.ok(Math.abs(borrowRate(0.75, config, 10_000_000n) - 0.06) < 1e-9, 'at the target: base plus the first slope');
  assert.ok(Math.abs(borrowRate(0.95, config, 10_000_000n) - 0.56) < 1e-9, 'at 95 percent: base plus both slopes');
  const near = borrowRate(0.9891, config, 10_000_000n);
  assert.ok(near > 1.7 && near < 1.76, `near the limit the rate is ${near}`);
  assert.ok(Math.abs(borrowRate(0.5, config, 20_000_000n) - 2 * borrowRate(0.5, config, 10_000_000n)) < 1e-9, 'the modifier scales it');
});

test('divergence carries both numbers, and the printing helpers behave', () => {
  const d = new Divergence('bad debt', '10000', '9000');
  assert.match(d.message, /model 10000, chain 9000/);
  assert.equal(d.what, 'bad debt');
  assert.equal(fmt(12_345_678_900n), '1,234.57');
  assert.equal(json({ a: 5n }).includes('"5"'), true);
});

test('keeper stack filter: only stack1 or stack2, or nothing', () => {
  assert.equal(stackFilter([]), undefined);
  assert.equal(stackFilter(['--stack', 'stack2']), 'stack2');
  assert.throws(() => stackFilter(['--stack', 'both']), /stack1 or stack2/);
  assert.throws(() => stackFilter(['--stack']), /stack1 or stack2/);
});

test('market swaps only ever move a Stack 2 market', async () => {
  const ctx = { stack2: { markets: { collateral: 'CCOL', stable: 'CSTABLE' } }, tokens: {} } as unknown as Stack2Context;
  await assert.rejects(swapMarketTo(ctx, Keypair.random(), 'CSTACK1MARKET', 'PCOL', 2), /only moves the Stack 2 market of the token/);
  await assert.rejects(swapMarketTo(ctx, Keypair.random(), 'CSTABLE', 'PCOL', 2), /only moves the Stack 2 market of the token/, 'the stable market is not the PCOL market');
});

test('pristine check: any supply or debt, or a status other than Active, refuses the run', async () => {
  const make = (bSupply: bigint, dSupply: bigint, status: number): Stack2Context =>
    ({
      run: 9,
      viewer: 'GV',
      pool: { id: StrKey.encodeContract(Buffer.alloc(32, 1)) },
      tokens: { PUSDC: StrKey.encodeContract(Buffer.alloc(32, 2)), PCOL: StrKey.encodeContract(Buffer.alloc(32, 3)) },
      chain: { view: async (_v: string, _c: string, fn: string) => (fn === 'get_reserve' ? { config: { index: 0, max_util: 9_900_000, util: 0, r_base: 0, r_one: 0, r_two: 0, r_three: 0 }, data: { b_rate: 10n ** 12n, d_rate: 10n ** 12n, ir_mod: 10_000_000n, b_supply: bSupply, d_supply: dSupply } } : { status }) },
    }) as unknown as Stack2Context;
  await requirePristine(make(0n, 0n, 0));
  await assert.rejects(requirePristine(make(1n, 0n, 0)), /fresh pool/);
  await assert.rejects(requirePristine(make(0n, 1n, 0)), /fresh pool/);
  await assert.rejects(requirePristine(make(0n, 0n, 2)), /not Active/);
});
