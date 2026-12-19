// The readers the bot, the keeper and the scripts use keep the order of requests they had when the replay was recorded: one request at a time, in a
// fixed order, with the same errors. The faster readers the website uses give the same answers; they are separate functions with their own names.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { SimulationError } from '../src/chain.ts';
import type { Chain } from '../src/chain.ts';
import { findExitRule, findExitRuleAmong, findExitRuleAmongFast, findExitRuleFast, positionOf, positionOfFast, readWallet, readWalletFast } from '../src/readers.ts';
import type { ReadContext } from '../src/readers.ts';

const VIEWER = 'GDHAIQG7NOPEWMNFGE3JG3WISL5LI5LBUOQHMJV3FDVLFUKJ5QSEMN27';
const POLICY = 'CCDTFNIEHNBDW3JYXZ54SZHSVGHMZVVWM57VQRJPZOGF6M6DS4BBWPED';
const BACKSTOP = 'CBGSFY6NR5TSCQJH5EGVMCFTHLZBCAO7YPIW426WSD46V3TESPA3U6DI';
const POOL = 'CDHBLO2BSYTP2E43RNG5ZJBU4KSS7YUZMUWGP6S4FSUS5CYRUWMS2W5Z';
const ASSET = 'CBBHBP5V4UVP6NID2PM3Q425F5743G5XZF56IM7UCJJJK5LURFORDNLX';
const WALLET = 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU';

const reserve = {
  config: { index: 1, max_util: 9_500_000, util: 7_500_000, r_base: 100_000, r_one: 500_000, r_two: 5_000_000, r_three: 15_000_000 },
  data: { b_rate: 1_100_000_000_000n, d_rate: 1_200_000_000_000n, ir_mod: 10_000_000n, b_supply: 1_000_000_000n, d_supply: 500_000_000n },
};
const exitRule = { name: 'exit', context_type: ['CallContract', POOL], policies: [POLICY] };

type Answer = unknown | ((args: unknown[]) => unknown);
interface Trace {
  /** Every request in the order it was started: "contract.fn(args)" or "exists" or "balance". */
  started: string[];
  /** The most requests that were in flight at the same moment. */
  peak: number;
}

/** A chain whose every answer takes a few milliseconds, so that requests made together overlap and requests made one after the other do not. */
function slowStub(answers: Record<string, Answer>): { ctx: ReadContext; trace: Trace } {
  const trace: Trace = { started: [], peak: 0 };
  let inFlight = 0;
  const wait = async <T>(label: string, work: () => T): Promise<T> => {
    trace.started.push(label);
    inFlight += 1;
    trace.peak = Math.max(trace.peak, inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 3));
      return work();
    } finally {
      inFlight -= 1;
    }
  };
  const chain = {
    view: (_viewer: string, contract: string, fn: string, args: xdr.ScVal[] = []) => {
      const decoded = args.map((arg) => scValToNative(arg));
      return wait(`${fn}(${decoded.join(',')})`, () => {
        const answer = answers[`${contract}.${fn}`] ?? answers[fn];
        if (answer === undefined) throw new Error(`no answer for ${fn}`);
        return typeof answer === 'function' ? (answer as (a: unknown[]) => unknown)(decoded) : answer;
      });
    },
    contractExists: () => wait('exists', () => true),
  } as unknown as Chain;
  return { ctx: { chain, viewer: VIEWER, policy: POLICY, backstop: BACKSTOP }, trace };
}

const positionAnswers = { get_reserve: reserve, get_positions: { supply: new Map([[1, 200_000_000n]]), collateral: new Map(), liabilities: new Map() } };
const rules = (live: Map<number, unknown>): Record<string, Answer> => ({
  get_context_rules_count: live.size,
  get_context_rule: (args: unknown[]) => {
    const rule = live.get(args[0] as number);
    if (rule === undefined) throw new SimulationError('no such rule');
    return rule;
  },
});

test('positionOf makes its two reads one after the other: the reserve first, then the positions', async () => {
  const { ctx, trace } = slowStub(positionAnswers);
  const found = await positionOf(ctx, POOL, WALLET, ASSET);
  assert.equal(found.value, 220_000_000n);
  assert.equal(trace.peak, 1, 'never two requests at once');
  assert.deepEqual(trace.started.map((s) => s.split('(')[0]), ['get_reserve', 'get_positions']);
});

test('positionOf asks for no positions when the reserve cannot be read, and gives the reserve\'s error', async () => {
  const { ctx, trace } = slowStub({ get_reserve: () => { throw new SimulationError('reserve failed'); }, get_positions: () => { throw new SimulationError('positions failed'); } });
  await assert.rejects(positionOf(ctx, POOL, WALLET, ASSET), /reserve failed/);
  assert.ok(!trace.started.some((s) => s.startsWith('get_positions')), 'the positions are never requested');
});

test('findExitRuleAmong and findExitRule walk the ids one at a time in order: 0, 1, 2 ... until every live rule has been seen', async () => {
  const live = new Map<number, unknown>([[0, { name: 'default' }], [11, exitRule]]);
  const { ctx, trace } = slowStub(rules(live));
  assert.deepEqual(await findExitRuleAmong(ctx, WALLET, [POOL], POLICY), { rule: 11, pool: POOL });
  assert.equal(trace.peak, 1);
  assert.deepEqual(trace.started, ['get_context_rules_count()', ...Array.from({ length: 12 }, (_, i) => `get_context_rule(${i})`)]);
  const second = slowStub(rules(live));
  assert.equal(await findExitRule(second.ctx, WALLET, POOL, POLICY), 11);
  assert.deepEqual(second.trace.started, trace.started);
});

test('readWallet reads in its fixed order, one request at a time', async () => {
  const live = new Map<number, unknown>([[0, { name: 'default' }], [1, exitRule]]);
  const { ctx, trace } = slowStub({ ...positionAnswers, ...rules(live), balance: 5n, alarm: 0 });
  // the token balance goes through the token contract; this stub answers any `balance` view
  await readWallet(ctx, WALLET, { pool: POOL, asset: ASSET }).catch(() => undefined);
  assert.equal(trace.peak, 1, 'never two requests at once');
  const names = trace.started.map((s) => s.split('(')[0]);
  assert.ok(names.indexOf('get_reserve') < names.indexOf('get_positions') && names.indexOf('get_positions') < names.indexOf('get_context_rules_count'), 'the position is read before the rules');
});

test('the fast readers give the same answers as the original ones, and they read together', async () => {
  const live = new Map<number, unknown>([[0, { name: 'default' }], [19, exitRule]]);
  const original = slowStub({ ...positionAnswers, ...rules(live) });
  const fast = slowStub({ ...positionAnswers, ...rules(live) });
  assert.deepEqual(await positionOfFast(fast.ctx, POOL, WALLET, ASSET), await positionOf(original.ctx, POOL, WALLET, ASSET));
  assert.ok(fast.trace.peak >= 2, 'the reserve and the positions are in flight together');
  const a = slowStub(rules(live));
  const b = slowStub(rules(live));
  assert.deepEqual(await findExitRuleAmongFast(a.ctx, WALLET, [POOL], POLICY), await findExitRuleAmong(b.ctx, WALLET, [POOL], POLICY));
  assert.equal(a.trace.started.filter((s) => s.startsWith('get_context_rule(')).length, 24, 'three steps of eight');
  assert.ok(a.trace.peak >= 8);
  assert.equal(await findExitRuleFast(slowStub(rules(live)).ctx, WALLET, POOL, POLICY), 19);
});

test('the fast reader of a wallet keeps the original\'s answers, including errors for a wallet with too many rules', async () => {
  const many = new Map<number, unknown>(Array.from({ length: 60 }, (_, i) => [i, { name: 'default' }] as [number, unknown]));
  await assert.rejects(findExitRuleAmong(slowStub(rules(many)).ctx, WALLET, [POOL], POLICY), /too many rules/);
  await assert.rejects(findExitRuleAmongFast(slowStub(rules(many)).ctx, WALLET, [POOL], POLICY), /too many rules/);
  const lost = slowStub({ get_context_rules_count: 3, get_context_rule: (args: unknown[]) => (args[0] === 0 ? { name: 'default' } : (() => { throw new SimulationError('gone'); })()) });
  await assert.rejects(findExitRuleAmong(lost.ctx, WALLET, [POOL], POLICY), /could not be read just now/);
  const lostFast = slowStub({ get_context_rules_count: 3, get_context_rule: (args: unknown[]) => (args[0] === 0 ? { name: 'default' } : (() => { throw new SimulationError('gone'); })()) });
  await assert.rejects(findExitRuleAmongFast(lostFast.ctx, WALLET, [POOL], POLICY), /could not be read just now/);
  // exported for the website's reads
  assert.equal(typeof readWalletFast, 'function');
});
