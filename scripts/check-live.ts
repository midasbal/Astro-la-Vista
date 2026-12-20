// A read-only check of the public chain that says whether the exit bot and the keeper are doing their jobs. It needs no key and no
// secret, writes nothing, and asks nobody but the public RPC node. It exits non-zero when any check fails, and also when it could not
// read what a check needs: it never reports OK on something it could not see. GitHub Actions runs it every 15 minutes
// (.github/workflows/live-check.yml); a failed run is the alert.
//
// The checks (thresholds are the constants in LIMITS):
//   1. bot alive      the observer's record of one reserve of the practice pool, which the bot writes every 5 minutes (anyone can, so it is a
//                     sign of life, and check 8 is the proof that it acts), is at most 120 ledgers old (about 10 minutes)
//   2. keeper         every reserve of every pool we watch has been observed in the last 1,400 ledgers (about 2 hours; the relation to the keeper's
//                     schedule and to the contract's own limit is in packages/chain/src/keeper-timing.ts)
//   3. practice market the practice market is not stuck away from the reference price (a jump that was never put back); from 5 percent apart it
//                     passes with a WARN line, because the practice price only moves when someone trades and drifts as the reference moves
//   4. deployer       the public deployer account (it signs every new wallet) exists and is exactly as friendbot made it: master weight 1, no other
//                     signer, thresholds 0, no flags (its balance is only reported; a payer pays the fees)
//   5. cover          a queue of the second cover (alarm 2 for judges on Stack 2) has not stood longer than 210 ledgers (about 17 minutes): the service
//                     puts it back after 150, so a longer one means the service and the keeper both failed. No queue is the normal state
//   6. entries        every entry our stacks depend on is there and has at least 30 days left
//   7. visitor path   a visitor's supply and arm, an observation and a payment are simulated for a probe wallet of ours (deployments/testnet.json,
//                     `practice.probeWallet`; nothing is signed or sent) on each stack, and each fee is held to its ceiling at the network's storage
//                     price (a new wallet pays up to 1.3 times the probe). It fails when a simulation fails or a fee would be refused, warns from
//                     80 percent of a ceiling, and reads the network's storage price (warns from 90 percent of the network's state target, fails
//                     from 100: above it rent rises steeply). Five days of refused arming went unseen before this check (notes/46)
//   8. rescues        no armed wallet with something to take out has stayed in alarm 3 or 4 for 90 seconds (the bot would have exited it);
//                     every run of Stack 2 is looked at, and a wallet with a position on a run that is not served fails at once, named
// Every check reads again once, after a short pause, when its first read failed; a second failure names what was being read and what the node
// said (code and message). A line that starts WARN passed. Under GitHub Actions a warning is also written as a workflow annotation.
// Usage: node scripts/check-live.ts      Environment: STELLAR_RPC_URLS (comma separated, first is primary) or STELLAR_RPC_URL; default the public testnet endpoint
import { Asset, Networks } from '@stellar/stellar-sdk';
import { HEALTH_LIMITS, READER_ADDRESS, alarmOf, explainAlarm, probeFlows, readMoveFacts, judgeVisitorPath, judgeRescuePath, UNIT, describeError, isTransportFailure, readTwice, judgeCover, judgeDeployer, judgeKeeper, judgeLiveness, judgeMarket, readFollowing, addr, positionOf, readContextFor, readCoverFacts, coverTargetOf, readDeployerFacts, readKeeperReadings, readLiveness, readMarketPrices, rpcUrlsFrom, runOfPool, servedPools, u32 } from '@astro/chain';
import type { Check, ProbeTarget, StackConfig } from '@astro/chain';
import { DEFAULT_LIMITS, DirectChain, mapLimit, scanArmed, withRetry } from '@astro/sender';
import type { WalletRef } from '@astro/sender';

import { readManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';
import { collect, daysLeft, readTtls, stackViews } from './ttl-keeper.ts';
import type { StackView } from './ttl-keeper.ts';

/** The thresholds. The three about the bot, the keeper and the market are shared with the site (packages/chain/src/health.ts); the others are here. */
export const LIMITS = {
  ...HEALTH_LIMITS,
  minDays: 30,
  /** A wallet in alarm 3 or 4 with something to take out gets this long before it counts as not rescued. */
  graceSeconds: 90,
} as const;

// the judges of the three shared checks are the site's too
export { judgeKeeper, judgeLiveness, judgeMarket };

export type { Check };

const pass = (name: string, reason: string): Check => ({ name, ok: true, reason });
const fail = (name: string, reason: string): Check => ({ name, ok: false, reason });

/** A wallet that was disarmed (or whose armed record was removed) leaves no record, so a missing one says nothing about our health. Every other entry must exist. */
const isArmedRecord = (label: string): boolean => / armed record of /.test(label);

/** Check 4, pure. `days` is undefined for an entry that was not found. An armed record that is not there is a disarmed wallet; one that is there must have its days. */
export function judgeDays(readings: { label: string; days: number | undefined }[], min: number = LIMITS.minDays, skipped: number = 0): Check {
  const name = 'entries';
  const listed = readings.length;
  readings = readings.filter((r) => r.days !== undefined || !isArmedRecord(r.label));
  if (listed === 0) return fail(name, 'no entry was listed');
  const missing = readings.filter((r) => r.days === undefined);
  if (missing.length > 0) return fail(name, `${missing.length} entries are missing or archived (${missing.slice(0, 3).map((r) => r.label).join('; ')})`);
  const low = readings.filter((r) => (r.days as number) < min);
  if (low.length > 0) return fail(name, `${low.length} entries have fewer than ${min} days left (${low.slice(0, 3).map((r) => `${r.label}: ${(r.days as number).toFixed(1)}`).join('; ')})`);
  const shortest = Math.min(...readings.map((r) => r.days as number));
  const left = skipped === 0 ? '' : `; ${skipped} armed record${skipped === 1 ? '' : 's'} on pools the keeper does not serve ${skipped === 1 ? 'was' : 'were'} not counted, because the keeper does not extend ${skipped === 1 ? 'it' : 'them'}`;
  return pass(name, `${readings.length} entries, the shortest has ${shortest.toFixed(1)} days left (minimum ${min})${left}`);
}

/** What kind of failure a read was, in one word, for the failure line. */
export type ErrorClass = 'timeout' | 'transport' | 'not found' | 'decode' | 'other';

export function errorClass(error: unknown): ErrorClass {
  const text = error instanceof Error ? `${error.name} ${error.message} ${String((error as { cause?: unknown }).cause ?? '')}` : describeError(error);
  if (/timeout|timed out|ETIMEDOUT|AbortError/i.test(text)) return 'timeout';
  if ((error as { codes?: number[] } | undefined)?.codes?.includes(NOT_INSTALLED) || /not found|not installed|404/i.test(text)) return 'not found';
  if (/XDR|decode|parse|Unexpected token|Unexpected end|Cannot convert undefined|invalid (scval|base64)/i.test(text)) return 'decode';
  if (isTransportFailure(error) || /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|network|50[0-9]|429/i.test(text)) return 'transport';
  return 'other';
}

/** An armed wallet with a position on a pool that is not served (a run that is not in the served list). */
export interface Unwatched {
  /** `CABC...XYZ rule 3` */
  wallet: string;
  run: number | undefined;
  /** The position, in the asset's units, as text. */
  amount: string;
}

/** A position under this many stroops is dust, as for the bot (it does not count as a position). */
export const DUST_STROOPS = 10_000n;

export interface Unreadable {
  /** `CABC...XYZ rule 3` */
  wallet: string;
  kind: ErrorClass;
}

export { readTwice };

const shortWallet = (account: string, rule: number): string => `${account.slice(0, 4)}...${account.slice(-3)} rule ${rule}`;

/** Check 5, pure: the wallets that were in alarm with something to take out at both looks, and the wallets that could not be read at all (named, with the kind of failure). A wallet that cannot be read is a failure, never a pass. */
export function judgeRescues(still: string[], looked: number, unreadable: Unreadable[] = [], expected = 1, unwatched: Unwatched[] = []): Check {
  const name = 'rescues';
  if (unreadable.length > 0) {
    const named = unreadable.slice(0, 3).map((u) => `${u.wallet} (${u.kind})`).join(', ');
    return fail(name, `${unreadable.length} armed wallet(s) could not be read from the chain, even after a second try, so nobody can say whether the bot rescued them: ${named}${unreadable.length > 3 ? ', and more' : ''}`);
  }
  if (unwatched.length > 0) {
    const named = unwatched.slice(0, 3).map((u) => `${u.wallet} on ${u.run === undefined ? 'a pool that is not one of the stack\'s runs' : `run ${u.run}`} holds ${u.amount}`).join(', ');
    return fail(name, `${unwatched.length} armed wallet(s) hold a position on a pool that no bot or keeper serves, so nobody would rescue them: ${named}${unwatched.length > 3 ? ', and more' : ''}`);
  }
  if (looked < expected) return fail(name, `only ${looked} armed wallet(s) could be looked at (at least ${expected} are known): the list of armed wallets is incomplete`);
  if (still.length > 0) return fail(name, `${still.length} wallet(s) are still in alarm 3 or 4 with a position ${LIMITS.graceSeconds} seconds after being seen so (${still.slice(0, 3).map((w) => w.slice(0, 8)).join(', ')}): the bot did not rescue them`);
  return pass(name, `${looked} armed wallets looked at, none in alarm 3 or 4 with something to take out`);
}

interface Context {
  chain: DirectChain;
  manifest: NonNullable<ReturnType<typeof readManifest>>;
  stacks: StackConfig[];
  views: StackView[];
  latest: number;
  /** Pause before the second try of a wallet's reads (a test sets it to 0). */
  retryPauseMs?: number;
}

async function checkLiveness(ctx: Context): Promise<Check> {
  return judgeLiveness(ctx.latest, await readLiveness(ctx.chain, ctx.stacks.find((stack) => stack.id === 'stack1')));
}

async function checkKeeper(ctx: Context): Promise<Check> {
  return judgeKeeper(ctx.latest, await readKeeperReadings(ctx.chain, ctx.stacks));
}

export async function checkCover(ctx: Context): Promise<Check> {
  const cover2 = ctx.manifest.practiceControls?.cover2;
  if (cover2 === undefined) return pass('cover', 'no second cover is set up');
  const two = ctx.stacks.find((stack) => stack.id === 'stack2');
  const target = two === undefined ? undefined : coverTargetOf(two, cover2);
  if (target === undefined) return fail('cover', 'the second cover is recorded but Stack 2 has no default pool');
  const verdict = judgeCover(await readCoverFacts(ctx.chain, target, { pulls: false }));
  return verdict.ok ? pass('cover', verdict.text) : fail('cover', verdict.reason);
}

/** Check 7: a visitor's main actions simulated for the probe wallet on each stack. Sends nothing. */
export async function checkVisitorPath(ctx: Context): Promise<Check> {
  const probe = ctx.manifest.practice?.probeWallet?.id;
  if (probe === undefined) return judgeVisitorPath([], undefined);
  const xlm = Asset.native().contractId(Networks.TESTNET);
  const targets: ProbeTarget[] = [];
  for (const stack of ctx.stacks) {
    const one = stack.id === 'stack1';
    targets.push({
      stack,
      wallet: probe,
      symbol: one ? 'XLM' : 'PUSDC',
      amount: one ? UNIT : 10n * UNIT,
      // a payment does not depend on the stack: one is enough
      ...(one && stack.helper !== undefined ? { payment: { token: xlm, to: stack.helper, amount: UNIT } } : {}),
    });
  }
  const readings = await probeFlows(ctx.chain, targets);
  const rent = await ctx.chain.rentStatus(0);
  // error 6 (NoPrice) on Stack 1 while a visitor's practice move is in progress or has just been put back is explained, like error 10; it is read (read-only) only when it happened
  const needs = readings.some((r) => r.where === 'Stack 1' && noPriceRefused(r));
  const controls = ctx.manifest.practiceControls;
  const stack1 = ctx.stacks.find((s) => s.id === 'stack1');
  const facts = needs && stack1 !== undefined && controls?.jumper !== undefined ? await readMoveFacts(ctx.chain, stack1, controls.jumper).catch(() => undefined) : undefined;
  const { kept, notes } = splitNoPrice(readings, facts);
  if (kept.length === 0 && notes.length > 0) return { name: 'visitor path', ok: true, warn: true, reason: notes.join('; ') };
  const check = judgeVisitorPath(kept, rent, await explainRefusals(ctx, kept));
  return notes.length === 0 ? check : { ...check, ...(check.ok ? { warn: true } : {}), reason: `${notes.join('; ')}; ${check.reason ?? ''}` };
}

/** How long after a practice price is put back the feed can still lack a price: the market's rounds close about two minutes behind (30 ledgers at five seconds is the margin over the 24 the site waits before a new move). */
export const NO_PRICE_SETTLE_LEDGERS = 30;

/** Whether a probe was refused by the exit policy's error 6 (`NoPrice`: a watched asset has no usable price), in the text the simulation gave. Only a supply and arm can be. */
export const noPriceRefused = (reading: { flow: string; where?: string; fee?: number | undefined; error?: string | undefined }): boolean => reading.flow === 'supply and arm' && reading.fee === undefined && /Error\(Contract, #6\)/.test(reading.error ?? '');

/**
 * What the chain says explains a missing price on Stack 1: a visitor's move of the practice price that stands, or one put back within the last NO_PRICE_SETTLE_LEDGERS. The market
 * publishes one price per round and none for a round that has not closed (contracts/practice-market/src/lib.rs), so right after a move or a restore a read finds none and arming
 * is refused with NoPrice. undefined when nothing explains it: the refusal stays a failure.
 */
export function explainNoPrice(facts: { moved: boolean; latest: number; lastRestoreLedger?: number | undefined } | undefined): string | undefined {
  if (facts === undefined) return undefined;
  if (facts.moved) return 'a visitor has moved the practice price, and the practice market has no price for a round that has not closed yet';
  if (facts.lastRestoreLedger !== undefined && facts.latest - facts.lastRestoreLedger <= NO_PRICE_SETTLE_LEDGERS) return 'a visitor has just put the practice price back, and the practice market has no price for a round that has not closed yet';
  return undefined;
}

/** The readings the judge sees, and the notes for the ones explained as a missing price (reported, not failed). */
export function splitNoPrice<T extends { flow: string; where: string; fee?: number | undefined; error?: string | undefined }>(readings: readonly T[], facts: Parameters<typeof explainNoPrice>[0]): { kept: T[]; notes: string[] } {
  const why = explainNoPrice(facts);
  const kept: T[] = [];
  const notes: string[] = [];
  for (const reading of readings) {
    if (why !== undefined && reading.where === 'Stack 1' && noPriceRefused(reading)) notes.push(`${reading.flow} on ${reading.where} skipped: the policy refused to arm because a watched asset had no usable price (error 6, NoPrice), and ${why}; it clears by itself about two minutes after the price is put back, and the check tries again at its next run`);
    else kept.push(reading);
  }
  return { kept, notes };
}

/**
 * For every stack where arming was refused because an alarm is on (policy error 10), what the chain says explains an alarm there: a visitor's
 * move of the practice price (Stack 1), a pulled second cover (Stack 2), or an alarm on our own check wallet on that pool. Reads only, and only
 * for a stack that was refused. A stack where nothing explains it is left out, so its refusal stays a failure.
 */
export async function explainRefusals(ctx: Context, readings: readonly { where: string; alarmRefused?: boolean }[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const stack of ctx.stacks) {
    const where = stack.id === 'stack1' ? 'Stack 1' : 'Stack 2';
    if (!readings.some((r) => r.where === where && r.alarmRefused === true)) continue;
    let priceMoved = false;
    let coverPulled = false;
    let checkAlarm: number | undefined;
    const controls = ctx.manifest.practiceControls;
    if (stack.id === 'stack1' && controls?.jumper !== undefined) priceMoved = (await readMoveFacts(ctx.chain, stack, controls.jumper).catch(() => undefined))?.moved === true;
    const cover2 = controls?.cover2;
    const target = stack.id === 'stack2' && cover2 !== undefined ? coverTargetOf(stack, cover2) : undefined;
    if (target !== undefined) coverPulled = ((await readCoverFacts(ctx.chain, target, { pulls: false }).catch(() => undefined))?.queued ?? 0n) > 0n;
    const view = ctx.views.find((v) => v.pool === stack.pool);
    if (view?.checkWallet !== undefined && stack.policy !== undefined) checkAlarm = await alarmOf(readContextFor(ctx.chain, stack, READER_ADDRESS), view.checkWallet.account, view.checkWallet.rule).catch(() => undefined);
    const reason = explainAlarm({ priceMoved, coverPulled, checkAlarm });
    if (reason !== undefined) out[where] = reason;
  }
  return out;
}

/** Check 8: the rescue path. Pure arithmetic over the storage price, the bot's budget as set by default, and the paying accounts' balances when they are listed. Sends nothing. */
export async function checkRescuePath(ctx: Context): Promise<Check> {
  const rent = await ctx.chain.rentStatus(0);
  const listed = ctx.manifest.practice?.botSources;
  let payers: { balancesXlm: number[]; floorXlm: number } | undefined;
  if (listed !== undefined && listed.length > 0) {
    const balances: number[] = [];
    for (const key of listed) balances.push((await ctx.chain.xlmBalance(key)) ?? 0);
    payers = { balancesXlm: balances, floorXlm: 100 };
  }
  return judgeRescuePath({ rent, ...(payers ? { payers } : {}), budget: { hour: DEFAULT_LIMITS.hour, day: DEFAULT_LIMITS.day } });
}

async function checkMarket(ctx: Context): Promise<Check> {
  const market = ctx.manifest.contracts.practiceMarket?.id;
  if (!market) return fail('practice market', 'the manifest has no practice market');
  const trader = ctx.manifest.practice?.trader;
  const jumper = ctx.manifest.practiceControls?.jumper;
  const prac = ctx.manifest.practice?.assets?.['PRAC'];
  if (trader !== undefined && jumper !== undefined && prac !== undefined) {
    // the follower's own evidence: its last trade, whether a visitor has moved the price, and how long the price has been over the warning line
    const following = await readFollowing(ctx.chain, market, prac, { trader, jumper });
    if (!following) return fail('practice market', 'the market or the reference feed returned no price');
    const stuck = judgeMarket(following.prices, following.reference);
    if (!stuck.ok) return stuck;
    if (following.failed) return fail('practice market', following.text);
    return following.warn ? { name: 'practice market', ok: true, warn: true, reason: following.text } : pass('practice market', following.text);
  }
  const facts = await readMarketPrices(ctx.chain, market);
  if (!facts) return fail('practice market', 'the market or the reference feed returned no price');
  return judgeMarket(facts.prices, facts.reference);
}

async function armedWallets(ctx: Context): Promise<Map<string, WalletRef[]>> {
  const found = new Map<string, WalletRef[]>();
  for (const stack of ctx.stacks) {
    if (stack.policy === undefined) continue;
    const scan = await withRetry(() => scanArmed(ctx.chain, stack.policy as string, 0));
    found.set(stack.id, scan.wallets);
  }
  return found;
}

/** Splits wallets by whether the pool they are armed on is one the keeper serves. A wallet whose rule is not installed (disarmed) stays with the kept ones: its record is simply absent. */
export function splitServed<T>(items: { ref: T; pool: string | undefined }[], served: ReadonlySet<string>): { kept: T[]; skipped: number } {
  const kept: T[] = [];
  let skipped = 0;
  for (const item of items) {
    if (item.pool === undefined || served.has(item.pool)) kept.push(item.ref);
    else skipped += 1;
  }
  return { kept, skipped };
}

/** The wallets of each stack that the keeper is responsible for (armed on a served pool, or not armed at all), and how many were left out. */
async function keeperWallets(ctx: Context, wallets: Map<string, WalletRef[]>): Promise<{ wallets: Map<string, WalletRef[]>; skipped: number }> {
  const out = new Map<string, WalletRef[]>();
  let skipped = 0;
  for (const stack of ctx.stacks) {
    const refs = wallets.get(stack.id) ?? [];
    if (stack.policy === undefined) {
      out.set(stack.id, refs);
      continue;
    }
    const served = new Set(servedPools(stack));
    const items: { ref: WalletRef; pool: string | undefined }[] = [];
    await mapLimit(refs, 8, async (ref) => {
      const armed = await withRetry(() => ctx.chain.read<{ pool: string }>(stack.policy as string, 'armed', [addr(ref.account), u32(ref.rule)])).catch((error: unknown) => {
        if ((error as { codes?: number[] }).codes?.includes(NOT_INSTALLED)) return undefined;
        throw error;
      });
      items.push({ ref, pool: armed?.pool });
    });
    const split = splitServed(items, served);
    out.set(stack.id, split.kept);
    skipped += split.skipped;
  }
  return { wallets: out, skipped };
}

async function checkDays(ctx: Context, all: Map<string, WalletRef[]>): Promise<Check> {
  const viewer = READER_ADDRESS;
  const { wallets, skipped } = await keeperWallets(ctx, all);
  const refs = (id: string) => (wallets.get(id) ?? []).map((w) => ({ account: w.account, rule: w.rule }));
  const items = await collect(ctx.chain as never, ctx.manifest, viewer, refs('stack1'), { stack1: refs('stack1'), stack2: refs('stack2') });
  const readings = await readTtls(ctx.chain as never, items);
  return judgeDays(readings.map((r) => ({ label: r.label, days: r.liveUntil === undefined ? undefined : daysLeft(r.liveUntil, ctx.latest) })), undefined, skipped);
}

const NOT_INSTALLED = 4;

/** Wallets that are in alarm 3 or 4 and hold something that can leave. A wallet the policy says is not armed is skipped; any other failed read is counted as unreadable. */
async function inTrouble(ctx: Context, wallets: Map<string, WalletRef[]>, only?: Set<string>): Promise<{ trouble: string[]; looked: number; unreadable: Unreadable[]; unwatched: Unwatched[] }> {
  const trouble: string[] = [];
  let looked = 0;
  const unreadable: Unreadable[] = [];
  const unwatched: Unwatched[] = [];
  for (const stack of ctx.stacks) {
    if (stack.policy === undefined || stack.pool === undefined) continue;
    const refs = (wallets.get(stack.id) ?? []).filter((w) => only === undefined || only.has(`${w.account}:${w.rule}`));
    // every run's pool is readable here, served or not: the point of the check is to see a funded wallet on a pool nobody serves
    const base = readContextFor(ctx.chain as never, stack, READER_ADDRESS);
    const read = { ...base, own: new Set([...(base.own ?? []), ...(stack.runs ?? []).map((r) => r.pool)]) };
    const served = new Set(servedPools(stack));
    await mapLimit(refs, 8, async (ref) => {
      // one wallet's reads are done as a unit: if any fails, the unit is tried once more after a pause, and only then is the wallet called unreadable
      const readWallet = async (): Promise<{ armed: boolean; trouble: boolean; unwatched?: Unwatched }> => {
        const armed = await withRetry(() => ctx.chain.read<{ pool: string; guarded: string[] }>(stack.policy as string, 'armed', [addr(ref.account), u32(ref.rule)])).catch((error: unknown) => {
          if ((error as { codes?: number[] }).codes?.includes(NOT_INSTALLED)) return undefined;
          throw error;
        });
        if (armed === undefined) return { armed: false, trouble: false };
        if (!served.has(armed.pool)) {
          // armed on a pool nobody serves: a position there is a funded wallet nobody watches
          let value = 0n;
          for (const asset of armed.guarded) value += (await withRetry(() => positionOf(read, armed.pool, ref.account, asset))).value;
          return { armed: true, trouble: false, ...(value >= DUST_STROOPS ? { unwatched: { wallet: shortWallet(ref.account, ref.rule), run: runOfPool(stack, armed.pool), amount: (Number(value) / 1e7).toFixed(2) } } : {}) };
        }
        const alarm = Number(await withRetry(() => ctx.chain.read<number | bigint>(stack.policy as string, 'alarm', [addr(ref.account), u32(ref.rule)])));
        if (alarm !== 3 && alarm !== 4) return { armed: true, trouble: false };
        for (const asset of armed.guarded) {
          const held = await withRetry(() => positionOf(read, armed.pool, ref.account, asset));
          if (held.value > 0n && held.stats.withdrawable > 2n) return { armed: true, trouble: true };
        }
        return { armed: true, trouble: false };
      };
      try {
        const result = await readTwice(readWallet, { pauseMs: ctx.retryPauseMs ?? 2_000 });
        if (result.armed) looked += 1;
        if (result.trouble) trouble.push(`${ref.account}:${ref.rule}`);
        if (result.unwatched !== undefined) unwatched.push(result.unwatched);
      } catch (error) {
        unreadable.push({ wallet: shortWallet(ref.account, ref.rule), kind: errorClass(error) });
      }
    });
  }
  return { trouble, looked, unreadable, unwatched };
}

async function checkRescues(ctx: Context, wallets: Map<string, WalletRef[]>): Promise<Check> {
  // the practice stack's own check wallet is armed and must be found, or the list of armed wallets is not complete
  const expected = ctx.views.filter((v) => v.checkWallet !== undefined).length;
  const first = await inTrouble(ctx, wallets);
  if (first.unreadable.length > 0 || first.unwatched.length > 0 || first.trouble.length === 0) return judgeRescues([], first.looked, first.unreadable, expected, first.unwatched);
  await new Promise((resolve) => setTimeout(resolve, LIMITS.graceSeconds * 1000));
  const second = await inTrouble(ctx, wallets, new Set(first.trouble));
  return judgeRescues(second.trouble, first.looked, second.unreadable, expected, first.unwatched);
}

/** The pause before the second try of a check (a test sets it to 0). */
let retryPauseMs = 2_000;
export const setRetryPause = (ms: number): void => {
  retryPauseMs = ms;
};

/**
 * Runs one check; a check that cannot read what it needs fails, it never passes by default. A check whose read failed is run once more after a
 * short pause (like the rescues check does for each wallet); the second failure says what the check was reading and what the node answered.
 */
export async function attempt(name: string, reading: string, run: () => Promise<Check>): Promise<Check> {
  try {
    return await readTwice(run, { what: reading, pauseMs: retryPauseMs });
  } catch (error) {
    return fail(name, describeError(error).startsWith('could not read') ? describeError(error) : `could not read the chain: ${describeError(error)}`);
  }
}

export async function runChecks(rpcUrls: string | readonly string[]): Promise<Check[]> {
  const urls = typeof rpcUrls === 'string' ? [rpcUrls] : [...rpcUrls];
  const chain = new DirectChain({ name: 'testnet', passphrase: Networks.TESTNET, rpcUrl: urls[0] as string, rpcUrls: urls, friendbotUrl: '' });
  const manifest = readManifest(undefined, Networks.TESTNET);
  if (!manifest) return [fail('setup', 'the deployment record deployments/testnet.json is missing')];
  const config = buildAppConfig(manifest, { commit: 'check-live', builtAt: new Date().toISOString() });
  const latest = await withRetry(() => chain.latestLedger()).catch(() => undefined);
  if (latest === undefined) return [fail('setup', 'the RPC node did not answer')];
  const ctx: Context = { chain, manifest, stacks: config.stacks as StackConfig[], views: stackViews(manifest), latest };
  const checks: Check[] = [];
  checks.push(await attempt('bot alive', "the observer's record of the practice reserve", () => checkLiveness(ctx)));
  checks.push(await attempt('keeper', "the observer's records of every reserve", () => checkKeeper(ctx)));
  checks.push(await attempt('practice market', 'the practice market and the reference price', () => checkMarket(ctx)));
  checks.push(await attempt('deployer', 'the public deployer account', async () => judgeDeployer(await readDeployerFacts(chain))));
  checks.push(await attempt('cover', "the second cover's queue", () => checkCover(ctx)));
  checks.push(await attempt('visitor path', "the simulations of a visitor's supply and arm, observation and payment", () => checkVisitorPath(ctx)));
  checks.push(await attempt('rescue path', "the bot's exit ceilings, budget and paying accounts at the storage price now", () => checkRescuePath(ctx)));
  let wallets: Map<string, WalletRef[]> | undefined;
  try {
    wallets = await readTwice(() => armedWallets(ctx), { what: 'the armed-wallet events of the policies', pauseMs: retryPauseMs });
  } catch (error) {
    const reason = describeError(error).startsWith('could not read') ? describeError(error) : `could not read the chain: ${describeError(error)}`;
    checks.push(fail('entries', reason), fail('rescues', reason));
  }
  if (wallets !== undefined) {
    const known = wallets;
    checks.push(await attempt('entries', 'the lifetime of every entry the stacks depend on', () => checkDays(ctx, known)));
    checks.push(await attempt('rescues', "each armed wallet's alarm and position", () => checkRescues(ctx, known)));
  }
  return checks;
}

export const render = (checks: Check[]): string[] => [
  ...checks.map((c) => `${c.ok ? (c.warn ? 'WARN' : 'OK  ') : 'FAIL'} ${c.name}: ${c.reason}`),
  checks.every((c) => c.ok) ? `check-live: all ${checks.length} checks passed` : `check-live: ${checks.filter((c) => !c.ok).length} of ${checks.length} checks FAILED`,
];

if (import.meta.main) {
  runChecks(rpcUrlsFrom(process.env)).then(
    (checks) => {
      for (const line of render(checks)) console.log(line);
      // under GitHub Actions a warning also becomes a workflow annotation (the run stays green)
      if (process.env['GITHUB_ACTIONS'] === 'true') for (const c of checks) if (c.ok && c.warn) console.log(`::warning title=check-live ${c.name}::${c.reason}`);
      process.exit(checks.every((c) => c.ok) ? 0 : 1);
    },
    (error: unknown) => {
      console.log(`FAIL check-live: ${describeError(error)}`);
      process.exit(1);
    },
  );
}
