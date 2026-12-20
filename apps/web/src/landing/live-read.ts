// When the wallet page reads the network by itself, and what its read line says. Pure: the hook in app/wallet/useLiveRead.ts holds the timers, and scripts/test/live-read.test.ts
// pins every rule written here.
//
// Two kinds of read. A WATCH is light: the alarm of the wallet's exit rule and its raw position in the pool, one or two requests. A FULL read is the whole snapshot (the wallet block, rule 0
// and the pool: about 40 requests). The page watches about every 10 seconds while it is visible and its tab is focused; it reads in full straight after every action, when the visitor comes
// back to the tab, and when a watch sees that something changed. After a failed read it waits longer each time, up to about a minute.

/** How often the page watches, while it is visible and focused. */
export const WATCH_MS = 10_000;
/** After a full read the next watch comes soon and only notes what it sees (the baseline), so that a change between the two reads is not taken for the starting point. */
export const BASELINE_MS = 1_500;
/** The longest wait after failed reads. */
export const RETRY_MAX_MS = 60_000;
/** Coming back to the tab reads in full when the last full read is older than this. */
export const RETURN_STALE_MS = 5_000;
/** The practice facts (the price, the cover) are read this often while nothing of them stands, and WATCH_MS while a move or a pull stands (there is something to count down). */
export const PRACTICE_IDLE_MS = 30_000;

/** How long to wait before the next watch: 10 seconds, then 20, 40 and 60 after the first, second, third and later failures in a row. */
export function watchDelay(failures: number): number {
  if (failures <= 0) return WATCH_MS;
  return Math.min(RETRY_MAX_MS, WATCH_MS * 2 ** failures);
}

export interface Gate {
  visible: boolean;
  focused: boolean;
  /** An action or a full read is working: a watch would only race it. */
  busy: boolean;
}

/** Whether a watch may be made now. */
export const mayWatch = (gate: Gate): boolean => gate.visible && gate.focused && !gate.busy;

/** Whether coming back to the tab (or the window) reads in full. */
export const readOnReturn = (lastFullAt: number | undefined, now: number): boolean => lastFullAt === undefined || now - lastFullAt >= RETURN_STALE_MS;

/** What a watch looked at: the alarm of the exit rule (undefined: no rule) and the pool positions as the raw amounts. A change in either asks for a full read. */
export interface WatchSign {
  alarm: number | undefined;
  position: string;
}
/** The first watch after a full read only notes what it saw; the ones after it ask for a full read when it differs. */
export const watchChanged = (before: WatchSign | undefined, after: WatchSign): boolean => before !== undefined && (before.alarm !== after.alarm || before.position !== after.position);

/** The practice facts are read at the idle pace, or at the watch pace while a move or a pull stands. */
export const practiceDelay = (standing: boolean, failures = 0): number => (failures > 0 ? watchDelay(failures) : standing ? WATCH_MS : PRACTICE_IDLE_MS);

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "just now", "4 seconds ago", "2 minutes ago". */
export function updatedAgo(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 2) return 'just now';
  if (s < 90) return `${s} seconds ago`;
  return `${plural(Math.round(s / 60), 'minute')} ago`;
}

export interface ReadLineInput {
  /** A full read is working now. */
  reading: boolean;
  /** When the last read that worked finished (ms), undefined before the first. */
  at: number | undefined;
  now: number;
  /** Reads that failed in a row, and when the next try is (ms); undefined: the last read worked. */
  failure?: { count: number; retryAt: number };
  /** The page is not reading by itself (hidden or in the background). */
  paused: boolean;
}

/** The one line under the live state. It says when a read failed, and that it will try again. */
export function readLine(input: ReadLineInput): string {
  if (input.reading) return 'Reading from the network now.';
  if (input.failure !== undefined) {
    const wait = Math.max(0, Math.ceil((input.failure.retryAt - input.now) / 1000));
    return `The last read did not work. Trying again ${wait <= 1 ? 'in a moment' : `in ${wait} seconds`}.`;
  }
  if (input.at === undefined) return 'Not read yet.';
  const ago = updatedAgo((input.now - input.at) / 1000);
  if (input.paused) return `Updated ${ago}. Paused while this tab is in the background: it reads again when you come back.`;
  return `Updated ${ago}.`;
}

/**
 * A countdown that goes on between two reads. A ledger closes about every 5 seconds; the estimate takes 6 so that it is never early: the button it unlocks was judged from the last read,
 * and the next read confirms it (the site's server judges every limit again when the request is made).
 */
export const LEDGER_SECONDS = 6;
export const ledgersSince = (readAt: number, now: number): number => Math.max(0, Math.floor((now - readAt) / (LEDGER_SECONDS * 1000)));
