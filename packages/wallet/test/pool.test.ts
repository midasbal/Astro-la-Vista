import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, StrKey, nativeToScVal, scValToNative, xdr as xdrValues, type xdr } from '@stellar/stellar-sdk';
import { KNOWN, SimulationError, fmt } from '@astro/chain';
import type { Chain, StackConfig, TxSource } from '@astro/chain';
import { EXIT_DUST, EXIT_MAX_ROUNDS, LEVELS, readLastExit, nextExitRound, ownerMax, backstopWarning, defaultSymbol, observeReserves, planArming, planWithdraw, policyRefusal, prepareArming, prepareDisarm, prepareRearm, prepareRemoval, prepareWithdraw, readPoolStatus, readRule, reserveAsset, suppliedSymbols } from '../src/pool.ts';
import type { PoolEnv } from '../src/pool.ts';
import { parseAmount } from '../src/flows.ts';
import { backstopDetails, backstopSentence, overMaxText, priceNote } from '../src/pool.ts';
import type { SmartWallet } from '../src/smart-wallet.ts';

const c = (n: number): string => StrKey.encodeContract(Buffer.alloc(32, n));
const POOL = c(11);
const BACKSTOP = c(12);
const POLICY = c(13);
const OBSERVER = c(14);
const HELPER = c(15);
const XLM = c(16);
const TOK = c(17);
const THIRD = c(18);
const WALLET = c(30);

const stack1: StackConfig = {
  id: 'stack1',
  label: 'one',
  pool: POOL,
  backstop: BACKSTOP,
  policy: POLICY,
  observer: OBSERVER,
  helper: HELPER,
  assets: { XLM, TOK, THIRD },
  reserves: [
    { asset: XLM, index: 0 },
    { asset: TOK, index: 1 },
  ],
};
const stack2: StackConfig = { id: 'stack2', label: 'two', pool: c(21), backstop: c(22), policy: c(23), observer: c(24), helper: HELPER, assets: { PUSDC: c(25) }, reserves: [{ asset: c(25), index: 0 }] };

interface World {
  balances: Map<string, bigint>;
  /** Wallet supply by reserve index, in b tokens (the rate is 1). */
  supply: Map<number, bigint>;
  rules: Map<number, unknown>;
  alarm: number;
  verdict: number;
  backstopBlnd: bigint;
  borrowedRaw: bigint;
  exists: boolean;
}

const world = (): World => ({ balances: new Map([[XLM, 500n * 10_000_000n], [TOK, 0n]]), supply: new Map(), rules: new Map(), alarm: 0, verdict: 1, backstopBlnd: 1_000_000n * 10_000_000n, borrowedRaw: 500n * 10_000_000n, exists: true });

const exitRule = (id: number) => ({ id, name: 'exit', context_type: ['CallContract', POOL], policies: [POLICY] });

function make(w: World) {
  const sent: Array<{ contract: string; fn: string; options: Record<string, unknown> }> = [];
  const order: string[] = [];
  const chain = {
    network: { passphrase: 'x' },
    contractExists: async () => w.exists,
    wasmHashOf: async () => (w.exists ? KNOWN.accountWasmHash : undefined),
    invoke: async (_s: TxSource, contract: string, fn: string, _args: unknown[], options: Record<string, unknown>) => {
      sent.push({ contract, fn, options });
      order.push(`invoke:${fn}`);
      return { hash: `hash${sent.length}`, ledger: 5, feeCharged: 7300 };
    },
    view: async (_v: string, contract: string, fn: string, args: unknown[] = []) => {
      if (fn === 'balance') return w.balances.get(contract) ?? 0n;
      if (fn === 'get_positions') return { supply: w.supply, collateral: new Map(), liabilities: new Map() };
      if (fn === 'get_reserve') {
        return {
          config: { index: 0, max_util: 9_000_000, util: 0, r_base: 0, r_one: 0, r_two: 0, r_three: 0 },
          data: { b_rate: 10n ** 12n, d_rate: 10n ** 12n, ir_mod: 10_000_000n, b_supply: 1000n * 10_000_000n, d_supply: w.borrowedRaw },
        };
      }
      if (fn === 'get_context_rules_count') return w.rules.size + 1;
      if (fn === 'get_context_rule') {
        const id = Number(scValToNative(args[0] as xdr.ScVal));
        const rule = id === 0 ? { id: 0, name: 'multisig', context_type: ['Default'], policies: [] } : w.rules.get(id);
        if (rule === undefined) throw new SimulationError('missing');
        return rule;
      }
      if (fn === 'armed') return { pool: POOL, oracle: c(40), level: 0, armed_ledger: 99, tokens_anchor: 1n, pool_decimals: 7, watch: [], guarded: [XLM] };
      if (fn === 'alarm') return w.alarm;
      if (fn === 'pool_data') return { blnd: w.backstopBlnd, usdc: w.backstopBlnd, q4w_pct: 0n, tokens: 5n };
      if (fn === 'status') {
        return {
          reason: w.alarm,
          queued_pct: 0n,
          queue_limit: 1n,
          tokens: 5n,
          tokens_anchor: 5n,
          tokens_floor: 1n,
          threshold: 123_000_000_000n,
          threshold_after: 123_000_000_000n,
          warning_line: 30_000_000_000n,
          debt_value: 0n,
          pool_debt_fresh: false,
          pool_debt_complete: false,
          losses: [],
          assets: [{ asset: XLM, anchor: 1_000_000n, price: 1_010_000n, price_age: 12n, oracle_failed: false, upper: 1_500_000n, lower: 700_000n }],
        };
      }
      if (fn === 'exit_verdict') return w.verdict;
      throw new Error(`unexpected view ${fn}`);
    },
  } as unknown as Chain;
  const prepared: Array<{ contract: string; fn: string; rules: unknown; passkey: boolean; options: Record<string, unknown> }> = [];
  const wallet = {
    address: WALLET,
    prepareCall: async (_s: TxSource, contract: string, fn: string, _args: unknown[], rules: unknown, passkey: boolean, options: Record<string, unknown>) => {
      order.push(`prepare:${fn}`);
      prepared.push({ contract, fn, rules, passkey, options });
      return { label: String(options['label']), fee: 500_000, cap: 12_000_000, prompts: 1, confirm: async () => ({}) as never };
    },
  } as unknown as SmartWallet;
  const payer = Keypair.random() as TxSource;
  const env: PoolEnv = { chain, payer, stack: stack1, stacks: [stack1, stack2] };
  return { env, wallet, sent, prepared, order };
}

const UNIT = 10_000_000n;

test('arming: each guarded reserve is observed as its own transaction first, with no passkey, and only then is the helper call prepared', async () => {
  const w = world();
  w.supply.set(1, 5n * UNIT); // the wallet already holds the other reserve: it is watched too
  const { env, wallet, sent, prepared, order } = make(w);
  const result = await prepareArming(env, wallet, { symbol: 'XLM', amount: 100n * UNIT, level: 0 });
  assert.deepEqual(result.plan.guarded, [XLM, TOK]);
  assert.deepEqual(order, ['invoke:observe', 'invoke:observe', 'prepare:supply_and_arm']);
  assert.ok(sent.every((tx) => tx.contract === OBSERVER && tx.options['flow'] === 'observation'));
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0]?.contract, HELPER);
  assert.equal(prepared[0]?.fn, 'supply_and_arm');
  assert.equal(prepared[0]?.options['flow'], 'arming');
  assert.equal(prepared[0]?.passkey, true);
  // no ceiling is passed in: the flow has the library's
  assert.equal(prepared[0]?.options['maxFee'], undefined);
  assert.equal(result.observed.length, 2);
});

test('arming refuses in plain words before anything is observed or sent', async () => {
  const cases: Array<[string, (w: World) => void, { symbol: string; amount: bigint; level: number }, RegExp]> = [
    ['not enough', () => undefined, { symbol: 'XLM', amount: 600n * UNIT, level: 0 }, /holds 500\.0000 XLM and cannot supply 600\.0000/],
    ['none of that asset', () => undefined, { symbol: 'TOK', amount: UNIT, level: 0 }, /holds 0\.0000 TOK/],
    ['zero', () => undefined, { symbol: 'XLM', amount: 0n, level: 0 }, /more than 0/],
    ['bad level', () => undefined, { symbol: 'XLM', amount: UNIT, level: 5 }, /Standard or Cautious/],
    ['already armed', (w) => w.rules.set(1, exitRule(1)), { symbol: 'XLM', amount: UNIT, level: 0 }, /already armed on this pool \(rule 1\)/],
    ['no wallet', (w) => (w.exists = false), { symbol: 'XLM', amount: UNIT, level: 0 }, /no wallet/],
    ['unknown asset', () => undefined, { symbol: 'NOPE', amount: UNIT, level: 0 }, /no asset NOPE/],
  ];
  for (const [name, setup, params, expected] of cases) {
    const w = world();
    setup(w);
    const { env, wallet, sent, prepared } = make(w);
    await assert.rejects(prepareArming(env, wallet, params), expected, name);
    assert.equal(sent.length, 0, `${name}: nothing observed`);
    assert.equal(prepared.length, 0, `${name}: nothing prepared`);
  }
});

test('the backstop warning shows under the warning line and not above it', async () => {
  const small = world();
  small.backstopBlnd = 10n * UNIT;
  const plan = await planArming(make(small).env, WALLET, { symbol: 'XLM', amount: UNIT, level: 0 });
  assert.match(plan.warning ?? '', /small backstop/);
  assert.doesNotMatch(plan.warning ?? '', /\d\d|\.\d/);
  assert.equal(backstopWarning({ ...plan.backstop, threshold: plan.backstop.warningLine + 1n }), undefined);
  const big = await planArming(make(world()).env, WALLET, { symbol: 'XLM', amount: UNIT, level: 0 });
  assert.equal(big.warning, undefined);
});

test('a refusal by the policy is said in words; the same number from another contract is not taken for it', () => {
  const raised = (contract: string, code: number) => new SimulationError(`HostError: Error(Contract, #${code})`, undefined, [{ contract, code }]);
  assert.match(policyRefusal(raised(POLICY, 10), POLICY) ?? '', /An alarm is already on/);
  assert.equal(policyRefusal(raised(c(77), 10), POLICY), undefined);
  assert.equal(policyRefusal(new SimulationError('HostError: Error(Contract, #10)'), POLICY), undefined);
  assert.equal(policyRefusal(new Error('x'), POLICY), undefined);
  // a number the policy only passed on (the first error came from another contract) is not the policy's refusal
  const passed = new SimulationError('HostError: Error(Contract, #4)', undefined, [{ contract: OBSERVER, code: 4 }, { contract: POLICY, code: 4 }]);
  assert.equal(policyRefusal(passed, POLICY), undefined);
});

test('a policy refusal reaches the person as plain words, and nothing was signed', async () => {
  const w = world();
  const { env, wallet } = make(w);
  wallet.prepareCall = async () => {
    throw new SimulationError('HostError: Error(Contract, #10)', undefined, [{ contract: POLICY, code: 10 }]);
  };
  await assert.rejects(prepareArming(env, wallet, { symbol: 'XLM', amount: UNIT, level: 0 }), /policy refused: An alarm is already on.*Nothing was signed/);
});

test('rule 0 can never be removed from the page; disarm removes the exit rule only, with the basic ceiling', async () => {
  const w = world();
  const { env, wallet, prepared } = make(w);
  for (const bad of [0, -1, 1.5, Number.NaN]) await assert.rejects(prepareRemoval(env, wallet, bad), /Rule 0/, String(bad));
  assert.equal(prepared.length, 0);
  await assert.rejects(prepareDisarm(env, wallet), /no exit rule/);
  w.rules.set(3, exitRule(3));
  const result = await prepareDisarm(env, wallet);
  assert.equal(result.rule, 3);
  assert.equal(prepared[0]?.fn, 'remove_context_rule');
  assert.equal(prepared[0]?.contract, WALLET);
  assert.equal(prepared[0]?.options['flow'], 'basic');
});

test('re-arm needs a rule, refuses while an alarm is on, observes first and uses the arming ceiling', async () => {
  const w = world();
  const { env, wallet, prepared, order } = make(w);
  await assert.rejects(prepareRearm(env, wallet, undefined), /no exit rule/);
  w.rules.set(2, exitRule(2));
  w.alarm = 4;
  await assert.rejects(prepareRearm(env, wallet, undefined), /An alarm is on/);
  assert.equal(order.length, 0);
  w.alarm = 0;
  const result = await prepareRearm(env, wallet, 1);
  assert.equal(result.oldRule, 2);
  assert.deepEqual(order, ['invoke:observe', 'prepare:rearm']);
  assert.equal(prepared[0]?.options['flow'], 'arming');
});

test('a withdrawal never asks for more than Blend allows: a partial one is a normal outcome, above the limit is refused in words', async () => {
  const w = world();
  w.supply.set(0, 600n * UNIT); // more than the pool can pay out at 500 borrowed of 1,000 with a 90 percent limit
  const { env, wallet, prepared } = make(w);
  const plan = await planWithdraw(env, WALLET, 'XLM');
  assert.ok(plan.partial && plan.amount === plan.max && plan.max < plan.position);
  assert.equal(plan.max, plan.withdrawable - 2n - plan.withdrawable / 500n);
  await assert.rejects(planWithdraw(env, WALLET, 'XLM', plan.max + 1n), new RegExp(`At most ${fmt(plan.max, 4)} XLM can be withdrawn now: your position is .*the pool's limit holds back the rest`));
  await assert.rejects(planWithdraw(env, WALLET, 'XLM', 0n), /more than 0/);
  const done = await prepareWithdraw(env, wallet, 'XLM', 10n * UNIT);
  assert.equal(done.plan.partial, true);
  assert.equal(prepared[0]?.contract, POOL);
  assert.equal(prepared[0]?.fn, 'submit');
  assert.equal(prepared[0]?.options['flow'], 'basic');
  // a position that fits is withdrawn whole
  w.supply.set(0, 100n * UNIT);
  assert.equal((await planWithdraw(env, WALLET, 'XLM')).partial, false);
  w.supply.set(0, 0n);
  await assert.rejects(planWithdraw(env, WALLET, 'XLM'), /nothing supplied/);
  w.supply.set(0, 100n * UNIT);
  w.borrowedRaw = 900n * UNIT;
  await assert.rejects(planWithdraw(env, WALLET, 'XLM'), /Nothing can be withdrawn right now/);
});

test('the symbols supplied are read from the pool, and an amount is parsed strictly', async () => {
  const w = world();
  w.supply.set(1, 3n * UNIT);
  assert.deepEqual(await suppliedSymbols(make(w).env, WALLET), ['TOK']);
  assert.equal(parseAmount('1.5'), 15_000_000n);
  for (const bad of ['', 'abc', '-1', '1e3', '0x10', '1.12345678', 'Infinity']) assert.throws(() => parseAmount(bad), /plain number/, bad);
});

test('an asset that belongs to the other stack is refused, and an asset that is not a reserve is refused', () => {
  const { env } = make(world());
  assert.throws(() => reserveAsset({ ...env, stack: { ...stack1, assets: { ...stack1.assets, BAD: stack2.pool as string } } }, 'BAD'), /belongs to stack2/);
  assert.throws(() => reserveAsset(env, 'THIRD'), /not something this pool takes/);
  assert.equal(reserveAsset(env, 'TOK').index, 1);
  assert.equal(defaultSymbol(stack1), 'XLM');
  assert.equal(defaultSymbol(stack2), 'PUSDC');
  assert.deepEqual(LEVELS.map((l) => l.name), ['Standard', 'Cautious']);
});

test('observations are refused for an asset that is not this stack\'s', async () => {
  const { env, sent } = make(world());
  await assert.rejects(observeReserves(env, [stack2.assets['PUSDC'] as string]), /not part of stack1/);
  assert.equal(sent.length, 0);
});

test('status: a wallet armed on a served run that is not the default shows its real state, and one armed on an unserved run is said so', async () => {
  const w = world();
  w.supply.set(0, 100n * UNIT);
  w.rules.set(1, exitRule(1));
  const { env } = make(w);
  const other = c(60);
  const run = (n: number, pool: string, served: boolean) => ({ run: n, pool, reserves: stack1.reserves, served });
  // the site's default run (4) is another pool; the wallet's rule is on run 5, which is served
  const served: StackConfig = { ...stack1, run: 4, pool: other, runs: [run(4, other, true), run(5, POOL, true)] };
  const seen = await readPoolStatus({ ...env, stack: served }, WALLET);
  assert.equal(seen.run, 5);
  assert.equal(seen.alarm, 0, 'the alarm is read for the own run of the wallet, not shown as not armed');
  assert.equal(seen.armed?.rule, 1);
  assert.equal(seen.unservedRun, undefined);
  // the same rule on a run the bot does not serve
  const unserved: StackConfig = { ...stack1, run: 4, pool: other, runs: [run(4, other, true), run(1, POOL, false)] };
  const not = await readPoolStatus({ ...env, stack: unserved }, WALLET);
  assert.equal(not.armed, undefined);
  assert.equal(not.unservedRun, 1);
});

test('status: every value is read; the verdict text always carries the caveat for 0; no wallet is said plainly', async () => {
  const w = world();
  w.supply.set(0, 100n * UNIT);
  w.rules.set(1, exitRule(1));
  const { env } = make(w);
  w.verdict = 0;
  const open = await readPoolStatus(env, WALLET);
  assert.equal(open.alarm, 0);
  assert.match(open.alarmText ?? '', /No alarm is on/);
  assert.equal(open.watched[0]?.symbol, 'XLM');
  assert.equal(open.watched[0]?.price, 1_010_000n);
  assert.equal(open.armed?.levelName, 'Standard');
  assert.match(open.verdict?.text ?? '', /not a promise that the transaction will succeed/);
  assert.equal(open.status?.threshold, 123_000_000_000n);
  w.verdict = 1;
  assert.match((await readPoolStatus(env, WALLET)).verdict?.text ?? '', /alarm is quiet/);
  w.exists = false;
  const none = await readPoolStatus(env, WALLET);
  assert.equal(none.wallet.exists, false);
  assert.equal(none.armed, undefined);
});

test('the owner margin grows with what is withdrawable; a position that fits is taken whole; a foreign contract is not read as a wallet', async () => {
  assert.equal(ownerMax(10n, 1_000_000n), 10n);
  assert.equal(ownerMax(500_000n, 100_000n), 100_000n - 2n - 200n);
  assert.equal(ownerMax(5n, 1n), 0n);
  const w = world();
  const { env } = make(w);
  const foreign = { ...env, chain: { ...(env.chain as object), wasmHashOf: async () => 'ab'.repeat(32) } as unknown as Chain };
  await assert.rejects(readPoolStatus(foreign, WALLET), /not our wallet code/);
});

test('a wallet whose rules cannot all be read is not taken for an unarmed one, and only the decoded fields match an exit rule', async () => {
  const w = world();
  w.rules.set(1, exitRule(1));
  const { env } = make(w);
  const flaky = { ...env.chain, view: async (v: string, contract: string, fn: string, args: unknown[] = []) => {
    if (fn === 'get_context_rule' && Number(scValToNative(args[0] as xdr.ScVal)) === 1) throw new SimulationError('transient');
    return (env.chain as unknown as { view: (...a: unknown[]) => Promise<unknown> }).view(v, contract, fn, args);
  } } as unknown as Chain;
  await assert.rejects(readRule({ ...env, chain: flaky }, WALLET), /could not be read just now/);
  // text that merely mentions the pool and the policy is not an exit rule
  w.rules.set(1, { id: 1, name: 'note', context_type: ['Default'], policies: [], note: `${POOL} ${POLICY}` });
  assert.equal(await readRule(env, WALLET), undefined);
});

test('the backstop is said calmly, with no numbers in the sentence; the numbers are only in a details line', () => {
  const small = backstopSentence(0n, 30_000_000_000n);
  assert.equal(small.small, true);
  assert.match(small.text, /^This practice pool has a small backstop\. If the pool ever had bad debt, the backstop could not cover much of it, and alarm 6 watches for exactly that\.$/);
  assert.doesNotMatch(small.text, /\d{2}|3,000|0\.00/);
  const large = backstopSentence(40_000_000_000n, 30_000_000_000n);
  assert.deepEqual([large.small, /not close/.test(large.text)], [false, true]);
  assert.equal(backstopSentence(30_000_000_000n, 30_000_000_000n).small, true);
  assert.match(backstopDetails(0n, 30_000_000_000n), /0\.00 against alarm 6's line 3,000\.00/);
});

test('the refusal above the maximum is worded from the numbers: the pool limit is named only when it holds something back', () => {
  const whole = overMaxText(80_000_000n, 80_000_000n, 'XLM');
  assert.match(whole, /Your position is 8\.0000 XLM, so at most 8\.0000 XLM can be withdrawn/);
  assert.doesNotMatch(whole, /limit/);
  const held = overMaxText(50_000_000n, 80_000_000n, 'XLM');
  assert.match(held, /At most 5\.0000 XLM can be withdrawn now: your position is 8\.0000 XLM, and the pool's limit holds back the rest/);
});

test('a stack whose prices come from our own feed says so once; any other stack says nothing', async () => {
  assert.match(priceNote({ ...stack1, adapter: c(50), practiceMarket: c(51) }) ?? '', /follows the real XLM price.*pauses while a visitor's move stands.*alarm 4.*Cautious or Standard/);
  assert.doesNotMatch(priceNote({ ...stack1, adapter: c(50), practiceMarket: c(51) }) ?? '', /kept close/);
  assert.match(priceNote({ ...stack1, id: 'stack2', adapter: c(50) }) ?? '', /do not follow a real market; they move only when someone trades/);
  assert.match(priceNote({ ...stack1, adapter: c(50) }) ?? '', /practice prices/);
  assert.equal(priceNote(stack1), undefined);
  const w = world();
  w.supply.set(0, 100n * UNIT);
  w.rules.set(1, exitRule(1));
  const { env } = make(w);
  assert.equal((await readPoolStatus({ ...env, stack: { ...stack1, adapter: c(50) } }, WALLET)).priceNote !== undefined, true);
  assert.equal((await readPoolStatus(env, WALLET)).priceNote, undefined);
});

test('Exit now: rounds take the owner maximum each time until under the dust line, and it never disarms anything', async () => {
  const w = world();
  w.supply.set(0, 1500n * UNIT);
  const { env, prepared } = make(w);
  let round = 1;
  let took: { amount: bigint; symbol: string } | undefined;
  const lines: string[] = [];
  for (; round < 20; round++) {
    const next = await nextExitRound(env, WALLET, round, took);
    lines.push(next.line);
    if (next.kind !== 'take') {
      assert.equal(next.kind, 'done');
      break;
    }
    assert.equal(next.plan.amount, next.plan.max);
    // what the withdrawal does to the position (the pool's room stays as it is in this world)
    w.supply.set(0, (w.supply.get(0) ?? 0n) - next.plan.amount);
    took = { amount: next.plan.amount, symbol: next.plan.symbol };
  }
  assert.ok(round >= 3, `several rounds (${round})`);
  assert.match(lines[0] as string, /^Round 1: taking out .* of 1,?500\.0000 XLM\./);
  assert.match(lines[1] as string, /^Round 1: .* XLM back in your wallet\. One more prompt to take the rest\. Round 2: taking out/);
  assert.match(lines[lines.length - 1] as string, /Nothing is left in this pool\./);
  assert.equal(prepared.length, 0, 'planning sends and disarms nothing');
});

test('Exit now: a remainder under the dust line ends it, one at the line is another round', async () => {
  const w = world();
  w.supply.set(0, 600n * UNIT);
  const { env } = make(w);
  const first = await nextExitRound(env, WALLET, 1);
  assert.equal(first.kind, 'take');
  const room = first.kind === 'take' ? first.plan.max : 0n;
  w.supply.set(0, room + EXIT_DUST - 1n);
  const under = await nextExitRound(env, WALLET, 1);
  assert.equal(under.kind, 'take');
  w.supply.set(0, EXIT_DUST - 1n);
  assert.equal((await nextExitRound(env, WALLET, 2, { amount: room, symbol: 'XLM' })).kind, 'done');
  w.supply.set(0, EXIT_DUST);
  assert.equal((await nextExitRound(env, WALLET, 2, { amount: room, symbol: 'XLM' })).kind, 'take');
  w.supply.set(0, 0n);
  const none = await nextExitRound(env, WALLET, 1);
  assert.deepEqual([none.kind, none.line], ['done', 'Nothing is supplied in this pool.']);
});

test('Exit now: it stops cleanly when the pool limit lets nothing out, and after the round limit, and says so', async () => {
  const w = world();
  w.supply.set(0, 100n * UNIT);
  w.borrowedRaw = 900n * UNIT; // the pool has lent out almost everything
  const { env } = make(w);
  const stuck = await nextExitRound(env, WALLET, 3, { amount: 5n * UNIT, symbol: 'XLM' });
  assert.equal(stuck.kind, 'stuck');
  assert.match(stuck.line, /^Round 2: 5\.0000 XLM back in your wallet\. The pool's utilization limit lets nothing more out right now: 100\.0000 XLM is still supplied\. Nothing is lost; try again later/);
  w.borrowedRaw = 500n * UNIT;
  const limit = await nextExitRound(env, WALLET, EXIT_MAX_ROUNDS + 1, { amount: UNIT, symbol: 'XLM' });
  assert.equal(limit.kind, 'stuck');
  assert.match(limit.line, new RegExp(`Stopped after ${EXIT_MAX_ROUNDS} rounds with 100\\.0000 XLM still supplied`));
});

test('after an exit the page names the alarm the policy recorded, from the exit event, newest exit last', async () => {
  const w = world();
  const { env } = make(w);
  const events = [
    { ledger: 900, topic: [xdrValues.ScVal.scvSymbol('exit'), nativeToScVal(WALLET, { type: 'address' }), nativeToScVal(1, { type: 'u32' })], value: nativeToScVal({ reason: 4 }) },
    { ledger: 950, topic: [xdrValues.ScVal.scvSymbol('exit'), nativeToScVal(WALLET, { type: 'address' }), nativeToScVal(1, { type: 'u32' })], value: nativeToScVal({ reason: 3 }) },
  ];
  const asked: number[] = [];
  const chain = {
    ...env.chain,
    latestLedger: async () => 1_000,
    server: { getHealth: async () => ({ oldestLedger: 1 }), getEvents: async (request: { startLedger?: number }) => (asked.push(request.startLedger ?? -1), { events: events.filter((e) => e.ledger >= (request.startLedger ?? 0)), cursor: undefined, latestLedger: 1_000 }) },
  } as never;
  const last = await readLastExit({ ...(env as object), chain } as never, WALLET, 100);
  assert.equal(last?.text, 'Exited at ledger 950 under alarm 3: the price feed gave no price.');
  assert.deepEqual([last?.ledger, last?.alarm], [950, 3]);
  assert.deepEqual(asked, [100], 'looks from the ledger the wallet was armed at');
  // armed long ago: the window is two days of ledgers, not the whole life of the rule
  asked.length = 0;
  await readLastExit({ ...(env as object), chain: { ...(chain as object), latestLedger: async () => 100_000 } } as never, WALLET, 5);
  assert.deepEqual(asked, [100_000 - 34_560]);
  // nothing in the window: no sentence
  assert.equal(await readLastExit({ ...(env as object), chain } as never, WALLET, 960), undefined);
});
