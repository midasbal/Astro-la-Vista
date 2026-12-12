// The second cover provider ("cover2"): an ordinary account with no authority over anything that holds backstop shares in the default run of
// Stack 2 and can queue and dequeue its own shares. Queueing enough of them sets off alarm 2 (the policy fires at 30 percent of all shares
// queued); dequeueing clears it. This file holds what judges the two actions and what reads the chain for them; the routes only sign.
//
// Like the practice price controls, every limit is judged from what the chain says, never from what a server remembers. A queue is
// Blend's own record (`user_balance`), the ledger of its last change is read from the ledger entry itself (current in the same ledger, as
// the jumper's trustline is for the price), and only the daily count of pulls comes from events.
import type { xdr } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { persistentKey } from './chain.ts';
import { ledgersText } from './format.ts';
import { PRACTICE_LIMITS, ok, waitText, eventsFrom } from './practice.ts';
import type { Verdict } from './practice.ts';
import { addr, i128, struct, sym, vec } from './scval.ts';

/**
 * The limits, with the reason for each (the bot's numbers are from notes/36: the exit lands 1 to 2 ledgers after the alarm is readable,
 * a wallet armed late is admitted within 2 ledgers):
 *  - `replaceAfter` (M) 30: the cover may be put back 30 ledgers (2.5 minutes) after the pull, as the price may after a jump. By then
 *    the alarm has been on for 30 ledgers and the bot has exited every wallet it serves (it reads the alarm each ledger).
 *  - `pullAfter` (N) 30: a new pull waits 30 ledgers after a replace, so the status page shows quiet for a moment and a judge who armed
 *    right after the replace is not exited at once.
 *  - `maxStanding` (H) 150: a queue may stand at most 150 ledgers (12.5 minutes). A visitor has from ledger 30 to 150 (10 minutes) to put
 *    the cover back by hand; after that the service does it. `failMargin` 60 (5 minutes) is the room the service has (its loop runs about
 *    every minute, 12 ledgers) before check-live and /api/health call it a failure.
 *  - `pullsPerDay` 100: the ceiling a flood can reach is one pull per N + M = 60 ledgers, 288 a day; 100 a day is about one every 14
 *    minutes, enough for every judge in a day and low enough that one script cannot keep alarm 2 on all day.
 *  - `pullPct` 40 percent of ALL shares is queued by a pull, against the policy's limit of 30 percent: a margin of 10 points. `minPullPct`
 *    35 percent is the least cover2 must be able to queue (a 5 point margin), else the pull is refused in words.
 */
export const COVER_LIMITS = {
  pullAfter: 30,
  replaceAfter: 30,
  maxStanding: 150,
  failMargin: 60,
  pullsPerDay: 100,
  /** Seven decimals, as the backstop counts: 40 percent. */
  pullPct: 4_000_000n,
  minPullPct: 3_500_000n,
  /** The policy's own limit (contracts/exit-policy/src/alarm.rs `QUEUE_LIMIT`), for the texts. */
  queueLimit: 3_000_000n,
} as const;

const PCT = 10_000_000n;

export interface CoverFacts {
  latest: number;
  /** All backstop shares of the pool, queued ones included. */
  totalShares: bigint;
  /** cover2's shares that are not queued. */
  available: bigint;
  /** cover2's queued shares. */
  queued: bigint;
  /** The queued share of all shares, as the backstop reports it (seven decimals). */
  queuedPct: bigint;
  /** The ledger of the last change of cover2's backstop entry: the last pull while a queue stands, the last replace otherwise. */
  lastChange: number | undefined;
  /** Pulls (queue events of cover2) in the last day. */
  pullsToday: number;
}

export interface CoverTarget {
  backstop: string;
  pool: string;
  who: string;
}

/** The storage key of a user's backstop balance for a pool: `UserBalance(PoolUserKey { pool, user })`. */
export const userBalanceKey = (target: CoverTarget): xdr.LedgerKey => persistentKey(target.backstop, vec([sym('UserBalance'), struct({ pool: addr(target.pool), user: addr(target.who) })]));

/** The shares to queue for a pull: the target share of all shares (rounded up), never more than cover2 holds. Zero when it cannot be reached. */
export function pullAmount(f: Pick<CoverFacts, 'totalShares' | 'available'>): bigint {
  const wanted = (f.totalShares * COVER_LIMITS.pullPct + PCT - 1n) / PCT;
  const least = (f.totalShares * COVER_LIMITS.minPullPct + PCT - 1n) / PCT;
  if (f.available < least) return 0n;
  return wanted < f.available ? wanted : f.available;
}

/** Whether the cover may be pulled now. */
export function judgePull(f: CoverFacts): Verdict {
  if (f.queued > 0n) {
    const since = f.lastChange === undefined ? '' : ` (since ledger ${f.lastChange})`;
    return refuse('already pulled', `The cover is already pulled${since}. It can be put back from ${COVER_LIMITS.replaceAfter} ledgers after the pull, and the service puts it back by itself after ${COVER_LIMITS.maxStanding}.`);
  }
  if (f.lastChange !== undefined && f.latest - f.lastChange < COVER_LIMITS.pullAfter) {
    const wait = COVER_LIMITS.pullAfter - (f.latest - f.lastChange);
    return refuse('after a replace', `The cover was put back ${ledgersText(f.latest - f.lastChange)} ago. It can be pulled again ${COVER_LIMITS.pullAfter} ledgers after that, in ${waitText(wait)}.`, wait);
  }
  if (f.pullsToday >= COVER_LIMITS.pullsPerDay) {
    return refuse('daily ceiling', `The site-wide limit of ${COVER_LIMITS.pullsPerDay} pulls in one day is used up. It frees up as the oldest ones pass 24 hours.`);
  }
  if (pullAmount(f) === 0n) return refuse('too small', 'The second cover is too small to set off alarm 2 right now, so nothing was pulled.');
  return ok;
}

/** Whether the cover may be put back now. */
export function judgeReplace(f: CoverFacts): Verdict {
  if (f.queued === 0n) return refuse('not pulled', 'The cover is not pulled, so there is nothing to put back.');
  if (f.lastChange !== undefined && f.latest - f.lastChange < COVER_LIMITS.replaceAfter) {
    const wait = COVER_LIMITS.replaceAfter - (f.latest - f.lastChange);
    return refuse('after a pull', `The cover was pulled ${ledgersText(f.latest - f.lastChange)} ago. It can be put back ${COVER_LIMITS.replaceAfter} ledgers after the pull, in ${waitText(wait)}.`, wait);
  }
  return ok;
}

const refuse = (limit: string, text: string, freeInLedgers?: number): Verdict => ({ ok: false, limit, text, ...(freeInLedgers !== undefined ? { freeInLedgers } : {}) });

/** How long a queue has stood, in ledgers; undefined when none stands or its start is not known. */
export const standingFor = (f: Pick<CoverFacts, 'latest' | 'queued' | 'lastChange'>): number | undefined => (f.queued > 0n && f.lastChange !== undefined ? Math.max(0, f.latest - f.lastChange) : undefined);

/** Whether the service must put the cover back now: a queue has stood longer than H. */
export const staleQueue = (f: Pick<CoverFacts, 'latest' | 'queued' | 'lastChange'>): boolean => (standingFor(f) ?? 0) > COVER_LIMITS.maxStanding;

export type CoverCheck = { ok: true; text: string } | { ok: false; reason: string };

/** The cover line of the health check and check-live: fails when a queue has stood longer than H plus the margin. */
export function judgeCover(f: Pick<CoverFacts, 'latest' | 'queued' | 'lastChange'>): CoverCheck {
  if (f.queued === 0n) return { ok: true, text: 'in place, no queue standing' };
  const stood = standingFor(f);
  if (stood === undefined) return { ok: false, reason: 'a queue of the second cover stands and its start could not be read' };
  const limit = COVER_LIMITS.maxStanding + COVER_LIMITS.failMargin;
  if (stood > limit) return { ok: false, reason: `a queue of the second cover has stood ${ledgersText(stood)} (limit ${limit}): it should have been put back after ${COVER_LIMITS.maxStanding}` };
  return { ok: true, text: `pulled for ${ledgersText(stood)} (it is put back by itself after ${COVER_LIMITS.maxStanding} ledgers)` };
}

/** What each of the two routes signs. Fixed here: nothing in a request decides any of it. */
export type CoverAction = 'pull' | 'replace';
export function coverCall(action: CoverAction, target: CoverTarget, f: Pick<CoverFacts, 'totalShares' | 'available' | 'queued'>): { contract: string; fn: string; args: xdr.ScVal[] } {
  if (action === 'pull') return { contract: target.backstop, fn: 'queue_withdrawal', args: [addr(target.who), addr(target.pool), i128(pullAmount(f))] };
  return { contract: target.backstop, fn: 'dequeue_withdrawal', args: [addr(target.who), addr(target.pool), i128(f.queued)] };
}

/** cover2's balance in the backstop: its free shares and the sum of its queued ones. */
async function readBalance(chain: Chain, target: CoverTarget): Promise<{ shares: bigint; queued: bigint }> {
  const balance = await chain.read<{ shares: bigint; q4w: { amount: bigint }[] }>(target.backstop, 'user_balance', [addr(target.pool), addr(target.who)]);
  return { shares: BigInt(balance.shares), queued: balance.q4w.reduce((sum, entry) => sum + BigInt(entry.amount), 0n) };
}

/** The ledger a ledger entry was last changed in. */
async function lastModified(chain: Chain, key: xdr.LedgerKey): Promise<number | undefined> {
  const found = await chain.server.getLedgerEntries(key);
  return found.entries[0]?.lastModifiedLedgerSeq;
}

/** The queues cover2 made in the last day (one event each), for the daily ceiling. */
export async function readPullsToday(chain: Chain, target: CoverTarget, latest: number): Promise<number> {
  const health = await chain.server.getHealth();
  const start = Math.max(latest - PRACTICE_LIMITS.dayLedgers, (health.oldestLedger ?? 1) + 20);
  if (start > latest) return 0;
  const topics = [[sym('queue_withdrawal').toXDR('base64'), addr(target.pool).toXDR('base64'), addr(target.who).toXDR('base64')]];
  return (await eventsFrom(chain, [{ type: 'contract', contractIds: [target.backstop], topics }], start, latest)).length;
}

/** What the routes, the panel, the service loop, the keeper and the checks need, read from the chain. `pulls: false` skips the event listing (the loop and the health read do not need it). */
export async function readCoverFacts(chain: Chain, target: CoverTarget, options: { pulls?: boolean } = {}): Promise<CoverFacts> {
  const latest = await chain.latestLedger();
  const [data, balance, lastChange, pullsToday] = await Promise.all([
    chain.read<{ shares: bigint; q4w_pct: bigint }>(target.backstop, 'pool_data', [addr(target.pool)]),
    readBalance(chain, target),
    lastModified(chain, userBalanceKey(target)),
    options.pulls === false ? Promise.resolve(0) : readPullsToday(chain, target, latest),
  ]);
  return { latest, totalShares: BigInt(data.shares), available: balance.shares, queued: balance.queued, queuedPct: BigInt(data.q4w_pct), lastChange, pullsToday };
}

/** The cover2 target of a Stack 2 configuration: the default run's pool and the stack's backstop. */
export function coverTargetOf(stack: { backstop: string; pool?: string }, who: string): CoverTarget | undefined {
  return stack.pool === undefined ? undefined : { backstop: stack.backstop, pool: stack.pool, who };
}
