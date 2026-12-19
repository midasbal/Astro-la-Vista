// Reads of the policy, the pool and the backstop. The alarm and the verdict always come from the policy's own views
// (`alarm`, `status`, `armed`, `exit_verdict`); nothing here works out an alarm. The one formula kept here is Blend's backstop
// threshold, because a wallet that is not armed yet has no `status` to ask (and a test holds it equal to `status.threshold`).
import type { Chain } from './chain.ts';
import { ExitTicket, SimulationError } from './chain.ts';
import { positions, submitArgs, tokenBalance } from './blend.ts';
import type { Positions } from './blend.ts';
import { RATE_SCALE, fmt } from './format.ts';
import { UserError } from './errors.ts';
import { addr, u32, vec } from './scval.ts';
import { xdr } from '@stellar/stellar-sdk';

/** What every read needs: a chain and an account to simulate as. It need not hold anything; an address that does not exist is enough. */
export interface Viewer extends Scoped {
  chain: Chain;
  viewer: string;
}

/** What the policy reads need: the stack's policy and backstop (and, for Stack 2, its price adapter). */
/** The addresses a stack owns, when the context was made for one stack. Reads of a contract outside it are refused. */
export interface Scoped {
  own?: ReadonlySet<string>;
}

/** Throws when the context belongs to a stack and `address` is not one of that stack's contracts. */
export function inScope(ctx: Scoped, address: string, what: string): string {
  if (ctx.own !== undefined && !ctx.own.has(address)) throw new UserError(`${what} ${address} is not part of this stack.`);
  return address;
}

export interface ReadContext extends Viewer {
  policy: string;
  backstop: string;
  adapter?: string;
}

// ---- the policy

export const alarmOf = (ctx: ReadContext, wallet: string, rule: number): Promise<number> => ctx.chain.view<number>(ctx.viewer, ctx.policy, 'alarm', [addr(wallet), u32(rule)]);

export interface StatusView {
  reason: number;
  queued_pct: bigint;
  queue_limit: bigint;
  tokens: bigint;
  tokens_anchor: bigint;
  tokens_floor: bigint;
  threshold: bigint;
  threshold_after: bigint;
  warning_line: bigint;
  debt_value: bigint;
  pool_debt_fresh: boolean;
  pool_debt_complete: boolean;
  losses: LossView[];
  assets: AssetView[];
}

/** One watched asset of `status`: the anchor taken when the wallet armed, the price now, and the lines between which it is quiet. Prices have the pool's decimals. */
export interface AssetView {
  asset: string;
  anchor: bigint;
  price?: bigint | null;
  price_age?: bigint | number | null;
  oracle_failed: boolean;
  upper: bigint;
  lower: bigint;
  room_up?: bigint | null;
  room_down?: bigint | null;
}

/** What the observer holds for one guarded reserve, as `status` shows it. */
export interface LossView {
  asset: string;
  observed_ledger: number;
  loss_ledger: number;
  fresh: boolean;
  bad_debt: boolean;
  debt?: bigint;
  supply?: bigint;
}

export const statusOf = (ctx: ReadContext, wallet: string, rule: number): Promise<StatusView> => ctx.chain.view<StatusView>(ctx.viewer, ctx.policy, 'status', [addr(wallet), u32(rule)]);

/** What was recorded when a wallet armed (the policy's `armed` view). */
export interface ArmedView {
  pool: string;
  oracle: string;
  level: number;
  armed_ledger: number;
  tokens_anchor: bigint;
  pool_decimals: number;
  watch: unknown[];
  guarded: string[];
}

export const armedOf = (ctx: ReadContext, wallet: string, rule: number): Promise<ArmedView> => ctx.chain.view<ArmedView>(ctx.viewer, ctx.policy, 'armed', [addr(wallet), u32(rule)]);

/**
 * What the policy would answer to a call of `submit` on `pool` for this wallet with these requests: 0 when it would let the call through,
 * else the policy's error number (see `POLICY_ERRORS`). 0 means "the policy would accept", not "the transaction will succeed".
 */
export async function verdictOf(ctx: ReadContext, wallet: string, rule: number, pool: string, requests: xdr.ScVal[]): Promise<number> {
  inScope(ctx, pool, 'The pool');
  const args = [addr(wallet), u32(rule), addr(pool), xdr.ScVal.scvSymbol('submit'), vec(submitArgs(wallet, requests))];
  return ctx.chain.view<number>(ctx.viewer, ctx.policy, 'exit_verdict', args);
}

/**
 * A ticket for the higher exit ceiling, made only when the policy says it would accept this exact exit (verdict 0). `send` raises
 * the ceiling only for a `submit` on `pool` with these very arguments. Undefined when the verdict is anything else.
 */
export async function acceptedExit(ctx: ReadContext, wallet: string, rule: number, pool: string, requests: xdr.ScVal[]): Promise<ExitTicket | undefined> {
  const verdict = await verdictOf(ctx, wallet, rule, pool, requests);
  return verdict === 0 ? ExitTicket.accept(0, pool, 'submit', submitArgs(wallet, requests)) : undefined;
}

// ---- the pool

export interface ReserveStats {
  asset: string;
  bSupply: bigint;
  dSupply: bigint;
  bRate: bigint;
  dRate: bigint;
  irMod: bigint;
  /** Underlying value of everything supplied and of everything borrowed. */
  supplied: bigint;
  borrowed: bigint;
  /** Borrowed over supplied, as a fraction. */
  utilization: number;
  /** supplied minus borrowed. */
  free: bigint;
  /** What can really be withdrawn: Blend refuses a withdrawal that leaves utilization above the reserve's maximum. */
  withdrawable: bigint;
  maxUtil: number;
  /** The borrow rate at this utilization (annual, from Blend's rate curve and the reserve's modifier). */
  borrowApr: number;
  indexInPool: number;
}

interface ReserveRaw {
  config: { index: number; max_util: number; util: number; r_base: number; r_one: number; r_two: number; r_three: number };
  data: { b_rate: bigint; d_rate: bigint; ir_mod: bigint; b_supply: bigint; d_supply: bigint };
}

/** Blend's rate curve (pool/src/pool/interest.rs), as a fraction per year. */
export function borrowRate(utilization: number, config: ReserveRaw['config'], irMod: bigint): number {
  const target = config.util / 1e7;
  const base = config.r_base / 1e7;
  const one = config.r_one / 1e7;
  const two = config.r_two / 1e7;
  const three = config.r_three / 1e7;
  let rate: number;
  if (target === 0 || utilization <= target) rate = (target === 0 ? 0 : utilization / target) * one + base;
  else if (utilization <= 0.95) rate = ((utilization - target) / (0.95 - target)) * two + one + base;
  else rate = ((utilization - 0.95) / 0.05) * three + two + one + base;
  return rate * (Number(irMod) / 1e7);
}

export async function reserveStats(ctx: Viewer, pool: string, asset: string): Promise<ReserveStats> {
  inScope(ctx, pool, 'The pool');
  const raw = await ctx.chain.view<ReserveRaw>(ctx.viewer, pool, 'get_reserve', [addr(asset)]);
  const supplied = (raw.data.b_supply * raw.data.b_rate) / RATE_SCALE;
  const borrowed = (raw.data.d_supply * raw.data.d_rate) / RATE_SCALE;
  const maxUtil = raw.config.max_util / 1e7;
  const utilization = supplied === 0n ? 0 : Number(borrowed) / Number(supplied);
  // withdrawable: the most that keeps borrowed / (supplied - w) at or under the maximum
  const maxRaw = BigInt(Math.round(raw.config.max_util));
  const needSupplied = maxRaw === 0n ? supplied : (borrowed * 10_000_000n + maxRaw - 1n) / maxRaw;
  const withdrawable = supplied > needSupplied ? supplied - needSupplied : 0n;
  return {
    asset,
    bSupply: raw.data.b_supply,
    dSupply: raw.data.d_supply,
    bRate: raw.data.b_rate,
    dRate: raw.data.d_rate,
    irMod: raw.data.ir_mod,
    supplied,
    borrowed,
    utilization,
    free: supplied - borrowed,
    withdrawable,
    maxUtil,
    borrowApr: borrowRate(utilization, raw.config, raw.data.ir_mod),
    indexInPool: raw.config.index,
  };
}

export const describeReserve = (s: ReserveStats): string =>
  `supplied ${fmt(s.supplied)}, borrowed ${fmt(s.borrowed)}, utilization ${(s.utilization * 100).toFixed(2)} percent (max ${(s.maxUtil * 100).toFixed(0)}), free ${fmt(s.free)}, withdrawable under the maximum ${fmt(s.withdrawable)}, borrow rate ${(s.borrowApr * 100).toFixed(1)} percent a year (modifier ${Number(s.irMod) / 1e7})`;

/** What a position is worth in underlying: its b tokens at the reserve's b rate. */
export async function supplyValue(ctx: Viewer, pool: string, who: string, asset: string): Promise<bigint> {
  const stats = await reserveStats(ctx, pool, asset);
  const held: Positions = await positions(ctx.chain, ctx.viewer, pool, who);
  return ((held.supply.get(stats.indexInPool) ?? 0n) * stats.bRate) / RATE_SCALE;
}

/** The b tokens a wallet holds in a reserve and what they are worth. */
export async function positionOf(ctx: Viewer, pool: string, who: string, asset: string): Promise<{ bTokens: bigint; value: bigint; stats: ReserveStats }> {
  const stats = await reserveStats(ctx, pool, asset);
  const held = await positions(ctx.chain, ctx.viewer, pool, who);
  const bTokens = held.supply.get(stats.indexInPool) ?? 0n;
  return { bTokens, value: (bTokens * stats.bRate) / RATE_SCALE, stats };
}

/**
 * The same answer as `positionOf`, with the two reads made together. For the website only: the bot, the keeper and the scripts keep `positionOf`,
 * whose requests go out one after the other in a fixed order (the order the recorded replay was made with). A test keeps the service off this name.
 */
export async function positionOfFast(ctx: Viewer, pool: string, who: string, asset: string): Promise<{ bTokens: bigint; value: bigint; stats: ReserveStats }> {
  const [stats, held] = await Promise.all([reserveStats(ctx, pool, asset), positions(ctx.chain, ctx.viewer, pool, who)]);
  const bTokens = held.supply.get(stats.indexInPool) ?? 0n;
  return { bTokens, value: (bTokens * stats.bRate) / RATE_SCALE, stats };
}

/** The price our adapter answers for a token now, in seven decimals, or undefined when it answers "no price". */
export async function adapterPrice(ctx: ReadContext, token: string): Promise<{ price: bigint; timestamp: bigint } | undefined> {
  if (ctx.adapter === undefined) throw new Error('This stack has no price adapter of our own.');
  const answer = await ctx.chain.view<{ price: bigint; timestamp: bigint } | null>(ctx.viewer, ctx.adapter, 'lastprice', [xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), addr(token)])]);
  return answer ?? undefined;
}

// ---- the backstop

const SCALAR_7 = 10_000_000n;
const THRESHOLD_PC = 10n ** 25n;

/** Alarm 6's warning line: 3 times the default line, with headroom (policy `WARNING_LINE`). */
export const WARNING_LINE = 30_000_000_000n;

/** Blend's `calc_pool_backstop_threshold` (and the policy's `backstop_threshold`): whole BLND to the fourth, times whole USDC, over 100,000 to the fifth. */
export function backstopThreshold(blnd: bigint, usdc: bigint): bigint {
  const b = blnd / SCALAR_7;
  const u = usdc / SCALAR_7;
  return (b * b * b * b * u * SCALAR_7) / THRESHOLD_PC;
}

export interface BackstopCheck {
  threshold: bigint;
  warningLine: bigint;
  /** False when the pool's backstop is at or under alarm 6's warning line: arming there starts with the alarm close, so the page warns first. */
  aboveLine: boolean;
  queuedPct: bigint;
  tokens: bigint;
}

/** The pre-arm backstop check: Blend's threshold for this pool's backstop against alarm 6's warning line. */
export async function backstopCheck(ctx: Viewer & { backstop: string }, pool: string): Promise<BackstopCheck> {
  inScope(ctx, pool, 'The pool');
  inScope(ctx, ctx.backstop, 'The backstop');
  const data = await ctx.chain.view<{ blnd: bigint; usdc: bigint; q4w_pct: bigint; tokens: bigint }>(ctx.viewer, ctx.backstop, 'pool_data', [addr(pool)]);
  const threshold = backstopThreshold(data.blnd, data.usdc);
  return { threshold, warningLine: WARNING_LINE, aboveLine: threshold > WARNING_LINE, queuedPct: data.q4w_pct, tokens: data.tokens };
}

// ---- the wallet

/**
 * The newest rule of the wallet that applies to calls to one of `pools` (the runs of one stack) and has `policy` installed, with the pool it
 * is for, or undefined. Rule ids are never reused, so the newest is the one added last; ids only grow, so a few removed rules leave gaps and
 * the search looks a little past the live count.
 */
export async function findExitRuleAmong(ctx: Viewer, wallet: string, pools: readonly string[], policy: string): Promise<{ rule: number; pool: string } | undefined> {
  const count = await ctx.chain.view<number>(ctx.viewer, wallet, 'get_context_rules_count');
  // a wallet that claims more rules than this is not read here (a hostile contract could make the walk long)
  if (!Number.isInteger(count) || count < 0 || count > MAX_RULES) throw new UserError('This wallet has too many rules to be read here.');
  let found: { rule: number; pool: string } | undefined;
  let live = 0;
  // ids only grow and removed rules leave gaps, so walk up until every live rule has been seen (the walk is bounded)
  for (let id = 0; live < count && id < MAX_RULE_ID; id++) {
    try {
      const rule = await ctx.chain.view<unknown>(ctx.viewer, wallet, 'get_context_rule', [u32(id)]);
      live += 1;
      const pool = pools.find((candidate) => isExitRule(rule, candidate, policy));
      if (pool !== undefined) found = { rule: id, pool };
    } catch (error) {
      if (!(error instanceof SimulationError)) throw error;
    }
  }
  // a rule that could not be read (not just a gap) must not make an armed wallet look unarmed
  if (live < count) throw new UserError('Some of this wallet\'s rules could not be read just now. Try again in a moment.');
  return found;
}

/** The id of the newest exit rule of the wallet for this one pool, or undefined. */
export async function findExitRule(ctx: Viewer, wallet: string, pool: string, policy: string): Promise<number | undefined> {
  return (await findExitRuleAmong(ctx, wallet, [pool], policy))?.rule;
}

/**
 * The same answer as `findExitRuleAmong`, with the rule ids read eight at a time. For the website only: the bot, the keeper and the scripts keep
 * `findExitRuleAmong`, which reads one id after another in a fixed order. A test keeps the service off this name.
 */
export async function findExitRuleAmongFast(ctx: Viewer, wallet: string, pools: readonly string[], policy: string): Promise<{ rule: number; pool: string } | undefined> {
  const count = await ctx.chain.view<number>(ctx.viewer, wallet, 'get_context_rules_count');
  // a wallet that claims more rules than this is not read here (a hostile contract could make the walk long)
  if (!Number.isInteger(count) || count < 0 || count > MAX_RULES) throw new UserError('This wallet has too many rules to be read here.');
  let found: { rule: number; pool: string } | undefined;
  let live = 0;
  // ids only grow and removed rules leave gaps, so walk up until every live rule has been seen (the walk is bounded). The ids of one step
  // are read together: one round trip a step, not one a rule.
  for (let first = 0; live < count && first < MAX_RULE_ID; first += RULE_STEP) {
    const ids = Array.from({ length: Math.min(RULE_STEP, MAX_RULE_ID - first) }, (_, i) => first + i);
    const rules = await Promise.all(
      ids.map(async (id) => {
        try {
          return { id, rule: await ctx.chain.view<unknown>(ctx.viewer, wallet, 'get_context_rule', [u32(id)]) };
        } catch (error) {
          if (!(error instanceof SimulationError)) throw error;
          return undefined;
        }
      }),
    );
    for (const read of rules) {
      if (read === undefined) continue;
      live += 1;
      const pool = pools.find((candidate) => isExitRule(read.rule, candidate, policy));
      if (pool !== undefined) found = { rule: read.id, pool };
    }
  }
  // a rule that could not be read (not just a gap) must not make an armed wallet look unarmed
  if (live < count) throw new UserError('Some of this wallet\'s rules could not be read just now. Try again in a moment.');
  return found;
}

/** The same answer as `findExitRule`, over `findExitRuleAmongFast`. For the website only. */
export async function findExitRuleFast(ctx: Viewer, wallet: string, pool: string, policy: string): Promise<number | undefined> {
  return (await findExitRuleAmongFast(ctx, wallet, [pool], policy))?.rule;
}

/** The exit rule of a pool: a rule for calls to exactly this pool, with exactly this policy installed. Matched on the decoded fields, not on text. */
export function isExitRule(rule: unknown, pool: string, policy: string): boolean {
  const record = rule as { context_type?: unknown; policies?: unknown } | null | undefined;
  const context = record?.context_type;
  if (!Array.isArray(context) || context[0] !== 'CallContract' || context[1] !== pool) return false;
  return Array.isArray(record?.policies) && (record.policies as unknown[]).includes(policy);
}

/** The most rules a wallet may have for this walk. */
const MAX_RULES = 50;

/** How many rule ids are read together in one step of the walk. */
const RULE_STEP = 8;

/** The highest rule id `findExitRule` will look at. */
const MAX_RULE_ID = 300;

/** Where a wallet stands, in the order a person meets these. */
export type WalletState = 'no-wallet' | 'created' | 'funded' | 'supplied' | 'armed' | 'alarm';

export interface WalletView {
  address: string;
  exists: boolean;
  /** The supplied asset the wallet holds, in stroops. */
  balance: bigint;
  /** The wallet's supply in the pool, in underlying. */
  supply: bigint;
  rule?: number;
  alarm?: number;
  state: WalletState;
}

/** The state of a wallet for one pool and asset: reads only, nothing is re-derived from an alarm. */
export async function readWallet(ctx: ReadContext, wallet: string, params: { pool: string; asset: string }): Promise<WalletView> {
  inScope(ctx, params.pool, 'The pool');
  inScope(ctx, params.asset, 'The asset');
  if (!(await ctx.chain.contractExists(wallet))) return { address: wallet, exists: false, balance: 0n, supply: 0n, state: 'no-wallet' };
  const balance = await tokenBalance(ctx.chain, ctx.viewer, params.asset, wallet);
  const supply = (await positionOf(ctx, params.pool, wallet, params.asset)).value;
  const rule = await findExitRule(ctx, wallet, params.pool, ctx.policy);
  const alarm = rule === undefined ? undefined : await alarmOf(ctx, wallet, rule);
  const state: WalletState = rule !== undefined ? ((alarm ?? 0) === 0 ? 'armed' : 'alarm') : supply > 0n ? 'supplied' : balance > 0n ? 'funded' : 'created';
  return { address: wallet, exists: true, balance, supply, ...(rule !== undefined ? { rule } : {}), ...(alarm !== undefined ? { alarm } : {}), state };
}

/** The same answer as `readWallet`, over the faster readers (`positionOfFast`, `findExitRuleFast`). For the website only; the service and the scripts keep `readWallet`. */
export async function readWalletFast(ctx: ReadContext, wallet: string, params: { pool: string; asset: string }): Promise<WalletView> {
  inScope(ctx, params.pool, 'The pool');
  inScope(ctx, params.asset, 'The asset');
  if (!(await ctx.chain.contractExists(wallet))) return { address: wallet, exists: false, balance: 0n, supply: 0n, state: 'no-wallet' };
  const balance = await tokenBalance(ctx.chain, ctx.viewer, params.asset, wallet);
  const supply = (await positionOfFast(ctx, params.pool, wallet, params.asset)).value;
  const rule = await findExitRuleFast(ctx, wallet, params.pool, ctx.policy);
  const alarm = rule === undefined ? undefined : await alarmOf(ctx, wallet, rule);
  const state: WalletState = rule !== undefined ? ((alarm ?? 0) === 0 ? 'armed' : 'alarm') : supply > 0n ? 'supplied' : balance > 0n ? 'funded' : 'created';
  return { address: wallet, exists: true, balance, supply, ...(rule !== undefined ? { rule } : {}), ...(alarm !== undefined ? { alarm } : {}), state };
}

/** Whether a supply may be offered: not while an alarm is on. */
export const canSupply = (view: WalletView): boolean => view.exists && (view.alarm === undefined || view.alarm === 0);
