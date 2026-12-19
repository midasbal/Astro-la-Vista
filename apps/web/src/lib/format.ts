// Number text for the pages. Every amount is shown in whole units of its token with four decimals.
export const UNIT = 10_000_000n;
export const lumens = (stroops: bigint | number): string => {
  const text = (Number(stroops) / Number(UNIT)).toFixed(4);
  return text === '-0.0000' ? '0.0000' : text; // never a negative zero
};
/** A price with the decimals the policy reports it in. */
export const priceText = (value: bigint | undefined, decimals: number): string => (value === undefined ? 'none' : (Number(value) / 10 ** decimals).toFixed(Math.min(decimals, 6)));

/** The line under the two buttons once a call is prepared: what confirming will do, what it costs at least against its limit, and how many passkey prompts it shows. */
export const readyLine = (sentence: string, summary: { fee: number; cap: number; prompts: number; note?: string }): string =>
  `${sentence} The network fee is at least ${lumens(summary.fee)} lumens (the limit is ${lumens(summary.cap)}). ${summary.note ? `${summary.note} ` : ''}Confirming shows ${summary.prompts} passkey prompt${summary.prompts === 1 ? '' : 's'}.`;

/** The line that says which ledger a read was made at, so a reader can tell a stale page from a fresh one. */
export const ledgerLine = (ledger: number | undefined, consistent: boolean): string =>
  ledger === undefined ? 'Read just now.' : consistent ? `Read at ledger ${ledger}.` : `Read at ledger ${ledger}, but not all of it at one ledger: tap Refresh to read it again.`;
