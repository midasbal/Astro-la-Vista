// What the chain says about our own services: is the exit bot alive, is the keeper running, is the practice market stuck. The same code
// answers scripts/check-live.ts (the alert) and the site's /api/health (what a visitor sees), so the two can never disagree about a rule.
// Everything here is read-only and needs no key. A read that fails is "unknown", never "healthy".
import { Asset, Keypair, xdr as xdrTypes } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { DEPLOYER_ADDRESS } from './deployer.ts';
import { judgeCover, readCoverFacts } from './cover.ts';
import type { CoverTarget } from './cover.ts';
import { describeError, readTwice } from './errors.ts';
import { FOLLOWER_LIMITS, judgeFollowing } from './follower.ts';
import type { FollowingVerdict } from './follower.ts';
import { ledgersText } from './format.ts';
import { maxAgeLedgers } from './keeper-timing.ts';
import { KNOWN } from './network.ts';
import { readLastChange } from './practice.ts';
import { addr, sym, u32, vec } from './scval.ts';
import { servedRuns } from './stack.ts';
import type { StackConfig } from './stack.ts';

/** The thresholds. Changing one is a decision, so they are here and nowhere else. */
export const HEALTH_LIMITS = {
  /** The bot's own observation is every 5 minutes (60 ledgers); twice that is the most a live bot can show. */
  livenessLedgers: 120,
  /** How old a reserve's record may be before the keeper counts as late: derived in keeper-timing.ts (skip window, period, restart, pass budget, margin). */
  keeperLedgers: maxAgeLedgers,
  /** The practice market is stuck when this many consecutive rounds are all this far from the reference price. */
  marketRounds: 16,
  marketPercent: 10,
  /**
   * The practice price follows the real XLM price in small steps (follower.ts), so it should stay within the follower's 1 percent dead band. Warn
   * from 5 percent: the follower is behind, or paused by a visitor's move. For comparison, a pool price more than a wallet's upper width above the
   * reference sets off alarm 5: 11.7 percent for Cautious, 23.5 percent for Standard, and the stuck line below fails at 10.
   */
  marketWarnPercent: 5,
  /** The public deployer needs no balance to create wallets (the payer pays); under this many lumens is only worth a remark. */
  deployerLowLumens: 100,
} as const;

/** The symbol of the reserve that the bot observes as its sign of life. Everything that reads the signal uses this one. */
export const LIVENESS_SYMBOL = 'XLM';

export interface Check {
  name: string;
  ok: boolean;
  reason: string;
  /** A passed check that is worth a look (the drift of the practice price): shown as a warning, never a failure. */
  warn?: boolean;
}

const pass = (name: string, reason: string): Check => ({ name, ok: true, reason });
const fail = (name: string, reason: string): Check => ({ name, ok: false, reason });

/** The asset the liveness observation is about, or undefined when the stack does not list it. */
export const livenessAssetOf = (stack: Pick<StackConfig, 'assets'>): string | undefined => stack.assets[LIVENESS_SYMBOL];

/** Check "bot alive", pure. `ledger` is the observer record's ledger, or undefined when there is none. */
export function judgeLiveness(latest: number, ledger: number | undefined, max: number = HEALTH_LIMITS.livenessLedgers): Check {
  const name = 'bot alive';
  if (ledger === undefined) return fail(name, 'the observer has no record of the practice reserve: the bot has never observed it');
  const age = latest - ledger;
  if (!Number.isFinite(age) || age > max) return fail(name, `the bot's last observation of the practice reserve is ${ledgersText(age)} old (more than ${max}): the bot is not running`);
  return pass(name, `the last observation of the practice reserve is ${ledgersText(Math.max(0, age))} old (limit ${max})`);
}

/** Check "keeper", pure. */
export function judgeKeeper(latest: number, readings: { label: string; ledger: number | undefined }[], max: number = HEALTH_LIMITS.keeperLedgers): Check {
  const name = 'keeper';
  if (readings.length === 0) return fail(name, 'no reserve to look at');
  const never = readings.filter((r) => r.ledger === undefined);
  if (never.length > 0) return fail(name, `${never.length} reserve(s) were never observed (${never.slice(0, 3).map((r) => r.label).join(', ')})`);
  const old = readings.filter((r) => latest - (r.ledger as number) > max);
  if (old.length > 0) return fail(name, `${old.length} of ${readings.length} reserves were last observed more than ${max} ledgers ago (${old.slice(0, 3).map((r) => `${r.label} ${latest - (r.ledger as number)}`).join(', ')})`);
  const oldest = Math.max(...readings.map((r) => latest - (r.ledger as number)));
  return pass(name, `all ${readings.length} reserves observed within ${ledgersText(oldest)} (limit ${max})`);
}

/** Percent apart of two prices, of the second. */
export const percentApart = (a: bigint, b: bigint): number => Number(((a > b ? a - b : b - a) * 10_000n) / b) / 100;

/**
 * Check "practice market", pure. `prices` are the latest rounds, newest first. It fails when the last `rounds` rounds are all more than `percent`
 * from the reference (stuck), and passes with a warning from `warnPercent` (the price only moves when someone trades, so it drifts as the reference moves).
 */
export function judgeMarket(prices: bigint[], reference: bigint, rounds: number = HEALTH_LIMITS.marketRounds, percent: number = HEALTH_LIMITS.marketPercent, warnPercent: number = HEALTH_LIMITS.marketWarnPercent): Check {
  const name = 'practice market';
  if (reference <= 0n) return fail(name, 'the reference price could not be read');
  if (prices.length < rounds) return fail(name, `only ${prices.length} rounds of prices could be read, ${rounds} are needed to judge`);
  const apart = prices.slice(0, rounds).map((price) => percentApart(price, reference));
  if (apart.every((p) => p > percent)) return fail(name, `the last ${rounds} rounds are all more than ${percent}% from the reference price (now ${apart[0]}%): a jump was not put back`);
  const now = apart[0] as number;
  if (now >= warnPercent) return { ...pass(name, `the latest round is ${now}% ${(prices[0] as bigint) > reference ? 'above' : 'below'} the reference price (a warning from ${warnPercent}%; stuck means more than ${percent}% for ${rounds} rounds)`), warn: true };
  return pass(name, `the latest round is ${now}% from the reference price (warning from ${warnPercent}%, stuck means more than ${percent}% for ${rounds} rounds)`);
}

const otherAsset = (symbol: string): xdr.ScVal => vec([sym('Other'), sym(symbol)]);
const stellarAsset = (id: string): xdr.ScVal => vec([sym('Stellar'), addr(id)]);

/** Runs `work` over `items`, `limit` at a time, results in order. */
async function inBatches<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += limit) out.push(...(await Promise.all(items.slice(i, i + limit).map(work))));
  return out;
}

/** The ledger of the observer's record of one reserve, or undefined when it has none. */
export async function readObservation(chain: Chain, observer: string, pool: string, asset: string): Promise<number | undefined> {
  const reading = await chain.read<{ ledger: number } | null>(observer, 'reading', [addr(pool), addr(asset)]);
  return reading?.ledger;
}

/** The bot's sign of life: when the observer last recorded the practice pool's XLM reserve (Stack 1). */
export async function readLiveness(chain: Chain, stack: StackConfig | undefined): Promise<number | undefined> {
  const asset = stack ? livenessAssetOf(stack) : undefined;
  if (!stack || stack.observer === undefined || stack.pool === undefined || asset === undefined) throw new Error('Stack 1 has no XLM reserve recorded');
  return readObservation(chain, stack.observer, stack.pool, asset);
}

/** When every reserve of every stack's pool was last observed (the keeper's work). */
export async function readKeeperReadings(chain: Chain, stacks: readonly StackConfig[]): Promise<{ label: string; ledger: number | undefined }[]> {
  const readings: { label: string; ledger: number | undefined }[] = [];
  for (const stack of stacks) {
    if (stack.observer === undefined || stack.pool === undefined) continue;
    const { observer } = stack;
    // every pool the keeper serves: one per served run on Stack 2, the one pool otherwise
    const runs = servedRuns(stack);
    const pools = runs.length > 0 ? runs.map((r) => ({ id: r.pool, reserves: r.reserves, tag: ` run ${r.run}` })) : [{ id: stack.pool, reserves: stack.reserves, tag: '' }];
    for (const pool of pools) {
      readings.push(...(await inBatches(pool.reserves, 8, async (reserve) => ({ label: `${stack.id}${pool.tag} ${reserve.asset.slice(0, 6)}`, ledger: await readObservation(chain, observer, pool.id, reserve.asset) }))));
    }
  }
  return readings;
}


/**
 * What the public deployer account looks like on the network. It signs every wallet deployment and nothing else, and its key is public
 * (see deployer.ts), so anyone can change it. It must stay exactly as friendbot made it: master key weight 1, the other thresholds 0,
 * no other signer, no flags. Anything else can make every new wallet creation fail, so it is the one thing about it that is checked.
 */
export interface DeployerFacts {
  /** `undefined` when the account does not exist. */
  account?: { balance: bigint; signers: number; thresholds: number[]; flags: number; /** The extra signers themselves, when read from the chain (the restore script removes them). */ signerKeys?: SignerFact[] };
}

/** Check "deployer", pure. A low balance is a remark, never a failure: the payer pays the fees, not the deployer. */
export function judgeDeployer(facts: DeployerFacts, lowLumens: number = HEALTH_LIMITS.deployerLowLumens): Check & { lumens?: number; low?: boolean } {
  const name = 'deployer';
  const a = facts.account;
  if (a === undefined) return fail(name, 'the public deployer account does not exist: no new wallet can be created');
  const lumens = Number(a.balance / 10_000_000n);
  const found: string[] = [];
  if (a.signers > 0) found.push(`${a.signers} extra signer(s)`);
  if (a.thresholds.length !== 4) found.push('thresholds that could not be read');
  else {
    const [master, low, medium, high] = a.thresholds as [number, number, number, number];
    if (master !== 1) found.push(`master key weight ${master} (must be 1)`);
    if (low !== 0 || medium !== 0 || high !== 0) found.push(`thresholds ${low}/${medium}/${high} (must be 0/0/0)`);
  }
  if (a.flags !== 0) found.push(`account flags ${a.flags} (must be none)`);
  if (found.length > 0) return { ...fail(name, `the public deployer account was changed: ${found.join('; ')}. New wallets may not be creatable`), lumens };
  const low_ = lumens < lowLumens;
  return { ...pass(name, `the public deployer account is as it was made (${lumens.toLocaleString('en-US')} lumens${low_ ? `, under ${lowLumens}: worth topping up, though creating a wallet does not spend it` : ''})`), lumens, low: low_ };
}

/** One extra signer of the account: its kind and its 32 bytes (a signed-payload signer is only named: the restore script does not remove it). */
export interface SignerFact {
  kind: 'ed25519' | 'preAuthTx' | 'hashX' | 'signedPayload';
  bytes: Uint8Array;
}

const signerKind = (type: string): SignerFact['kind'] => (type === 'signerKeyTypeEd25519' ? 'ed25519' : type === 'signerKeyTypePreAuthTx' ? 'preAuthTx' : type === 'signerKeyTypeHashX' ? 'hashX' : 'signedPayload');

/** The deployer account's facts, from one ledger entry read. */
export async function readDeployerFacts(chain: Chain, address: string = DEPLOYER_ADDRESS): Promise<DeployerFacts> {
  const key = xdrTypes.LedgerKey.account(new xdrTypes.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() }));
  const found = await chain.entry(key);
  if (found === undefined) return {};
  if (found.value.type !== 'account') throw new Error('The deployer address holds something that is not an account.');
  const account = found.value.account;
  return { account: { balance: BigInt(account.balance), signers: account.signers.length, thresholds: bytesOf(account.thresholds), flags: Number(account.flags), signerKeys: account.signers.map((signer): SignerFact => ({ kind: signerKind(signer.key.type), bytes: signer.key.type === 'signerKeyTypeEd25519SignedPayload' ? new Uint8Array() : signer.key.value.toBytes() })) } };
}

/** The bytes of a value the SDK gives as a buffer, a byte array, a wrapper with a `value`, or a hex string. */
function bytesOf(value: unknown): number[] {
  if (typeof value === 'object' && value !== null && !(value instanceof Uint8Array) && !Array.isArray(value)) {
    if ('value' in value) return bytesOf((value as { value: unknown }).value);
    return bytesOf(String(value));
  }
  if (typeof value === 'string') return (value.match(/../g) ?? []).map((pair) => parseInt(pair, 16));
  if (value instanceof Uint8Array) return Array.from(value);
  if (Array.isArray(value)) return value.map(Number);
  return [];
}

/** The practice market's latest rounds (newest first) and the reference price they are measured against. */
export async function readMarketPrices(chain: Chain, market: string): Promise<{ prices: bigint[]; reference: bigint } | undefined> {
  const reference = await chain.read<{ price: bigint } | null>(KNOWN.reflectorDexFeed, 'lastprice', [stellarAsset(Asset.native().contractId(chain.network.passphrase))]);
  // the market answers at most 21 rounds (20 records): the follower's check needs the newest 20, the stuck check the newest 16
  const prices = await chain.read<{ price: bigint }[] | null>(market, 'prices', [otherAsset('PRAC'), u32(Math.max(HEALTH_LIMITS.marketRounds, FOLLOWER_LIMITS.failRounds) - 1)]);
  if (!reference || !prices) return undefined;
  return { prices: prices.map((p) => BigInt(p.price)), reference: BigInt(reference.price) };
}

/** What the follower's health line needs besides the prices: whether a visitor has moved the price, and when the follower last traded. */
export async function readFollowing(chain: Chain, market: string, prac: string, accounts: { trader: string; jumper: string }, warnPercent: number = HEALTH_LIMITS.marketWarnPercent): Promise<(FollowingVerdict & { prices: bigint[]; reference: bigint }) | undefined> {
  const facts = await readMarketPrices(chain, market);
  if (facts === undefined) return undefined;
  const [held, traderChange, latest] = await Promise.all([chain.read<bigint>(prac, 'balance', [addr(accounts.jumper)]).then(BigInt), readLastChange(chain, accounts.trader, prac), chain.latestLedger()]);
  const verdict = judgeFollowing({ prices: facts.prices, reference: facts.reference, moved: held > 0n, traderAgeLedgers: traderChange === undefined ? undefined : latest - traderChange }, warnPercent);
  return { ...verdict, prices: facts.prices, reference: facts.reference };
}

/** One line of the site's health: `status` is "unknown" whenever the chain could not be read. */
export interface HealthItem {
  name: 'bot' | 'keeper' | 'market' | 'deployer' | 'cover';
  status: 'ok' | 'warn' | 'bad' | 'unknown';
  /** A plain sentence. */
  text: string;
  /** Ledgers since the last sign of life (bot, keeper), when read. */
  ledgersAgo?: number;
}

export interface HealthReport {
  /** The ledger the facts were read at; absent when the network could not be read at all. */
  ledger?: number;
  items: HealthItem[];
}

const firstLine = (error: unknown): string => describeError(error).slice(0, 160);

/** Reads the bot, keeper and market facts. Each failure is that item's "unknown"; nothing is guessed. */
export async function readHealth(chain: Chain, stacks: readonly StackConfig[], options: { cover?: CoverTarget; practice?: { trader: string; jumper: string } } = {}): Promise<HealthReport> {
  const unknown = (name: HealthItem['name'], why: string): HealthItem => ({ name, status: 'unknown', text: `unknown: ${why}` });
  // a read that fails is tried once more after a short pause; a second failure names what was being read and what went wrong
  const again = <T>(work: () => Promise<T>, what: string): Promise<T> => readTwice(work, { what, pauseMs: 800 });
  let latest: number;
  try {
    latest = await again(() => chain.latestLedger(), 'the latest ledger');
  } catch (error) {
    return { items: ([...['bot', 'keeper', 'market', 'deployer'], ...(options.cover !== undefined ? ['cover'] : [])] as HealthItem['name'][]).map((name) => unknown(name, `the network could not be read (${firstLine(error)})`)) };
  }
  const items: HealthItem[] = [];
  const stack1 = stacks.find((s) => s.id === 'stack1');
  try {
    const ledger = await again(() => readLiveness(chain, stack1), "the exit bot's last observation");
    const verdict = judgeLiveness(latest, ledger);
    items.push({ name: 'bot', status: verdict.ok ? 'ok' : 'bad', text: verdict.ok ? `Exit bot: last seen ${ledgersText(Math.max(0, latest - (ledger as number)))} ago` : ledger === undefined ? 'Exit bot: never seen' : `Exit bot: last seen ${ledgersText(latest - ledger)} ago, which is too long`, ...(ledger !== undefined ? { ledgersAgo: Math.max(0, latest - ledger) } : {}) });
  } catch (error) {
    items.push(unknown('bot', firstLine(error)));
  }
  try {
    const readings = await again(() => readKeeperReadings(chain, stacks), "the keeper's observations of every reserve");
    const verdict = judgeKeeper(latest, readings);
    const seen = readings.filter((r) => r.ledger !== undefined).map((r) => latest - (r.ledger as number));
    const oldest = seen.length > 0 ? Math.max(0, ...seen) : undefined;
    items.push({ name: 'keeper', status: verdict.ok ? 'ok' : 'bad', text: verdict.ok ? `Keeper: every reserve looked at within ${ledgersText(oldest as number)}` : `Keeper: ${verdict.reason}`, ...(oldest !== undefined ? { ledgersAgo: oldest } : {}) });
  } catch (error) {
    items.push(unknown('keeper', firstLine(error)));
  }
  try {
    const market = stack1?.practiceMarket;
    if (market === undefined) throw new Error('the practice market is not in the site configuration');
    const prac = stack1?.assets['PRAC'];
    const accounts = options.practice;
    if (accounts !== undefined && prac !== undefined) {
      const following = await again(() => readFollowing(chain, market, prac, accounts), 'the practice market, the reference price and the follower');
      if (following === undefined) throw new Error('the market or the reference feed returned no price');
      const stuck = !judgeMarket(following.prices, following.reference).ok;
      items.push({ name: 'market', status: stuck || following.failed ? 'bad' : following.warn ? 'warn' : 'ok', text: stuck ? `Practice price: stuck away from the real price (${following.driftNow.toFixed(1)} percent apart for ${HEALTH_LIMITS.marketRounds} rounds)` : `Practice price: ${following.text}` });
    } else {
      const facts = await again(() => readMarketPrices(chain, market), 'the practice market and the reference price');
      if (facts === undefined) throw new Error('the market or the reference feed returned no price');
      const verdict = judgeMarket(facts.prices, facts.reference);
      const apart = percentApart(facts.prices[0] as bigint, facts.reference);
      items.push({ name: 'market', status: verdict.ok ? (verdict.warn ? 'warn' : 'ok') : 'bad', text: !verdict.ok ? 'Practice price: stuck away from the real price' : `Practice price: ${apart}% from the real price (nothing keeps it there; it moves only when someone trades)` });
    }
  } catch (error) {
    items.push(unknown('market', firstLine(error)));
  }
  try {
    const verdict = judgeDeployer(await again(() => readDeployerFacts(chain), 'the public deployer account'));
    items.push({ name: 'deployer', status: verdict.ok ? 'ok' : 'bad', text: verdict.ok ? `Wallet creation: deployer account intact${verdict.low ? ` (only ${verdict.lumens} lumens, worth topping up)` : ''}` : 'Wallet creation: the deployer account was changed, new wallets may not be created' });
  } catch (error) {
    items.push(unknown('deployer', firstLine(error)));
  }
  if (options.cover !== undefined) {
    try {
      const facts = await again(() => readCoverFacts(chain, options.cover as CoverTarget, { pulls: false }), "the second cover's queue");
      const verdict = judgeCover(facts);
      items.push({ name: 'cover', status: verdict.ok ? 'ok' : 'bad', text: verdict.ok ? `Second cover (Stack 2): ${verdict.text}` : `Second cover (Stack 2): ${verdict.reason}` });
    } catch (error) {
      items.push(unknown('cover', firstLine(error)));
    }
  }
  return { ledger: latest, items };
}
