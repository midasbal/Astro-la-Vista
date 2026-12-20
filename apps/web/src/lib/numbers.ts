// The one place that turns a number into text for a person (notes/81). Rules: no padded zeros ("10", not "10.0000"; "0.5", not "0.5000"), decimals only when they carry
// meaning, thousands in groups of three, never more than a value holds (an amount is cut, never rounded up), and the whole value on request (`exactText`, for a title).
// Every page uses these; scripts/test/numbers.test.ts pins them and scans the pages for any other way of formatting an amount.

/** One whole unit of a Stellar asset is ten million stroops (seven decimals). */
export const UNIT = 10_000_000n;

const group = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** "12.500" -> "12.5", "12.000" -> "12", "0.0" -> "0". Only a decimal part is ever trimmed. */
export const trimZeros = (text: string): string => (text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text);

/** Takes the padded zeros out of every number in a sentence that was written elsewhere (for words that come from a package). Whole numbers and ledger numbers are untouched. */
export const tidy = (text: string): string => text.replace(/(\d)\.(\d*?)0+(?![\d.])/g, (_m, whole: string, rest: string) => (rest === '' ? whole : `${whole}.${rest}`));

function split(stroops: bigint | number): { sign: string; whole: bigint; frac: string } {
  const value = typeof stroops === 'bigint' ? stroops : BigInt(Math.trunc(Number.isFinite(stroops) ? stroops : 0));
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  return { sign, whole: abs / UNIT, frac: (abs % UNIT).toString().padStart(7, '0') };
}

/** An amount in whole units, at most `decimals` decimals (4 by default), cut and not rounded, zeros trimmed: 100000000 -> "10", 99914000 -> "9.9914", 5 -> "under 0.0001". */
export function amountText(stroops: bigint | number, decimals = 4): string {
  const { sign, whole, frac } = split(stroops);
  const kept = trimZeros(`0.${frac.slice(0, decimals)}`).slice(2);
  if (whole === 0n && kept === '' && frac !== '0000000') return `under 0.${'0'.repeat(Math.max(0, decimals - 1))}1`;
  return `${sign}${group(whole.toString())}${kept === '' ? '' : `.${kept}`}`;
}

/** Every decimal the value has, trimmed (for a title or "full precision on request"). */
export function exactText(stroops: bigint | number): string {
  const { sign, whole, frac } = split(stroops);
  const kept = trimZeros(`0.${frac}`).slice(2);
  return `${sign}${group(whole.toString())}${kept === '' ? '' : `.${kept}`}`;
}

/** A network fee in lumens, rounded up to two decimals so it never understates ("0.09", "0.2"): the figure a person compares with their balance. */
export function feeText(stroops: number): string {
  const hundredths = Math.ceil(Math.max(0, stroops) / 100_000);
  return trimZeros((hundredths / 100).toFixed(2));
}

/** A price whose value is held with `decimals` decimals: at most six decimals, trimmed ("0.12", "0.120345"). */
export function priceText(value: bigint | undefined, decimals: number): string {
  if (value === undefined) return 'none';
  return trimZeros((Number(value) / 10 ** decimals).toFixed(Math.min(decimals, 6)));
}

/** A share given in thousandths of a percent of a hundred thousand (the policy's own units: 1e5 is one percent), two decimals at most, trimmed: "3.5 percent". */
export const percentText = (value: bigint | number): string => `${trimZeros((Number(value) / 1e5).toFixed(2))} percent`;

/** A count of lumens typed or computed as a plain number ("1", "100"): never padded. */
export const wholeText = (n: number): string => group(String(Math.trunc(n)));
