// The public form of the final replay's record. The private record (written by scripts/demo-replay.ts, outside the repository) holds
// more than anyone should publish; this module builds the public one by an ALLOW-LIST: every public field is named here and copied
// through a check of its own shape. A field that is not named is never copied. After the copy, every string of the result is checked
// once more, and a string that looks like a key, a secret, a path or a long opaque value stops the publishing with a message that
// says where it was found and never repeats it. The page renders the result as it is, with no chain read and no secret.
// Pure: no I/O, no SDK.

/** Amounts are whole numbers of stroops (seven decimals), written as decimal strings. */
export type Amount = string;

export interface PublicStep {
  id: string;
  label: string;
  ledger: number;
  /** UTC, ISO 8601. */
  time: string;
  txs: string[];
  /** A few numbers the step measured, only from the allow-list below. */
  numbers: Record<string, number | string | boolean | number[] | Record<string, number | string>>;
}

export type Sender = 'bot' | 'script' | 'owner' | 'other' | 'unknown';

export interface PublicExit {
  wallet: string;
  step: string;
  /** The alarm number the exit was sent under (the policy's own exit event), or -1 for the owner's own withdrawal. */
  alarm: number;
  by: Sender;
  /** The classic account that paid for and sent the transaction. */
  source?: string;
  tx?: string;
  ledger?: number;
  /** The ledger of the trigger (the pump). */
  triggerLedger?: number;
  /** The ledger at which the script first read the alarm. */
  alarmSeenLedger?: number;
  /** Exit ledger minus the ledger of the script's first read of the alarm (negative: the exit landed before the script's first read). */
  deltaFromRead?: number;
  /** Exit ledger minus the trigger's ledger. */
  deltaFromTrigger?: number;
  returned: Amount;
  refused?: boolean;
  /** Set when the script waited for the bot and gave up. */
  botWaitedLedgers?: number;
}

export interface PublicWallet {
  wallet: string;
  role: string;
  address?: string;
  alarms: number[];
  supplied: Amount;
  returned: Amount;
  stillInPool: Amount;
  lost: Amount;
  txs: string[];
}

export interface PublicReplay {
  published: true;
  network: 'testnet';
  run: number;
  pool: string;
  mode: 'bot' | 'script';
  /** The first 12 characters of the commit the replay started on, or 'unknown'. */
  revision: string;
  /** Set when the replay was resumed on other commits (after a stop and a repair): those, in order. */
  laterRevisions?: string[];
  startedAt: string;
  finishedAt: string;
  steps: PublicStep[];
  wallets: PublicWallet[];
  exits: PublicExit[];
  /** From the accepted price to the borrow, in ledgers, when both were recorded. */
  window?: { acceptedLedger: number; borrowLedger: number; ledgers: number; seconds: number };
  /** Set when the replay stopped at a divergence from the model; the text is ours (a fixed label list), not copied. */
  divergence?: { at: string };
}

export interface NotPublished {
  published: false;
}

export type PublishedReplay = PublicReplay | NotPublished;

/** Raised when the private record cannot be published; the message never contains the value that was refused. */
export class ReplayRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayRefusal';
  }
}

const ADDRESS = /^[GC][A-Z2-7]{55}$/;
const HASH = /^[0-9a-f]{64}$/;
const AMOUNT = /^-?[0-9]{1,30}$/;
const REVISION = /^([0-9a-f]{7,40}|unknown)$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** The step data fields that may be published; everything else in a step's data is dropped. */
const STEP_NUMBERS = new Set([
  'ledger', 'acceptedLedger', 'noPriceReads', 'fillBlocks', 'fillLedger', 'auctionBlock', 'badDebt', 'modelBadDebt', 'writtenOff', 'modelWrittenOff', 'filledDebt', 'debtLeft', 'debtBefore',
  'bRateFallPercent', 'supplied', 'uReturned', 'windowLedgers', 'windowSeconds', 'utilizationPercent', 'free', 'withdrawable', 'borrowAprPercent', 'borrowed', 'borrowedAfter', 'owed', 'filledOwed',
  'valueBefore', 'price', 'lpDeposited', 'exitReturned',
]);
/** Small lists of alarm numbers a step saw, by name. */
const STEP_ALARM_LISTS = new Set(['w3AlarmsSeen']);
/** The wallets' alarms read at a step, by wallet. */
const STEP_ALARM_MAPS = new Set(['alarms']);
const ALARM_KEYS = new Set(['w3', 'w', 'w2', 'u']);
/** The status of the sentinel wallet's rule, as the policy reported it. Names carry no word that a secret scan would trip on. */
const STATUS_KEYS = new Set(['threshold', 'thresholdAfter', 'warningLine', 'cover', 'coverAnchor']);
const STATUS_ALIASES: Record<string, string> = { tokens: 'cover', tokensAnchor: 'coverAnchor' };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const where = (path: string): string => `at ${path}`;

function text(value: unknown, path: string, max = 300): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) throw new ReplayRefusal(`A text field is missing, empty or too long ${where(path)}.`);
  return value;
}
function whole(value: unknown, path: string): number {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d{1,15}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(number) || Math.abs(number) > 1e12) throw new ReplayRefusal(`A whole number is expected ${where(path)}.`);
  return number;
}
function amount(value: unknown, path: string): Amount {
  const raw = typeof value === 'bigint' ? value.toString() : typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
  if (typeof raw !== 'string' || !AMOUNT.test(raw)) throw new ReplayRefusal(`An amount in stroops is expected ${where(path)}.`);
  return raw;
}
function address(value: unknown, path: string): string {
  if (typeof value !== 'string' || !ADDRESS.test(value)) throw new ReplayRefusal(`A public account or contract address is expected ${where(path)}.`);
  return value;
}
function hash(value: unknown, path: string): string {
  if (typeof value !== 'string' || !HASH.test(value)) throw new ReplayRefusal(`A transaction hash is expected ${where(path)}.`);
  return value;
}
function when(value: unknown, path: string): string {
  if (typeof value !== 'string' || !ISO.test(value)) throw new ReplayRefusal(`A UTC time is expected ${where(path)}.`);
  return value;
}

/** A published number is a number, or a decimal amount string; a boolean is kept. Anything else under an allowed name is refused, not coerced. */
function publishedNumber(value: unknown, path: string): number | string | boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' && AMOUNT.test(value)) return value;
  throw new ReplayRefusal(`A number was expected ${where(path)}.`);
}

function stepNumbers(data: unknown, path: string): PublicStep['numbers'] {
  const out: PublicStep['numbers'] = {};
  if (!isRecord(data)) return out;
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (STEP_NUMBERS.has(key)) out[key] = publishedNumber(value, `${path}.${key}`);
    else if (STEP_ALARM_LISTS.has(key)) {
      if (!Array.isArray(value) || value.length > 40) throw new ReplayRefusal(`A short list of alarm numbers was expected ${where(`${path}.${key}`)}.`);
      out[key] = value.map((item, index) => whole(item, `${path}.${key}[${index}]`));
    } else if (STEP_ALARM_MAPS.has(key)) {
      if (!isRecord(value)) throw new ReplayRefusal(`A map of alarms was expected ${where(`${path}.${key}`)}.`);
      const map: Record<string, number> = {};
      for (const [who, alarm] of Object.entries(value)) if (ALARM_KEYS.has(who)) map[who] = whole(alarm, `${path}.${key}.${who}`);
      out[key] = map;
    } else if ((key === 'before' || key === 'after' || key === 'status') && isRecord(value)) {
      const map: Record<string, number | string> = {};
      for (const [name, item] of Object.entries(value)) {
        const target = STATUS_ALIASES[name] ?? name;
        if (!STATUS_KEYS.has(target) || item === undefined || item === null) continue;
        const kept = publishedNumber(item, `${path}.${key}.${name}`);
        if (typeof kept !== 'boolean') map[target] = kept;
      }
      out[key] = map;
    }
  }
  return out;
}

function sender(value: unknown, path: string): Sender {
  if (value === 'bot' || value === 'script' || value === 'owner' || value === 'other' || value === 'unknown') return value;
  throw new ReplayRefusal(`An unknown sender kind ${where(path)}.`);
}

function exitOf(raw: unknown, index: number): PublicExit {
  const path = `results.events[${index}]`;
  if (!isRecord(raw)) throw new ReplayRefusal(`An exit record is not an object ${where(path)}.`);
  const out: PublicExit = {
    wallet: text(raw['wallet'], `${path}.wallet`, 8),
    step: text(raw['step'], `${path}.step`, 120),
    alarm: whole(raw['alarm'], `${path}.alarm`),
    by: raw['by'] === undefined ? (raw['hash'] === undefined ? 'unknown' : 'script') : sender(raw['by'], `${path}.by`),
    returned: amount(raw['returned'], `${path}.returned`),
  };
  if (raw['source'] !== undefined) out.source = address(raw['source'], `${path}.source`);
  const tx = raw['hash'] ?? raw['tx'];
  if (tx !== undefined) out.tx = hash(tx, `${path}.hash`);
  for (const key of ['ledger', 'triggerLedger', 'alarmSeenLedger', 'deltaFromRead', 'deltaFromTrigger', 'botWaitedLedgers'] as const) {
    if (raw[key] !== undefined) out[key] = whole(raw[key], `${path}.${key}`);
  }
  if (raw['refused'] !== undefined) out.refused = true;
  return out;
}

function walletOf(raw: unknown, index: number, addresses: Record<string, string>): PublicWallet {
  const path = `results.wallets[${index}]`;
  if (!isRecord(raw)) throw new ReplayRefusal(`A wallet row is not an object ${where(path)}.`);
  const name = text(raw['wallet'], `${path}.wallet`, 8);
  const alarms = Array.isArray(raw['alarms']) ? raw['alarms'].map((value, i) => whole(value, `${path}.alarms[${i}]`)) : [];
  const txs = Array.isArray(raw['txs']) ? raw['txs'].map((value, i) => hash(value, `${path}.txs[${i}]`)) : [];
  const out: PublicWallet = {
    wallet: name,
    role: text(raw['role'], `${path}.role`, 40),
    alarms,
    supplied: amount(raw['supplied'], `${path}.supplied`),
    returned: amount(raw['returned'], `${path}.returned`),
    stillInPool: amount(raw['stillInPool'], `${path}.stillInPool`),
    lost: amount(raw['lost'], `${path}.lost`),
    txs,
  };
  const known = addresses[name.toLowerCase()];
  if (known !== undefined) out.address = address(known, `start.${name}`);
  return out;
}

/**
 * Every string of the public record, checked once more after the copy. Allowed: an exact public address, an exact transaction hash (64 hex),
 * a UTC time, a short revision, or plain words. Refused: anything shaped like a key or a secret, a path, a long unbroken value, and the words
 * that name secrets. The message names the place, never the value.
 */
const PATHY = /(^|[\s"'(])(~|\.\.?)?\/[\w.-]+\/|\\|astro-state|astro-secrets|\.json\b|\.key\b|\.secret\b|\/root\b|\/home\b|\/tmp\b|node_modules/i;
const SECRETY = /secret|seed phrase|private key|-----BEGIN|\bmnemonic\b/i;
const SEED = /\bS[A-Z2-7]{55}\b/;
const LONG_OPAQUE = /[A-Za-z0-9+/_=-]{32,}/;

export function refuseUnsafeStrings(value: unknown, path = 'record'): void {
  if (typeof value === 'string') {
    if (ADDRESS.test(value) || HASH.test(value) || ISO.test(value) || REVISION.test(value)) return;
    if (SEED.test(value)) throw new ReplayRefusal(`A string shaped like a secret key ${where(path)}. Nothing was written.`);
    if (SECRETY.test(value)) throw new ReplayRefusal(`A string that names a secret ${where(path)}. Nothing was written.`);
    if (PATHY.test(value)) throw new ReplayRefusal(`A string shaped like a path ${where(path)}. Nothing was written.`);
    if (LONG_OPAQUE.test(value)) throw new ReplayRefusal(`A long opaque string ${where(path)}. Nothing was written.`);
    return;
  }
  if (Array.isArray(value)) value.forEach((item, index) => refuseUnsafeStrings(item, `${path}[${index}]`));
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) refuseUnsafeStrings(item, `${path}.${key}`);
}

/** The commits the replay ran on: `meta.revisions` (in order), or the single `meta.revision`. Only short hex ids or 'unknown' are kept. */
function revisionsOf(meta: Record<string, unknown>): string[] {
  const list = Array.isArray(meta['revisions']) ? meta['revisions'] : typeof meta['revision'] === 'string' ? [meta['revision']] : [];
  return list.filter((value): value is string => typeof value === 'string' && REVISION.test(value));
}

export interface PrivateRecordLike {
  name?: unknown;
  run?: unknown;
  pool?: unknown;
  startedAt?: unknown;
  steps?: unknown;
  results?: unknown;
}

/** Builds the public record. `finishedAt` is the time of publishing, passed in so that the function stays pure. */
export function buildPublicReplay(raw: PrivateRecordLike, finishedAt: string): PublicReplay {
  if (raw.name !== 'replay') throw new ReplayRefusal('This is not the record of a replay.');
  if (!Array.isArray(raw.steps) || !isRecord(raw.results)) throw new ReplayRefusal('The record has no steps or no results.');
  const results = raw.results;
  const meta = isRecord(results['meta']) ? results['meta'] : {};
  const mode = meta['mode'] === 'script' ? 'script' : meta['mode'] === 'bot' ? 'bot' : undefined;
  if (mode === undefined) throw new ReplayRefusal('The record does not say whether the bot or the script sent the exits (results.meta.mode). It was made by an older script.');

  const steps: PublicStep[] = raw.steps.map((entry: unknown, index: number): PublicStep => {
    const path = `steps[${index}]`;
    if (!isRecord(entry)) throw new ReplayRefusal(`A step is not an object ${where(path)}.`);
    const txs = Array.isArray(entry['txs']) ? entry['txs'].map((value, i) => hash(value, `${path}.txs[${i}]`)) : [];
    return { id: text(entry['id'], `${path}.id`, 60), label: text(entry['label'], `${path}.label`, 300), ledger: whole(entry['ledger'], `${path}.ledger`), time: when(entry['at'], `${path}.at`), txs, numbers: stepNumbers(entry['data'], `${path}.data`) };
  });

  const startRaw = (raw.steps as unknown[]).find((entry) => isRecord(entry) && entry['id'] === 'start');
  const startData = isRecord(startRaw) && isRecord(startRaw['data']) ? startRaw['data'] : {};
  const addresses: Record<string, string> = {};
  for (const key of ['w3', 'w', 'w2', 'u']) if (typeof startData[key] === 'string') addresses[key] = startData[key] as string;

  const events = Array.isArray(results['events']) ? results['events'] : [];
  const rows = Array.isArray(results['wallets']) ? results['wallets'] : [];

  const out: PublicReplay = {
    published: true,
    network: 'testnet',
    run: whole(raw.run, 'run'),
    pool: address(raw.pool, 'pool'),
    mode,
    revision: revisionsOf(meta)[0] ?? 'unknown',
    startedAt: when(raw.startedAt, 'startedAt'),
    finishedAt: when(finishedAt, 'finishedAt'),
    steps,
    wallets: rows.map((row, index) => walletOf(row, index, addresses)),
    exits: events.map((event, index) => exitOf(event, index)),
  };

  const later = revisionsOf(meta).slice(1);
  if (later.length > 0) out.laterRevisions = later;

  const accepted = steps.find((step) => step.id === 'accepted');
  const borrow = steps.find((step) => step.id === 'borrow');
  const acceptedLedger = accepted?.numbers['ledger'];
  const borrowLedger = borrow?.numbers['ledger'];
  if (typeof acceptedLedger === 'number' && typeof borrowLedger === 'number') {
    const seconds = borrow?.numbers['windowSeconds'];
    out.window = { acceptedLedger, borrowLedger, ledgers: borrowLedger - acceptedLedger, seconds: typeof seconds === 'number' ? Math.round(seconds) : (borrowLedger - acceptedLedger) * 5 };
  }
  const divergence = results['divergence'];
  if (isRecord(divergence)) {
    // the model and chain values are not copied (they can be long); the page says where the replay stopped
    const last = steps[steps.length - 1];
    out.divergence = { at: last === undefined ? 'the start' : last.label };
  }
  refuseUnsafeStrings(out);
  return out;
}

/** True when `value` has the shape of a published replay (what the page needs), so a hand-edited file cannot crash the page. */
export function isPublicReplay(value: unknown): value is PublicReplay {
  if (!isRecord(value) || value['published'] !== true) return false;
  return typeof value['run'] === 'number' && typeof value['pool'] === 'string' && Array.isArray(value['steps']) && Array.isArray(value['wallets']) && Array.isArray(value['exits']) && (value['mode'] === 'bot' || value['mode'] === 'script') && typeof value['revision'] === 'string';
}

/** What the page shows when nothing is published. */
export const NOT_PUBLISHED: NotPublished = { published: false };
