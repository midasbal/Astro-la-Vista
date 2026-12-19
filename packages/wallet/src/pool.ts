// The pool flows of the browser wallet as plain functions over a chain, a fee source and a wallet, so the page and the Node proof run the
// very same code: supply and arm (observe first), re-arm, disarm, owner withdraw, and the public status of a wallet.
//
// Rules this file keeps:
//  - Every address comes from one stack's own configuration; an address that belongs to the other stack is refused.
//  - An observation goes out as its own transaction, paid by the fee source and needing no passkey, before the arming is checked and
//    prepared. It is never part of the call the passkey signs.
//  - Every signing flow is two taps: a `prepare*` function simulates and checks the fee against its ceiling and returns a `PreparedCall`;
//    only its `confirm()` signs. No ceiling is passed in from outside: a flow has the ceiling the library gives it.
//  - Rule 0 is never removed here. Alarms, anchors, prices and verdicts are read from the policy; nothing is worked out again.
import { EXIT_MARGIN, KNOWN, exitCauseText, inScope, readExits, readSnapshot, reserveStats, SimulationError, UserError, POLICY_ERRORS, REQ, addr, alarmOf, alarmText, armedOf, assetOf, assertOwn, backstopCheck, describeVerdict, fmt, i128, positionOf, positions, readContextFor, request, requireOwn, standardRestore, statusOf, submitArgs, tokenBalance, u32, verdictOf, findExitRule, findExitRuleFast, findExitRuleAmongFast, positionOfFast, runOfPool, servedPools, stackForPool } from '@astro/chain';
import type { BackstopCheck, Chain, StackConfig, StatusView, TxSource, WalletState, WalletView } from '@astro/chain';
import { DEPLOYER_ADDRESS } from '@astro/chain';
import type { PreparedCall, SmartWallet } from './smart-wallet.ts';
import { RATE_SCALE } from '@astro/chain';

/** The most reserves the policy watches the share rate of (its `MAX_GUARDED`). */
export const MAX_GUARDED = 4;

/** The two levels of the exit rule, with the one plain sentence each is shown with. */
export const LEVELS = [
  { id: 0, name: 'Standard', text: "Standard puts the price limits where Blend's own limits start to matter, so the alarm is quieter and comes later." },
  { id: 1, name: 'Cautious', text: 'Cautious puts the price limits half as wide, so the alarm comes sooner and may also turn on when nothing is wrong.' },
] as const;

/** What a flow that only reads needs. */
export interface PoolRead {
  chain: Chain;
  stack: StackConfig;
  /** Every stack of the build: an address of another stack is refused. */
  stacks: readonly StackConfig[];
  /** The account reads are made as (the public deployer unless told otherwise; reads need an address, not funds). */
  viewer?: string;
}

/** What a flow that sends needs: the above, and who pays the fees (the browser's throwaway; a funded key in Node). */
export interface PoolEnv extends PoolRead {
  payer: TxSource;
}

export interface Parts {
  pool: string;
  policy: string;
  observer: string;
  helper: string;
  backstop: string;
}

/** The contracts a stack needs for the pool flows; a stack that is not fully set up is said so. */
export function partsOf(stack: StackConfig): Parts {
  const { pool, policy, observer, helper } = stack;
  if (pool === undefined || policy === undefined || observer === undefined || helper === undefined) throw new UserError(`${stack.id === 'stack1' ? 'Stack 1' : 'Stack 2'} is not fully set up in this build.`);
  return { pool, policy, observer, helper, backstop: stack.backstop };
}

const viewerOf = (env: PoolRead): string => env.viewer ?? DEPLOYER_ADDRESS;
const readCtx = (env: PoolRead) => readContextFor(env.chain, env.stack, viewerOf(env));
export const symbolOf = (stack: StackConfig, asset: string): string => Object.entries(stack.assets).find(([, id]) => id === asset)?.[0] ?? `${asset.slice(0, 6)}...`;

/** The reserve asset of a symbol on this stack: it must be one of the pool's reserves and must belong to this stack alone. */
export function reserveAsset(env: PoolRead, symbol: string): { asset: string; index: number } {
  const asset = assetOf(env.stack, symbol);
  requireOwn(env.stacks, env.stack, asset, 'The asset');
  const reserve = env.stack.reserves.find((r) => r.asset === asset);
  if (reserve === undefined) throw new UserError(`${symbol} is not something this pool takes.`);
  return { asset, index: reserve.index };
}

export interface HeldAsset {
  symbol: string;
  asset: string;
  balance: bigint;
}

/** The pool's assets with what the wallet holds of each (zero included), in the pool's reserve order. */
export async function heldAssets(env: PoolRead, wallet: string): Promise<HeldAsset[]> {
  const { stack } = env;
  const reserves = [...stack.reserves].sort((a, b) => a.index - b.index);
  return Promise.all(
    reserves.map(async (reserve) => ({ symbol: symbolOf(stack, reserve.asset), asset: reserve.asset, balance: await tokenBalance(env.chain, viewerOf(env), reserve.asset, wallet) })),
  );
}

/** The symbols of the pool's assets the wallet has something supplied in, in the pool's reserve order. */
export async function suppliedSymbols(env: PoolRead, wallet: string): Promise<string[]> {
  const { pool } = partsOf(env.stack);
  const held = await positions(env.chain, viewerOf(env), pool, wallet);
  return [...env.stack.reserves]
    .sort((a, b) => a.index - b.index)
    .filter((reserve) => (held.supply.get(reserve.index) ?? 0n) > 0n)
    .map((reserve) => symbolOf(env.stack, reserve.asset));
}

/** The reserves the policy will watch the share rate of for a wallet that supplies `supplied`: it first, then the others it holds, at most four. */
export async function guardedFor(env: PoolRead, wallet: string, supplied: string): Promise<string[]> {
  const { pool } = partsOf(env.stack);
  const held = await positions(env.chain, viewerOf(env), pool, wallet);
  const out = [supplied];
  for (const reserve of [...env.stack.reserves].sort((a, b) => a.index - b.index)) {
    if (out.length >= MAX_GUARDED) break;
    if (reserve.asset !== supplied && (held.supply.get(reserve.index) ?? 0n) > 0n) out.push(reserve.asset);
  }
  return out;
}

/** What the backstop reading means, in one calm sentence, from the threshold and the line alarm 6 uses (both Blend's or the policy's own numbers). */
export function backstopSentence(threshold: bigint, warningLine: bigint): { small: boolean; text: string } {
  return threshold > warningLine
    ? { small: false, text: "This pool's backstop is large enough that alarm 6, the bad debt alarm, is not close." }
    : { small: true, text: 'This practice pool has a small backstop. If the pool ever had bad debt, the backstop could not cover much of it, and alarm 6 watches for exactly that.' };
}

/** The calm note for a pool whose backstop is at or under alarm 6's line, or undefined. A fact about the pool, not a stop: the policy decides whether it arms. */
export function backstopWarning(check: BackstopCheck): string | undefined {
  const sentence = backstopSentence(check.threshold, check.warningLine);
  return sentence.small ? sentence.text : undefined;
}

/** The raw backstop numbers for a details line: they mean something only to someone who knows Blend's threshold, so they are not the headline. */
export const backstopDetails = (threshold: bigint, warningLine: bigint): string => `Backstop reading ${fmt(threshold)} against alarm 6's line ${fmt(warningLine)} (Blend's backstop threshold units).`;

/** The one sentence that says the prices on a page are practice prices, or undefined for a stack whose prices are not ours. */
export function priceNote(stack: StackConfig): string | undefined {
  if (stack.adapter === undefined) return undefined;
  // Stack 1: lumens and the practice token are priced from our practice market, which follows the real XLM price (see packages/chain/src/follower.ts);
  // Stack 2's markets follow nothing: they move only when someone trades on them
  if (stack.practiceMarket !== undefined) {
    return "Prices here are practice prices from our own price adapter. The price of lumens and of the practice token comes from our practice market, which follows the real XLM price (from Reflector) in small steps and pauses while a visitor's move stands; the other assets are priced from the Reflector testnet feed. A real move of the XLM price can therefore set off alarm 4 for a wallet armed at the Cautious or Standard level. They are practice prices, not mainnet prices.";
  }
  return "Prices here are practice prices: our own price feed for this practice pool. They do not follow a real market; they move only when someone trades on our practice markets. They are not the market price.";
}

/** The plain reason when the policy itself refused (an error raised by the policy contract, not by anything else in the transaction). */
export function policyRefusal(error: unknown, policy: string): string | undefined {
  if (!(error instanceof SimulationError)) return undefined;
  // only the error raised first counts: contracts above it pass the same number on, and a contract the policy called may have raised its own
  const first = error.firstError();
  const code = first !== undefined && first.contract === policy ? first.code : undefined;
  const reason = code === undefined ? undefined : POLICY_ERRORS[code];
  return reason === undefined ? undefined : `The policy refused: ${reason.text}`;
}

/** Simulates through `make`, and says in plain words why a refusal happened. Nothing is signed or sent by it. */
async function prepared(policy: string, make: () => Promise<PreparedCall>): Promise<PreparedCall> {
  try {
    return await make();
  } catch (error) {
    const reason = policyRefusal(error, policy);
    if (reason !== undefined) throw new UserError(`${reason} Nothing was signed.`);
    if (error instanceof SimulationError) throw new UserError(`The network refused this in its check: ${error.message}. Nothing was signed.`);
    throw error;
  }
}

// ---- observing

export interface Observed {
  asset: string;
  symbol: string;
  hash: string;
  ledger: number;
  fee: number;
}

/**
 * Has the observer record each reserve as its own transaction, paid by the fee source with no passkey: a refused arming rolls back
 * the observation the policy makes while arming, and this one stays. Sent one after the other.
 */
export async function observeReserves(env: PoolEnv, assets: string[], progress: (line: string) => void = () => undefined): Promise<Observed[]> {
  const { pool, policy, observer, helper } = partsOf(env.stack);
  assertOwn(env.stack, observer, 'The observer');
  const out: Observed[] = [];
  for (const asset of assets) {
    assertOwn(env.stack, asset, 'The asset');
    const symbol = symbolOf(env.stack, asset);
    progress(`Observing ${symbol} (paid by the throwaway account, no passkey).`);
    const tx = await env.chain.invoke(env.payer, observer, 'observe', [addr(pool), addr(asset)], {
      label: `observe ${symbol}`,
      flow: 'observation',
      quiet: true,
      allowRestore: standardRestore([observer, policy, helper]),
    });
    out.push({ asset, symbol, hash: tx.hash, ledger: tx.ledger, fee: Number(tx.feeCharged) });
  }
  return out;
}

// ---- supply and arm

export interface ArmingParams {
  symbol: string;
  amount: bigint;
  level: number;
}

export interface ArmingPlan {
  asset: string;
  symbol: string;
  guarded: string[];
  backstop: BackstopCheck;
  /** Plain warning when the backstop is under alarm 6's warning line. */
  warning?: string;
}

/** The checks that need no transaction: the stack, the asset, the amount against what the wallet holds, no rule yet, and the backstop. Refuses in plain words. */
export async function planArming(env: PoolRead, wallet: string, params: ArmingParams): Promise<ArmingPlan> {
  const { pool, policy } = partsOf(env.stack);
  if (!LEVELS.some((level) => level.id === params.level)) throw new UserError('Choose Standard or Cautious.');
  if (params.amount <= 0n) throw new UserError('The amount to supply must be more than 0.');
  const { asset } = reserveAsset(env, params.symbol);
  if (!(await env.chain.contractExists(wallet))) throw new UserError('There is no wallet at this address.');
  const held = await tokenBalance(env.chain, viewerOf(env), asset, wallet);
  if (held < params.amount) throw new UserError(`The wallet holds ${fmt(held, 4)} ${params.symbol} and cannot supply ${fmt(params.amount, 4)}.`);
  const rule = await findExitRule({ chain: env.chain, viewer: viewerOf(env) }, wallet, pool, policy);
  if (rule !== undefined) throw new UserError(`This wallet is already armed on this pool (rule ${rule}). Re-arm it or disarm it first.`);
  const backstop = await backstopCheck({ chain: env.chain, viewer: viewerOf(env), backstop: env.stack.backstop, own: readCtx(env).own }, pool);
  const warning = backstopWarning(backstop);
  return { asset, symbol: params.symbol, guarded: await guardedFor(env, wallet, asset), backstop, ...(warning !== undefined ? { warning } : {}) };
}

export interface PrepareOptions {
  /** Told what is happening, one plain line at a time. */
  progress?: (line: string) => void;
  /** False skips the observations (the second try of a call that was refused after they went out). */
  observe?: boolean;
}

export interface PreparedArming {
  plan: ArmingPlan;
  observed: Observed[];
  prepared: PreparedCall;
}

/**
 * The first tap of supply and arm: the checks, then one observation per guarded reserve as its own transaction, then the simulation of
 * `supply_and_arm` through the batch helper with its fee against the arming ceiling. Nothing is signed. `confirm()` on the result is the second tap.
 */
export async function prepareArming(env: PoolEnv, wallet: SmartWallet, params: ArmingParams, options: PrepareOptions = {}): Promise<PreparedArming> {
  const { pool, policy, helper } = partsOf(env.stack);
  const progress = options.progress ?? (() => undefined);
  const plan = await planArming(env, wallet.address, params);
  if (plan.warning !== undefined) progress(plan.warning);
  // `observe: false` is for a second try of the same call after the network refused it: the observations are already on chain
  const observed = options.observe === false ? [] : await observeReserves(env, plan.guarded, progress);
  const args = [addr(wallet.address), addr(pool), addr(plan.asset), i128(params.amount), addr(policy), u32(params.level)];
  const call = await prepared(policy, () =>
    wallet.prepareCall(env.payer, helper, 'supply_and_arm', args, 0, true, { label: 'supply and arm', flow: 'arming', allowRestore: standardRestore([helper, policy, env.stack.observer as string, wallet.address]) }),
  );
  return { plan, observed, prepared: call };
}

/** What the exit rule found on the wallet says, after arming or re-arming (reads only). */
export interface RuleFound {
  rule: number;
  level: number;
  alarm: number;
  alarmText: string;
  guarded: string[];
}

export async function readRule(env: PoolRead, wallet: string): Promise<RuleFound | undefined> {
  const { pool, policy } = partsOf(env.stack);
  const ctx = readCtx(env);
  const rule = await findExitRuleFast(ctx, wallet, pool, policy);
  if (rule === undefined) return undefined;
  const [armed, alarm] = await Promise.all([armedOf(ctx, wallet, rule), alarmOf(ctx, wallet, rule)]);
  return { rule, level: armed.level, alarm, alarmText: alarmText(alarm), guarded: armed.guarded };
}

// ---- what /w shows for one wallet on one stack, read as one snapshot

/** What the wallet has supplied in one reserve of the pool, in underlying. */
export interface SuppliedPosition {
  symbol: string;
  value: bigint;
}

export interface PoolState {
  stack: StackConfig['id'];
  /** The pool's assets with what the wallet holds of each. */
  held: HeldAsset[];
  rule: RuleFound | undefined;
  /** Positions of a size that can be taken out (at or over the dust line), in the pool's reserve order. */
  supplied: SuppliedPosition[];
  /** Symbols with a position under the dust line: it exists, and it is not worth a prompt. Said as "nothing" on the page. */
  dust: string[];
  /** The ledger the reads were made at, and whether they all were (the page says it either way). */
  ledger?: number;
  consistent: boolean;
}

/** The positions of a wallet in every reserve of the pool, with what each is worth. One read of the positions and one of each reserve, all at once. */
export async function suppliedPositions(env: PoolRead, wallet: string): Promise<{ supplied: SuppliedPosition[]; dust: string[] }> {
  const { pool } = partsOf(env.stack);
  const ctx = readCtx(env);
  const reserves = [...env.stack.reserves].sort((a, b) => a.index - b.index);
  const [held, stats] = await Promise.all([positions(env.chain, viewerOf(env), pool, wallet), Promise.all(reserves.map((reserve) => reserveStats(ctx, pool, reserve.asset)))]);
  const supplied: SuppliedPosition[] = [];
  const dust: string[] = [];
  reserves.forEach((reserve, i) => {
    const b = held.supply.get(reserve.index) ?? 0n;
    if (b <= 0n) return;
    const value = (b * (stats[i] as { bRate: bigint }).bRate) / RATE_SCALE;
    const symbol = symbolOf(env.stack, reserve.asset);
    if (value >= EXIT_DUST) supplied.push({ symbol, value });
    else dust.push(symbol);
  });
  return { supplied, dust };
}

/** The reads of `readPoolState`, made together and not judged: for a caller that makes them inside a snapshot of its own. */
export async function loadPoolState(env: PoolRead, wallet: string): Promise<Omit<PoolState, 'ledger' | 'consistent'>> {
  const [held, rule, inside] = await Promise.all([heldAssets(env, wallet), readRule(env, wallet), suppliedPositions(env, wallet)]);
  return { stack: env.stack.id, held, rule, supplied: inside.supplied, dust: inside.dust };
}

/** Everything the pool panel of /w shows for a wallet on one stack, read together as one snapshot (all reads at one ledger; read again when they were not). */
export async function readPoolState(env: PoolRead, wallet: string): Promise<PoolState> {
  const snap = await readSnapshot(env.chain, (chain) => loadPoolState({ ...env, chain }, wallet));
  return { ...snap.value, ...(snap.ledger !== undefined ? { ledger: snap.ledger } : {}), consistent: snap.consistent };
}

// ---- re-arm and disarm

/** The first tap of a re-arm: the current rule is found, the alarm must be quiet, the guarded reserves are observed, and `rearm` is simulated. One prompt. */
export async function prepareRearm(env: PoolEnv, wallet: SmartWallet, level: number | undefined, options: PrepareOptions & { symbol?: string } = {}): Promise<PreparedArming & { oldRule: number }> {
  const { pool, policy, helper } = partsOf(env.stack);
  const progress = options.progress ?? (() => undefined);
  const ctx = readCtx(env);
  const oldRule = await findExitRule(ctx, wallet.address, pool, policy);
  if (oldRule === undefined) throw new UserError('This wallet has no exit rule on this pool. Supply and arm first.');
  if (oldRule <= 0) throw new UserError('Rule 0 is how you sign for this wallet. It cannot be replaced from here.');
  const armed = await armedOf(ctx, wallet.address, oldRule);
  // the asset the new rule names: the one just supplied when the caller says so (Supply more), else the one the old rule named first
  const asset = options.symbol === undefined ? armed.guarded[0] : reserveAsset(env, options.symbol).asset;
  if (asset === undefined) throw new UserError('The exit rule names no supplied asset.');
  const chosen = level ?? armed.level;
  if (!LEVELS.some((entry) => entry.id === chosen)) throw new UserError('Choose Standard or Cautious.');
  const alarm = await alarmOf(ctx, wallet.address, oldRule);
  if (alarm !== 0) throw new UserError(`An alarm is on (${alarmText(alarm)}) so the wallet cannot be re-armed now. You can still disarm it or withdraw.`);
  const symbol = symbolOf(env.stack, asset);
  const guarded = await guardedFor(env, wallet.address, asset);
  const backstop = await backstopCheck({ chain: env.chain, viewer: viewerOf(env), backstop: env.stack.backstop, own: ctx.own }, pool);
  const warning = backstopWarning(backstop);
  if (warning !== undefined) progress(warning);
  const observed = options.observe === false ? [] : await observeReserves(env, guarded, progress);
  const args = [addr(wallet.address), u32(oldRule), addr(pool), addr(asset), addr(policy), u32(chosen)];
  const call = await prepared(policy, () =>
    wallet.prepareCall(env.payer, helper, 'rearm', args, 0, true, { label: 're-arm', flow: 'arming', allowRestore: standardRestore([helper, policy, env.stack.observer as string, wallet.address]) }),
  );
  return { plan: { asset, symbol, guarded, backstop, ...(warning !== undefined ? { warning } : {}) }, observed, prepared: call, oldRule };
}

/** The first tap of a disarm: removes the exit rule of this pool with the policy installed. Rule 0 is refused here, always, and so is any rule that is not that exit rule. */
export async function prepareDisarm(env: PoolEnv, wallet: SmartWallet): Promise<{ rule: number; prepared: PreparedCall }> {
  const { pool, policy } = partsOf(env.stack);
  const rule = await findExitRule({ chain: env.chain, viewer: viewerOf(env) }, wallet.address, pool, policy);
  if (rule === undefined) throw new UserError('This wallet has no exit rule on this pool.');
  return { rule, prepared: await prepareRemoval(env, wallet, rule) };
}

/** The removal call itself: refuses rule 0 before anything else. */
export async function prepareRemoval(env: PoolEnv, wallet: SmartWallet, rule: number): Promise<PreparedCall> {
  if (!Number.isInteger(rule) || rule <= 0) throw new UserError('Rule 0 is how you sign for this wallet. It cannot be removed from here.');
  const { policy } = partsOf(env.stack);
  return prepared(policy, () => wallet.prepareCall(env.payer, wallet.address, 'remove_context_rule', [u32(rule)], 0, true, { label: 'disarm', flow: 'basic', allowRestore: standardRestore([wallet.address, policy]) }));
}

// ---- supply more under an exit rule that is already armed

/**
 * Whether "Supply more" is offered, from what the page read. It needs an exit rule (without one, Supply and arm does both), a quiet alarm
 * (money supplied while an alarm is on could be taken straight back out by anyone, and the rule cannot be replaced while an alarm is on) and
 * something in the wallet that the pool takes.
 */
export function supplyMoreOffer(input: { rule: RuleFound | undefined | null; held: readonly HeldAsset[] }): { offered: true } | { offered: false; reason: string } {
  if (input.rule === undefined || input.rule === null) return { offered: false, reason: 'There is no exit rule here yet: use Supply and arm.' };
  if (input.rule.alarm !== 0) return { offered: false, reason: `Supplying is not offered while an alarm is on (alarm ${input.rule.alarm}): anyone could take it straight back out, and the exit rule cannot be replaced while an alarm is on. Wait for it to clear, or Disarm and start again.` };
  if (!input.held.some((a) => a.balance > 0n)) return { offered: false, reason: 'The wallet holds nothing this pool takes, so there is nothing to supply.' };
  return { offered: true };
}

/**
 * The one line that says why Supply more is two prompts, and what is recorded when. The exit rule records its price limits, the reserves whose
 * share rate it watches and the cover it compares with once, when it is armed, and never changes them (contracts/exit-policy `Armed`, set only by
 * `install`). Money supplied under an old rule would be watched against old prices and an old list of reserves, so it is re-armed after.
 */
export const SUPPLY_MORE_TEXT =
  'Supplying more takes two passkey prompts: one to supply, and one to re-arm. The exit rule takes its price limits and its list of watched reserves when it is armed and never changes them, so after more money goes in the rule is replaced by a new one taken from today\'s prices. Your money is watched by the old rule in between.';

export interface SupplyPlan {
  asset: string;
  symbol: string;
  amount: bigint;
}

/** The checks of a supply that need no transaction. Refuses in plain words. */
export async function planSupply(env: PoolRead, wallet: string, symbol: string, amount: bigint): Promise<SupplyPlan> {
  if (amount <= 0n) throw new UserError('The amount to supply must be more than 0.');
  const { asset } = reserveAsset(env, symbol);
  const held = await tokenBalance(env.chain, viewerOf(env), asset, wallet);
  if (held < amount) throw new UserError(`The wallet holds ${fmt(held, 4)} ${symbol} and cannot supply ${fmt(amount, 4)}.`);
  const rule = await readRule(env, wallet);
  const offer = supplyMoreOffer({ rule, held: [{ symbol, asset, balance: held }] });
  if (!offer.offered) throw new UserError(offer.reason);
  return { asset, symbol, amount };
}

/** The first tap of supplying more: the wallet supplies to the pool itself, signed by its rule 0 (one prompt). The re-arm that follows is `prepareRearm` with `symbol`. */
export async function prepareSupply(env: PoolEnv, wallet: SmartWallet, symbol: string, amount: bigint): Promise<{ plan: SupplyPlan; prepared: PreparedCall }> {
  const { pool, policy } = partsOf(env.stack);
  const plan = await planSupply(env, wallet.address, symbol, amount);
  const call = await prepared(policy, () =>
    wallet.prepareCall(env.payer, pool, 'submit', submitArgs(wallet.address, [request(REQ.supply, plan.asset, plan.amount)]), 0, true, {
      label: 'supply',
      flow: 'basic',
      allowRestore: standardRestore([policy, wallet.address]),
    }),
  );
  return { plan, prepared: call };
}

// ---- owner withdraw

export interface WithdrawPlan {
  asset: string;
  symbol: string;
  /** The position in the asset, in underlying. */
  position: bigint;
  /** What Blend allows to be withdrawn from the reserve at all right now (utilization under its maximum). */
  withdrawable: bigint;
  /** The most that can be asked for now: the smaller of the position and what can be withdrawn, less a margin. */
  max: bigint;
  /** What will be asked for. */
  amount: bigint;
  /** True when the amount is less than the whole position. A normal outcome, not a failure. */
  partial: boolean;
}

/** Plain words for a withdrawal that is less than the position. */
export const partialText = (plan: WithdrawPlan): string =>
  plan.partial
    ? `This takes out ${fmt(plan.amount, 4)} ${plan.symbol} of your ${fmt(plan.position, 4)}. A partial withdrawal is normal: the pool lends most of what is supplied, and Blend only lets out what keeps it under its limit. The rest stays supplied and can be withdrawn later.`
    : `This takes out your whole position of ${fmt(plan.position, 4)} ${plan.symbol}.`;

/**
 * The most an owner's withdrawal asks for: the position, but never more than the pool can pay out under its limit, less a margin that
 * grows with it. Interest moves the limit every ledger and a transaction lands a few ledgers after it is planned, so a margin of a few
 * stroops (enough for a stranger's exit, which is sent at once) is too thin here: a fifth of a percent is kept back instead.
 */
export function ownerMax(position: bigint, withdrawable: bigint): bigint {
  const margin = EXIT_MARGIN + withdrawable / 500n;
  const room = withdrawable > margin ? withdrawable - margin : 0n;
  const held = position > 0n ? position : 0n;
  return held < room ? held : room;
}

/** The refusal for asking above the maximum, worded from the real numbers: the pool's limit is mentioned only when it holds something back. */
export function overMaxText(max: bigint, position: bigint, symbol: string): string {
  return max >= position
    ? `Your position is ${fmt(position, 4)} ${symbol}, so at most ${fmt(max, 4)} ${symbol} can be withdrawn. Ask for that or less.`
    : `At most ${fmt(max, 4)} ${symbol} can be withdrawn now: your position is ${fmt(position, 4)} ${symbol}, and the pool's limit holds back the rest. Ask for that or less.`;
}

/** Sizes an owner's withdrawal against what Blend can really pay out. Refuses in plain words; with no amount, takes the most that can be withdrawn. Reads only. */
export async function planWithdraw(env: PoolRead, wallet: string, symbol: string, amount?: bigint): Promise<WithdrawPlan> {
  const { pool } = partsOf(env.stack);
  const { asset } = reserveAsset(env, symbol);
  const ctx = readCtx(env);
  const { value, stats } = await positionOf(ctx, pool, wallet, asset);
  if (value <= 0n) throw new UserError(`The wallet has nothing supplied in ${symbol}.`);
  const max = ownerMax(value, stats.withdrawable);
  if (max <= 0n) throw new UserError('Nothing can be withdrawn right now: the pool has lent out almost everything it holds, and Blend refuses a withdrawal that would leave it over its limit. Try again later.');
  if (amount !== undefined && amount <= 0n) throw new UserError('The amount to withdraw must be more than 0.');
  if (amount !== undefined && amount > max) {
    throw new UserError(overMaxText(max, value, symbol));
  }
  const chosen = amount ?? max;
  return { asset, symbol, position: value, withdrawable: stats.withdrawable, max, amount: chosen, partial: chosen < value };
}

/** The first tap of an owner's withdrawal: the wallet withdraws to itself, signed by its rule 0, never more than `planWithdraw` allows. One prompt. */
export async function prepareWithdraw(env: PoolEnv, wallet: SmartWallet, symbol: string, amount?: bigint): Promise<{ plan: WithdrawPlan; prepared: PreparedCall }> {
  const { pool, policy } = partsOf(env.stack);
  const plan = await planWithdraw(env, wallet.address, symbol, amount);
  const call = await prepared(policy, () =>
    wallet.prepareCall(env.payer, pool, 'submit', submitArgs(wallet.address, [request(REQ.withdraw, plan.asset, plan.amount)]), 0, true, {
      label: 'withdraw',
      flow: 'basic',
      allowRestore: standardRestore([policy, wallet.address]),
    }),
  );
  return { plan, prepared: call };
}

// ---- exit now

/** A position under this many stroops is dust, as for the bot and check-live. Exit now stops there. */
export const EXIT_DUST = 10_000n;
/** Rounds one press of Exit now goes through before it stops and says so (each round is one passkey prompt). */
export const EXIT_MAX_ROUNDS = 8;

/** What Exit now does next: take another round out, stop because nothing is left, or stop because the pool lets nothing more out. */
export type ExitNext =
  | { kind: 'take'; plan: WithdrawPlan; line: string }
  | { kind: 'done'; line: string }
  | { kind: 'stuck'; line: string; symbol?: string; position?: bigint };

/**
 * The next round of "take everything out now", read from the pool. `took` is what the round that just landed took out (none for the
 * first round); it only shapes the sentence. A round is the same owner withdrawal as the Withdraw panel (`planWithdraw` at its maximum),
 * so one prompt each. It stops when every supplied position is under the dust line, when the pool's limit lets nothing more out, or after
 * `EXIT_MAX_ROUNDS` rounds. It never disarms anything.
 */
export async function nextExitRound(env: PoolRead, wallet: string, round: number, took?: { amount: bigint; symbol: string }): Promise<ExitNext> {
  const back = took === undefined ? '' : `Round ${round - 1}: ${fmt(took.amount, 4)} ${took.symbol} back in your wallet. `;
  const { pool } = partsOf(env.stack);
  const ctx = readCtx(env);
  let blocked: { symbol: string; position: bigint } | undefined;
  for (const symbol of await suppliedSymbols(env, wallet)) {
    const { asset } = reserveAsset(env, symbol);
    const { value, stats } = await positionOf(ctx, pool, wallet, asset);
    if (value < EXIT_DUST) continue;
    if (round > EXIT_MAX_ROUNDS) return { kind: 'stuck', symbol, position: value, line: `${back}Stopped after ${EXIT_MAX_ROUNDS} rounds with ${fmt(value, 4)} ${symbol} still supplied. Press the button again to go on.` };
    if (ownerMax(value, stats.withdrawable) <= 0n) {
      blocked ??= { symbol, position: value };
      continue;
    }
    const plan = await planWithdraw(env, wallet, symbol);
    const rest = plan.partial ? `Round ${round}: taking out ${fmt(plan.amount, 4)} of ${fmt(plan.position, 4)} ${symbol}.` : `Round ${round}: taking out all of the ${fmt(plan.position, 4)} ${symbol}.`;
    return { kind: 'take', plan, line: took === undefined ? rest : `${back}One more prompt to take the rest. ${rest}` };
  }
  if (blocked !== undefined) {
    return { kind: 'stuck', symbol: blocked.symbol, position: blocked.position, line: `${back}The pool's utilization limit lets nothing more out right now: ${fmt(blocked.position, 4)} ${blocked.symbol} is still supplied. Nothing is lost; try again later, when the pool has more cash.` };
  }
  return { kind: 'done', line: took === undefined ? 'Nothing is supplied in this pool.' : `${back}Nothing is left in this pool.` };
}

/** How far back the status page looks for an exit of a wallet: two days of ledgers (the node keeps about seven days of events). */
export const EXIT_LOOKBACK = 34_560;

/** The newest exit the policy recorded for the wallet, said with its cause as the policy recorded it; undefined when there is none in the window. */
export async function readLastExit(env: PoolRead, wallet: string, armedLedger?: number): Promise<{ ledger: number; alarm: number; text: string } | undefined> {
  const latest = await env.chain.latestLedger();
  const since = Math.max(armedLedger ?? 0, latest - EXIT_LOOKBACK);
  const exits = await readExits(env.chain, partsOf(env.stack).policy, wallet, since);
  const last = exits[exits.length - 1];
  return last === undefined ? undefined : { ledger: last.ledger, alarm: last.reason, text: exitCauseText(last.ledger, last.reason) };
}

// ---- status

export interface WatchedLine {
  symbol: string;
  anchor: bigint;
  price: bigint | undefined;
  lower: bigint;
  upper: bigint;
  priceAgeSeconds: number | undefined;
  oracleFailed: boolean;
}

export interface PoolStatus {
  stack: StackConfig['id'];
  symbol: string;
  asset: string;
  wallet: WalletView;
  armed?: { rule: number; level: number; levelName: string; armedLedger: number; guarded: string[]; decimals: number };
  alarm?: number;
  alarmText?: string;
  status?: StatusView;
  watched: WatchedLine[];
  position?: { value: bigint; withdrawable: bigint; canWithdraw: bigint; partial: boolean };
  backstop: BackstopCheck;
  /** The note that the prices are practice prices, for stacks whose price feed is our own. */
  priceNote?: string;
  verdict?: { code: number; text: string };
  /** Stack 2: the run whose pool this status is read from (the wallet's own run when it is armed, else the default). */
  run?: number;
  /** Stack 2: the wallet is armed on this run, which the bot does not serve. */
  unservedRun?: number;
  /** The ledger every read of this status was made at (the newest, when they were not all one), and whether they were all one. */
  ledger?: number;
  consistent?: boolean;
}

/** The asset a status page looks at when the wallet is not armed: the stack's own quote asset. */
export function defaultSymbol(stack: StackConfig): string {
  for (const symbol of ['XLM', 'PUSDC']) if (stack.assets[symbol] !== undefined && stack.reserves.some((r) => r.asset === stack.assets[symbol])) return symbol;
  const first = stack.reserves[0];
  if (first === undefined) throw new UserError('This stack has no pool reserves.');
  return symbolOf(stack, first.asset);
}

export interface StatusOptions {
  /** Told in one plain line what is being read, as the read goes on. */
  onStage?: (line: string) => void;
}

/**
 * Everything the public status page shows for a wallet on one stack, every number read from the policy, the pool or the backstop: the
 * wallet's state, the alarm and its reason, the position and what can really be withdrawn now, the watched assets with anchor, price and
 * limits, the backstop against the warning line, and the policy's verdict for a stranger's exit of the whole withdrawable amount.
 *
 * Everything is read as one snapshot: the reads that do not depend on each other are made together, and the whole set is made again when its
 * reads were not all at one ledger (so a balance from before the bot's exit never stands next to a position from after it). `ledger` says where.
 */
export async function readPoolStatus(env: PoolRead, wallet: string, options: StatusOptions = {}): Promise<PoolStatus> {
  const snap = await readSnapshot(env.chain, (chain) => readPoolStatusOnce({ ...env, chain }, wallet, options.onStage ?? (() => undefined)));
  return { ...snap.value, ...(snap.ledger !== undefined ? { ledger: snap.ledger } : {}), consistent: snap.consistent };
}

async function readPoolStatusOnce(env: PoolRead, wallet: string, stage: (line: string) => void): Promise<PoolStatus> {
  const policy = partsOf(env.stack).policy;
  stage('Looking for the wallet...');
  // anyone can put a contract of their own at an address: only our wallet code is read as a wallet (nothing is said for a plain address)
  const [code, exists] = await Promise.all([env.chain.wasmHashOf(wallet).catch(() => undefined), env.chain.contractExists(wallet)]);
  if (code !== undefined && code !== KNOWN.accountWasmHash) throw new UserError('The contract at this address is not our wallet code, so there is nothing to show.');
  // the wallet's exit rule is looked for on every served run of the stack (the default run first): the page shows the run the wallet really is on
  stage('Looking for its exit rule...');
  const found = exists ? await findExitRuleAmongFast(readCtx(env), wallet, servedPools(env.stack), policy) : undefined;
  let elsewhere: number | undefined;
  if (found === undefined && exists) {
    // a rule on a run the bot does not serve is said as that, not as "not armed"
    const others = (env.stack.runs ?? []).filter((r) => !r.served);
    const other = await findExitRuleAmongFast(readCtx(env), wallet, others.map((r) => r.pool), policy);
    elsewhere = other === undefined ? undefined : runOfPool(env.stack, other.pool);
  }
  if (found !== undefined && found.pool !== env.stack.pool) env = { ...env, stack: stackForPool(env.stack, found.pool) as StackConfig };
  const { pool } = partsOf(env.stack);
  const ctx = readCtx(env);
  const rule = found?.rule;
  const note = priceNote(env.stack);
  const backstopRead = backstopCheck({ chain: env.chain, viewer: viewerOf(env), backstop: env.stack.backstop, own: ctx.own }, pool);
  if (!exists) {
    const asset = reserveAsset(env, defaultSymbol(env.stack)).asset;
    const view: WalletView = { address: wallet, exists: false, balance: 0n, supply: 0n, state: 'no-wallet' };
    return { stack: env.stack.id, symbol: symbolOf(env.stack, asset), asset, wallet: view, watched: [], backstop: await backstopRead, ...(env.stack.run !== undefined && env.stack.runs !== undefined ? { run: env.stack.run } : {}), ...(note !== undefined ? { priceNote: note } : {}) };
  }
  stage(rule === undefined ? 'Reading the position and the backstop...' : 'Reading the alarm, the position and the prices...');
  const armed = rule === undefined ? undefined : await armedOf(ctx, wallet, rule);
  const asset = armed?.guarded[0] ?? reserveAsset(env, defaultSymbol(env.stack)).asset;
  inScope(ctx, pool, 'The pool');
  inScope(ctx, asset, 'The asset');
  const symbol = symbolOf(env.stack, asset);
  const [balance, own, backstop, status] = await Promise.all([
    tokenBalance(env.chain, viewerOf(env), asset, wallet),
    positionOfFast(ctx, pool, wallet, asset),
    backstopRead,
    rule === undefined ? Promise.resolve(undefined) : statusOf(ctx, wallet, rule),
  ]);
  const supply = own.value;
  const alarm = status?.reason;
  const state: WalletState = rule !== undefined ? ((alarm ?? 0) === 0 ? 'armed' : 'alarm') : supply > 0n ? 'supplied' : balance > 0n ? 'funded' : 'created';
  const view: WalletView = { address: wallet, exists: true, balance, supply, ...(rule !== undefined ? { rule } : {}), ...(alarm !== undefined ? { alarm } : {}), state };
  const out: PoolStatus = { stack: env.stack.id, symbol, asset, wallet: view, watched: [], backstop, ...(env.stack.run !== undefined && env.stack.runs !== undefined ? { run: env.stack.run } : {}), ...(elsewhere !== undefined ? { unservedRun: elsewhere } : {}), ...(note !== undefined ? { priceNote: note } : {}) };
  if (own.value > 0n) {
    const canWithdraw = ownerMax(own.value, own.stats.withdrawable);
    out.position = { value: own.value, withdrawable: own.stats.withdrawable, canWithdraw, partial: canWithdraw < own.value };
  }
  if (rule === undefined || armed === undefined || status === undefined) return out;
  out.armed = { rule, level: armed.level, levelName: LEVELS.find((l) => l.id === armed.level)?.name ?? `level ${armed.level}`, armedLedger: armed.armed_ledger, guarded: armed.guarded, decimals: armed.pool_decimals };
  out.alarm = status.reason;
  out.alarmText = alarmText(status.reason);
  out.status = status;
  out.watched = status.assets.map((line) => ({
    symbol: symbolOf(env.stack, line.asset),
    anchor: line.anchor,
    price: line.price ?? undefined,
    lower: line.lower,
    upper: line.upper,
    priceAgeSeconds: line.price_age === undefined || line.price_age === null ? undefined : Number(line.price_age),
    oracleFailed: line.oracle_failed,
  }));
  // a stranger's exit of what can really be withdrawn: the verdict is the policy's, and 0 is never a promise
  const ask = out.position?.canWithdraw ?? 0n;
  if (ask > 0n) {
    const verdict = await verdictOf(ctx, wallet, rule, pool, [request(REQ.withdraw, asset, ask)]);
    out.verdict = { code: verdict, text: describeVerdict(verdict) };
  }
  return out;
}
