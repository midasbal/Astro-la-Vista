import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { SimulationError } from '../src/chain.ts';
import type { Chain } from '../src/chain.ts';
import { REQ, request } from '../src/blend.ts';
import { WARNING_LINE, acceptedExit, alarmOf, armedOf, backstopCheck, backstopThreshold, borrowRate, canSupply, findExitRule, findExitRuleAmong, inScope, positionOf, readWallet, reserveStats, statusOf, verdictOf } from '../src/readers.ts';
import type { ReadContext } from '../src/readers.ts';

const VIEWER = 'GDHAIQG7NOPEWMNFGE3JG3WISL5LI5LBUOQHMJV3FDVLFUKJ5QSEMN27';
const POLICY = 'CCDTFNIEHNBDW3JYXZ54SZHSVGHMZVVWM57VQRJPZOGF6M6DS4BBWPED';
const BACKSTOP = 'CBGSFY6NR5TSCQJH5EGVMCFTHLZBCAO7YPIW426WSD46V3TESPA3U6DI';
const POOL = 'CDHBLO2BSYTP2E43RNG5ZJBU4KSS7YUZMUWGP6S4FSUS5CYRUWMS2W5Z';
const ASSET = 'CBBHBP5V4UVP6NID2PM3Q425F5743G5XZF56IM7UCJJJK5LURFORDNLX';
const WALLET = 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU';

interface Call {
  contract: string;
  fn: string;
  args: unknown[];
}

/** A chain whose views answer from a table of already decoded values, and that records every call. */
function stub(answers: Record<string, unknown | ((args: unknown[]) => unknown)>, exists = true): { ctx: ReadContext; calls: Call[] } {
  const calls: Call[] = [];
  const chain = {
    view: async (_viewer: string, contract: string, fn: string, args: xdr.ScVal[] = []) => {
      const decoded = args.map((arg) => scValToNative(arg));
      calls.push({ contract, fn, args: decoded });
      const answer = answers[`${contract}.${fn}`] ?? answers[fn];
      if (answer === undefined) throw new Error(`no answer for ${fn}`);
      return typeof answer === 'function' ? (answer as (a: unknown[]) => unknown)(decoded) : answer;
    },
    contractExists: async () => exists,
  } as unknown as Chain;
  return { ctx: { chain, viewer: VIEWER, policy: POLICY, backstop: BACKSTOP }, calls };
}

const reserve = {
  config: { index: 1, max_util: 9_500_000, util: 7_500_000, r_base: 100_000, r_one: 500_000, r_two: 5_000_000, r_three: 15_000_000 },
  data: { b_rate: 1_100_000_000_000n, d_rate: 1_200_000_000_000n, ir_mod: 10_000_000n, b_supply: 1_000_000_000n, d_supply: 500_000_000n },
};

test('alarm, status and armed are read from the policy by wallet and rule, and returned as the policy gave them', async () => {
  const { ctx, calls } = stub({ alarm: 3, status: { reason: 3, threshold: 5n }, armed: { pool: POOL, level: 0 } });
  assert.equal(await alarmOf(ctx, WALLET, 2), 3);
  assert.equal((await statusOf(ctx, WALLET, 2)).reason, 3);
  assert.equal((await armedOf(ctx, WALLET, 2)).pool, POOL);
  assert.deepEqual(calls.map((c) => [c.contract, c.fn, c.args]), [[POLICY, 'alarm', [WALLET, 2]], [POLICY, 'status', [WALLET, 2]], [POLICY, 'armed', [WALLET, 2]]]);
});

test('verdictOf asks exit_verdict about the exact withdrawal, and returns the number as is', async () => {
  const { ctx, calls } = stub({ exit_verdict: 10 });
  assert.equal(await verdictOf(ctx, WALLET, 4, POOL, [request(REQ.withdraw, ASSET, 99n)]), 10);
  const call = calls[0]!;
  assert.equal(call.fn, 'exit_verdict');
  const [account, rule, contract, fn, args] = call.args as [string, number, string, string, unknown[]];
  assert.deepEqual([account, rule, contract, fn], [WALLET, 4, POOL, 'submit']);
  assert.deepEqual(args.slice(0, 3), [WALLET, WALLET, WALLET]);
  assert.deepEqual(args[3], [{ address: ASSET, amount: 99n, request_type: 1 }]);
});

test('reserve stats from a fixed decoded reserve', async () => {
  const { ctx } = stub({ get_reserve: reserve });
  const stats = await reserveStats(ctx, POOL, ASSET);
  assert.equal(stats.supplied, 1_100_000_000n);
  assert.equal(stats.borrowed, 600_000_000n);
  assert.equal(stats.free, 500_000_000n);
  assert.ok(Math.abs(stats.utilization - 600 / 1100) < 1e-12);
  // maximum 95 percent: supplied must stay at or above borrowed / 0.95
  assert.equal(stats.withdrawable, 1_100_000_000n - BigInt(Math.ceil(600_000_000 / 0.95)));
  assert.equal(stats.indexInPool, 1);
});

test('the borrow rate follows the curve at the target, in the middle and above the knee', () => {
  const config = reserve.config;
  assert.ok(Math.abs(borrowRate(0.75, config, 10_000_000n) - 0.06) < 1e-9);
  assert.ok(Math.abs(borrowRate(0, config, 10_000_000n) - 0.01) < 1e-9);
  assert.ok(borrowRate(0.99, config, 10_000_000n) > borrowRate(0.95, config, 10_000_000n));
  assert.ok(Math.abs(borrowRate(0.75, config, 20_000_000n) - 0.12) < 1e-9);
});

test('position value is the b tokens at the b rate', async () => {
  const { ctx } = stub({ get_reserve: reserve, get_positions: { supply: new Map([[1, 200_000_000n]]), collateral: new Map(), liabilities: new Map() } });
  const found = await positionOf(ctx, POOL, WALLET, ASSET);
  assert.equal(found.bTokens, 200_000_000n);
  assert.equal(found.value, 220_000_000n);
});

test('backstop threshold: the recorded values, and the check against the warning line', async () => {
  assert.equal(backstopThreshold(20_000_000_000_000n, 125_000_000_000n), 200_000_000_000n);
  assert.equal(backstopThreshold(0n, 125_000_000_000n), 0n);
  const above = stub({ pool_data: { blnd: 20_000_000_000_000n, usdc: 125_000_000_000n, q4w_pct: 0n, tokens: 5n } });
  const high = await backstopCheck(above.ctx, POOL);
  assert.deepEqual([high.threshold, high.aboveLine, high.warningLine], [200_000_000_000n, true, WARNING_LINE]);
  const below = stub({ pool_data: { blnd: 0n, usdc: 0n, q4w_pct: 0n, tokens: 0n } });
  const low = await backstopCheck(below.ctx, POOL);
  assert.deepEqual([low.threshold, low.aboveLine], [0n, false]);
  assert.equal(above.calls[0]!.contract, BACKSTOP);
});

function walletStub(options: { exists?: boolean; balance?: bigint; bTokens?: bigint; ruleOf?: number; alarm?: number }) {
  const rules = options.ruleOf === undefined ? [] : Array.from({ length: options.ruleOf + 1 }, (_, id) => (id === options.ruleOf ? { name: 'exit', context_type: ['CallContract', POOL], policies: [POLICY] } : { name: 'default' }));
  return stub(
    {
      get_context_rules_count: rules.length,
      get_context_rule: (args: unknown[]) => {
        const rule = rules[args[0] as number];
        if (rule === undefined) throw new SimulationError('no such rule');
        return rule;
      },
      balance: options.balance ?? 0n,
      get_reserve: reserve,
      get_positions: { supply: new Map(options.bTokens ? [[1, options.bTokens]] : []), collateral: new Map(), liabilities: new Map() },
      alarm: options.alarm ?? 0,
    },
    options.exists ?? true,
  );
}

test('wallet states, in the order a person meets them', async () => {
  const params = { pool: POOL, asset: ASSET };
  assert.equal((await readWallet(walletStub({ exists: false }).ctx, WALLET, params)).state, 'no-wallet');
  assert.equal((await readWallet(walletStub({}).ctx, WALLET, params)).state, 'created');
  assert.equal((await readWallet(walletStub({ balance: 5n }).ctx, WALLET, params)).state, 'funded');
  assert.equal((await readWallet(walletStub({ bTokens: 5n }).ctx, WALLET, params)).state, 'supplied');
  const armed = await readWallet(walletStub({ bTokens: 5n, ruleOf: 2, alarm: 0 }).ctx, WALLET, params);
  assert.deepEqual([armed.state, armed.rule, armed.alarm], ['armed', 2, 0]);
  const alarmed = await readWallet(walletStub({ bTokens: 5n, ruleOf: 2, alarm: 4 }).ctx, WALLET, params);
  assert.deepEqual([alarmed.state, alarmed.alarm], ['alarm', 4]);
  assert.equal(canSupply(armed), true);
  assert.equal(canSupply(alarmed), false);
  assert.equal(canSupply(await readWallet(walletStub({ exists: false }).ctx, WALLET, params)), false);
});

test('the exit rule is found after many re-arms, when the live ids are far above the live count', async () => {
  const live = new Map<number, unknown>([[0, { name: 'default' }], [57, { name: 'exit', context_type: ['CallContract', POOL], policies: [POLICY] }]]);
  const { ctx } = stub({
    get_context_rules_count: live.size,
    get_context_rule: (args: unknown[]) => {
      const rule = live.get(args[0] as number);
      if (rule === undefined) throw new SimulationError('no such rule');
      return rule;
    },
  });
  assert.equal(await findExitRule(ctx, WALLET, POOL, POLICY), 57);
});

test('the exit rule is found among several pools (the runs of one stack) with the pool it guards, the newest rule winning', async () => {
  const RUN5 = `C${'F'.repeat(54)}7`;
  const live = new Map<number, unknown>([[0, { name: 'default' }], [3, { name: 'exit', context_type: ['CallContract', RUN5], policies: [POLICY] }]]);
  const { ctx } = stub({
    get_context_rules_count: live.size,
    get_context_rule: (args: unknown[]) => {
      const rule = live.get(args[0] as number);
      if (rule === undefined) throw new SimulationError('no such rule');
      return rule;
    },
  });
  assert.deepEqual(await findExitRuleAmong(ctx, WALLET, [POOL, RUN5], POLICY), { rule: 3, pool: RUN5 });
  assert.equal(await findExitRuleAmong(ctx, WALLET, [POOL], POLICY), undefined, 'a rule on another run is not found for this pool alone');
});

test('the exit rule is not found when none matches, and the walk stops once every live rule was seen', async () => {
  const { ctx, calls } = stub({ get_context_rules_count: 2, get_context_rule: (args: unknown[]) => (args[0] === 0 || args[0] === 1 ? { name: 'default' } : (() => { throw new SimulationError('none'); })()) });
  assert.equal(await findExitRule(ctx, WALLET, POOL, POLICY), undefined);
  assert.equal(calls.filter((c) => c.fn === 'get_context_rule').length, 2);
});

test('rules far up the id range are read one id after another, in order, until the live rules are seen', async () => {
  const live = new Map<number, unknown>([[0, { name: 'default' }], [19, { name: 'exit', context_type: ['CallContract', POOL], policies: [POLICY] }]]);
  const { ctx, calls } = stub({
    get_context_rules_count: live.size,
    get_context_rule: (args: unknown[]) => {
      const rule = live.get(args[0] as number);
      if (rule === undefined) throw new SimulationError('no such rule');
      return rule;
    },
  });
  assert.equal(await findExitRule(ctx, WALLET, POOL, POLICY), 19);
  assert.deepEqual(calls.filter((c) => c.fn === 'get_context_rule').map((c) => c.args[0]), Array.from({ length: 20 }, (_, i) => i));
});

test('withdrawable is exact in integers, also for very large pools', async () => {
  const big = { ...reserve, data: { ...reserve.data, b_supply: 2_000_000_000_000_000_000n, d_supply: 1_000_000_000_000_000_000n } };
  const { ctx } = stub({ get_reserve: big });
  const stats = await reserveStats(ctx, POOL, ASSET);
  const maxRaw = BigInt(Math.round(big.config.max_util));
  assert.equal(stats.withdrawable, stats.supplied - (stats.borrowed * 10_000_000n + maxRaw - 1n) / maxRaw);
});

test('a context made for one stack refuses a pool, an asset or a backstop that is not in it', async () => {
  const own = new Set([POOL, ASSET, BACKSTOP, POLICY]);
  const { ctx } = stub({ pool_data: { blnd: 0n, usdc: 0n, q4w_pct: 0n, tokens: 0n }, get_reserve: reserve, exit_verdict: 0 });
  const scoped: ReadContext = { ...ctx, own };
  const OTHER = 'CAEFT3MENZV7CF4YMXMXXFCSJGVVZP5CWS2IQMMOXKAQRNV7GCUILAPP';
  await assert.rejects(backstopCheck(scoped, OTHER), /not part of this stack/);
  await assert.rejects(readWallet(scoped, WALLET, { pool: OTHER, asset: ASSET }), /not part of this stack/);
  await assert.rejects(readWallet(scoped, WALLET, { pool: POOL, asset: OTHER }), /not part of this stack/);
  await assert.rejects(verdictOf(scoped, WALLET, 1, OTHER, []), /not part of this stack/);
  await assert.rejects(reserveStats(scoped, OTHER, ASSET), /not part of this stack/);
  assert.equal(inScope(scoped, POOL, 'The pool'), POOL);
  // a context with no scope (a script reading anything) is unchanged
  assert.equal(inScope(ctx, OTHER, 'The pool'), OTHER);
});

test('an accepted exit is a ticket only for a verdict of 0, bound to that pool call', async () => {
  const accepted = stub({ exit_verdict: 0 });
  const ticket = await acceptedExit(accepted.ctx, WALLET, 1, POOL, []);
  assert.ok(ticket);
  for (const verdict of [1, 10]) assert.equal(await acceptedExit(stub({ exit_verdict: verdict }).ctx, WALLET, 1, POOL, []), undefined);
});
