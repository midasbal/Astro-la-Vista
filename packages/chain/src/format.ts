/** One unit of a seven decimal token, in stroops. */
export const UNIT = 10_000_000n;
/** Blend's rate scale: b and d rates have twelve decimals. */
export const RATE_SCALE = 10n ** 12n;

/** Stroops as a decimal string with thousands separators. */
export const fmt = (stroops: bigint, digits = 2): string => (Number(stroops) / 1e7).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** "1 ledger" or "7 ledgers": the count of ledgers as a person reads it. */
export const ledgersText = (count: number): string => `${count} ${count === 1 ? 'ledger' : 'ledgers'}`;
