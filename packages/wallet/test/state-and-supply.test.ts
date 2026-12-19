// What /w and the status page read and say: the holdings are read again after funds arrive, a snapshot's reads are made together, dust is not a position,
// "Supply more" is offered only where it is right and is worded from the state, and a stale line or answer is never shown as current.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, StrKey, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { KNOWN, SimulationError } from '@astro/chain';
import type { Chain, StackConfig, TxSource } from '@astro/chain';
import { EXIT_DUST, SUPPLY_MORE_TEXT, loadPoolState, planSupply, prepareRearm, prepareSupply, readPoolState, supplyMoreOffer, suppliedPositions } from '../src/pool.ts';
import type { PoolEnv, PoolStatus, RuleFound } from '../src/pool.ts';
import { answerIsCurrent, askKey } from '../src/stranger-ask.ts';
import { armedStateOf, practiceNext, resultStillTrue } from '../src/messages.ts';
import type { SmartWallet } from '../src/smart-wallet.ts';

const c = (n: number): string => StrKey.encodeContract(Buffer.alloc(32, n));
const POOL = c(11);
const POLICY = c(13);
const HELPER = c(15);
const XLM = c(16);
const TOK = c(17);
const WALLET = c(30);
const UNIT = 10_000_000n;

const stack: StackConfig = {
  id: 'stack1',
  label: 'one',
  pool: POOL,
  backstop: c(12),
  policy: POLICY,
  observer: c(14),
  helper: HELPER,
  assets: { XLM, TOK },
  reserves: [
    { asset: XLM, index: 0 },
    { asset: TOK, index: 1 },
  ],
};

interface World {
  balances: Map<string, bigint>;
  supply: Map<number, bigint>;
  rules: Map<number, unknown>;
  alarm: number;
}

function make(w: World) {
  let pending = 0;
  let peak = 0;
  const chain = {
    network: { passphrase: 'x' },
    contractExists: async () => true,
    wasmHashOf: async () => KNOWN.accountWasmHash,
    view: async (_v: string, contract: string, fn: string, args: unknown[] = []) => {
      pending += 1;
      peak = Math.max(peak, pending);
      await new Promise((resolve) => setTimeout(resolve, 2));
      pending -= 1;
      if (fn === 'balance') return w.balances.get(contract) ?? 0n;
      if (fn === 'get_positions') return { supply: w.supply, collateral: new Map(), liabilities: new Map() };
      if (fn === 'get_reserve') {
        return { config: { index: 0, max_util: 9_000_000, util: 0, r_base: 0, r_one: 0, r_two: 0, r_three: 0 }, data: { b_rate: 10n ** 12n, d_rate: 10n ** 12n, ir_mod: 10_000_000n, b_supply: 1000n * UNIT, d_supply: 0n } };
      }
      if (fn === 'get_context_rules_count') return w.rules.size + 1;
      if (fn === 'get_context_rule') {
        const id = Number(scValToNative(args[0] as xdr.ScVal));
        const rule = id === 0 ? { id: 0, name: 'multisig', context_type: ['Default'], policies: [] } : w.rules.get(id);
        if (rule === undefined) throw new SimulationError('missing');
        return rule;
      }
      if (fn === 'armed') return { pool: POOL, oracle: c(40), level: 1, armed_ledger: 99, tokens_anchor: 1n, pool_decimals: 7, watch: [], guarded: [XLM] };
      if (fn === 'alarm') return w.alarm;
      if (fn === 'pool_data') return { blnd: 1_000_000n * UNIT, usdc: 1_000_000n * UNIT, q4w_pct: 0n, tokens: 5n };
      throw new Error(`unexpected view ${fn}`);
    },
  } as unknown as Chain;
  const prepared: Array<{ contract: string; fn: string; args: unknown[]; options: Record<string, unknown> }> = [];
  const wallet = {
    address: WALLET,
    prepareCall: async (_s: TxSource, contract: string, fn: string, args: unknown[], _rules: unknown, _passkey: boolean, options: Record<string, unknown>) => {
      prepared.push({ contract, fn, args, options });
      return { label: String(options['label']), fee: 500_000, cap: 12_000_000, prompts: 1, confirm: async () => ({}) as never };
    },
  } as unknown as SmartWallet;
  const env: PoolEnv = { chain, payer: Keypair.random() as TxSource, stack, stacks: [stack] };
  return { env, wallet, prepared, peak: () => peak, sent: [] as string[] };
}

const exitRule = { id: 1, name: 'exit', context_type: ['CallContract', POOL], policies: [POLICY] };
const world = (): World => ({ balances: new Map([[XLM, 0n], [TOK, 0n]]), supply: new Map(), rules: new Map(), alarm: 0 });

test('the holdings are read again after funds arrive: the same read shows what the wallet holds now, so the asset list is not left empty', async () => {
  const w = world();
  const { env } = make(w);
  const before = await readPoolState(env, WALLET);
  assert.equal(before.held.filter((a) => a.balance > 0n).length, 0);
  // the faucet and the drip both change the balances; reading again shows them
  w.balances.set(XLM, 100n * UNIT);
  const after = await readPoolState(env, WALLET);
  assert.deepEqual(after.held.filter((a) => a.balance > 0n).map((a) => a.symbol), ['XLM']);
  w.balances.set(TOK, 50n * UNIT);
  assert.deepEqual((await readPoolState(env, WALLET)).held.filter((a) => a.balance > 0n).map((a) => a.symbol), ['XLM', 'TOK']);
});

test('one snapshot: the holdings, the rule and the positions are read together, not one after the other', async () => {
  const w = world();
  w.supply.set(0, 100n * UNIT);
  w.rules.set(1, exitRule);
  const made = make(w);
  const state = await loadPoolState(made.env, WALLET);
  assert.ok(made.peak() >= 4, `reads were made together (at most ${made.peak()} at once)`);
  assert.equal(state.rule?.rule, 1);
  assert.equal(state.supplied[0]?.symbol, 'XLM');
});

test('a position under the dust line is not a position: the page says nothing is supplied, and says the trace is dust', async () => {
  const w = world();
  w.supply.set(0, EXIT_DUST - 1n);
  const { env } = make(w);
  const none = await suppliedPositions(env, WALLET);
  assert.deepEqual(none, { supplied: [], dust: ['XLM'] });
  w.supply.set(0, EXIT_DUST);
  w.supply.set(1, 5n);
  assert.deepEqual(await suppliedPositions(env, WALLET), { supplied: [{ symbol: 'XLM', value: EXIT_DUST }], dust: ['TOK'] });
});

const rule = (alarm: number): RuleFound => ({ rule: 3, level: 0, alarm, alarmText: '', guarded: [XLM] });
const holds = [{ symbol: 'XLM', asset: XLM, balance: 5n }];

test('Supply more: offered under a quiet rule when the wallet holds something; not without a rule, not while an alarm is on, not with nothing to supply', () => {
  assert.deepEqual(supplyMoreOffer({ rule: rule(0), held: holds }), { offered: true });
  assert.match((supplyMoreOffer({ rule: null, held: holds }) as { reason: string }).reason, /use Supply and arm/);
  assert.match((supplyMoreOffer({ rule: undefined, held: holds }) as { reason: string }).reason, /use Supply and arm/);
  const alarm = supplyMoreOffer({ rule: rule(3), held: holds }) as { offered: false; reason: string };
  assert.equal(alarm.offered, false);
  assert.match(alarm.reason, /alarm 3/);
  assert.match(alarm.reason, /straight back out/);
  assert.match((supplyMoreOffer({ rule: rule(0), held: [{ symbol: 'XLM', asset: XLM, balance: 0n }] }) as { reason: string }).reason, /holds nothing this pool takes/);
});

test('Supply more is two prompts and says why: the exit rule is armed once and never changed', () => {
  assert.match(SUPPLY_MORE_TEXT, /two passkey prompts/);
  assert.match(SUPPLY_MORE_TEXT, /never changes them/);
  assert.ok(!/[\u2013\u2014]/.test(SUPPLY_MORE_TEXT));
});

test('supplying under an armed rule is the wallet\'s own plain supply to the pool signed by rule 0, and refuses in words where it must', async () => {
  const w = world();
  w.balances.set(XLM, 100n * UNIT);
  w.supply.set(0, 10n * UNIT);
  w.rules.set(1, exitRule);
  const { env, wallet, prepared } = make(w);
  const done = await prepareSupply(env, wallet, 'XLM', 25n * UNIT);
  assert.equal(done.plan.amount, 25n * UNIT);
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0]?.contract, POOL);
  assert.equal(prepared[0]?.fn, 'submit');
  assert.equal(prepared[0]?.options['label'], 'supply');
  await assert.rejects(planSupply(env, WALLET, 'XLM', 0n), /more than 0/);
  await assert.rejects(planSupply(env, WALLET, 'XLM', 500n * UNIT), /holds 100\.0000 XLM and cannot supply 500\.0000/);
  w.alarm = 4;
  await assert.rejects(planSupply(env, WALLET, 'XLM', UNIT), /Supplying is not offered while an alarm is on/);
  w.alarm = 0;
  w.rules.clear();
  await assert.rejects(planSupply(env, WALLET, 'XLM', UNIT), /use Supply and arm/);
});

test('the re-arm after a supply names the asset just supplied, not the first one the old rule named', async () => {
  const w = world();
  w.balances.set(TOK, 100n * UNIT);
  w.supply.set(1, 30n * UNIT);
  w.rules.set(1, exitRule);
  const { env, wallet, prepared } = make(w);
  // observations are sent by the payer; the fake chain has no invoke, so only the call that is prepared is looked at
  (env.chain as unknown as { invoke: unknown }).invoke = async () => ({ hash: 'h', ledger: 1, feeCharged: 1 });
  const plan = await prepareRearm(env, wallet, 1, { observe: false, symbol: 'TOK' });
  assert.equal(plan.plan.symbol, 'TOK');
  // the helper's arguments are (wallet, old rule, pool, asset, policy, level): the fourth is the asset
  const args = prepared[0]?.args as xdr.ScVal[];
  assert.equal(scValToNative(args[3] as xdr.ScVal), TOK);
  assert.equal(scValToNative(args[1] as xdr.ScVal), 1);
});

test('what a practice panel says at its foot follows the wallet\'s state, and never tells an armed wallet to arm first', () => {
  const armed = (state: Parameters<typeof practiceNext>[0], where: 'wallet' | 'status') => practiceNext(state, 'Stack 2', 'pull the cover', where);
  assert.equal(armedStateOf(undefined), 'unknown');
  assert.equal(armedStateOf({ armed: false, hasSupplied: false }), 'not-armed');
  assert.equal(armedStateOf({ armed: true, hasSupplied: false }), 'armed-empty');
  assert.equal(armedStateOf({ armed: true, hasSupplied: true }), 'armed-with-position');
  assert.match(armed('not-armed', 'wallet').before, /not armed on Stack 2 yet\. Supply and arm it first/);
  assert.match(armed('armed-with-position', 'wallet').before, /armed on Stack 2 with something supplied/);
  assert.ok(!/arm (it|your wallet)[^.]* first/i.test(armed('armed-with-position', 'wallet').before + armed('armed-empty', 'wallet').before));
  assert.match(armed('armed-empty', 'wallet').before, /nothing is supplied there.*Supply more first/);
  // on the wallet page it links to the status page; on the status page itself it points up
  assert.equal(armed('armed-with-position', 'wallet').link, 'status page');
  assert.equal(armed('armed-with-position', 'status').link, undefined);
  assert.match(armed('armed-with-position', 'status').before, /above$/);
  assert.match(armed('unknown', 'wallet').before, /Once your wallet has been read/);
});

test('a line about an earlier transaction is not shown next to a state that contradicts it', () => {
  const armed = { armed: true, hasSupplied: true };
  const unarmed = { armed: false, hasSupplied: false };
  for (const action of ['arm', 'rearm', 'more', 'moreRearm'] as const) {
    assert.equal(resultStillTrue(action, armed), true);
    assert.equal(resultStillTrue(action, unarmed), false, `${action} is not shown beside a wallet that is not armed`);
  }
  assert.equal(resultStillTrue('disarm', unarmed), true);
  assert.equal(resultStillTrue('disarm', armed), false);
  assert.equal(resultStillTrue('withdraw', armed), true);
  assert.equal(resultStillTrue('exit', unarmed), true);
});

const status = (over: Partial<PoolStatus>): PoolStatus => ({ stack: 'stack2', symbol: 'PUSDC', asset: c(25), wallet: { address: WALLET, exists: true, balance: 0n, supply: 0n, state: 'armed' }, watched: [], backstop: {} as never, armed: { rule: 7, level: 0, levelName: 'Standard', armedLedger: 1, guarded: [], decimals: 7 }, alarm: 0, position: { value: 5n, withdrawable: 5n, canWithdraw: 5n, partial: false }, ...over });

test('a stranger\'s answer is current only while the status reads as it did when it was asked: when the alarm turns on or the position goes, it is cleared', () => {
  const quiet = status({});
  const answer = { kind: 'refused' as const, text: 'Refused. The alarm is quiet.', key: askKey(quiet), ledger: 100 };
  assert.equal(answerIsCurrent(answer, quiet), true);
  assert.equal(answerIsCurrent(answer, status({ ledger: 101 })), true, 'a newer read of the same state keeps it');
  assert.equal(answerIsCurrent(answer, status({ alarm: 3 })), false, 'the alarm came on');
  assert.equal(answerIsCurrent(answer, status({ position: undefined })), false, 'the bot exited');
  assert.equal(answerIsCurrent(answer, status({ armed: { rule: 8, level: 0, levelName: 'Standard', armedLedger: 1, guarded: [], decimals: 7 } })), false, 're-armed');
  assert.equal(answerIsCurrent(undefined, quiet), false);
});
