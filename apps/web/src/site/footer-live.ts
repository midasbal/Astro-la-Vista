// The footer's live line: the newest ledger of the test network and the bot's last recorded look, in the words the live strip and the board already use. Pure parts only: the
// words, the freshness of what the strip has already read, and the wait between reads. The reads themselves are in live-reads.ts, the timing in components/FooterLive.tsx.
import { LIVE, botFact, ledgerText, nextBoardDelay } from '../landing/live.ts';
import type { Fact, LiveState } from '../landing/live.ts';

/** What the footer shows for the ledger and for the look: nothing read yet, a read that came back, or one that did not. */
export interface FooterRead {
  /** The newest ledger that was read, or undefined if none has been. */
  readonly ledger?: number;
  /** False when the last ask for the ledger did not come back, so that `ledger` is an older one. */
  readonly ledgerOk?: boolean;
  /** The last good board answer's bot line, or undefined if none has come back. */
  readonly bot?: LiveState['report'];
  /** `waiting`: nothing asked yet. `failed`: the last ask of either did not come back. `ok`: both asks came back. */
  readonly status: 'waiting' | 'ok' | 'failed';
}

export const FOOTER_WAITING: FooterRead = { status: 'waiting' };

export interface FooterLine {
  readonly state: Fact['state'];
  /** The ledger part ("Ledger 6,338,885"), or the words for its absence. */
  readonly ledger: string;
  /** The look part, a whole sentence. */
  readonly look: string;
}

/**
 * The line, in the live strip's own words: the bot's fact is `botFact` as it stands; before anything is read it is the strip's "Not read yet."; after a failed first ask the
 * strip's "Could not be read. Nothing has come back yet."; a ledger that is missing says so and never shows a number that is not from a read.
 */
export function footerLine(read: FooterRead): FooterLine {
  if (read.status === 'waiting') return { state: 'unread', ledger: LIVE.waiting, look: '' };
  const ledger = read.ledger === undefined ? 'Ledger could not be read.' : read.ledgerOk === false ? `Last good ledger ${ledgerText(read.ledger)}` : `Ledger ${ledgerText(read.ledger)}`;
  if (read.bot === undefined) return { state: 'unread', ledger, look: read.status === 'failed' ? LIVE.neverRead : LIVE.waiting };
  const fact = botFact(read.bot.bot);
  const asOf = read.status === 'failed' ? ` As of ledger ${ledgerText(read.bot.ledger)}.` : '';
  return { state: fact.state, ledger, look: `${fact.text}${asOf}` };
}

/** Shared reads count as fresh for this long (the strip reads the ledger every 5 seconds and the board every 20; a little less than the wait between reads, so that the footer's own last read is never taken for the strip's). */
export const FRESH_LEDGER_MS = 8_000;
export const FRESH_BOARD_MS = 15_000;
export const isFresh = (at: number | undefined, now: number, ttlMs: number): boolean => at !== undefined && now - at >= 0 && now - at < ttlMs;

/** The wait before the next read: 20 seconds, doubling after failed reads up to a minute (the strip's own rule), less the time the last read has already taken. */
export const footerDelay = (failures: number, sinceLastReadMs: number): number => Math.max(0, nextBoardDelay(failures) - Math.max(0, sinceLastReadMs));
