// Number text for the pages. Every amount is shown in whole units of its token with four decimals.
export const UNIT = 10_000_000n;
export const lumens = (stroops: bigint | number): string => (Number(stroops) / Number(UNIT)).toFixed(4);
/** A price with the decimals the policy reports it in. */
export const priceText = (value: bigint | undefined, decimals: number): string => (value === undefined ? 'none' : (Number(value) / 10 ** decimals).toFixed(Math.min(decimals, 6)));
