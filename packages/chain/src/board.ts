// The live board on the home page: what the chain says about each stack right now, read with no key and no wallet of a visitor. The judges
// here are pure (numbers in, one plain line out) so they can be tested; the readers below them only fetch the numbers. Every number is read
// from the chain; a reading that does not come back is said as "could not be read", a record too old or missing as "not judged", never a guess, and a condition that depends on one wallet (alarm 4, alarm 7, and the
// halving of the cover since arming) is not judged here at all: it is shown per wallet on that wallet's status page.
import { TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';
import type { PublicReplay } from './replay-record.ts';
import type { Chain } from './chain.ts';
import { READER_ADDRESS } from './chain.ts';
import { describeError, readTwice } from './errors.ts';
import { HEALTH_LIMITS, judgeLiveness, readLiveness } from './health.ts';
import { ledgersText } from './format.ts';
import { exitCauseText } from './reasons.ts';
import { addr } from './scval.ts';
import { eventsFrom } from './practice.ts';
import { backstopCheck, statusOf, adapterPrice, WARNING_LINE } from './readers.ts';
import type { AssetView, StatusView } from './readers.ts';
import { STACK_LABELS, readContextFor } from './stack.ts';
import type { StackConfig } from './stack.ts';

/** `quiet`: the condition is not met. `on`: it is met. `unknown`: it could not be read. `na`: it does not apply to this stack. */
export type BoardState = 'quiet' | 'on' | 'unknown' | 'na';

/** The short tag shown after a condition: what the state means, in words that match the reason. */
export type BoardTag = 'quiet' | 'ON' | 'does not apply' | 'could not be read' | 'not judged';

export interface BoardCondition {
  id: 'price' | 'cover' | 'debt' | 'diverged';
  /** The alarm this condition belongs to. */
  alarm: number;
  state: BoardState;
  /** `could not be read`: the reading did not come back (it may work on a retry). `not judged`: the record is too old or missing, so the condition is not judged. */
  tag: BoardTag;
  text: string;
}

const RETRY = 'It may read on the next refresh.';
const unread = (base: { id: BoardCondition['id']; alarm: number }, what: string, why: string): BoardCondition => ({ ...base, state: 'unknown', tag: 'could not be read', text: `${what}: could not be read, ${why} ${RETRY}` });
const unjudged = (base: { id: BoardCondition['id']; alarm: number }, what: string, why: string): BoardCondition => ({ ...base, state: 'unknown', tag: 'not judged', text: `${what}: not judged, ${why}` });

/** The pool's price beside the independent one, as plain strings for the page. */
export interface BoardReflector {
  /** Which feed and which asset, said exactly. */
  feed: string;
  poolPrice: string;
  feedPrice: string;
  apart: string;
}

export interface BoardStackReport {
  id: StackConfig['id'];
  label: string;
  /** Stack 2: the run the board reads (the default run). */
  run?: number;
  conditions: BoardCondition[];
  reflector?: BoardReflector;
}

export interface BoardExit {
  stack: StackConfig['id'];
  wallet: string;
  /** Whose wallet it was, when it is one of ours with a role in the committed configuration or the published replay; absent for any other wallet. */
  label?: string;
  ledger: number;
  alarm: number;
  tx?: string;
  /** `bot`: sent by one of the bot's paying accounts. `other`: sent by another account. `unknown`: the sender could not be read. */
  by: 'bot' | 'other' | 'unknown';
  text: string;
}

export interface BoardReport {
  ledger?: number;
  stacks: BoardStackReport[];
  bot: { state: 'ok' | 'bad' | 'unknown'; text: string };
  /** Undefined when the events could not be read. */
  exits?: { items: BoardExit[]; text: string };
  armed?: { wallets: number; text: string };
  /** What could not be read, one line each. */
  problems: string[];
}

// ---- formatting

/** A price as dollars with four decimals, from a whole-number price and its decimals. */
export function boardPriceText(price: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const cents = (price * 10_000n) / scale;
  const whole = cents / 10_000n;
  const frac = (cents % 10_000n).toString().padStart(4, '0');
  return `${whole.toString()}.${frac}`;
}

/** Seconds as the largest plain unit: seconds under two minutes, minutes under two hours, then hours, then days. */
export function ageText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 120) return `${s} seconds`;
  if (s < 7_200) return `${Math.floor(s / 60)} minutes`;
  if (s < 172_800) return `${Math.floor(s / 3_600)} hours`;
  return `${Math.floor(s / 86_400)} days`;
}

const percentOf = (sevenDecimals: bigint): string => `${(Number(sevenDecimals) / 1e5).toFixed(2)} percent`;

// ---- the judges

/** The policy's own limits (contracts/exit-policy/src/alarm.rs): a pool price older than a day, or stamped more than a minute ahead, is no price. */
export const BOARD_LIMITS = { priceMaxAgeSeconds: 86_400, priceMaxAheadSeconds: 60, queueLimit: 3_000_000n, badDebtMaxAgeLedgers: 2_520 } as const;

export interface PriceReading {
  symbol: string;
  /** The adapter's price and its stamp (seconds), or undefined when it answered "no price". */
  price?: bigint;
  timestamp?: bigint;
  /** The read itself failed. */
  unreadable?: boolean;
}

/** Alarm 3's condition for the pool as a whole: does every reserve have a usable price? `nowSeconds` is the time the readings are judged at. */
export function judgePrices(readings: readonly PriceReading[], nowSeconds: number): BoardCondition {
  const base = { id: 'price', alarm: 3 } as const;
  if (readings.length === 0) return unread(base, 'Prices', 'no reserve of this pool came back.');
  const missing: string[] = [];
  const stale: string[] = [];
  const unreadable: string[] = [];
  let oldest = 0;
  for (const reading of readings) {
    if (reading.unreadable === true) {
      unreadable.push(reading.symbol);
      continue;
    }
    if (reading.price === undefined || reading.timestamp === undefined) {
      missing.push(reading.symbol);
      continue;
    }
    const age = nowSeconds - Number(reading.timestamp);
    if (age > BOARD_LIMITS.priceMaxAgeSeconds || -age > BOARD_LIMITS.priceMaxAheadSeconds) stale.push(reading.symbol);
    else oldest = Math.max(oldest, age);
  }
  if (missing.length > 0) return { ...base, state: 'on', tag: 'ON', text: `Prices: the pool has no price for ${missing.join(', ')}. That is the condition behind alarm 3.` };
  if (stale.length > 0) return { ...base, state: 'on', tag: 'ON', text: `Prices: the price of ${stale.join(', ')} is more than a day old, or stamped ahead of the ledger. The policy counts that as no price (alarm 3).` };
  if (unreadable.length > 0) return unread(base, 'Prices', `the price of ${unreadable.join(', ')} did not come back.`);
  return { ...base, state: 'quiet', tag: 'quiet', text: `Prices: every reserve has a current price (the oldest is ${ageText(oldest)} old).` };
}

/** Alarm 2's pool-wide part: the share of the backstop's cover queued to leave. The halving of the cover since a wallet armed is per wallet. */
export function judgeBoardCover(cover: { queuedPct: bigint; queueLimit?: bigint } | undefined): BoardCondition {
  const base = { id: 'cover', alarm: 2 } as const;
  if (cover === undefined) return unread(base, 'Backstop cover', 'the reading did not come back.');
  const limit = cover.queueLimit ?? BOARD_LIMITS.queueLimit;
  const line = `${percentOf(cover.queuedPct)} of the backstop cover is queued to leave (alarm 2 at ${percentOf(limit)}).`;
  return cover.queuedPct >= limit
    ? { ...base, state: 'on', tag: 'ON', text: `Backstop cover: ${line} Whether the cover has halved since a wallet armed is shown on that wallet's page.` }
    : { ...base, state: 'quiet', tag: 'quiet', text: `Backstop cover: ${line}` };
}

/**
 * Alarm 6's pool-wide part: bad debt the observer has recorded for the pool, and whether the backstop is big enough to absorb it. Whether a
 * given amount of debt is "material" is the policy's judgement against the backstop's size after Blend's auction; the board shows the record and the
 * size, and says "on" only when a recent record holds debt.
 */
export function judgeDebt(input: { record: { ledger: number; value: bigint; complete: boolean } | undefined | null; latest: number; threshold: bigint | undefined; warningLine?: bigint }): BoardCondition {
  const base = { id: 'debt', alarm: 6 } as const;
  const line = input.warningLine ?? WARNING_LINE;
  const size =
    input.threshold === undefined ? '' : input.threshold >= line ? " The backstop is above alarm 6's warning line." : " The backstop is below alarm 6's warning line, so a small amount of bad debt would be enough to matter.";
  if (input.record === undefined) return unread(base, 'Bad debt', `the observer's record of this pool's debt did not come back.${size}`);
  if (input.record === null) return unjudged(base, 'Bad debt', `the observer has no record of this pool's debt.${size}`);
  const age = input.latest - input.record.ledger;
  if (!(age <= BOARD_LIMITS.badDebtMaxAgeLedgers)) {
    return unjudged(base, 'Bad debt', `the last record is ${ledgersText(Math.max(0, age))} old (the policy uses a record up to ${BOARD_LIMITS.badDebtMaxAgeLedgers} ledgers old).${size}`);
  }
  if (input.record.value > 0n) return { ...base, state: 'on', tag: 'ON', text: `Bad debt: the observer recorded bad debt ${ledgersText(age)} ago.${input.record.complete ? '' : ' The record may be a lower bound.'}${size}` };
  return { ...base, state: 'quiet', tag: 'quiet', text: `Bad debt: none in the observer's record from ${ledgersText(age)} ago.${size}` };
}

export interface DivergenceInput {
  symbol: string;
  poolPrice: bigint | null;
  poolDecimals: number;
  referencePrice: bigint | null;
  referenceDecimals: number | null;
  /** How far the pool's price can still rise before it outruns the reference (negative once it has), in the pool's decimals. */
  room: bigint | null;
}

/** Alarm 5's pool-wide part: the pool's price against the independent feed. Which side of a wallet's own line it is on depends on the wallet's level. */
export function judgeDivergence(input: DivergenceInput | undefined): { condition: BoardCondition; reflector?: Omit<BoardReflector, 'feed'> } {
  const base = { id: 'diverged', alarm: 5 } as const;
  if (input === undefined) return { condition: unread(base, 'Pool price against the independent feed', 'the reading did not come back.') };
  if (input.poolPrice === null || input.referencePrice === null || input.referenceDecimals === null || input.room === null) {
    return { condition: unjudged(base, 'Pool price against the independent feed', `${input.referencePrice === null ? 'the feed has no fresh price for ' + input.symbol + ', so the policy does not compare' : 'the policy could not compare the two for ' + input.symbol}.`) };
  }
  const reference = (input.referencePrice * 10n ** BigInt(input.poolDecimals)) / 10n ** BigInt(input.referenceDecimals);
  const bps = reference === 0n ? 0 : Number(((input.poolPrice - reference) * 10_000n) / reference);
  const apart = `${bps >= 0 ? '' : '-'}${(Math.abs(bps) / 100).toFixed(2)} percent`;
  const reflector = { poolPrice: boardPriceText(input.poolPrice, input.poolDecimals), feedPrice: boardPriceText(input.referencePrice, input.referenceDecimals), apart: bps >= 0 ? `${apart} above` : `${apart.slice(1)} below` };
  const lines = `the pool's ${input.symbol} price is ${reflector.apart} the independent feed's.`;
  const note = ' A wallet\'s alarm 5 line is 11.7 percent above the feed at the Cautious level and 23.5 percent at Standard.';
  return input.room < 0n
    ? { condition: { ...base, state: 'on', tag: 'ON', text: `Pool price against the independent feed: ${lines} That is past the highest price the feed supports (alarm 5 for the widest line).${note}` }, reflector }
    : { condition: { ...base, state: 'quiet', tag: 'quiet', text: `Pool price against the independent feed: ${lines}${note}` }, reflector };
}

/** What the policy's status says about an asset's independent feed (the fields exist on the chain's view; the shared type does not name them). */
type WithReference = AssetView & { reference?: string | null; reference_price?: bigint | null; reference_decimals_now?: number | null; room_reference?: bigint | null };

/** The reference of a policy status: the first asset that an independent feed lists. */
export function divergenceFromStatus(status: StatusView, symbolOf: (asset: string) => string): DivergenceInput | 'none' {
  const listed = (status.assets as WithReference[]).find((asset) => asset.reference !== undefined && asset.reference !== null);
  if (listed === undefined) return 'none';
  return {
    symbol: symbolOf(listed.asset),
    poolPrice: listed.price ?? null,
    poolDecimals: 7,
    referencePrice: listed.reference_price ?? null,
    referenceDecimals: listed.reference_decimals_now ?? null,
    room: listed.room_reference ?? null,
  };
}

// ---- events

export interface ParsedEvent {
  kind: 'exit' | 'armed';
  policy: string;
  wallet: string;
  rule: number;
  ledger: number;
  txHash: string | undefined;
  /** An exit's recorded alarm number (0 when the event does not carry one). */
  reason: number;
}

/** What the exit policy announced, read from one event. Anything of another shape is dropped. */
export function parseEvent(event: rpc.Api.EventResponse): ParsedEvent | undefined {
  try {
    const [name, wallet, rule] = event.topic.map((topic) => scValToNative(topic) as unknown);
    if ((name !== 'exit' && name !== 'armed') || typeof wallet !== 'string' || typeof rule !== 'number') return undefined;
    const data = scValToNative(event.value) as unknown;
    const reason = name === 'exit' && typeof data === 'object' && data !== null && 'reason' in data ? Number((data as { reason: unknown }).reason) : 0;
    return { kind: name, policy: event.contractId?.toString() ?? '', wallet, rule, ledger: event.ledger, txHash: event.txHash, reason };
  } catch {
    return undefined;
  }
}

/** The most exits the board lists, and the most it looks the sender of up for. */
export const BOARD_MAX_EXITS = 8;

/** The exits, newest first, from events and a map of which sender each transaction had. A pure function of its inputs. */
export function exitsFrom(
  events: readonly ParsedEvent[],
  stackOfPolicy: ReadonlyMap<string, StackConfig['id']>,
  senders: ReadonlyMap<string, string | undefined>,
  botSources: ReadonlySet<string>,
  labels: ReadonlyMap<string, string> = new Map(),
): BoardExit[] {
  return events
    .filter((event) => event.kind === 'exit' && event.rule > 0 && stackOfPolicy.has(event.policy))
    .sort((a, b) => b.ledger - a.ledger)
    .slice(0, BOARD_MAX_EXITS)
    .map((event) => {
      const sender = event.txHash === undefined ? undefined : senders.get(event.txHash);
      const by = sender === undefined ? 'unknown' : botSources.has(sender) ? 'bot' : 'other';
      const who = by === 'bot' ? 'sent by the exit bot' : by === 'other' ? "sent by an account that is not one of the bot's paying accounts" : 'the sender did not come back from the network (it may read on the next refresh)';
      const label = labels.get(event.wallet);
      return {
        stack: stackOfPolicy.get(event.policy) as StackConfig['id'],
        wallet: event.wallet,
        ...(label !== undefined ? { label } : {}),
        ledger: event.ledger,
        alarm: event.reason,
        ...(event.txHash !== undefined ? { tx: event.txHash } : {}),
        by,
        text: `${exitCauseText(event.ledger, event.reason)} ${who[0]?.toUpperCase()}${who.slice(1)}.${label !== undefined ? ` This was ${label}.` : ''}`,
      } satisfies BoardExit;
    });
}

/** How many different wallets armed, from the arming events. */
export const armedWallets = (events: readonly ParsedEvent[], stackOfPolicy: ReadonlyMap<string, StackConfig['id']>): number =>
  new Set(events.filter((event) => event.kind === 'armed' && event.rule > 0 && stackOfPolicy.has(event.policy)).map((event) => `${event.policy}:${event.wallet}`)).size;

// ---- the reads

export interface BoardOptions {
  /** One armed wallet of ours per stack (the policy's views need a wallet): its status gives the independent feed's price. */
  checkWallets: readonly { stack: StackConfig['id']; wallet: string; rule: number }[];
  /** The bot's paying accounts, public keys. */
  botSources: readonly string[];
  /** Wallets of ours with a known role (see `knownWallets`): an exit of one of them says whose it was. Any other wallet gets no label. */
  known?: readonly { address: string; label: string }[];
  /** The time the readings are judged at, in seconds. Default: now. */
  nowSeconds?: number;
}

const again = <T>(work: () => Promise<T>, what: string): Promise<T> => readTwice(work, { what, pauseMs: 800 });

const symbolOfIn = (stack: StackConfig) => (asset: string): string => Object.entries(stack.assets).find(([, id]) => id === asset)?.[0] ?? `${asset.slice(0, 6)}...`;

async function readStack(chain: Chain, stack: StackConfig, options: BoardOptions, latest: number, problems: string[]): Promise<BoardStackReport> {
  const label = stack.run !== undefined ? `${STACK_LABELS[stack.id]} (run ${stack.run}, the default)` : STACK_LABELS[stack.id];
  const report: BoardStackReport = { id: stack.id, label, ...(stack.run !== undefined ? { run: stack.run } : {}), conditions: [] };
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const pool = stack.pool;
  if (pool === undefined || stack.policy === undefined) {
    problems.push(`${stack.id}: the site configuration has no pool or policy`);
    return { ...report, conditions: [judgePrices([], nowSeconds), judgeBoardCover(undefined), judgeDebt({ record: undefined, latest, threshold: undefined }), judgeDivergence(undefined).condition] };
  }
  const ctx = readContextFor(chain, stack, READER_ADDRESS);
  const symbolOf = symbolOfIn(stack);

  // alarm 3: the price of every reserve, as the pool's adapter answers it
  const readings: PriceReading[] = stack.adapter === undefined ? [] : await Promise.all(
    stack.reserves.map(async (reserve): Promise<PriceReading> => {
      const symbol = symbolOf(reserve.asset);
      try {
        const answer = await again(() => adapterPrice(ctx, reserve.asset), `the price of ${symbol}`);
        return answer === undefined ? { symbol } : { symbol, price: answer.price, timestamp: answer.timestamp };
      } catch (error) {
        problems.push(`${stack.id}: ${describeError(error)}`);
        return { symbol, unreadable: true };
      }
    }),
  );
  report.conditions.push(judgePrices(readings, nowSeconds));

  // alarms 2 and 6: the backstop, and the observer's record of the pool's debt
  let cover: Awaited<ReturnType<typeof backstopCheck>> | undefined;
  try {
    cover = await again(() => backstopCheck({ ...ctx, backstop: stack.backstop }, pool), "the pool's backstop");
  } catch (error) {
    problems.push(`${stack.id}: ${describeError(error)}`);
  }
  report.conditions.push(judgeBoardCover(cover === undefined ? undefined : { queuedPct: cover.queuedPct }));
  let record: { ledger: number; value: bigint; complete: boolean } | null | undefined;
  if (stack.observer !== undefined) {
    try {
      const raw = await again(() => chain.view<{ ledger: number; value: bigint; complete: boolean } | null>(READER_ADDRESS, stack.observer as string, 'pool_debt', [addr(pool)]), "the observer's record of the pool's debt");
      record = raw === null || raw === undefined ? null : { ledger: Number(raw.ledger), value: BigInt(raw.value), complete: Boolean(raw.complete) };
    } catch (error) {
      problems.push(`${stack.id}: ${describeError(error)}`);
    }
  }
  report.conditions.push(judgeDebt({ record, latest, threshold: cover?.threshold }));

  // alarm 5: the pool's price against the independent feed, from the policy's own reading for a check wallet of ours
  const check = options.checkWallets.find((c) => c.stack === stack.id);
  if (check === undefined) {
    report.conditions.push(judgeDivergence(undefined).condition);
    return report;
  }
  try {
    const status = await again(() => statusOf(ctx, check.wallet, check.rule), "the policy's reading for our check wallet");
    const found = divergenceFromStatus(status, symbolOf);
    if (found === 'none') {
      report.conditions.push({ id: 'diverged', alarm: 5, state: 'na', tag: 'does not apply', text: `Pool price against the independent feed: no independent feed lists this stack's assets, so alarm 5 does not apply here (read on our own armed check wallet).` });
    } else {
      const judged = judgeDivergence(found);
      report.conditions.push(judged.condition);
      if (judged.reflector !== undefined) {
        report.reflector = { feed: `Reflector's testnet Stellar DEX price feed (contract ${(status.assets as WithReference[]).find((a) => a.reference)?.reference ?? 'not named'}), asset ${found.symbol}`, ...judged.reflector };
      }
    }
  } catch (error) {
    problems.push(`${stack.id}: ${describeError(error)}`);
    report.conditions.push(judgeDivergence(undefined).condition);
  }
  return report;
}

/** The sender of a transaction: its source account, or undefined when it cannot be read. */
export async function senderOf(chain: Chain, hash: string): Promise<string | undefined> {
  try {
    const found = await chain.server.getTransaction(hash);
    if (found.status !== 'SUCCESS') return undefined;
    const tx = TransactionBuilder.fromXDR(found.envelopeXdr as xdr.TransactionEnvelope, chain.network.passphrase);
    return 'innerTransaction' in tx ? tx.innerTransaction.source : tx.source;
  } catch {
    return undefined;
  }
}

/** The whole board. Never throws: each failed read is said as "could not be read" (or "not judged") for what it feeds, and a line in `problems`. */
export async function readBoard(chain: Chain, stacks: readonly StackConfig[], options: BoardOptions): Promise<BoardReport> {
  const problems: string[] = [];
  let latest: number;
  try {
    latest = await again(() => chain.latestLedger(), 'the latest ledger');
  } catch (error) {
    return { stacks: [], bot: { state: 'unknown', text: `Exit bot: could not be read, the network did not answer. ${RETRY}` }, problems: [describeError(error)] };
  }
  const reports = await Promise.all(stacks.map((stack) => readStack(chain, stack, options, latest, problems)));

  let bot: BoardReport['bot'];
  try {
    const ledger = await again(() => readLiveness(chain, stacks.find((s) => s.id === 'stack1')), "the exit bot's last observation");
    const verdict = judgeLiveness(latest, ledger);
    bot = verdict.ok
      ? { state: 'ok', text: `Exit bot: it last looked ${ledgersText(Math.max(0, latest - (ledger as number)))} ago (it records a look about every 5 minutes; more than ${HEALTH_LIMITS.livenessLedgers} ledgers would mean it is not running).` }
      : { state: 'bad', text: `Exit bot: ${verdict.reason}.` };
  } catch (error) {
    bot = { state: 'unknown', text: `Exit bot: could not be read, ${describeError(error)}. ${RETRY}` };
  }

  const stackOfPolicy = new Map<string, StackConfig['id']>();
  for (const stack of stacks) if (stack.policy !== undefined) stackOfPolicy.set(stack.policy, stack.id);
  const out: BoardReport = { ledger: latest, stacks: reports, bot, problems };
  if (stackOfPolicy.size > 0) {
    try {
      const health = await again(() => chain.server.getHealth(), 'the node health');
      const start = Math.max(1, (health.oldestLedger ?? 1) + 20);
      const policies = [...stackOfPolicy.keys()];
      const topic = (name: string) => [xdr.ScVal.scvSymbol(name).toXDR('base64'), '*', '*'];
      const filters = [{ type: 'contract' as const, contractIds: policies, topics: [topic('exit')] }, { type: 'contract' as const, contractIds: policies, topics: [topic('armed')] }];
      const raw = await again(() => eventsFrom(chain, filters, start, latest), "the exit policy's events");
      const parsed = raw.map(parseEvent).filter((event): event is ParsedEvent => event !== undefined);
      const days = Math.round(((latest - start) * 5) / 86_400);
      const window = days >= 2 ? `in the last ${days} days` : 'in the last day';
      const wanted = [...parsed].filter((event) => event.kind === 'exit' && event.rule > 0 && stackOfPolicy.has(event.policy)).sort((a, b) => b.ledger - a.ledger).slice(0, BOARD_MAX_EXITS);
      const senders = new Map<string, string | undefined>();
      await Promise.all(wanted.flatMap((event) => (event.txHash === undefined ? [] : [senderOf(chain, event.txHash).then((who) => void senders.set(event.txHash as string, who))])));
      const botSources = new Set(options.botSources);
      const items = exitsFrom(parsed, stackOfPolicy, senders, botSources, new Map((options.known ?? []).map((k) => [k.address, k.label])));
      out.exits = { items, text: items.length === 0 ? `No exit ${window}.` : `Exits ${window} that this node still holds, newest first.` };
      const wallets = armedWallets(parsed, stackOfPolicy);
      out.armed = { wallets, text: `${wallets} ${wallets === 1 ? 'wallet' : 'wallets'} armed ${window} (counted from the arming events the node still holds; some may have disarmed or exited since).` };
    } catch (error) {
      problems.push(describeError(error));
    }
  }
  return out;
}

/** The roles of our own wallets, read from the committed configuration and the published replay (never from a list of hashes written by hand). */
export function knownWallets(input: {
  replay?: Pick<PublicReplay, 'run' | 'wallets'>;
  checkWallets?: readonly { stack: StackConfig['id']; run?: number; wallet: string }[];
  probeWallet?: string;
}): { address: string; label: string }[] {
  const out: { address: string; label: string }[] = [];
  for (const wallet of input.replay?.wallets ?? []) {
    if (wallet.address !== undefined) out.push({ address: wallet.address, label: `the replay's wallet ${wallet.wallet.toUpperCase()} (run ${input.replay?.run})` });
  }
  for (const check of input.checkWallets ?? []) {
    out.push({ address: check.wallet, label: `our own check wallet on ${check.stack === 'stack1' ? 'Stack 1' : `Stack 2${check.run !== undefined ? `, run ${check.run}` : ''}`}` });
  }
  if (input.probeWallet !== undefined) out.push({ address: input.probeWallet, label: 'our own probe wallet' });
  return out;
}
