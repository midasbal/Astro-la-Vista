// Number text for the pages comes from lib/numbers.ts (one formatter for the whole site); the sentences built from it live here.
import { feeText, wholeText } from './numbers.ts';

export { UNIT, amountText as lumens, exactText, feeText, priceText } from './numbers.ts';

/** The words about the network fee, the same on every action: what it is likely to be, the most it can be, and why that limit exists. */
export const feeWords = (summary: { fee: number; cap: number }): string =>
  `Network fee: about ${feeText(summary.fee)} XLM, at most ${feeText(summary.cap)} XLM: the limit we set so a fee can never surprise you.`;

/** The line under the buttons once a call is prepared: what confirming will do, what it costs, and how many passkey prompts it shows. */
export const readyLine = (sentence: string, summary: { fee: number; cap: number; prompts: number; note?: string }): string =>
  `${sentence} ${feeWords(summary)} ${summary.note ? `${summary.note} ` : ''}Confirming shows ${wholeText(summary.prompts)} passkey prompt${summary.prompts === 1 ? '' : 's'}.`;

/** The line that says which ledger a read was made at, so a reader can tell a stale page from a fresh one. */
export const ledgerLine = (ledger: number | undefined, consistent: boolean): string =>
  ledger === undefined ? 'Read just now.' : consistent ? `Read at ledger ${ledger}.` : `Read at ledger ${ledger}, but not all of it at one ledger: tap Refresh to read it again.`;
