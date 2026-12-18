// The practice price follower: the practice market (Stack 1) follows the real XLM price, in small steps, so that a real move of the price is what
// sets off alarm 4 for a wallet armed at the Cautious or Standard level (as it would on a real Blend pool), and alarm 5 is set off only when a
// visitor presses the jump. The pure parts (the plan of a step, the decision, the judges for the health lines) are here; the loop that trades is in
// packages/sender/src/follower.ts and runs in the bot service.
//
// WHY THE STEP IS SMALL. The price adapter of the practice pool reads the market's price per 60 second round and compares the latest closed round
// with the round before it. When the two differ by more than the asset's `max_dev` percent of the older one, it answers "no price" for that round,
// which is alarm 3 for every wallet on the pool and an exit for all of them. For PRAC (and XLM, which the adapter also reads from this market)
// the live adapter's configuration says: PRAC 20, XLM 60 (adapter `asset_configs`, read on Dec 17; the code is Blend's oracle adapter, price_data.rs
// `get_price`: `diff > old_price * max_dev / 100` gives None). So the binding limit is 20 percent between two consecutive rounds. A step of at most 1
// percent, with at least two rounds between steps, leaves a margin of 20 to 1; the hard ceiling below (2 percent, a plan above it is refused) is
// still 10 to 1. The plan is checked with the market's own integer arithmetic (`quoteSwap` is the contract's formula), so rounding is inside the
// number the plan reports, not a guess: the market holds under 1 token on each side, a stroop of rounding is about 0.00002 percent of the price.
import { Asset } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { UNIT, ledgersText } from './format.ts';
import { KNOWN } from './network.ts';
import { PRACTICE_LIMITS, readLastChange, readTransfers } from './practice.ts';
import { addr, sym, vec } from './scval.ts';
import type { StackConfig } from './stack.ts';

const SCALE14 = 100_000_000_000_000n;
const PPM = 1_000_000n;

export const FOLLOWER_LIMITS = {
  /** The adapter's `max_dev` for PRAC, in percent between two consecutive rounds (XLM, read from the same market, has 60). Read from the live adapter. */
  adapterLimitPercent: 20,
  /** No step while the price is within this many percent of the reference. */
  deadBandPercent: 1,
  /** The most one step moves the price, in percent of the price before it. */
  stepPercent: 1,
  /** A plan that would move the price more than this is refused (rounding cannot reach it; it guards the code, not the market). */
  hardStepPercent: 2,
  /** Ledgers between two steps: two market rounds (a round is 60 seconds, 12 ledgers), so the adapter sees at most one step per comparison. */
  minGapLedgers: 24,
  /** Ledgers after a restore before the follower trades again: the new move's wait (24) and one more round for the adapter's "no price" round to pass. */
  afterRestoreLedgers: PRACTICE_LIMITS.jumpAfter + 12,
  /** The reference (Reflector) is not used when its last record is older than this: the policy's own reference age limit. */
  maxReferenceAgeSeconds: 900,
  /** A drift beyond this means something is wrong with the feed or the market: the follower stops and says so. */
  maxDriftPercent: 50,
  /** The closed round's price and the market's balances must agree within this many percent, or a trade is still on its way. */
  settledPercent: 0.05,
  /** A day for the caps, in ledgers (17,280). */
  dayLedgers: PRACTICE_LIMITS.dayLedgers,
  stepsPerDay: 60,
  /** What the follower trades per day, in practice QUSD stroops (10 QUSD); a step moves well under 1 QUSD. */
  notionalPerDay: 10n * UNIT,
  /** The ceiling of one trade's fee, in stroops (the same ceiling as a jump or a restore): 60 steps cost at most 12 lumens in a day. */
  maxFee: PRACTICE_LIMITS.maxFee,
  /** How often the service looks, in milliseconds. */
  everyMs: 60_000,
  firstMs: 25_000,
  /** The trader counts as "following" when it traded within this many ledgers (3 days). */
  evidenceLedgers: 3 * PRACTICE_LIMITS.dayLedgers,
  /**
   * Closed rounds (minutes) that must all be over the warning line before the health line fails. The market answers at most 21 rounds (its `prices` refuses
   * more than 20 records). The catch-up from the 5 percent warning line to the dead band is 4 steps of about 27 ledgers (about 9 minutes), plus up to 3 minutes
   * of waiting after a visitor's restore: 12 minutes, so 20 minutes is 1.7 times what a working follower needs.
   */
  failRounds: 20,
} as const;

/** The market's own swap formula (constant product, no fee, integer division): what comes out for what goes in. */
export const amountOut = (reserveIn: bigint, reserveOut: bigint, amountIn: bigint): bigint => (reserveOut * amountIn) / (reserveIn + amountIn);

/** The price (14 decimals) of quote per token for these balances. */
export const spotOf = (token: bigint, quote: bigint): bigint => (quote * SCALE14) / token;

function isqrt(value: bigint): bigint {
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + value / x) / 2n;
  }
  return x;
}

/** The swap that moves a constant-product market from its balances to a price (14 decimals): which side to sell and how much. */
export function swapToPrice(token: bigint, quote: bigint, target: bigint): { sellQuote: boolean; amount: bigint } {
  const k = token * quote;
  const quoteAfter = isqrt((k * target) / SCALE14);
  if (quoteAfter > quote) return { sellQuote: true, amount: quoteAfter - quote };
  const tokenAfter = isqrt((k * SCALE14) / target);
  return { sellQuote: false, amount: tokenAfter - token };
}

/** How far apart two prices are, in percent of the second (a number, for sentences and limits). */
export const driftPercent = (price: bigint, reference: bigint): number => (Number(((price > reference ? price - reference : reference - price) * 10_000_000n) / reference)) / 100_000;

/** The balances after a swap, by the market's own formula. */
export function afterSwap(token: bigint, quote: bigint, sellQuote: boolean, amount: bigint): { token: bigint; quote: bigint; received: bigint } {
  if (sellQuote) {
    const received = amountOut(quote, token, amount);
    return { token: token - received, quote: quote + amount, received };
  }
  const received = amountOut(token, quote, amount);
  return { token: token + amount, quote: quote - received, received };
}

export interface StepPlan {
  sellQuote: boolean;
  amount: bigint;
  /** The price before and after (14 decimals), by the market's own arithmetic. */
  from: bigint;
  to: bigint;
  /** How far the price moves in this step, in percent of the price before. */
  movePercent: number;
}

/**
 * The step toward the reference: at most `stepPercent` of the price, and exactly the reference when the reference is nearer than that. Returns a
 * reason instead when no safe step exists (the arithmetic of the market says it would move more than the hard ceiling, or nothing at all).
 */
export function planStep(token: bigint, quote: bigint, reference: bigint, limits: { stepPercent: number; hardStepPercent: number } = FOLLOWER_LIMITS): StepPlan | { refused: string } {
  if (token <= 0n || quote <= 0n || reference <= 0n) return { refused: 'the market or the reference holds no price' };
  const from = spotOf(token, quote);
  const gap = from > reference ? from - reference : reference - from;
  const needPpm = (gap * PPM) / from;
  const stepPpm = BigInt(Math.round(limits.stepPercent * 10_000));
  const movePpm = needPpm < stepPpm ? needPpm : stepPpm;
  const target = from > reference ? (from * (PPM - movePpm)) / PPM : (from * (PPM + movePpm)) / PPM;
  if (target === from) return { refused: 'the step would not move the price' };
  const swap = swapToPrice(token, quote, target);
  if (swap.amount <= 0n) return { refused: 'the step would not move the price' };
  const next = afterSwap(token, quote, swap.sellQuote, swap.amount);
  if (next.received <= 0n || next.token <= 0n || next.quote <= 0n) return { refused: 'the step would be refused by the market' };
  const to = spotOf(next.token, next.quote);
  const movePercent = driftPercent(to, from);
  if (movePercent > limits.hardStepPercent) return { refused: `the step would move the price ${movePercent.toFixed(2)} percent, above the ${limits.hardStepPercent} percent ceiling` };
  // the step goes toward the reference, never past it
  if ((from > reference && to < reference) || (from < reference && to > reference)) {
    const past = driftPercent(to, reference);
    if (past > limits.hardStepPercent) return { refused: 'the step would go past the reference' };
  }
  return { sellQuote: swap.sellQuote, amount: swap.amount, from, to, movePercent };
}

export interface FollowerFacts {
  latest: number;
  /** The visitor's jumper holds the practice token: the price is moved and not yet put back. */
  moved: boolean;
  /** The ledger of the jumper's last change (a restore, when not moved). */
  jumperChange: number | undefined;
  /** The ledger of the follower's own last trade. */
  traderChange: number | undefined;
  token: bigint;
  quote: bigint;
  /** The market's last closed round price (14 decimals). */
  closed: bigint | undefined;
  reference: { price: bigint; timestamp: number } | undefined;
  nowSeconds: number;
  traderPrac: bigint;
  traderQusd: bigint;
}

export interface FollowerUse {
  steps: number;
  notional: bigint;
}

export type FollowerDecision = { act: true; plan: StepPlan; driftBefore: number } | { act: false; why: string; level: 'quiet' | 'waiting' | 'warn' };

const wait = (why: string): FollowerDecision => ({ act: false, why, level: 'waiting' });

/**
 * Whether to trade now, and how. Pure. `use` (the day's steps and spend, read from the chain) is only needed once a step is due; without it a due
 * step is judged against the other rules only (the caller reads it and asks again).
 */
export function decideStep(facts: FollowerFacts, use?: FollowerUse, limits: typeof FOLLOWER_LIMITS = FOLLOWER_LIMITS): FollowerDecision {
  if (facts.reference === undefined) return { act: false, why: 'the reference price could not be read', level: 'warn' };
  const age = facts.nowSeconds - facts.reference.timestamp;
  if (age > limits.maxReferenceAgeSeconds) return { act: false, why: `the reference price is ${Math.round(age / 60)} minutes old (limit ${Math.round(limits.maxReferenceAgeSeconds / 60)}), so it is not used`, level: 'warn' };
  if (facts.moved) return wait('a visitor has moved the price; waiting until it is put back');
  if (facts.jumperChange !== undefined && facts.latest - facts.jumperChange < limits.afterRestoreLedgers) return wait(`the price was put back ${ledgersText(facts.latest - facts.jumperChange)} ago; waiting ${ledgersText(limits.afterRestoreLedgers)} after a restore`);
  if (facts.token <= 0n || facts.quote <= 0n) return { act: false, why: 'the market holds no price', level: 'warn' };
  const spot = spotOf(facts.token, facts.quote);
  const drift = driftPercent(spot, facts.reference.price);
  if (drift <= limits.deadBandPercent) return { act: false, why: `${drift.toFixed(2)} percent apart, inside the ${limits.deadBandPercent} percent dead band`, level: 'quiet' };
  if (drift > limits.maxDriftPercent) return { act: false, why: `the price is ${drift.toFixed(1)} percent from the reference, more than ${limits.maxDriftPercent}: the follower stops, something is wrong with the feed or the market`, level: 'warn' };
  if (facts.traderChange !== undefined && facts.latest - facts.traderChange < limits.minGapLedgers) return wait(`the last step was ${ledgersText(facts.latest - facts.traderChange)} ago; one step per ${ledgersText(limits.minGapLedgers)}`);
  if (facts.closed !== undefined && driftPercent(facts.closed, spot) > limits.settledPercent) return wait('a trade is not yet in a closed round; waiting for it');
  const plan = planStep(facts.token, facts.quote, facts.reference.price, limits);
  if ('refused' in plan) return { act: false, why: plan.refused, level: 'warn' };
  const held = plan.sellQuote ? facts.traderQusd : facts.traderPrac;
  if (held < plan.amount) return { act: false, why: `the trader holds ${Number(held) / 1e7} of the ${plan.sellQuote ? 'QUSD' : 'PRAC'} this step needs (${Number(plan.amount) / 1e7}); it needs a top-up from the operator`, level: 'warn' };
  if (use !== undefined) {
    if (use.steps >= limits.stepsPerDay) return { act: false, why: `the daily cap of ${limits.stepsPerDay} steps is used up`, level: 'warn' };
    if (use.notional + (plan.sellQuote ? plan.amount : afterSwap(facts.token, facts.quote, false, plan.amount).received) > limits.notionalPerDay) return { act: false, why: `the daily cap of ${Number(limits.notionalPerDay / UNIT)} practice QUSD traded is used up`, level: 'warn' };
  }
  return { act: true, plan, driftBefore: drift };
}

/** "2.3712" for a price with 14 decimals. */
export const priceText = (price: bigint): string => (Number((price * 10_000n + SCALE14 / 2n) / SCALE14) / 10_000).toFixed(4);

/** The one line a step leaves in the log: "practice market: 2.3712 to 2.3478, reference 2.2620, drift now 3.8 percent". */
export const stepLine = (plan: StepPlan, reference: bigint): string => `practice market: ${priceText(plan.from)} to ${priceText(plan.to)}, reference ${priceText(reference)}, drift now ${driftPercent(plan.to, reference).toFixed(1)} percent`;

const stellarXlm = (chain: Chain): ReturnType<typeof vec> => vec([sym('Stellar'), addr(Asset.native().contractId(chain.network.passphrase))]);

/** The follower's accounts and tokens, from the generated config: refuses to run on anything that is not complete. */
export interface FollowerTarget {
  market: string;
  prac: string;
  qusd: string;
  trader: string;
  jumper: string;
}

export function followerTargetOf(stack1: StackConfig, controls: { trader?: string; jumper?: string } | undefined): FollowerTarget | undefined {
  const market = stack1.practiceMarket;
  const prac = stack1.assets['PRAC'];
  const qusd = stack1.assets['QUSD'];
  if (market === undefined || prac === undefined || qusd === undefined || controls?.trader === undefined || controls.jumper === undefined) return undefined;
  return { market, prac, qusd, trader: controls.trader, jumper: controls.jumper };
}

/** Everything one decision needs, from the chain (a handful of reads, in parallel). */
export async function readFollowerFacts(chain: Chain, target: FollowerTarget, nowSeconds: number = Math.floor(Date.now() / 1000)): Promise<FollowerFacts> {
  const bal = (token: string, who: string): Promise<bigint> => chain.read<bigint>(token, 'balance', [addr(who)]).then(BigInt);
  const [latest, held, jumperChange, traderChange, token, quote, closed, reference, traderPrac, traderQusd] = await Promise.all([
    chain.latestLedger(),
    bal(target.prac, target.jumper),
    readLastChange(chain, target.jumper, target.prac),
    readLastChange(chain, target.trader, target.prac),
    bal(target.prac, target.market),
    bal(target.qusd, target.market),
    chain.read<{ price: bigint } | null>(target.market, 'lastprice', [vec([sym('Other'), sym('PRAC')])]).catch(() => null),
    chain.read<{ price: bigint; timestamp: bigint | number } | null>(KNOWN.reflectorDexFeed, 'lastprice', [stellarXlm(chain)]).catch(() => null),
    bal(target.prac, target.trader),
    bal(target.qusd, target.trader),
  ]);
  return {
    latest,
    moved: held > 0n,
    jumperChange: held > 0n ? undefined : jumperChange,
    traderChange,
    token,
    quote,
    closed: closed ? BigInt(closed.price) : undefined,
    reference: reference ? { price: BigInt(reference.price), timestamp: Number(reference.timestamp) } : undefined,
    nowSeconds,
    traderPrac,
    traderQusd,
  };
}

/** The follower's steps and spend over the last day, from the chain: every step moves practice QUSD between the trader and the market, once. */
export async function readFollowerUse(chain: Chain, target: FollowerTarget): Promise<FollowerUse> {
  const since = (await chain.latestLedger()) - FOLLOWER_LIMITS.dayLedgers;
  const [into, out] = await Promise.all([
    readTransfers(chain, target.qusd, { from: target.trader, to: target.market }, since),
    readTransfers(chain, target.qusd, { from: target.market, to: target.trader }, since),
  ]);
  return { steps: into.length + out.length, notional: [...into, ...out].reduce((sum, event) => sum + event.amount, 0n) };
}

// ---- the health lines

export interface FollowingFacts {
  /** The latest closed round's price and the reference (14 decimals). */
  prices: bigint[];
  reference: bigint;
  /** A visitor has moved the price and not put it back. */
  moved: boolean;
  /** Ledgers since the follower's own last trade; undefined when it never traded. */
  traderAgeLedgers: number | undefined;
}

export interface FollowingVerdict {
  /** The follower has traded recently (it is set up and working, as far as the chain shows). */
  following: boolean;
  /** The line for the status page and the checks. */
  text: string;
  /** Passes with a warning from `warnPercent`. */
  warn: boolean;
  /** Fails: the follower is running but the price has stayed over the warning line for the whole `failRounds` window. */
  failed: boolean;
  driftNow: number;
}

/** What the chain says about the follower, for /api/health and check-live. Pure. */
export function judgeFollowing(f: FollowingFacts, warnPercent: number, limits: typeof FOLLOWER_LIMITS = FOLLOWER_LIMITS): FollowingVerdict {
  const driftNow = f.prices.length > 0 ? driftPercent(f.prices[0] as bigint, f.reference) : Number.NaN;
  const following = f.traderAgeLedgers !== undefined && f.traderAgeLedgers <= limits.evidenceLedgers;
  const apart = Number.isNaN(driftNow) ? '?' : driftNow.toFixed(1);
  const over = f.prices.length >= limits.failRounds && f.prices.slice(0, limits.failRounds).every((p) => driftPercent(p, f.reference) >= warnPercent);
  if (f.moved) return { following, text: `moved by a visitor (${apart} percent from the real price); the follower waits until it is put back`, warn: false, failed: false, driftNow };
  if (following && over) return { following, text: `${apart} percent from the real price for ${limits.failRounds} rounds although the follower traded ${Math.round((f.traderAgeLedgers as number) / 12)} minutes ago; it catches up from the warning line in about 12 minutes, so it is stuck`, warn: false, failed: true, driftNow };
  const warn = driftNow >= warnPercent;
  if (following) return { following, text: warn ? `${apart} percent from the real price, which is more than the follower should leave; it steps toward the real price one step per ${limits.minGapLedgers} ledgers` : `following the real price, ${apart} percent apart`, warn, failed: false, driftNow };
  return { following, text: `${apart} percent from the real price; the follower has not traded in the last 3 days, so nothing keeps it near the real price (it moves only when someone trades)`, warn, failed: false, driftNow };
}
