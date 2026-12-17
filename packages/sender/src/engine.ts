// The engine: what happens when a wallet's alarm reads non-zero. One wallet is handled by one task at a time (a state per wallet), a
// send needs a free source and a yes from the budget, the amounts are tried largest first, and everything that was sent is journaled.
// All chain work goes through a `Backend`, so the whole decision path runs in tests without a network.
import type { ExitTicket, TxSource } from '@astro/chain';
import { EXIT_MARGIN, FEE_CEILING, RESCUE_HARD_MAX, SimulationError, exitCandidates, raisedBy, sizeExit } from '@astro/chain';
import { urgencyOf } from './alarms.ts';
import type { Budget, Reservation } from './budget.ts';
import { keyOf } from './discover.ts';
import type { ArmedInfo, WalletRef } from './discover.ts';
import type { Journal } from './journal.ts';
import { reasonOf } from './log.ts';
import type { Logger } from './log.ts';
import type { SourcePool } from './sources.ts';
import { isRetryable } from './watch.ts';

/** The largest request amount: Blend takes at most what the wallet holds, so this asks for the whole position (as the replay's full exit does). */
export const MAX_I128 = 2n ** 127n - 1n;

export interface PreparedSend {
  /** Stroops, at least. */
  fee: number;
  cap: number;
  /** `onSent` is called with each signed transaction's hash BEFORE it is submitted, and again with 'unsent' if the node did not take it. */
  send(onSent: (hash: string, state?: 'unsent') => void): Promise<{ hash: string; ledger: number; feeCharged: number }>;
}

export interface Backend {
  latestLedger(): Promise<number>;
  /** The code hash of a contract, or undefined when there is none. */
  codeOf(account: string): Promise<string | undefined>;
  armedOf(wallet: WalletRef): Promise<ArmedInfo | 'not-installed'>;
  alarmOf(wallet: WalletRef): Promise<number>;
  /** What a wallet holds in a reserve (underlying stroops) and what the pool lets out now. */
  positionOf(pool: string, wallet: string, asset: string): Promise<{ value: bigint; withdrawable: bigint }>;
  /** A ticket for the higher exit ceiling, only from a verdict of 0 for exactly this exit. */
  ticketFor(wallet: WalletRef, pool: string, asset: string, amount: bigint): Promise<ExitTicket | undefined>;
  prepareExit(source: TxSource, wallet: WalletRef, pool: string, asset: string, amount: bigint, options: { ledger: number; ticket?: ExitTicket }): Promise<PreparedSend>;
  /** One observation of a reserve, paid by `source`. */
  observe(source: TxSource, pool: string, asset: string): Promise<void>;
  /** Whether a transaction is known to have succeeded, failed, or is not found. */
  txStatus(hash: string): Promise<'success' | 'failed' | 'unknown'>;
  /** How many times the network's storage price is above the price the fee ceilings were set at (1 or more). Left out by a backend that cannot say. */
  rentScale?(): Promise<number>;
}

type Phase = 'idle' | 'busy' | 'settling';
interface State {
  phase: Phase;
  /** For `settling` after a restart: the hash that was in the air. */
  hash?: string;
  /** The wallet has nothing left to exit; it is read again at this ledger. */
  quietUntil?: number;
}

export interface EngineOptions {
  backend: Backend;
  sources: SourcePool;
  budget: Budget;
  journal: Journal;
  logger: Logger;
  stack: string;
  /** Idle wallets (no position) are read again after this many ledgers. */
  idleLedgers?: number;
  /** How long a wallet's armed record is trusted, in ledgers. */
  armedTtl?: number;
  /** Observations for alarm 6 are not repeated within this many ledgers per pool. */
  observeGap?: number;
  pause?: (ms: number) => Promise<void>;
}

export interface ExitOutcome {
  key: string;
  alarm: number;
  hash?: string;
  ledger?: number;
  asset?: string;
  amount?: bigint;
  fee?: number;
  /** Why nothing was sent, when nothing was. */
  skipped?: string;
  /** How many ledgers this wallet is left alone before it is read again (set when nothing can leave). */
  rest?: number;
}

/** What an observation is counted as against the budget, in stroops (they cost about this much; the ceiling per observation is 2,000,000). */
const OBSERVE_COUNTED = 1_000_000;
/** The longest an unconfirmed send is waited for after the restart or after a polling timeout (its time bound is 90 s). */
const SETTLE_MS = 120_000;
const SETTLE_LOOK_MS = 3_000;
const MAX_OUTCOMES = 200;

/** Sets the storage price scale on the budget and the paying accounts' floor: the ordinary exit ceiling at that scale, twice, in lumens. */
export function applyPriceScale(budget: Budget, sources: SourcePool, scale: number): void {
  budget.setScale(scale);
  const exit = raisedBy(FEE_CEILING.exit, scale, RESCUE_HARD_MAX);
  sources.setPriceFloor(scale > 1 ? Math.ceil((exit * 2) / 10_000_000) : 0);
}

const OVER_CAP = /above the cap/i;
const isOverCap = (error: unknown): boolean => (error as { overCap?: unknown } | undefined)?.overCap === true || OVER_CAP.test(reasonOf(error));
const CONTRACT_REFUSAL = /Error\(Contract|Error\(Auth|HostError/;

export class Engine {
  private readonly o: Required<Omit<EngineOptions, 'pause'>> & { pause: (ms: number) => Promise<void> };
  private readonly states = new Map<string, State>();
  private readonly armed = new Map<string, { info: ArmedInfo; at: number }>();
  private readonly observedAt = new Map<string, number>();
  readonly outcomes: ExitOutcome[] = [];
  private readonly tasks = new Set<Promise<unknown>>();
  private readonly settling = new Set<Promise<unknown>>();

  constructor(options: EngineOptions) {
    this.o = { idleLedgers: 12, armedTtl: 100, observeGap: 20, pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), ...options };
  }

  /** The wallets that are read at this ledger: every one that is not quiet (nothing to exit) yet. */
  due(wallets: readonly WalletRef[], policy: string, ledger: number): WalletRef[] {
    return wallets.filter((ref) => {
      const until = this.states.get(keyOf(policy, ref))?.quietUntil;
      return until === undefined || ledger >= until;
    });
  }

  /** Marks what the journal says was in the air when the bot last stopped: those wallets wait until the transaction is known. */
  recover(inflight: ReadonlyMap<string, string>): void {
    for (const [key, hash] of inflight) {
      this.states.set(key, { phase: 'settling', hash });
      this.o.logger.log('recovered', { wallet: key.split(':')[1], hash, reason: 'sent before the restart, not seen to land' });
    }
  }

  /** Looks up each transaction that was in the air; a wallet is free again when its transaction is known, or when its time bound has passed. */
  async settleRecovered(windowMs = SETTLE_MS): Promise<void> {
    const waits: Promise<void>[] = [];
    for (const [key, state] of this.states) if (state.phase === 'settling' && state.hash !== undefined) waits.push(this.settleOne(key, state.hash, 0, windowMs));
    await Promise.all(waits);
  }

  /** Waits for one transaction to be known (or for its time bound to pass), closes it in the journal if it is, and frees the wallet. */
  private async settleOne(key: string, hash: string, ledger: number, windowMs = SETTLE_MS): Promise<void> {
    const looks = Math.max(1, Math.ceil(windowMs / SETTLE_LOOK_MS));
    for (let look = 0; look < looks; look++) {
      const status = await this.o.backend.txStatus(hash).catch(() => 'unknown' as const);
      if (status !== 'unknown') {
        this.o.journal.append({ ev: 'landed', key, hash, ledger, ok: status === 'success' });
        break;
      }
      if (look < looks - 1) await this.o.pause(SETTLE_LOOK_MS);
      else this.o.journal.append({ ev: 'landed', key, hash, ledger, ok: false });
    }
    this.states.set(key, { phase: 'idle' });
  }

  phaseOf(policy: string, ref: Pick<WalletRef, 'account' | 'rule'>): Phase {
    return this.states.get(keyOf(policy, ref))?.phase ?? 'idle';
  }

  /** Resolves when every alarm handed over so far has been handled (for a run that exits after one pass). */
  async settled(): Promise<void> {
    while (this.tasks.size > 0) await Promise.allSettled([...this.tasks]);
  }

  /** Handles one non-zero alarm. Returns what happened; nothing is thrown for an ordinary failure (it is logged). */
  onAlarm(policy: string, wallet: WalletRef, alarm: number, ledger: number): Promise<ExitOutcome> {
    const task = this.handleAlarm(policy, wallet, alarm, ledger);
    this.tasks.add(task);
    const forget = (): void => void this.tasks.delete(task);
    task.then(forget, forget);
    return task;
  }

  private async handleAlarm(policy: string, wallet: WalletRef, alarm: number, ledger: number): Promise<ExitOutcome> {
    const key = keyOf(policy, wallet);
    const outcome: ExitOutcome = { key, alarm };
    const log = this.o.logger;
    // an alarm that is not a whole number is never acted on (a changed policy, a wrong type from the node)
    if (!Number.isInteger(alarm) || alarm < 0) {
      log.log('error', { stack: this.o.stack, wallet: wallet.account, rule: wallet.rule, ledger, reason: 'the alarm is not a whole number' });
      return { ...outcome, skipped: 'the alarm is not a whole number' };
    }
    if (urgencyOf(alarm) === 'quiet') return { ...outcome, skipped: 'quiet' };
    const state = this.states.get(key);
    if (state?.phase === 'busy' || state?.phase === 'settling') {
      log.log('skip-busy', { stack: this.o.stack, wallet: wallet.account, rule: wallet.rule, alarm, ledger });
      return { ...outcome, skipped: 'busy' };
    }
    this.states.set(key, { phase: 'busy' });
    log.log('alarm', { stack: this.o.stack, wallet: wallet.account, rule: wallet.rule, alarm, ledger });
    let result: ExitOutcome = outcome;
    try {
      result = await this.handle(policy, wallet, alarm, ledger, outcome);
    } catch (error) {
      log.log('error', { stack: this.o.stack, wallet: wallet.account, rule: wallet.rule, ledger, reason: reasonOf(error) });
      result = { ...outcome, skipped: `error: ${reasonOf(error)}` };
    } finally {
      const quietUntil = result.hash === undefined && result.rest !== undefined ? ledger + result.rest : undefined;
      // a send that is still unknown keeps the wallet settling until it is known
      if (this.states.get(key)?.phase !== 'settling') this.states.set(key, { phase: 'idle', ...(quietUntil !== undefined ? { quietUntil } : {}) });
    }
    this.outcomes.push(result);
    if (this.outcomes.length > MAX_OUTCOMES) this.outcomes.splice(0, this.outcomes.length - MAX_OUTCOMES);
    return result;
  }

  private async armedFor(wallet: WalletRef, key: string, ledger: number): Promise<ArmedInfo | undefined> {
    const cached = this.armed.get(key);
    if (cached !== undefined && ledger - cached.at < this.o.armedTtl) return cached.info;
    const info = await this.o.backend.armedOf(wallet);
    if (info === 'not-installed') return undefined;
    this.armed.set(key, { info, at: ledger });
    return info;
  }

  private async handle(policy: string, wallet: WalletRef, firstAlarm: number, ledger: number, outcome: ExitOutcome): Promise<ExitOutcome> {
    const log = this.o.logger;
    const { backend } = this.o;
    const key = keyOf(policy, wallet);
    const base = { stack: this.o.stack, wallet: wallet.account, rule: wallet.rule, ledger };
    const info = await this.armedFor(wallet, key, ledger);
    if (info === undefined) return { ...outcome, skipped: 'not armed any more' };
    let alarm = firstAlarm;

    if (urgencyOf(alarm) === 'observe-first') {
      // a record left stale by an auction fill raises a false alarm 6: observe the reserves, then read the alarm again
      const last = this.observedAt.get(info.pool);
      if (last === undefined || ledger - last >= this.o.observeGap) {
        // marked before the first wait, so that wallets sharing this pool at this ledger do not each observe, and a failure is not retried at once
        this.observedAt.set(info.pool, ledger);
        const lease = this.o.sources.lease();
        if (lease === undefined) {
          this.observedAt.delete(info.pool);
          log.log('no-source', { ...base, alarm });
          return { ...outcome, skipped: 'no free source' };
        }
        try {
          for (const asset of info.guarded) {
            const verdict = this.o.budget.reserve(`observe:${info.pool}`, OBSERVE_COUNTED);
            if (!verdict.ok) {
              log.log('budget', { ...base, alarm, reason: verdict.reason });
              return { ...outcome, skipped: `budget: ${verdict.reason}` };
            }
            try {
              await backend.observe(lease.source, info.pool, asset);
            } finally {
              this.o.budget.commit(verdict.reservation, OBSERVE_COUNTED);
            }
            log.log('observe', { ...base, asset });
          }
        } finally {
          lease.release();
        }
      }
      // read again, whoever observed: an alarm that came from a stale record is gone once the reserves are fresh
      alarm = await backend.alarmOf(wallet);
      if (alarm === 0) {
        log.log('cleared', { ...base, alarm: 0, reason: 'the alarm was gone after observing' });
        return { ...outcome, skipped: 'cleared' };
      }
    }

    const urgent = urgencyOf(alarm) === 'urgent';
    let anyHeld = false;
    for (const asset of info.guarded) {
      const held = await backend.positionOf(info.pool, wallet.account, asset);
      if (held.value > 0n) anyHeld = true;
      const room = held.withdrawable > EXIT_MARGIN ? held.withdrawable - EXIT_MARGIN : 0n;
      const sized = sizeExit({ position: held.value, withdrawable: held.withdrawable });
      if (sized <= 0n) continue;
      // the whole position fits under what the pool lets out: ask for all of it, so no dust is left behind by rounding
      const amount = held.value <= room ? MAX_I128 : sized;
      log.log('sized', { ...base, alarm, asset, amount: sized, count: urgent ? 1 : 0 });
      const sent = await this.sendExit(policy, wallet, info.pool, asset, amount, held.withdrawable, alarm, ledger);
      if (sent.hash !== undefined || sent.skipped !== 'refused by every amount') return { ...outcome, ...sent, alarm };
    }
    log.log('nothing', { ...base, alarm, reason: 'no position can leave now' });
    // nothing held at all: left alone for a while; something held but nothing can leave now (the pool is full): looked at again at the next ledger
    return { ...outcome, alarm, skipped: 'nothing to exit', rest: anyHeld ? 1 : this.o.idleLedgers };
  }

  /** The budget and the paying accounts' floor follow the network's storage price (one cached read); a price that cannot be read leaves them as they were. */
  private async followPrice(): Promise<void> {
    try {
      const scale = (await this.o.backend.rentScale?.()) ?? 1;
      applyPriceScale(this.o.budget, this.o.sources, scale);
    } catch {
      // the previous scale stays
    }
  }

  private async sendExit(policy: string, wallet: WalletRef, pool: string, asset: string, amount: bigint, withdrawable: bigint, alarm: number, ledger: number): Promise<Partial<ExitOutcome>> {
    const log = this.o.logger;
    const { backend } = this.o;
    const key = keyOf(policy, wallet);
    const base = { stack: this.o.stack, wallet: wallet.account, rule: wallet.rule, ledger };
    await this.followPrice();
    const tried = amount === MAX_I128 ? [amount, ...exitCandidates(withdrawable, withdrawable)] : exitCandidates(amount, withdrawable);
    for (const candidate of tried) {
      const lease = this.o.sources.lease();
      if (lease === undefined) {
        log.log('no-source', { ...base, alarm });
        return { skipped: 'no free source' };
      }
      let reservation: Reservation | undefined;
      let sentHash: string | undefined;
      try {
        let prepared: PreparedSend;
        try {
          prepared = await backend.prepareExit(lease.source, wallet, pool, asset, candidate, { ledger });
        } catch (error) {
          if (!isOverCap(error)) throw error;
          // dearer than the ordinary ceiling: only a verdict of 0 for this exact exit raises it
          const ticket = await backend.ticketFor(wallet, pool, asset, candidate);
          if (ticket === undefined) {
            log.log('refused', { ...base, alarm, asset, reason: 'dearer than the exit ceiling and the policy would not accept it' });
            return { skipped: 'over the ceiling without a verdict of 0' };
          }
          log.log('ticket', { ...base, alarm, asset });
          prepared = await backend.prepareExit(lease.source, wallet, pool, asset, candidate, { ledger, ticket });
        }
        // the estimate is twice the simulated fee (the charged fee can be higher than the minimum), never above the ceiling this send runs under
        const estimate = Math.min(prepared.cap, Math.max(prepared.fee, prepared.fee * 2));
        const verdict = this.o.budget.reserve(wallet.account, estimate);
        if (!verdict.ok) {
          log.log('budget', { ...base, alarm, reason: verdict.reason });
          return { skipped: `budget: ${verdict.reason}` };
        }
        reservation = verdict.reservation;
        log.log('prepared', { ...base, alarm, asset, amount: candidate === MAX_I128 ? 'all' : candidate, fee: prepared.fee });
        const result = await prepared.send((hash, state) => {
          if (state === 'unsent') {
            // the node did not take it: it will never land, so it is closed at once and the wallet is not held back
            this.o.journal.append({ ev: 'landed', key, hash, ledger, ok: false });
            if (sentHash === hash) sentHash = undefined;
            return;
          }
          // written BEFORE the transaction is submitted: a crash after this point leaves a trace, and the restart waits for it
          sentHash = hash;
          this.o.journal.append({ ev: 'sent', key, hash, ledger });
          log.log('sent', { ...base, alarm, hash, source: lease.source.publicKey().slice(0, 6) });
        });
        // a charge that could not be read counts as the whole estimate
        this.o.budget.commit(reservation, result.feeCharged > 0 ? result.feeCharged : reservation.amount);
        reservation = undefined;
        this.o.journal.append({ ev: 'landed', key, hash: result.hash, ledger: result.ledger, ok: true });
        log.log('landed', { ...base, alarm, hash: result.hash, delta: result.ledger - ledger, fee: result.feeCharged });
        return { hash: result.hash, ledger: result.ledger, asset, amount: candidate, fee: result.feeCharged };
      } catch (error) {
        const reason = reasonOf(error);
        // a transaction that was accepted is closed in the journal only when the network says how it ended; if that is not known yet
        // (polling ran out) it stays in the air, and the wallet waits for it
        let waiting = false;
        if (sentHash !== undefined) {
          const status = await backend.txStatus(sentHash).catch(() => 'unknown' as const);
          if (status === 'unknown') {
            waiting = true;
            this.states.set(key, { phase: 'settling', hash: sentHash });
            const settle = this.settleOne(key, sentHash, ledger);
            this.settling.add(settle);
            this.tasks.add(settle);
            const done = (): void => void (this.settling.delete(settle), this.tasks.delete(settle));
            settle.then(done, done);
          } else {
            this.o.journal.append({ ev: 'landed', key, hash: sentHash, ledger, ok: status === 'success' });
          }
        }
        if (reservation !== undefined) {
          // the transaction may have been sent and failed on chain: that still costs, so the estimate is kept as spent
          this.o.budget.commit(reservation, reservation.amount);
          reservation = undefined;
        }
        // a transaction may still be in the air for this wallet: nothing else is built for it until that one is known
        if (waiting) {
          if (isRetryable(error)) log.log('retry', { ...base, alarm, reason });
          else log.log('error', { ...base, alarm, reason });
          return { skipped: 'settling' };
        }
        if (error instanceof SimulationError || CONTRACT_REFUSAL.test(reason)) {
          log.log('refused', { ...base, alarm, asset, amount: candidate === MAX_I128 ? 'all' : candidate, reason });
          continue;
        }
        if (isRetryable(error)) log.log('retry', { ...base, alarm, reason });
        else log.log('error', { ...base, alarm, reason });
        return { skipped: `stopped: ${reason}` };
      } finally {
        lease.release();
      }
    }
    return { skipped: 'refused by every amount' };
  }
}
