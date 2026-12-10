// The keeper's stored list of armed wallets. It lives outside the repository and outside the secrets directory
// (it holds public addresses only), is written atomically with mode 600 inside a mode 700 directory, and is
// rebuilt from the policy's `armed` events. A list written for another policy is ignored.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { UserError } from './log.ts';
import { repoRoot } from './paths.ts';

export interface KeeperWallet {
  account: string;
  rule: number;
  /** The ledger of the `armed` event that named it, or of the run that first found it. */
  seenAtLedger: number;
}

export interface KeeperState {
  version: 1;
  /** The policy these wallets are armed on. */
  policy: string;
  /** Events up to this ledger have been read. */
  fromLedger: number;
  wallets: KeeperWallet[];
}

const inside = (parent: string, child: string): boolean => {
  const from = relative(parent, child);
  return from === '' || !(from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from));
};

/** Where the list lives. Never inside the repository and never inside the secrets directory. */
export function stateDir(env: NodeJS.ProcessEnv, secretsDir: string): string {
  const dir = resolve(env.KEEPER_STATE_DIR ?? join(homedir(), 'astro-state'));
  if (inside(repoRoot, dir)) throw new UserError('KEEPER_STATE_DIR points inside the repository. The keeper state must live outside it, for example in ~/astro-state.');
  if (inside(secretsDir, dir)) throw new UserError('KEEPER_STATE_DIR points inside the secrets directory. Keep the two apart: the list holds no secret.');
  return dir;
}

/** One stored list per stack: Stack 1 keeps its file name from before, Stack 2 has its own file. */
export type StackName = 'stack1' | 'stack2';
export const statePath = (dir: string, stack: StackName = 'stack1'): string => join(dir, stack === 'stack1' ? 'keeper-wallets.json' : 'keeper-wallets-stack2.json');

/** The stored list for this policy, or undefined when there is none, it is for another policy, or it is not a list. */
export function loadState(dir: string, policy: string, stack: StackName = 'stack1'): KeeperState | undefined {
  const path = statePath(dir, stack);
  if (!existsSync(path)) return undefined;
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o022) !== 0) throw new UserError(`${path} has mode ${mode.toString(8)}; others can change it. Run: chmod 600 ${path}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new UserError(`${path} is not valid JSON. Delete it to rebuild the list from events (wallets armed longer ago than the RPC keeps events will then be missed).`);
  }
  const state = parsed as Partial<KeeperState>;
  if (state.version !== 1 || state.policy !== policy || !Array.isArray(state.wallets) || typeof state.fromLedger !== 'number') return undefined;
  const wallets = state.wallets.filter((w): w is KeeperWallet => typeof w?.account === 'string' && typeof w.rule === 'number' && typeof w.seenAtLedger === 'number');
  return { version: 1, policy, fromLedger: state.fromLedger, wallets };
}

/** Writes the list to a temporary file and renames it over the old one, so a crash never leaves half a file. */
export function saveState(dir: string, state: KeeperState, stack: StackName = 'stack1'): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = statePath(dir, stack);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 1)}\n`, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

const keyOf = (wallet: { account: string; rule: number }): string => `${wallet.account}/${wallet.rule}`;

/** The list with the new wallets merged in (an older sighting is kept), sorted, so that equal content is equal text. */
export function mergeWallets(known: KeeperWallet[], found: KeeperWallet[]): KeeperWallet[] {
  const merged = new Map<string, KeeperWallet>();
  for (const wallet of [...known, ...found]) {
    const before = merged.get(keyOf(wallet));
    if (before === undefined || wallet.seenAtLedger < before.seenAtLedger) merged.set(keyOf(wallet), wallet);
  }
  return [...merged.values()].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

export interface Scan {
  wallets: KeeperWallet[];
  /** The last ledger the scan is sure to have covered. */
  throughLedger: number;
}

/** The ledger a pagination cursor stands at: the transaction id in its first part carries it in the high 32 bits. */
export function cursorLedger(cursor: string): number {
  try {
    return Number(BigInt(cursor.split('-')[0] ?? '0') >> 32n);
  } catch {
    return 0;
  }
}

/** The RPC refuses a start at the very edge of what it keeps, which moves as it runs; stay a little inside. */
const START_MARGIN = 100;
/** The RPC looks through about 10,000 ledgers per page and answers an empty page when none of them has a match. */
const MAX_PAGES = 400;

/**
 * Reads the policy's `armed` events from the ledger after `fromLedger` (or from the oldest ledger the RPC still keeps),
 * every page. A page can be empty and still not be the last: the RPC scans a window of ledgers per request, so the scan
 * goes on until the cursor reaches the latest ledger or stops moving. `throughLedger` is where the next scan may start;
 * when the scan could not finish it stays at `fromLedger` so nothing is skipped.
 */
export async function scanArmedEvents(chain: Pick<Chain, 'server' | 'latestLedger'>, policy: string, fromLedger: number): Promise<Scan> {
  const latest = await chain.latestLedger();
  const health = await chain.server.getHealth();
  const start = Math.max(fromLedger + 1, (health.oldestLedger ?? 1) + START_MARGIN);
  if (start > latest) return { wallets: [], throughLedger: Math.max(fromLedger, latest) };
  const filters = [{ type: 'contract' as const, contractIds: [policy], topics: [[xdr.ScVal.scvSymbol('armed').toXDR('base64'), '*', '*']] }];
  const wallets: KeeperWallet[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const events = await chain.server.getEvents(cursor ? { filters, cursor, limit: 200 } : { startLedger: start, filters, limit: 200 });
    for (const event of events.events) {
      const [, account, rule] = event.topic.map((topic) => scValToNative(topic) as unknown);
      if (typeof account === 'string' && typeof rule === 'number') wallets.push({ account, rule, seenAtLedger: event.ledger });
    }
    const next = events.cursor;
    // a node that is behind answers with its own latest ledger: do not claim to have read beyond it
    if (!next || next === cursor) return { wallets, throughLedger: Math.min(latest, events.latestLedger ?? latest) };
    if (cursorLedger(next) >= latest && events.events.length < 200) return { wallets, throughLedger: latest };
    cursor = next;
  }
  // more pages than the whole retention window needs: do not claim to have covered them
  return { wallets, throughLedger: fromLedger };
}
