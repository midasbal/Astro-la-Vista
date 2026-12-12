// The practice controls of the site: move the practice price, put it back, and get practice funds. The routes that act are public and have
// no login, so every limit here is judged from what the chain says (balances and events), never from anything a server remembers: any
// instance of the site, and any visitor, reads the same facts and reaches the same answer. The functions that judge are pure; the readers
// are read-only. The routes (apps/web/src/app/api/practice) only sign.
//
// Practice accounts: the JUMPER swaps on our practice market (it holds practice QUSD, and holds PRAC exactly while the price is moved),
// the DISPENSER sends practice funds. Both hold practice money only; they are the only keys the server holds.
import { Asset, Keypair, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { UserError } from './errors.ts';
import { UNIT, ledgersText } from './format.ts';
import { KNOWN } from './network.ts';
import { addr, sym, vec } from './scval.ts';
import type { StackConfig } from './stack.ts';

/** About how long a ledger takes. Only used to phrase a wait for a person. */
export const LEDGER_SECONDS = 5;

/**
 * The limits, with the reason for each. The numbers come from what the contracts and the live runs showed (notes/36 and notes/37):
 *  - the price adapter shows the new price as an alarm about 7 to 10 ledgers after a jump, and the bot's exit lands 1 to 2 ledgers after
 *    the alarm, 6 to 21 ledgers before the alarm leaves alarm 3; a market round is 60 seconds (12 ledgers);
 *  - so a price may be put back 30 ledgers (2.5 minutes) after it was moved: the alarm and the exit have both happened and a visitor has
 *    had time to look; and a new jump waits 24 ledgers (two market rounds) after a restore, so the market's history shows the restored
 *    price before the next move.
 */
export const PRACTICE_LIMITS = {
  /** What a jump buys the practice token with, in QUSD: it moves the price far past the alarm band (about 10 percent). */
  jumpQusd: 6n * UNIT,
  /** Ledgers after a jump before the price may be put back (M). */
  restoreAfter: 30,
  /** Ledgers after a restore before the price may be moved again (N). */
  jumpAfter: 24,
  /** A "day" for the site-wide ceilings: 17,280 ledgers. */
  dayLedgers: 17_280,
  /** Jumps per day, site-wide (a restore follows each). */
  jumpsPerDay: 300,
  /** The most the whole transaction of a jump, a restore or a drip may cost, in stroops: 0.2 lumens. Measured fees charged: a jump or a restore 14,320 to 14,321, a drip 252,389 to 253,728 (notes/37). */
  maxFee: 2_000_000,
  drip: {
    /** Stack 1: lumens. The pool page's default supply is 10, so 25 is a few flows' worth; the site's own Fund button gives 100 more. */
    xlm: 25n * UNIT,
    /** A wallet holding at least this many lumens gets none (it can do the flows itself). */
    xlmBelow: 15n * UNIT,
    /** Stack 2: practice USDC. */
    pusdc: 1_000n * UNIT,
    pusdcBelow: 100n * UNIT,
    /** One wallet, one day. */
    perWalletPerDay: 2,
    /**
     * The whole site, one day, per kind. The worst case is the ceiling every day: lumens 12 x 25 = 300 a day, 5,700 over the 19 days from
     * 12 December to 30 December, against the 8,400 the dispenser held; practice USDC 100 x 1,000 = 100,000 a day, 1.9 million over the same days,
     * against the 2 million minted to the dispenser (minting is free for our operator and can be repeated).
     */
    xlmPerDay: 12,
    pusdcPerDay: 100,
  },
} as const;

export type DripKind = 'xlm' | 'pusdc';

/** A refusal says which limit applied and when it frees up (in ledgers; `freeInLedgers` is absent when it depends on the wallet itself). */
export type Verdict = { ok: true } | { ok: false; limit: string; text: string; freeInLedgers?: number };

export const ok: Verdict = { ok: true };

/** "about 2 minutes", for a count of ledgers. */
export function waitText(ledgers: number): string {
  const seconds = Math.max(1, Math.ceil(ledgers)) * LEDGER_SECONDS;
  return seconds < 90 ? `about ${seconds} seconds` : `about ${Math.ceil(seconds / 60)} minutes`;
}

const refuse = (limit: string, text: string, freeInLedgers?: number): Verdict => ({ ok: false, limit, text, ...(freeInLedgers !== undefined ? { freeInLedgers } : {}) });

export interface MoveFacts {
  latest: number;
  /** The jumper holds the practice token: the price is moved and not yet put back. */
  moved: boolean;
  lastJumpLedger: number | undefined;
  lastRestoreLedger: number | undefined;
  jumpsToday: number;
}

/** Whether a new jump is allowed. */
export function judgeJump(f: MoveFacts): Verdict {
  if (f.moved) return refuse('already moved', 'The practice price is already moved. It can be put back from 30 ledgers after the move.', f.lastJumpLedger === undefined ? 0 : Math.max(0, f.lastJumpLedger + PRACTICE_LIMITS.restoreAfter - f.latest));
  if (f.lastRestoreLedger !== undefined && f.latest - f.lastRestoreLedger < PRACTICE_LIMITS.jumpAfter) {
    const wait = PRACTICE_LIMITS.jumpAfter - (f.latest - f.lastRestoreLedger);
    return refuse('after a restore', `The price was put back ${ledgersText(f.latest - f.lastRestoreLedger)} ago. A new move waits ${PRACTICE_LIMITS.jumpAfter} ledgers after a restore; it is free in ${waitText(wait)}.`, wait);
  }
  if (f.jumpsToday >= PRACTICE_LIMITS.jumpsPerDay) return refuse('daily ceiling', `The site-wide limit of ${PRACTICE_LIMITS.jumpsPerDay} price moves in one day is used up. It frees up as the oldest moves pass 24 hours.`);
  return ok;
}

/** Whether the price may be put back now. */
export function judgeRestore(f: MoveFacts): Verdict {
  if (!f.moved) return refuse('not moved', 'The practice price is not moved, so there is nothing to put back.');
  if (f.lastJumpLedger !== undefined && f.latest - f.lastJumpLedger < PRACTICE_LIMITS.restoreAfter) {
    const wait = PRACTICE_LIMITS.restoreAfter - (f.latest - f.lastJumpLedger);
    return refuse('after a move', `The price was moved ${ledgersText(f.latest - f.lastJumpLedger)} ago. It can be put back ${PRACTICE_LIMITS.restoreAfter} ledgers after the move, in ${waitText(wait)}, so the alarm and the exit can be seen first.`, wait);
  }
  return ok;
}

export interface DripFacts {
  kind: DripKind;
  /** The wallet's balance of the practice funds, in stroops. */
  balance: bigint;
  /** Drips to this wallet in the last day, and to everyone in the last day, of this kind. */
  toWalletToday: number;
  allToday: number;
}

/** Whether this wallet may get practice funds now (the wallet itself is judged by rule 0 before this). */
export function judgeDrip(f: DripFacts): Verdict {
  const below = f.kind === 'xlm' ? PRACTICE_LIMITS.drip.xlmBelow : PRACTICE_LIMITS.drip.pusdcBelow;
  const what = f.kind === 'xlm' ? 'lumens' : 'practice USDC';
  if (f.balance >= below) return refuse('balance', `This wallet already holds ${Number(f.balance / UNIT)} ${what}. Practice funds go only to a wallet holding less than ${Number(below / UNIT)}.`);
  if (f.toWalletToday >= PRACTICE_LIMITS.drip.perWalletPerDay) return refuse('per wallet', `This wallet got practice funds ${f.toWalletToday} times in the last day, which is the limit. It frees up as the oldest one passes 24 hours.`);
  const day = f.kind === 'xlm' ? PRACTICE_LIMITS.drip.xlmPerDay : PRACTICE_LIMITS.drip.pusdcPerDay;
  if (f.allToday >= day) return refuse('daily ceiling', `Practice funds are used up for today: the site gives out at most ${day} gifts of ${what} in a day. More frees up as the oldest gifts pass 24 hours.`);
  return ok;
}

export interface TransferEvent {
  ledger: number;
  from: string;
  to: string;
  amount: bigint;
}

const MAX_PAGES = 40;

/** The ledger a pagination cursor stands at (the transaction id in its first part carries it in the high 32 bits). */
const cursorLedger = (cursor: string): number => {
  try {
    return Number(BigInt(cursor.split('-')[0] ?? '0') >> 32n);
  } catch {
    return 0;
  }
};

/**
 * Every event that matches `filters` from `start` to the newest ledger. The node looks through a limited run of ledgers per request and
 * answers with a cursor, so an empty or short page does not mean the end: the end is a cursor that has reached the newest ledger.
 */
export async function eventsFrom(chain: Chain, filters: rpc.Api.EventFilter[], start: number, latest: number): Promise<rpc.Api.EventResponse[]> {
  const found: rpc.Api.EventResponse[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const events = await chain.server.getEvents(cursor ? { filters, cursor, limit: 200 } : { startLedger: start, filters, limit: 200 });
    found.push(...events.events);
    const next = events.cursor;
    if (!next || next === cursor || (cursorLedger(next) >= latest && events.events.length < 200)) return found;
    cursor = next;
  }
  throw new UserError('Too many events to read in one request.');
}

/**
 * The transfers of one token with the given sender and/or receiver since a ledger, as the token announced them, oldest first, and the ledger
 * the node's event listing is complete through. The node keeps about seven days of events; a start before that is moved up to what the node
 * has. The node answers a request after looking through a limited run of ledgers, so the listing is paged to the newest ledger (`eventsFrom`).
 * A listing may trail the newest ledger by a moment; the harness measures that (notes/37), and the limits that matter most do not depend on it:
 * "moved" and the time of the last move come from ledger entries (`readLastChange`), which are current in the same ledger.
 */
export async function readTransfers(chain: Chain, token: string, filter: { from?: string; to?: string }, sinceLedger: number): Promise<TransferEvent[]> {
  const health = await chain.server.getHealth();
  const latest = await chain.latestLedger();
  const start = Math.max(sinceLedger, (health.oldestLedger ?? 1) + 20);
  if (start > latest) return [];
  const topics = [[xdr.ScVal.scvSymbol('transfer').toXDR('base64'), filter.from ? addr(filter.from).toXDR('base64') : '*', filter.to ? addr(filter.to).toXDR('base64') : '*', '*']];
  const filters = [{ type: 'contract' as const, contractIds: [token], topics }];
  const raw = await eventsFrom(chain, filters, start, latest);
  return raw.map((event) => {
    const [, from, to] = event.topic.map((topic) => scValToNative(topic) as unknown);
    const data = scValToNative(event.value) as unknown;
    const amount = typeof data === 'bigint' ? data : typeof data === 'object' && data !== null && 'amount' in data ? BigInt((data as { amount: bigint }).amount) : 0n;
    return { ledger: event.ledger, from: String(from), to: String(to), amount };
  });
}

/**
 * The ledger in which the jumper's trustline for the practice token (PRAC) last changed. The jumper holds PRAC exactly while the price is
 * moved, and the only thing that changes that balance is a swap on our market, so this is the ledger of the last jump (while moved) or of
 * the last restore (while not). It is read from the ledger entry itself, which is current in the same ledger; an event listing can lag
 * behind a ledger or two, which would let a restore through right after a jump.
 */
export async function readLastChange(chain: Chain, jumper: string, practiceToken: string): Promise<number | undefined> {
  // the token contract names its own asset, "PRAC:<issuer>"; the contract id must be the one that asset has, so a name cannot point elsewhere
  const name = String(await chain.read<string>(practiceToken, 'name'));
  const [code, issuer] = name.split(':');
  if (code !== 'PRAC' || issuer === undefined || !StrKey.isValidEd25519PublicKey(issuer)) throw new UserError('The practice token does not name its asset as PRAC and an issuer.');
  const asset = new Asset(code, issuer);
  if (asset.contractId(chain.network.passphrase) !== practiceToken) throw new UserError('The practice token is not the asset it names.');
  const key = xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId: Keypair.fromPublicKey(jumper).xdrAccountId(), asset: asset.toTrustLineXDRObject() }));
  const found = await chain.server.getLedgerEntries(key);
  return found.entries[0]?.lastModifiedLedgerSeq;
}

/** What the practice price controls need, read from the chain. */
export async function readMoveFacts(chain: Chain, stack1: StackConfig, jumper: string): Promise<MoveFacts & { price: bigint | undefined; reference: bigint | undefined; displaced: bigint }> {
  const qusd = stack1.assets['QUSD'];
  const prac = stack1.assets['PRAC'];
  const market = stack1.practiceMarket;
  if (qusd === undefined || prac === undefined || market === undefined) throw new UserError('Stack 1 does not list the practice market and its tokens.');
  const latest = await chain.latestLedger();
  const since = latest - PRACTICE_LIMITS.dayLedgers;
  const [held, changed, jumps, price, reference] = await Promise.all([
    chain.read<bigint>(prac, 'balance', [addr(jumper)]),
    readLastChange(chain, jumper, prac),
    readTransfers(chain, qusd, { from: jumper, to: market }, since),
    chain.read<{ price: bigint } | null>(market, 'lastprice', [vec([sym('Other'), sym('PRAC')])]).catch(() => null),
    chain.read<{ price: bigint } | null>(KNOWN.reflectorDexFeed, 'lastprice', [vec([sym('Stellar'), addr(Asset.native().contractId(chain.network.passphrase))])]).catch(() => null),
  ]);
  const moved = BigInt(held) > 0n;
  return {
    latest,
    moved,
    displaced: BigInt(held),
    lastJumpLedger: moved ? changed : undefined,
    lastRestoreLedger: moved ? undefined : changed,
    jumpsToday: jumps.length,
    price: price ? BigInt(price.price) : undefined,
    reference: reference ? BigInt(reference.price) : undefined,
  };
}

/** The token a drip of this kind sends, and what it is worth for the wallet's own balance check. */
export function dripToken(kind: DripKind, stacks: readonly StackConfig[], passphrase: string): string {
  if (kind === 'xlm') return Asset.native().contractId(passphrase);
  const pusdc = stacks.find((s) => s.id === 'stack2')?.assets['PUSDC'];
  if (pusdc === undefined) throw new UserError('Stack 2 does not list practice USDC.');
  return pusdc;
}

/** The facts a drip is judged from: the wallet's balance and the gifts of the last day, to it and to everyone. */
export async function readDripFacts(chain: Chain, kind: DripKind, token: string, dispenser: string, wallet: string): Promise<DripFacts & { latest: number }> {
  const latest = await chain.latestLedger();
  const since = latest - PRACTICE_LIMITS.dayLedgers;
  const [balance, all] = await Promise.all([chain.read<bigint>(token, 'balance', [addr(wallet)]), readTransfers(chain, token, { from: dispenser }, since)]);
  return { latest, kind, balance: BigInt(balance), allToday: all.length, toWalletToday: all.filter((event) => event.to === wallet).length };
}


/** The exits the exit policy recorded for one wallet since a ledger (its own `exit` event: ledger, rule, reason), oldest first. */
export async function readExits(chain: Chain, policy: string, account: string, sinceLedger: number): Promise<{ ledger: number; rule: number; reason: number }[]> {
  const health = await chain.server.getHealth();
  const latest = await chain.latestLedger();
  const start = Math.max(sinceLedger, (health.oldestLedger ?? 1) + 20);
  if (start > latest) return [];
  const topics = [[xdr.ScVal.scvSymbol('exit').toXDR('base64'), addr(account).toXDR('base64'), '*']];
  const events = await eventsFrom(chain, [{ type: 'contract', contractIds: [policy], topics }], start, latest);
  return events.map((event) => {
    const [, , rule] = event.topic.map((topic) => scValToNative(topic) as unknown);
    const data = scValToNative(event.value) as unknown;
    const reason = typeof data === 'object' && data !== null && 'reason' in data ? Number((data as { reason: unknown }).reason) : 0;
    return { ledger: event.ledger, rule: Number(rule), reason };
  });
}
