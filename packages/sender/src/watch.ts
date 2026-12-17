// The loop: at every new ledger, read the alarm of every wallet that is due, a bounded number at once, and hand any non-zero alarm
// to the engine without waiting for it (the other reads go on). A busy wallet is never skipped: a failed read is tried again with
// a growing pause, and only after the tries are used up is the failure reported (the next ledger reads it again anyway).

import { INTERNAL_ERROR, describeError, rpcCodeOf } from '@astro/chain';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `work` over `items` with at most `limit` at once. Results keep the order of the items. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await work(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, lane));
  return results;
}

/** A pause that grows with each try and is spread by `rand` so that many readers do not retry together: 250 ms, 500, 1000, capped at 4 s. */
export const backoffMs = (attempt: number, rand: () => number = Math.random): number => Math.round(Math.min(4000, 250 * 2 ** attempt) * (0.5 + rand() / 2));

/** A failure worth trying again: the node is busy or unreachable (429, 5xx, a dropped connection, a timeout). A contract's refusal is not. */
export function isRetryable(error: unknown): boolean {
  const status = (error as { response?: { status?: number }; status?: number } | undefined)?.response?.status ?? (error as { status?: number } | undefined)?.status;
  if (typeof status === 'number') return status === 429 || status >= 500;
  // the node's own JSON-RPC internal error (-32603) is a busy or restarting node, not an answer about the request
  if (rpcCodeOf(error) === INTERNAL_ERROR) return true;
  const text = error instanceof Error ? `${error.name} ${error.message} ${String((error as { code?: unknown }).code ?? '')}` : describeError(error);
  if (/Error\(Contract|Error\(Auth|HostError|not installed/i.test(text)) return false;
  return /429|too many requests|50[0-9]|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|UND_ERR|fetch failed|socket|timeout|timed out|network|Bad Gateway|Service Unavailable/i.test(text);
}

export interface WatchStats {
  ledger: number;
  ticks: number;
  reads: number;
  retries: number;
  errors: number;
  lastTickMs: number;
}

export interface WatchOptions<W> {
  /** The latest ledger sequence. */
  ledger(): Promise<number>;
  /** The wallets to read at this ledger. */
  due(ledger: number): readonly W[];
  /** The alarm of a wallet. */
  read(wallet: W): Promise<number>;
  /** Called for each non-zero alarm; not waited for. */
  onAlarm(wallet: W, alarm: number, ledger: number): void | Promise<void>;
  /** Called when a read failed after all its tries, or the ledger could not be read. */
  onError?(wallet: W | undefined, error: unknown, ledger: number): void;
  concurrency?: number;
  tries?: number;
  sleep?: (ms: number) => Promise<void>;
  rand?: () => number;
  now?: () => number;
}

/** One ledger's work: read every due wallet, hand over each alarm. Exported for tests; `watchAlarms` calls it once per new ledger. */
export async function tickOnce<W>(options: WatchOptions<W>, ledger: number, stats: WatchStats): Promise<void> {
  const nap = options.sleep ?? sleep;
  const now = options.now ?? Date.now;
  const started = now();
  const wallets = options.due(ledger);
  await mapLimit(wallets, options.concurrency ?? 16, async (wallet) => {
    const tries = options.tries ?? 3;
    for (let attempt = 0; attempt < tries; attempt++) {
      try {
        stats.reads += 1;
        const alarm = await options.read(wallet);
        if (alarm !== 0) {
          // not waited for: an exit for one wallet must not hold up the reads of the others
          void Promise.resolve(options.onAlarm(wallet, alarm, ledger)).catch((error: unknown) => options.onError?.(wallet, error, ledger));
        }
        return;
      } catch (error) {
        if (attempt + 1 >= tries || !isRetryable(error)) {
          stats.errors += 1;
          options.onError?.(wallet, error, ledger);
          return;
        }
        stats.retries += 1;
        await nap(backoffMs(attempt, options.rand));
      }
    }
  });
  stats.ticks += 1;
  stats.ledger = ledger;
  stats.lastTickMs = now() - started;
}

/** Runs until `signal` aborts: polls the ledger about once a second and runs a tick for each new one. */
export async function watchAlarms<W>(options: WatchOptions<W> & { pollMs?: number; signal?: AbortSignal; stats?: WatchStats }): Promise<WatchStats> {
  const stats = options.stats ?? { ledger: 0, ticks: 0, reads: 0, retries: 0, errors: 0, lastTickMs: 0 };
  const nap = options.sleep ?? sleep;
  let failures = 0;
  while (options.signal?.aborted !== true) {
    try {
      const ledger = await options.ledger();
      failures = 0;
      if (ledger > stats.ledger) await tickOnce(options, ledger, stats);
      await nap(options.pollMs ?? 1000);
    } catch (error) {
      stats.errors += 1;
      options.onError?.(undefined, error, stats.ledger);
      await nap(backoffMs(Math.min(failures++, 4), options.rand));
    }
  }
  return stats;
}

/** Runs `work`; a busy or unreachable node (see `isRetryable`) is tried again after a pause, up to `tries` times in all. Anything else is thrown at once. */
export async function withRetry<T>(work: () => Promise<T>, options: { tries?: number; sleep?: (ms: number) => Promise<void>; rand?: () => number } = {}): Promise<T> {
  const tries = options.tries ?? 5;
  const pause = options.sleep ?? sleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (attempt + 1 >= tries || !isRetryable(error)) throw error;
      await pause(backoffMs(attempt, options.rand));
    }
  }
}
