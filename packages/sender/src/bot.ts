// The bot: for each stack it serves, a list of armed wallets (stored list, events, extras), the loop that reads their alarms at every
// ledger, and the engine that exits. It knows nothing about hosting: paths and settings come in as arguments.
import { join } from 'node:path';
import { KNOWN, runOfPool, servedPools } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { urgencyOf } from './alarms.ts';
import { admit, keyOf, loadList, mergeRefs, saveList, scanArmed, serveOrder } from './discover.ts';
import type { WalletRef } from './discover.ts';
import type { Backend, Engine } from './engine.ts';
import type { Logger } from './log.ts';
import { reasonOf } from './log.ts';
import { mapLimit, watchAlarms } from './watch.ts';
import type { WatchStats } from './watch.ts';

export interface RunOptions {
  stack: StackConfig;
  backend: Backend;
  engine: Engine;
  /** The wallet list file of this stack (public addresses). */
  listPath?: string | undefined;
  /** Wallets to serve whatever the events say. */
  extra?: ReadonlyArray<string | { account: string; rule: number }>;
  /** Wallets served first when there are more than the cap. */
  priority?: ReadonlySet<string>;
  /** Used when the events API is not available to the caller (tests). */
  events?: Parameters<typeof scanArmed>[0];
  cap: number;
}

/** `C...` (rule 1) or `C...:3`. */
export function parseWallet(text: string): { account: string; rule: number } {
  const parts = text.split(':');
  const [account = '', rule = '1'] = parts;
  if (parts.length > 2) throw new Error('A wallet is written as its address, or as the address, a colon and its rule number.');
  if (!/^C[A-Z2-7]{55}$/.test(account) || !/^[1-9]\d{0,8}$/.test(rule)) throw new Error('A wallet is written as its address, or as the address, a colon and its rule number.');
  return { account, rule: Number(rule) };
}

/** New armed wallets are looked for this often (ledgers): a wallet armed a moment before a jump is served before the alarm turns on. One request per policy. */
export const EVENT_EVERY = 2;
const POSITION_EVERY = 12;
/** While an alarm is on, positions are looked at this often (ledgers), so that a wallet that supplies into an alarm is read within seconds. */
const POSITION_EVERY_IN_ALARM = 4;
const RESCAN_EVERY = 4320;
/** The most wallets checked and held per stack (more than the cap: the rest of the list is the bot's memory of who is armed). */
const ADMIT_MAX = 600;
/** The most not-yet-admitted wallets remembered per stack. */
const PENDING_MAX = 400;
/** A wallet whose reads keep failing is set aside after this many tries, until the next full rescan. */
const TRIES = 5;
/** A position under this (in stroops) does not count as a position: it is not worth a fee and must not take a slot from a real wallet. */
const DUST = 10_000n;
/** An alarm episode is over when no urgent alarm has been read on the stack for this many ledgers. */
const EPISODE_GAP = 30;

/** One stack's served wallets and what keeps them current. */
export class StackRun {
  readonly stack: StackConfig;
  readonly backend: Backend;
  readonly engine: Engine;
  readonly policy: string;
  readonly pools: ReadonlySet<string>;
  private readonly o: RunOptions;
  /** Wallets that passed the three checks. */
  private admitted = new Map<string, WalletRef>();
  /** Wallets that failed a check or could not be read, tried again at the next discovery. */
  private pending: WalletRef[] = [];
  private position = new Map<string, boolean>();
  /** Set aside until the next full rescan: not ours to serve, or reads that kept failing. Memory only, never written to the list. */
  private rejected = new Set<string>();
  private tries = new Map<string, number>();
  /** The pool each admitted wallet's rule guards (from the policy's armed record), to name its run in the log. */
  private poolOfWallet = new Map<string, string>();
  /** Wallets already reported as set aside for being on a pool that is not served: one line per process, however often they are looked at again. */
  private asideReported = new Set<string>();
  /** Wallets whose reads kept failing (a node that was down, not a wallet that is wrong): set aside for now, but never forgotten: they stay in the saved list and come back at the next full rescan. */
  private waiting = new Map<string, WalletRef>();
  /** When the alarm loop last asked which wallets to read; the proof of life is withheld when this goes stale. */
  lastDueAt = Date.now();
  private fromLedger = 0;
  private lastEvents = -Infinity;
  private lastPositions = -Infinity;
  /** The ledger at which some wallet of this stack was last read in an alarm. */
  private lastAlarmSeen = -Infinity;
  private lastRescan = -Infinity;
  private busy = new Set<string>();
  overflow = 0;
  served: WalletRef[] = [];

  constructor(options: RunOptions) {
    if (options.stack.policy === undefined || options.stack.pool === undefined) throw new Error(`${options.stack.id} has no policy or pool.`);
    this.o = options;
    this.stack = options.stack;
    this.backend = options.backend;
    this.engine = options.engine;
    this.policy = options.stack.policy;
    this.pools = new Set(servedPools(options.stack));
    const stored = options.listPath !== undefined ? loadList(options.listPath, this.policy) : undefined;
    this.fromLedger = stored?.fromLedger ?? 0;
    this.pending = [...(stored?.wallets ?? []), ...(options.extra ?? []).map((wallet) => (typeof wallet === 'string' ? { ...parseWallet(wallet), seenAtLedger: 0 } : { ...wallet, seenAtLedger: 0 }))];
  }

  private single(name: string, work: () => Promise<void>, logger: Logger): void {
    if (this.busy.has(name)) return;
    this.busy.add(name);
    void work()
      .catch((error: unknown) => logger.log('error', { stack: this.stack.id, reason: `${name}: ${reasonOf(error)}` }))
      .finally(() => this.busy.delete(name));
  }

  /** Reads the events since the last scan, admits every new wallet that passes the checks, drops those the policy no longer knows. */
  async discover(logger: Logger, ledger: number, full = false): Promise<void> {
    if (full) {
      this.rejected.clear();
      this.tries.clear();
      this.pending = [...this.pending, ...this.waiting.values()];
      this.waiting.clear();
    }
    const scan = this.o.events !== undefined ? await scanArmed(this.o.events, this.policy, full ? 0 : this.fromLedger) : { wallets: [], throughLedger: this.fromLedger };
    const name = (ref: WalletRef): string => `${ref.account}:${ref.rule}`;
    const candidates = mergeRefs([...this.admitted.values(), ...this.pending], scan.wallets).filter((ref) => !this.rejected.has(name(ref)) || this.admitted.has(name(ref)));
    const next = new Map<string, WalletRef>();
    const pending: WalletRef[] = [];
    const backend = { codeOf: (a: string) => this.o.backend.codeOf(a), armedOf: (r: WalletRef) => this.o.backend.armedOf(r), alarmOf: (r: WalletRef) => this.o.backend.alarmOf(r) };
    // wallets already admitted are kept as they are; the others are checked, a few at a time, oldest sighting first and never more than there are slots
    const slots = Math.max(0, ADMIT_MAX - this.admitted.size);
    const fresh = candidates.filter((ref) => !this.admitted.has(name(ref))).sort((a, b) => a.seenAtLedger - b.seenAtLedger).slice(0, slots + PENDING_MAX);
    const results = await mapLimit(fresh, 8, (ref) => admit(backend, ref, { accountCode: KNOWN.accountWasmHash, pools: this.pools }));
    const verdict = new Map<string, (typeof results)[number]>(fresh.map((ref, i) => [name(ref), results[i] as (typeof results)[number]]));
    for (const ref of this.admitted.values()) next.set(name(ref), ref);
    for (const ref of fresh) {
      const result = verdict.get(name(ref));
      if (result?.ok && next.size < ADMIT_MAX) {
        next.set(name(ref), ref);
        this.poolOfWallet.set(name(ref), result.armed.pool);
        this.tries.delete(name(ref));
        logger.log('admitted', { stack: this.stack.id, wallet: ref.account, rule: ref.rule, ledger });
      } else if (result?.ok) {
        pending.push(ref);
      } else if (result?.drop === true) {
        logger.log('dropped', { stack: this.stack.id, wallet: ref.account, rule: ref.rule, reason: result.reason });
      } else if (result?.transient === false) {
        // it will not change by waiting (another pool, other code): set aside until the next full rescan, and not written to the list
        this.rejected.add(name(ref));
        if (result.otherPool !== undefined && !this.asideReported.has(name(ref))) {
          this.asideReported.add(name(ref));
          const run = runOfPool(this.stack, result.otherPool);
          logger.log('aside', { stack: this.stack.id, wallet: ref.account, rule: ref.rule, ...(run !== undefined ? { run } : {}) });
        }
      } else {
        const tried = (this.tries.get(name(ref)) ?? 0) + 1;
        this.tries.set(name(ref), tried);
        if (tried >= TRIES) {
          this.rejected.add(name(ref));
          this.waiting.set(name(ref), ref);
          logger.log('error', { stack: this.stack.id, wallet: ref.account, rule: ref.rule, reason: `set aside after ${TRIES} failed reads; kept in the saved list (${result?.reason ?? 'unknown'})` });
        } else pending.push(ref);
      }
    }
    this.admitted = next;
    this.pending = pending.slice(0, PENDING_MAX);
    this.fromLedger = scan.throughLedger;
    this.lastEvents = ledger;
    if (full) this.lastRescan = ledger;
    this.reorder(logger);
    if (this.o.listPath !== undefined) saveList(this.o.listPath, { version: 1, policy: this.policy, fromLedger: this.fromLedger, wallets: mergeRefs([...this.admitted.values(), ...this.pending, ...this.waiting.values()], []) });
  }

  private episodes = new Map<number, { seen: Set<number>; last: number }>();

  /** The run a wallet's rule guards (undefined on a stack without runs, or when the pool is not known). */
  private runOf(ref: WalletRef): number | undefined {
    const pool = this.poolOfWallet.get(`${ref.account}:${ref.rule}`);
    return pool === undefined ? undefined : runOfPool(this.stack, pool);
  }

  /**
   * One summary line per alarm episode on a run of this stack (and one more when a different alarm number shows up in the same episode):
   * how many admitted wallets of that run hold a position (read, and exited when they can be) and how many hold nothing (not read at
   * all, see `due`). A stack without runs has one episode; a Stack 2 line names its run.
   */
  noteAlarm(alarm: number, ledger: number, logger: Logger, wallet?: WalletRef): void {
    if (!Number.isInteger(alarm) || alarm < 0 || urgencyOf(alarm) === 'quiet') return;
    const run = wallet === undefined ? undefined : this.runOf(wallet);
    const key = run ?? 0;
    let episode = this.episodes.get(key);
    if (episode === undefined || ledger - episode.last > EPISODE_GAP) {
      episode = { seen: new Set(), last: ledger };
      this.episodes.set(key, episode);
    }
    episode.last = ledger;
    this.lastAlarmSeen = ledger;
    if (episode.seen.has(alarm)) return;
    episode.seen.add(alarm);
    // an alarm is on: look at who holds a position now, not at the next 12 ledger check, so that no funded wallet waits out the rest of that
    this.single('positions', () => this.checkPositions(logger, ledger), logger);
    const admitted = [...this.admitted.values()].filter((ref) => run === undefined || this.runOf(ref) === run);
    const empty = admitted.filter((ref) => this.position.get(keyOf(this.policy, ref)) === false).length;
    logger.log('episode', { stack: this.stack.id, alarm, ledger, held: admitted.length - empty, empty, ...(run !== undefined ? { run } : {}) });
  }

  /** Applies the cap and its order to the admitted wallets. */
  private reorder(logger: Logger): void {
    const result = serveOrder([...this.admitted.values()], { cap: this.o.cap, hasPosition: (ref) => this.position.get(keyOf(this.policy, ref)), ...(this.o.priority ? { priority: this.o.priority } : {}) });
    this.served = result.served;
    if (result.overflow !== this.overflow && result.overflow > 0) logger.log('overflow', { stack: this.stack.id, count: result.overflow, reason: 'more armed wallets than the cap; the newest are not served' });
    this.overflow = result.overflow;
  }

  /** Looks at what every admitted wallet holds (not only the served ones), so that wallets with nothing left are read slowly and a disarmed one is dropped. */
  async checkPositions(logger: Logger, ledger: number): Promise<void> {
    await mapLimit([...this.admitted.values()], 8, async (ref) => {
      const key = keyOf(this.policy, ref);
      const info = await this.o.backend.armedOf(ref).catch(() => undefined);
      if (info === undefined) return;
      if (info === 'not-installed') {
        this.admitted.delete(`${ref.account}:${ref.rule}`);
        this.position.delete(key);
        logger.log('dropped', { stack: this.stack.id, wallet: ref.account, rule: ref.rule, reason: 'no longer armed on this policy' });
        return;
      }
      this.poolOfWallet.set(`${ref.account}:${ref.rule}`, info.pool);
      let any = false;
      for (const asset of info.guarded) {
        const held = await this.o.backend.positionOf(info.pool, ref.account, asset).catch(() => undefined);
        // a position that cannot be read counts as one: reading too often is cheaper than missing a wallet
        if (held === undefined || held.value >= DUST) any = true;
      }
      this.position.set(key, any);
    });
    this.lastPositions = ledger;
    this.reorder(logger);
  }

  /** The wallets to read at this ledger. Also starts, without waiting, whatever list upkeep is due. */
  due(ledger: number, logger: Logger): WalletRef[] {
    this.lastDueAt = Date.now();
    const rescan = ledger - this.lastRescan >= RESCAN_EVERY;
    if (rescan || ledger - this.lastEvents >= EVENT_EVERY) this.single('discover', () => this.discover(logger, ledger, rescan), logger);
    if (ledger - this.lastPositions >= (ledger - this.lastAlarmSeen <= EPISODE_GAP ? POSITION_EVERY_IN_ALARM : POSITION_EVERY)) this.single('positions', () => this.checkPositions(logger, ledger), logger);
    const fast = this.served.filter((ref) => this.position.get(keyOf(this.policy, ref)) !== false);
    return this.o.engine.due(fast, this.policy, ledger);
  }
}

export interface BotOptions {
  runs: StackRun[];
  logger: Logger;
  concurrency?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Runs every stack's loop until `signal` aborts. Returns the loops' stats. */
export async function runBot(options: BotOptions, signal: AbortSignal): Promise<WatchStats[]> {
  return Promise.all(
    options.runs.map((run) =>
      watchAlarms<WalletRef>({
        ledger: () => run.backend.latestLedger(),
        due: (ledger) => run.due(ledger, options.logger),
        read: (wallet) => run.backend.alarmOf(wallet),
        onAlarm: async (wallet, alarm, ledger) => {
          run.noteAlarm(alarm, ledger, options.logger, wallet);
          void (await run.engine.onAlarm(run.policy, wallet, alarm, ledger));
        },
        onError: (wallet, error, ledger) => options.logger.log('error', { stack: run.stack.id, ...(wallet ? { wallet: wallet.account, rule: wallet.rule } : {}), ledger, reason: reasonOf(error) }),
        ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}),
        ...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}),
        ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
        signal,
      }),
    ),
  );
}

/** Where a stack's wallet list lives under the state directory. */
export const listPathFor = (stateDir: string, stack: StackConfig): string => join(stateDir, `bot-wallets-${stack.id}.json`);
