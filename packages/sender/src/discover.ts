// Finding the armed wallets: the stored list, the policy's `armed` events, and three checks before a wallet is served (it runs the
// standard account code, the policy says it is armed on a pool we serve, its alarm reads). The list is capped, because anyone can arm
// any wallet on our policy; the order of the cap protects the wallets that were here first.
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';
import { readFileSync, existsSync, mkdirSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

export interface WalletRef {
  account: string;
  rule: number;
  seenAtLedger: number;
}

export const keyOf = (policy: string, ref: Pick<WalletRef, 'account' | 'rule'>): string => `${policy}:${ref.account}:${ref.rule}`;

/** The most wallets served per stack by default, and the most a setting may ask for. */
export const DEFAULT_CAP = 100;
export const HARD_CAP = 400;

const ACCOUNT = /^C[A-Z2-7]{55}$/;
export const isContractAddress = (value: unknown): value is string => typeof value === 'string' && ACCOUNT.test(value);

/** The list with the new wallets merged in (the older sighting is kept), sorted so that equal content is equal text. */
export function mergeRefs(known: readonly WalletRef[], found: readonly WalletRef[]): WalletRef[] {
  const merged = new Map<string, WalletRef>();
  for (const ref of [...known, ...found]) {
    const id = `${ref.account}:${ref.rule}`;
    const before = merged.get(id);
    if (before === undefined || ref.seenAtLedger < before.seenAtLedger) merged.set(id, ref);
  }
  return [...merged.values()].sort((a, b) => a.account.localeCompare(b.account) || a.rule - b.rule);
}

export interface Served {
  served: WalletRef[];
  /** How many wallets did not fit under the cap. */
  overflow: number;
}

/**
 * The wallets that are served when there are more than the cap. Priority wallets (named by the operator) always come first. Then
 * wallets that hold a position (an idle wallet has nothing to rescue), and within each group the oldest sighting first: a flood of
 * new arming events can never push out a wallet that was already here. A wallet whose position is not known yet counts as holding one.
 */
export function serveOrder(refs: readonly WalletRef[], options: { cap: number; hasPosition: (ref: WalletRef) => boolean | undefined; priority?: ReadonlySet<string> }): Served {
  const cap = Math.min(Math.max(1, Math.floor(options.cap)), HARD_CAP);
  const rank = (ref: WalletRef): number => (options.priority?.has(ref.account) ? 0 : options.hasPosition(ref) === false ? 2 : 1);
  const ordered = [...refs].sort((a, b) => rank(a) - rank(b) || a.seenAtLedger - b.seenAtLedger || a.account.localeCompare(b.account) || a.rule - b.rule);
  return { served: ordered.slice(0, cap), overflow: Math.max(0, ordered.length - cap) };
}

/** A wallet list file: public addresses only. A list written for another policy, or damaged, is ignored. */
export interface ListFile {
  version: 1;
  policy: string;
  fromLedger: number;
  wallets: WalletRef[];
}

export function loadList(path: string, policy: string): ListFile | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as Partial<ListFile>;
    if (data.policy !== policy || !Array.isArray(data.wallets)) return undefined;
    const wallets = data.wallets.filter((w): w is WalletRef => isContractAddress(w?.account) && Number.isInteger(w.rule) && w.rule > 0 && Number.isInteger(w.seenAtLedger));
    return { version: 1, policy, fromLedger: Number.isInteger(data.fromLedger) ? (data.fromLedger as number) : 0, wallets };
  } catch {
    return undefined;
  }
}

export function saveList(path: string, list: ListFile): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify(list, null, 1)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}

/** The ledger a pagination cursor stands at (the transaction id in its first part carries it in the high 32 bits). */
export function cursorLedger(cursor: string): number {
  try {
    return Number(BigInt(cursor.split('-')[0] ?? '0') >> 32n);
  } catch {
    return 0;
  }
}

const START_MARGIN = 100;
const MAX_PAGES = 400;

export interface EventSource {
  latestLedger(): Promise<number>;
  server: Pick<rpc.Server, 'getEvents' | 'getHealth'>;
}

export interface Scan {
  wallets: WalletRef[];
  /** Where the next scan may start; unchanged when this one could not finish, so nothing is skipped. */
  throughLedger: number;
}

/** Reads the policy's `armed` events after `fromLedger`, every page, as the keeper does (the RPC keeps about seven days). */
export async function scanArmed(chain: EventSource, policy: string, fromLedger: number): Promise<Scan> {
  const latest = await chain.latestLedger();
  const health = await chain.server.getHealth();
  const start = Math.max(fromLedger + 1, (health.oldestLedger ?? 1) + START_MARGIN);
  if (start > latest) return { wallets: [], throughLedger: Math.max(fromLedger, latest) };
  const filters = [{ type: 'contract' as const, contractIds: [policy], topics: [[xdr.ScVal.scvSymbol('armed').toXDR('base64'), '*', '*']] }];
  const wallets: WalletRef[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const events = await chain.server.getEvents(cursor ? { filters, cursor, limit: 200 } : { startLedger: start, filters, limit: 200 });
    for (const event of events.events) {
      const [, account, rule] = event.topic.map((topic) => scValToNative(topic) as unknown);
      if (isContractAddress(account) && typeof rule === 'number' && rule > 0) wallets.push({ account, rule, seenAtLedger: event.ledger });
    }
    const next = events.cursor;
    if (!next || next === cursor) return { wallets, throughLedger: Math.min(latest, events.latestLedger ?? latest) };
    if (cursorLedger(next) >= latest && events.events.length < 200) return { wallets, throughLedger: latest };
    cursor = next;
  }
  // the page limit was reached before the latest ledger: resume from where the last page ended instead of starting over, so a long
  // history is read in steps and never loops on its first pages
  return { wallets, throughLedger: Math.max(fromLedger, cursor ? cursorLedger(cursor) - 1 : fromLedger) };
}

/** What the policy says about a wallet, as far as the bot needs it. */
export interface ArmedInfo {
  pool: string;
  /** The supplied asset first, then the other reserves the wallet held when it armed. */
  guarded: string[];
}

/** `transient` marks a failure to read (try again later); a refusal that is not transient will not change by waiting. */
export type Admission = { ok: true; armed: ArmedInfo } | { ok: false; reason: string; drop: boolean; transient: boolean; /** Set when the wallet is armed on a pool this bot does not serve: that pool. */ otherPool?: string };

export interface AdmitBackend {
  /** The code hash of a contract, or undefined. */
  codeOf(account: string): Promise<string | undefined>;
  /** The policy's `armed` view: the info, or 'not-installed' when the policy itself says error 4. Any other failure throws. */
  armedOf(ref: WalletRef): Promise<ArmedInfo | 'not-installed'>;
  alarmOf(ref: WalletRef): Promise<number>;
}

/**
 * The three checks before a wallet is served. A wallet is dropped (`drop: true`) only on the policy's own "not installed"; a network
 * or read failure only means "not now" and the wallet stays in the list. A different pool or code is refused but not dropped from the
 * file's history, since it is simply not ours to serve.
 */
export async function admit(backend: AdmitBackend, ref: WalletRef, options: { accountCode: string; pools: ReadonlySet<string> }): Promise<Admission> {
  try {
    if ((await backend.codeOf(ref.account)) !== options.accountCode) return { ok: false, reason: 'not the standard account code', drop: false, transient: false };
    const armed = await backend.armedOf(ref);
    if (armed === 'not-installed') return { ok: false, reason: 'no longer armed on this policy', drop: true, transient: false };
    if (!options.pools.has(armed.pool)) return { ok: false, reason: 'armed on a pool this bot does not serve', drop: false, transient: false, otherPool: armed.pool };
    if (armed.guarded.length === 0) return { ok: false, reason: 'the policy guards no asset for this wallet', drop: false, transient: false };
    await backend.alarmOf(ref);
    return { ok: true, armed };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? (error.message.split('\n')[0] ?? 'read failed') : 'read failed', drop: false, transient: true };
  }
}
