// The two reads of the live strip, in one place, and a small store through which the strip and the footer share what they have read, so that a page reads each thing once:
// the test network's own node for the newest ledger (getLatestLedger, read only and documented, the next node on a failure) and our own /api/board. The store lives in the
// page's memory only: nothing is kept, sent or written anywhere.
import { RPC_TIMEOUT_MS, parseLatest } from '../landing/live.ts';
import { boardDeep } from '../lib/board-text.ts';
import { appConfig } from '../lib/config.ts';

/** The newest ledger from the test network's public node; undefined if no node answered in time. */
export async function readLatestLedger(): Promise<number | undefined> {
  const abort = new AbortController();
  const cut = setTimeout(() => abort.abort(), RPC_TIMEOUT_MS);
  try {
    for (const url of appConfig.network.rpcs) {
      try {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' }), cache: 'no-store', signal: abort.signal });
        const ledger = response.ok ? parseLatest((await response.json()) as unknown) : undefined;
        if (ledger !== undefined) return ledger;
      } catch {
        if (abort.signal.aborted) return undefined;
      }
    }
    return undefined;
  } finally {
    clearTimeout(cut);
  }
}

/** /api/board's answer as JSON, or the string 'failed'. */
export async function readBoard(): Promise<unknown> {
  const abort = new AbortController();
  const cut = setTimeout(() => abort.abort(), 15_000);
  try {
    const response = await fetch('/api/board', { cache: 'no-store', signal: abort.signal });
    return response.ok ? boardDeep((await response.json()) as unknown) : 'failed';
  } catch {
    return 'failed';
  } finally {
    clearTimeout(cut);
  }
}

interface Shared {
  ledger?: { value: number; at: number };
  board?: { body: unknown; at: number };
}
const shared: Shared = {};
export const shareLedger = (value: number | undefined): void => {
  if (value !== undefined) shared.ledger = { value, at: Date.now() };
};
export const shareBoard = (body: unknown): void => {
  if (body !== 'failed') shared.board = { body, at: Date.now() };
};
export const sharedLedger = (): Shared['ledger'] => shared.ledger;
export const sharedBoard = (): Shared['board'] => shared.board;
