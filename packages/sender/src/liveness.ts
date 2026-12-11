// The bot's on-chain proof of life: every few minutes it observes one reserve of the practice pool. The observer's record of that
// reserve then carries a recent ledger, which anyone can read (scripts/check-live.ts does). It is a sign of life, not a proof: `observe` is
// open to anyone (and the hourly keeper writes it too), so check-live's rescue check is what proves the bot acts when it must.
import type { StackConfig } from '@astro/chain';
import type { Budget } from './budget.ts';
import type { Backend } from './engine.ts';
import type { Logger } from './log.ts';
import { reasonOf } from './log.ts';
import { abortableSleep } from './loops.ts';
import type { SourcePool } from './sources.ts';

/** What one observation counts for in the budget, in stroops (the ceiling per observation is 2,000,000; they cost about a tenth of that). */
export const LIVENESS_COUNTED = 1_000_000;
/** The symbol of the reserve that is observed for liveness. Everything that reads the signal uses this one. */
export const LIVENESS_SYMBOL = 'XLM';

/** The asset the liveness observation is about, or undefined when the stack does not list it. */
export const livenessAsset = (stack: Pick<StackConfig, 'assets'>): string | undefined => stack.assets[LIVENESS_SYMBOL];

export interface LivenessOptions {
  backend: Backend;
  sources: SourcePool;
  budget: Budget;
  logger: Logger;
  stack: string;
  pool: string;
  asset: string;
  firstMs: number;
  everyMs: number;
  /** After a failure or when no paying account is free, try again after this long. */
  retryMs?: number;
  signal: AbortSignal;
  /** When this says false the observation is skipped: a proof of life must not be written while the alarm loop is stuck. */
  healthy?: () => boolean;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** One observation. Returns true when it was sent. */
export async function observeOnce(o: Omit<LivenessOptions, 'firstMs' | 'everyMs' | 'signal'>): Promise<boolean> {
  if (o.healthy !== undefined && !o.healthy()) {
    o.logger.log('error', { stack: o.stack, reason: 'liveness withheld: the alarm loop has not run lately' });
    return false;
  }
  const lease = o.sources.lease();
  if (lease === undefined) {
    o.logger.log('no-source', { stack: o.stack, reason: 'liveness observation waits for a free paying account' });
    return false;
  }
  try {
    const verdict = o.budget.reserve('liveness', LIVENESS_COUNTED, { perWalletLimit: false });
    if (!verdict.ok) {
      o.logger.log('budget', { stack: o.stack, reason: verdict.reason });
      return false;
    }
    try {
      await o.backend.observe(lease.source, o.pool, o.asset);
    } finally {
      o.budget.commit(verdict.reservation, LIVENESS_COUNTED);
    }
    o.logger.log('liveness', { stack: o.stack, asset: o.asset, ledger: await o.backend.latestLedger() });
    return true;
  } catch (error) {
    o.logger.log('error', { stack: o.stack, reason: `liveness: ${reasonOf(error)}` });
    return false;
  } finally {
    lease.release();
  }
}

/** Observes now and then until `signal` aborts. A failed or skipped observation is tried again after `retryMs`, not after a whole period. */
export async function runLiveness(o: LivenessOptions): Promise<void> {
  const nap = o.sleep ?? abortableSleep;
  await nap(o.firstMs, o.signal);
  while (!o.signal.aborted) {
    const done = await observeOnce(o);
    await nap(done ? o.everyMs : Math.min(o.everyMs, o.retryMs ?? 30_000), o.signal);
  }
}
