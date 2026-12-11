// The abuse guard of the public practice routes: small in-memory helpers that trim a flood. They hold no state that a decision depends on
// for a send: a cache here only ever remembers a REFUSAL, and only so that the same refusal can be given again for a few seconds without
// reading the network again. Everything that could lead to a transaction is decided from a fresh read in the same call (see `refusalGate`).
// The state lives in the memory of one running instance of the site: another instance, or a new one, starts empty. So this trims a flood;
// it does not stop one. The firewall rule of the hosting service in front of the site does that.

/** A map of values that expire, holding at most `max` entries (the oldest entry goes first). */
export class TtlCache<V> {
  private readonly items = new Map<string, { value: V; until: number }>();
  private readonly max: number;
  constructor(max: number) {
    this.max = max;
  }

  get(key: string, now: number): V | undefined {
    const item = this.items.get(key);
    if (item === undefined) return undefined;
    if (item.until <= now) {
      this.items.delete(key);
      return undefined;
    }
    return item.value;
  }

  set(key: string, value: V, now: number, ttlMs: number): void {
    this.items.delete(key);
    if (this.items.size >= this.max) {
      const oldest = this.items.keys().next();
      if (!oldest.done) this.items.delete(oldest.value);
    }
    this.items.set(key, { value, until: now + ttlMs });
  }

  delete(key: string): void {
    this.items.delete(key);
  }

  get size(): number {
    return this.items.size;
  }
}

/**
 * Gives an earlier refusal again, or asks for a fresh judgement. `fresh` reads the network and decides: either a refusal (remembered for
 * `ttlMs`) or `proceed`. A `proceed` is NEVER remembered and a cached entry is only ever a refusal, so the one way out of this function with
 * `proceed` is a `fresh()` that said so a moment ago in this very call. A cached fact therefore cannot let anything through that a fresh
 * read refuses; the worst it does is refuse a few seconds longer than needed.
 */
export async function refusalGate<R>(
  cache: TtlCache<R>,
  key: string,
  now: () => number,
  ttlMs: number,
  fresh: () => Promise<{ refusal: R; remember: boolean } | 'proceed'>,
): Promise<{ refusal: R } | 'proceed'> {
  const hit = cache.get(key, now());
  if (hit !== undefined) return { refusal: hit };
  const verdict = await fresh();
  if (verdict === 'proceed') return 'proceed';
  if (verdict.remember) cache.set(key, verdict.refusal, now(), ttlMs);
  return { refusal: verdict.refusal };
}

/** A token bucket: `perMinute` requests a minute, with a burst of the same size. */
class Bucket {
  private tokens: number;
  private at: number;
  private readonly perMinute: number;
  constructor(perMinute: number, now: number) {
    this.perMinute = perMinute;
    this.tokens = perMinute;
    this.at = now;
  }

  /** Brings the bucket up to date and returns the seconds to wait for one token (0 when there is one). Takes nothing. */
  wait(now: number): number {
    this.tokens = Math.min(this.perMinute, this.tokens + ((now - this.at) / 60_000) * this.perMinute);
    this.at = now;
    return this.tokens >= 1 ? 0 : Math.ceil(((1 - this.tokens) / this.perMinute) * 60);
  }

  take(): void {
    this.tokens -= 1;
  }

}

export const GUARD_LIMITS = {
  /** Requests a minute one running instance serves on the practice routes, all visitors together. */
  instancePerMinute: 30,
  /** Requests a minute one client address may make on one instance, so that one noisy client cannot use up the instance's share. */
  clientPerMinute: 10,
  /** How many client addresses are remembered at once. */
  clients: 2_000,
  /** A refusal read from the chain is given again for this long. */
  refusalMs: 3_000,
  /** "That is not one of our wallets" is remembered this long per address. */
  notOursMs: 60_000,
  /** "There is no wallet at that address" can change within seconds (the owner may be creating it), so it is remembered briefly. */
  noWalletMs: 10_000,
  /** Refusals and verdicts remembered at most. */
  entries: 500,
} as const;

/** Two buckets: one for the whole instance and one per client address. A refused request takes nothing from either. */
export class Limiter {
  private readonly instance: Bucket;
  private readonly clients = new Map<string, Bucket>();
  private readonly limits: { instancePerMinute: number; clientPerMinute: number; clients: number };
  constructor(now: number, limits: { instancePerMinute: number; clientPerMinute: number; clients: number } = GUARD_LIMITS) {
    this.limits = limits;
    this.instance = new Bucket(limits.instancePerMinute, now);
  }

  /** `{ ok: true }` and one token taken from each bucket, or `{ ok: false, retryAfter }` in seconds and nothing taken. */
  take(client: string, now: number): { ok: true } | { ok: false; retryAfter: number } {
    let bucket = this.clients.get(client);
    if (bucket === undefined) {
      bucket = new Bucket(this.limits.clientPerMinute, now);
    } else {
      this.clients.delete(client);
    }
    // most recently used last, so that the oldest client is the first to go when the table is full
    this.clients.set(client, bucket);
    while (this.clients.size > this.limits.clients) {
      const oldest = this.clients.keys().next();
      if (oldest.done) break;
      this.clients.delete(oldest.value);
    }
    const waits = [this.instance.wait(now), bucket.wait(now)];
    const longest = Math.max(...waits);
    if (longest > 0) return { ok: false, retryAfter: Math.max(1, longest) };
    this.instance.take();
    bucket.take();
    return { ok: true };
  }
}

/**
 * The address of the visitor as the hosting service reports it. Only the service's own headers are used; the address is a key for a
 * small table and nothing else, so a client that invents one only gets a table entry of its own (and the instance bucket still holds).
 */
export function clientOf(headers: { get(name: string): string | null }): string {
  const own = headers.get('x-vercel-forwarded-for') ?? headers.get('x-real-ip');
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0];
  return (own ?? forwarded ?? 'unknown').trim().slice(0, 64) || 'unknown';
}
