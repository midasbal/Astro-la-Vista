// What the bot may spend. Every transaction is already held to its flow's ceiling by the chain library; this adds the totals: an hour,
// a day, and how often one wallet may be sent for. It exists for the case where somebody arms wallets only to make the bot pay.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const XLM = 10_000_000;

export interface BudgetLimits {
  /** Stroops per rolling hour and per rolling day. */
  hour: number;
  day: number;
  /** Sends for one wallet per rolling hour. */
  perWalletPerHour: number;
}

export const DEFAULT_LIMITS: BudgetLimits = { hour: 20 * XLM, day: 100 * XLM, perWalletPerHour: 12 };

/**
 * The hour and the day are limits on what the bot pays, set when an exit cost 0.05 lumens. When the network's storage price rises, every exit costs
 * that many times more, and the same limits would stop rescues after a handful of exits (one exit at 101 percent of the storage target is about
 * 10 lumens, its estimate 20: the whole hour). So the limits are held in "exits at the usual price": they are multiplied by the storage price scale
 * (1 at the price our ceilings were set at, 234 at 101 percent of the target). The number of exits an hour allows does not change; only the
 * unit does. The scale is bounded by the rescue limit over the ordinary exit ceiling (1,000), and what the bot can really pay is bounded by its accounts.
 */
export const BUDGET_SCALE_MAX = 1000;

export type Reservation = { id: number; wallet: string; at: number; amount: number };
export type Verdict = { ok: true; reservation: Reservation } | { ok: false; reason: string };

export class Budget {
  readonly limits: BudgetLimits;
  private readonly now: () => number;
  private spent: Array<{ at: number; amount: number; wallet: string }> = [];
  private open = new Map<number, Reservation>();
  private next = 1;
  private scale = 1;

  constructor(limits: BudgetLimits = DEFAULT_LIMITS, now: () => number = Date.now) {
    for (const [name, value] of Object.entries(limits)) if (!Number.isFinite(value) || value <= 0) throw new RangeError(`The budget limit ${name} must be a positive number.`);
    this.limits = limits;
    this.now = now;
  }

  /** Sets the storage price scale the limits are multiplied by (1 or more, at most `BUDGET_SCALE_MAX`). A value that is not a number leaves it as it was. */
  setScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    this.scale = Math.min(BUDGET_SCALE_MAX, Math.max(1, scale));
  }

  /** The limits now in force: the set limits times the price scale (the per wallet count does not scale). */
  get effective(): BudgetLimits {
    return { hour: this.limits.hour * this.scale, day: this.limits.day * this.scale, perWalletPerHour: this.limits.perWalletPerHour };
  }

  private prune(): void {
    const cutoff = this.now() - DAY;
    this.spent = this.spent.filter((entry) => entry.at > cutoff);
  }

  /** The total of what was spent and what is reserved, since `since`. */
  private total(since: number): number {
    const done = this.spent.filter((entry) => entry.at > since).reduce((sum, entry) => sum + entry.amount, 0);
    const held = [...this.open.values()].filter((entry) => entry.at > since).reduce((sum, entry) => sum + entry.amount, 0);
    return done + held;
  }

  /** Asks to spend `estimate` stroops sending for `wallet`. A yes holds that amount until `commit` or `cancel`. */
  reserve(wallet: string, estimate: number, options: { perWalletLimit?: boolean } = {}): Verdict {
    if (!Number.isFinite(estimate) || estimate < 0) return { ok: false, reason: 'the fee estimate is not a usable number' };
    this.prune();
    const t = this.now();
    const limits = this.effective;
    if (this.total(t - HOUR) + estimate > limits.hour) return { ok: false, reason: 'the hourly budget is used up' };
    if (this.total(t - DAY) + estimate > limits.day) return { ok: false, reason: 'the daily budget is used up' };
    const sends = this.spent.filter((e) => e.wallet === wallet && e.at > t - HOUR).length + [...this.open.values()].filter((e) => e.wallet === wallet).length;
    if (options.perWalletLimit !== false && sends >= this.limits.perWalletPerHour) return { ok: false, reason: 'this wallet has been sent for too often in the last hour' };
    const reservation: Reservation = { id: this.next++, wallet, at: t, amount: estimate };
    this.open.set(reservation.id, reservation);
    return { ok: true, reservation };
  }

  /** The send happened: what it really cost replaces the estimate (a send that was made always counts, even if it failed on chain). */
  commit(reservation: Reservation, charged: number): void {
    if (!this.open.delete(reservation.id)) return;
    this.spent.push({ at: this.now(), amount: Number.isFinite(charged) && charged >= 0 ? charged : reservation.amount, wallet: reservation.wallet });
  }

  /** Nothing was sent: the hold is released. */
  cancel(reservation: Reservation): void {
    this.open.delete(reservation.id);
  }

  /** How many exits of `perExit` stroops the hour and the day still allow, the smaller of the two. */
  exitsLeft(perExit: number): number {
    this.prune();
    const t = this.now();
    const limits = this.effective;
    const hour = Math.floor((limits.hour - this.total(t - HOUR)) / perExit);
    const day = Math.floor((limits.day - this.total(t - DAY)) / perExit);
    return Math.max(0, Math.min(hour, day));
  }

  snapshot(): { hour: number; day: number; open: number } {
    this.prune();
    const t = this.now();
    return { hour: this.total(t - HOUR), day: this.total(t - DAY), open: this.open.size };
  }
}
