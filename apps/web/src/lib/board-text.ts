// Words that were written elsewhere (the board, the record, the wallet library) are made plain before a page shows them: the record's wallet keys become the site's
// names ("the replay's wallet W2 (run 6)" becomes "Armed wallet B of the recorded rescue (run 6)"), and padded zeros go ("30.00 percent" becomes "30 percent").
// The board's API and its JSON are not changed; this runs in the web layer, on what the browser or the server is about to show.
import { tidy } from './numbers.ts';
import { plainNames, walletName } from './wallet-names.ts';

/** The labels the board gives to wallets of ours, as they appear inside a sentence ("This was the replay's wallet W2 (run 6)."). */
const REPLAY_LABEL = /the replay's wallet (W[23]?|U) \(run (\d+)\)/gi;
const CHECK_LABEL = /our own check wallet on Stack (\d)(?:, run (\d+))?/g;

/** One sentence from the board, the record or the wallet library, in the words the site uses. */
export function boardText(text: string): string {
  const named = text
    .replace(REPLAY_LABEL, (_m, key: string, run: string) => `${walletName(key)} of the recorded rescue (run ${run})`)
    .replace(CHECK_LABEL, (_m, stack: string, run: string | undefined) => (run !== undefined ? `Run ${run}'s check wallet (Stack ${stack})` : `the check wallet of Stack ${stack}`))
    .replace(/our own probe wallet/g, 'the probe wallet');
  return tidy(plainNames(named));
}

/** Keys whose value is an identifier or a machine word, never a sentence: left exactly as they came. `label` stays so that `plainLabel` can still read it. */
const KEEP = new Set(['href', 'tx', 'wallet', 'address', 'id', 'stack', 'by', 'state', 'tag', 'name', 'label', 'status', 'feed']);

/** Every sentence inside a structure that came from the board's (or the health route's) JSON, made plain; the structure's shape and its identifiers are not touched. */
export function boardDeep<T>(value: T): T {
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === 'string') return key !== undefined && KEEP.has(key) ? v : boardText(v);
    if (Array.isArray(v)) return v.map((item) => walk(item, key));
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, walk(item, k)]));
    return v;
  };
  return walk(value) as T;
}
