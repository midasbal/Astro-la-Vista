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

export type Reservation = { id: number; wallet: string; at: number; amount: number };
export type Verdict = { ok: true; reservation: Reservation } | { ok: false; reason: string };

export class Budget {
  readonly limits: BudgetLimits;
  private readonly now: () => number;
  private spent: Array<{ at: number; amount: number; wallet: string }> = [];
  private open = new Map<number, Reservation>();
  private next = 1;

  constructor(limits: BudgetLimits = DEFAULT_LIMITS, now: () => number = Date.now) {
    for (const [name, value] of Object.entries(limits)) if (!Number.isFinite(value) || value <= 0) throw new RangeError(`The budget limit ${name} must be a positive number.`);
    this.limits = limits;
    this.now = now;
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
    if (this.total(t - HOUR) + estimate > this.limits.hour) return { ok: false, reason: 'the hourly budget is used up' };
    if (this.total(t - DAY) + estimate > this.limits.day) return { ok: false, reason: 'the daily budget is used up' };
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

  snapshot(): { hour: number; day: number; open: number } {
    this.prune();
    const t = this.now();
    return { hour: this.total(t - HOUR), day: this.total(t - DAY), open: this.open.size };
  }
}
