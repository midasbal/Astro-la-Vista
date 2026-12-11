// What the Stack 2 demo scripts share: a step recorder that makes a script rerunnable and leaves a machine-readable record outside the
// repository, reads of a Blend reserve (utilization, what can really be withdrawn), a swap on a Stack 2 market, the adapter's price, and a
// stranger's exit. Every price move is a swap on a Stack 2 market; nothing here touches Stack 1, a shared market or a feed of others.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Asset, Keypair, Operation, xdr } from '@stellar/stellar-sdk';
import { positions, request, submitArgs, tokenBalance } from './blend.ts';
import type { Positions } from './blend.ts';
import { Chain, SimulationError, addr, bool, i128, sleep } from './chain.ts';
import { stateDir } from './keeper-state.ts';
import { ensureKey } from './keys.ts';
import { UserError, say } from './log.ts';
import { readManifest } from './manifest.ts';
import type { Manifest, Stack2Pool, Stack2Record } from './manifest.ts';
import { hasTrustline } from './stack2.ts';
import type { SoftWallet } from './wallet.ts';
import { swapToPrice } from '../setup-practice.ts';

export const UNIT = 10_000_000n;
const asked = (amount: bigint): string => (amount >= 2n ** 100n ? 'everything' : fmt(amount));
export const RATE_SCALE = 10n ** 12n;
export const REQ = { supply: 0, withdraw: 1, supplyCollateral: 2, withdrawCollateral: 3, borrow: 4, repay: 5, fillUserLiquidation: 6, fillBadDebt: 7 } as const;
export const MAX_I128 = 2n ** 127n - 1n;

/** JSON with big numbers as decimal strings. */
export const json = (value: unknown): string => JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 1);
export const fmt = (stroops: bigint, digits = 2): string => (Number(stroops) / 1e7).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export interface StepRecord {
  id: string;
  label: string;
  ledger: number;
  at: string;
  txs: string[];
  data: Record<string, unknown>;
}

export interface DemoRecord {
  name: string;
  run: number;
  pool: string;
  startedAt: string;
  steps: StepRecord[];
  results: Record<string, unknown>;
}

export interface StepOutcome {
  txs?: string[];
  data?: Record<string, unknown>;
}

/** The record of one demo run: a step that is recorded as done is not repeated, so the script can be run again to finish. Written atomically, mode 600, outside the repository. */
export class Recorder {
  readonly path: string;
  readonly record: DemoRecord;
  private readonly chain: Chain;
  constructor(chain: Chain, name: string, run: number, pool: string, dir: string = stateDir(process.env, chain.network.secretsDir)) {
    this.chain = chain;
    this.path = join(dir, `demo-${name}-run${run}.json`);
    const empty: DemoRecord = { name, run, pool, startedAt: new Date().toISOString(), steps: [], results: {} };
    if (existsSync(this.path)) {
      const found = JSON.parse(readFileSync(this.path, 'utf8')) as DemoRecord;
      if (found.name !== name || found.run !== run || found.pool !== pool) throw new UserError(`${this.path} is a record of another demo, run or pool. Not touching it.`);
      this.record = found;
    } else this.record = empty;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  has(id: string): boolean {
    return this.record.steps.some((entry) => entry.id === id);
  }
  get(id: string): StepRecord | undefined {
    return this.record.steps.find((entry) => entry.id === id);
  }
  /** Runs `fn` unless the step is recorded; returns the recorded data either way. */
  async step(id: string, label: string, fn: () => Promise<StepOutcome | void>): Promise<Record<string, unknown>> {
    const before = this.get(id);
    if (before) {
      say(`  [done earlier] ${label}`);
      return before.data;
    }
    say(`\n-- ${label}`);
    const outcome = (await fn()) ?? {};
    const entry: StepRecord = { id, label, ledger: await this.chain.latestLedger(), at: new Date().toISOString(), txs: outcome.txs ?? [], data: outcome.data ?? {} };
    this.record.steps.push(entry);
    this.save();
    return entry.data;
  }
  result(key: string, value: unknown): void {
    this.record.results[key] = value;
    this.save();
  }
  save(): void {
    const temporary = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${json(this.record)}\n`, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, this.path);
  }
}

export interface Stack2Context {
  chain: Chain;
  manifest: Manifest;
  stack2: Stack2Record;
  pool: Stack2Pool;
  run: number;
  viewer: string;
  operator: Keypair;
  poolAdmin: Keypair;
  feePayer: Keypair;
  lender: Keypair;
  borrower: Keypair;
  attacker: Keypair;
  filler: Keypair;
  policy: string;
  observer: string;
  helper: string;
  backstop: string;
  comet: string;
  adapter: string;
  /** Token contracts: PBLND, PUSDC, PCOL, QUSD. */
  tokens: Record<string, string>;
}

export function loadStack2(chain: Chain, run: number): Stack2Context {
  if (chain.network.name !== 'testnet') throw new UserError('The Stack 2 demos write to testnet only.');
  const manifest = readManifest(undefined, chain.network.passphrase);
  const stack2 = manifest?.stack2;
  const helper = manifest?.contracts.batchHelper?.id;
  if (!manifest || !stack2?.exitPolicy || !stack2.observer || !stack2.adapter || !helper) throw new UserError('Stack 2 is not set up. Run scripts/setup-stack2.ts --run N first.');
  const pool = stack2.pools.find((entry) => entry.run === run);
  if (!pool) throw new UserError(`Stack 2 has no pool for run ${run}. Run scripts/setup-stack2.ts --run ${run} first.`);
  const dir = chain.network.secretsDir;
  const key = (name: Parameters<typeof ensureKey>[1]): Keypair => ensureKey(dir, name).keypair;
  const operator = key('operator');
  return {
    chain,
    manifest,
    stack2,
    pool,
    run,
    viewer: operator.publicKey(),
    operator,
    poolAdmin: key('pool-admin'),
    feePayer: key('fee-payer'),
    lender: key('lender'),
    borrower: key('borrower'),
    attacker: key('attacker'),
    filler: key('filler'),
    policy: stack2.exitPolicy.id,
    observer: stack2.observer.id,
    helper,
    backstop: stack2.blend.backstop,
    comet: stack2.blend.comet,
    adapter: stack2.adapter.id,
    tokens: stack2.tokens,
  };
}

/** The practice token's classic asset (issued by the operator); its contract id must be the manifest's, or nothing is written. */
export function practiceAsset(ctx: Stack2Context, symbol: string): Asset {
  const asset = new Asset(symbol, ctx.operator.publicKey());
  if (asset.contractId(ctx.chain.network.passphrase) !== ctx.tokens[symbol]) throw new UserError(`${symbol} is not issued by the operator: its contract id differs from the manifest's.`);
  return asset;
}

/** A classic account needs a trustline before it can hold a practice token; added here for our own accounts only. */
export async function ensureTrust(ctx: Stack2Context, account: Keypair, symbols: string[]): Promise<void> {
  for (const symbol of symbols) {
    const asset = practiceAsset(ctx, symbol);
    if (!(await hasTrustline(ctx.chain, account, asset))) await ctx.chain.sendClassic(account, [Operation.changeTrust({ asset })], `trustline ${symbol}`);
  }
}

/** Our own four classic accounts hold PUSDC, PCOL and QUSD in these demos: give each the trustlines first (error 13 of a token is a missing trustline). */
export async function prepareAccounts(ctx: Stack2Context): Promise<void> {
  for (const account of [ctx.lender, ctx.borrower, ctx.attacker, ctx.filler]) await ensureTrust(ctx, account, ['PUSDC', 'PCOL', 'QUSD']);
}

/** Mints practice tokens (the operator issues them) until `who` holds at least `amount`. */
function ownKeypair(ctx: Stack2Context, address: string): Keypair {
  const found = [ctx.operator, ctx.poolAdmin, ctx.feePayer, ctx.lender, ctx.borrower, ctx.attacker, ctx.filler].find((key) => key.publicKey() === address);
  if (!found) throw new UserError(`${address} is not one of our own accounts.`);
  return found;
}

export async function topUp(ctx: Stack2Context, symbol: string, who: string, amount: bigint): Promise<void> {
  const token = ctx.tokens[symbol] as string;
  if (who.startsWith('G')) await ensureTrust(ctx, ownKeypair(ctx, who), [symbol]);
  const held = await tokenBalance(ctx.chain, ctx.viewer, token, who);
  if (held < amount) await ctx.chain.invoke(ctx.operator, token, 'mint', [addr(who), i128(amount - held)], { label: `mint ${symbol}`, quiet: true });
}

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
  /** The borrow rate at this utilization (annual, from Blend's rate curve and the reserve's modifier), and the supply rate it implies before the backstop's cut. */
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
  if (utilization <= target) rate = (utilization / target) * one + base;
  else if (utilization <= 0.95) rate = ((utilization - target) / (0.95 - target)) * two + one + base;
  else rate = ((utilization - 0.95) / 0.05) * three + two + one + base;
  return rate * (Number(irMod) / 1e7);
}

export async function reserveStats(ctx: Stack2Context, pool: string, asset: string): Promise<ReserveStats> {
  const raw = await ctx.chain.view<ReserveRaw>(ctx.viewer, pool, 'get_reserve', [addr(asset)]);
  const supplied = (raw.data.b_supply * raw.data.b_rate) / RATE_SCALE;
  const borrowed = (raw.data.d_supply * raw.data.d_rate) / RATE_SCALE;
  const maxUtil = raw.config.max_util / 1e7;
  const utilization = supplied === 0n ? 0 : Number(borrowed) / Number(supplied);
  // withdrawable: the most that keeps borrowed / (supplied - w) at or under the maximum
  const needSupplied = maxUtil === 0 ? supplied : BigInt(Math.ceil(Number(borrowed) / maxUtil));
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
export async function supplyValue(ctx: Stack2Context, pool: string, who: string, asset: string): Promise<bigint> {
  const stats = await reserveStats(ctx, pool, asset);
  const held: Positions = await positions(ctx.chain, ctx.viewer, pool, who);
  return ((held.supply.get(stats.indexInPool) ?? 0n) * stats.bRate) / RATE_SCALE;
}

export async function submit(ctx: Stack2Context, from: Keypair, pool: string, requests: xdr.ScVal[], label: string, maxFee?: number): Promise<{ hash: string; ledger: number }> {
  const tx = await ctx.chain.invoke(from, pool, 'submit', submitArgs(from.publicKey(), requests), { label, quiet: true, ...(maxFee ? { maxFee } : {}) });
  say(`  ${label}: tx ${tx.hash} (ledger ${tx.ledger})`);
  return { hash: tx.hash, ledger: tx.ledger };
}

export const req = (type: number, asset: string, amount: bigint): xdr.ScVal => request(type, asset, amount);

export async function alarmOf(ctx: Stack2Context, wallet: string, rule: number): Promise<number> {
  return ctx.chain.view<number>(ctx.viewer, ctx.policy, 'alarm', [addr(wallet), xdr.ScVal.scvU32(rule)]);
}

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
  losses: unknown[];
  assets: unknown[];
}

export async function statusOf(ctx: Stack2Context, wallet: string, rule: number): Promise<StatusView> {
  return ctx.chain.view<StatusView>(ctx.viewer, ctx.policy, 'status', [addr(wallet), xdr.ScVal.scvU32(rule)]);
}

/** The price our adapter answers for a token now, in seven decimals, or undefined when it answers "no price". */
export async function adapterPrice(ctx: Stack2Context, token: string): Promise<{ price: bigint; timestamp: bigint } | undefined> {
  const answer = await ctx.chain.view<{ price: bigint; timestamp: bigint } | null>(ctx.viewer, ctx.adapter, 'lastprice', [xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), addr(token)])]);
  return answer ?? undefined;
}

/**
 * One swap on a Stack 2 market that moves its price to `target` (a number of QUSD per token), paid for by `actor`. Returns the
 * transaction. Only Stack 2's own markets are ever passed here: the caller names the market from the manifest's `stack2.markets`.
 */
export async function swapMarketTo(ctx: Stack2Context, actor: Keypair, market: string, tokenSymbol: 'PCOL' | 'PUSDC', target: number): Promise<{ hash: string; ledger: number; bought: bigint }> {
  const own = tokenSymbol === 'PCOL' ? ctx.stack2.markets.collateral : ctx.stack2.markets.stable;
  if (market !== own) throw new UserError('swapMarketTo only moves the Stack 2 market of the token it is given.');
  const token = ctx.tokens[tokenSymbol] as string;
  const quote = ctx.tokens['QUSD'] as string;
  const balances = { token: await tokenBalance(ctx.chain, ctx.viewer, token, market), quote: await tokenBalance(ctx.chain, ctx.viewer, quote, market) };
  const swap = swapToPrice(balances.token, balances.quote, BigInt(Math.round(target * 1e14)));
  // a market already at the target (a rerun after a swap that did land): nothing to send
  if (swap.amount <= 1000n) return { hash: 'none (the market is already at the target)', ledger: await ctx.chain.latestLedger(), bought: 0n };
  const side = swap.sellQuote ? 'QUSD' : tokenSymbol;
  await topUp(ctx, side, actor.publicKey(), swap.amount + UNIT);
  const tx = await ctx.chain.invoke(actor, market, 'swap', [addr(actor.publicKey()), bool(swap.sellQuote), i128(swap.amount)], { label: `swap on the ${tokenSymbol} market toward ${target}`, quiet: true });
  say(`  swap ${fmt(swap.amount, 4)} ${side} on the ${tokenSymbol} market: tx ${tx.hash} (ledger ${tx.ledger})`);
  return { hash: tx.hash, ledger: tx.ledger, bought: swap.amount };
}

/** Polls the adapter until it answers a price within `tolerance` of `target`. Counts the polls that answered "no price"; `probe` (an alarm read) is sampled on every poll and the distinct consecutive values are returned. */
export async function waitForAcceptedPrice(
  ctx: Stack2Context,
  token: string,
  target: number,
  tolerance: number,
  options: { seconds?: number; probe?: () => Promise<number> } = {},
): Promise<{ ledger: number; seconds: number; noPriceReads: number; price: number; alarms: number[] }> {
  const started = Date.now();
  const limit = (options.seconds ?? 300) * 1000;
  let noPrice = 0;
  const alarms: number[] = [];
  const note = (value: number): void => {
    if (alarms[alarms.length - 1] !== value) alarms.push(value);
  };
  for (;;) {
    const answer = await adapterPrice(ctx, token);
    if (options.probe) note(await options.probe());
    if (answer === undefined) noPrice += 1;
    else {
      const price = Number(answer.price) / 1e7;
      if (Math.abs(price - target) <= tolerance * target) return { ledger: await ctx.chain.latestLedger(), seconds: (Date.now() - started) / 1000, noPriceReads: noPrice, price, alarms };
    }
    if (Date.now() - started > limit) throw new UserError(`The adapter did not accept a price near ${target} within ${options.seconds ?? 300} s.`);
    await sleep(1000);
  }
}

/** Waits until the ledger is at least `ledger`. */
export async function waitForLedger(chain: Chain, ledger: number, what: string): Promise<void> {
  let last = -1;
  for (;;) {
    const now = await chain.latestLedger();
    if (now >= ledger) return;
    if (now - last >= 60) {
      say(`  waiting for ${what}: ledger ${now} of ${ledger} (${Math.round(((ledger - now) * 5) / 60)} minutes)`);
      last = now;
    }
    await sleep(Math.min(20_000, Math.max(2_000, (ledger - now) * 1000)));
  }
}

/** The auction record, or undefined when there is none. */
export async function auctionOf(ctx: Stack2Context, pool: string, type: 0 | 1, user: string): Promise<{ block: number; bid: Map<string, bigint>; lot: Map<string, bigint> } | undefined> {
  try {
    return await ctx.chain.view<{ block: number; bid: Map<string, bigint>; lot: Map<string, bigint> }>(ctx.viewer, pool, 'get_auction', [xdr.ScVal.scvU32(type), addr(user)]);
  } catch (error) {
    if (error instanceof SimulationError) return undefined;
    throw error;
  }
}

export interface ExitResult {
  alarm: number;
  attempted: bigint;
  returned: bigint;
  hash?: string;
  ledger?: number;
  refused?: string;
}

/**
 * A stranger's exit: the fee payer sends a withdrawal for `wallet` with no passkey signature, which the wallet's exit rule allows only
 * while the alarm is on. `amount` is tried first; if Blend refuses it for liquidity (utilization over the maximum) the largest
 * amount it allows is tried, down to nothing. What was returned is the wallet's balance change, read from the chain.
 */
export async function strangerExit(ctx: Stack2Context, wallet: SoftWallet, rule: number, pool: string, asset: string, amount: bigint, label: string, ownerSigned = false): Promise<ExitResult> {
  // an unarmed wallet has no alarm to read (-1)
  const alarm = ownerSigned && rule < 0 ? -1 : await alarmOf(ctx, wallet.address, rule);
  const before = await tokenBalance(ctx.chain, ctx.viewer, asset, wallet.address);
  const stats = await reserveStats(ctx, pool, asset);
  say(`  before ${label}: withdrawable under the maximum ${fmt(stats.withdrawable)}`);
  const candidates = [amount, stats.withdrawable > 2n ? stats.withdrawable - 2n : 0n, (stats.withdrawable * 9n) / 10n, (stats.withdrawable * 5n) / 10n].filter((value, index, all) => value > 0n && value <= amount && all.indexOf(value) === index);
  let refused: string | undefined;
  for (const candidate of candidates) {
    try {
      const tx = await wallet.call(ctx.feePayer, pool, 'submit', submitArgs(wallet.address, [req(REQ.withdraw, asset, candidate)]), ownerSigned ? 0 : rule, ownerSigned, { label, quiet: true });
      const returned = (await tokenBalance(ctx.chain, ctx.viewer, asset, wallet.address)) - before;
      say(`  ${label}: alarm ${alarm}, asked ${asked(candidate)}, returned ${fmt(returned)}: tx ${tx.hash} (ledger ${tx.ledger})`);
      return { alarm, attempted: candidate, returned, hash: tx.hash, ledger: tx.ledger };
    } catch (error) {
      const first = error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error);
      refused = first;
      // only Blend's or the wallet's own refusal (a contract error) leads to a smaller amount; a network or fee error stops the run
      if (!/Error\(Contract|Error\(Auth|HostError/.test(first)) throw error;
      say(`  ${label}: asked ${asked(candidate)}: refused (${refused})`);
    }
  }
  return { alarm, attempted: amount, returned: 0n, ...(refused ? { refused } : {}) };
}

/** Runs the real keeper for Stack 2 only: its observe step (forced), so that what the observer records and the alarms read are the keeper's own work. */
export async function runKeeperObserve(): Promise<string> {
  const { execFileSync } = await import('node:child_process');
  const script = new URL('../keeper.ts', import.meta.url).pathname;
  const out = execFileSync('node', [script, '--force', '--stack', 'stack2', '--no-keepalive'], { encoding: 'utf8', maxBuffer: 10_000_000 });
  const lines = out.split('\n').filter((line) => /observed |could not be served/.test(line));
  for (const line of lines) say(`  keeper: ${line.trim()}`);
  return lines.join('\n');
}

export { tokenBalance, positions };


/** Raised when the chain and the model disagree at a step: the replay stops there and ends at the last alarm reached. */
export class Divergence extends Error {
  readonly what: string;
  readonly model: string;
  readonly chain: string;
  constructor(what: string, model: string, chain: string) {
    super(`model and chain disagree on ${what}: model ${model}, chain ${chain}`);
    this.what = what;
    this.model = model;
    this.chain = chain;
  }
}

/** Blend's auction curve (pool/src/auctions/auction.rs): the lot grows half a percent a block for 200 blocks, the bid falls the same way from block 200 to 400. */
export const lotMod = (blocks: number): number => (blocks >= 200 ? 1 : blocks * 0.005);
export const bidMod = (blocks: number): number => (blocks <= 200 ? 1 : blocks >= 400 ? 0 : 1 - (blocks - 200) * 0.005);

/** Creates an auction (anyone may): type 0 user liquidation, 1 bad debt (user is then the backstop). Returns the auction's start block. */
export async function newAuction(ctx: Stack2Context, from: Keypair, pool: string, type: 0 | 1, user: string, bid: string, lot: string): Promise<{ hash: string; ledger: number; block: number }> {
  // a rerun after the wait (or after a failed fill) finds the auction it made and goes on with it
  const existing = await auctionOf(ctx, pool, type, user);
  if (existing) {
    say(`  auction already exists, starts at block ${existing.block}`);
    return { hash: 'existing', ledger: await ctx.chain.latestLedger(), block: existing.block };
  }
  const tx = await ctx.chain.invoke(from, pool, 'new_auction', [xdr.ScVal.scvU32(type), addr(user), xdr.ScVal.scvVec([addr(bid)]), xdr.ScVal.scvVec([addr(lot)]), xdr.ScVal.scvU32(100)], { label: `new ${type === 0 ? 'liquidation' : 'bad debt'} auction`, quiet: true });
  const found = await auctionOf(ctx, pool, type, user);
  if (!found) throw new UserError('The auction was not found after it was created.');
  say(`  auction created: tx ${tx.hash} (ledger ${tx.ledger}), starts at block ${found.block}`);
  return { hash: tx.hash, ledger: tx.ledger, block: found.block };
}

/** What the backstop owes the pool in a reserve, in underlying (its dTokens at the reserve's d rate): the bad debt waiting for an auction. */
export async function backstopDebt(ctx: Stack2Context, pool: string, asset: string): Promise<bigint> {
  const stats = await reserveStats(ctx, pool, asset);
  const held = await positions(ctx.chain, ctx.viewer, pool, ctx.backstop);
  return ((held.liabilities.get(stats.indexInPool) ?? 0n) * stats.dRate) / RATE_SCALE;
}

export async function debtOf(ctx: Stack2Context, pool: string, who: string, asset: string): Promise<bigint> {
  const stats = await reserveStats(ctx, pool, asset);
  const held = await positions(ctx.chain, ctx.viewer, pool, who);
  return ((held.liabilities.get(stats.indexInPool) ?? 0n) * stats.dRate) / RATE_SCALE;
}

/** The pool must be new: no supply and no debt in either reserve, status Active. A damaged or used pool is never reused (use a new run number). */
export async function requirePristine(ctx: Stack2Context): Promise<void> {
  for (const symbol of ['PUSDC', 'PCOL']) {
    const stats = await reserveStats(ctx, ctx.pool.id, ctx.tokens[symbol] as string);
    if (stats.bSupply !== 0n || stats.dSupply !== 0n) throw new UserError(`The pool of run ${ctx.run} already has ${symbol} supply or debt. A demo starts on a fresh pool: run scripts/setup-stack2.ts with a new run number.`);
  }
  const config = await ctx.chain.view<{ status: number }>(ctx.viewer, ctx.pool.id, 'get_config');
  if (config.status !== 0) throw new UserError(`The pool of run ${ctx.run} has status ${config.status}, not Active.`);
}
