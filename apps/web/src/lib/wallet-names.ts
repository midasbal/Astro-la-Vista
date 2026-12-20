// The record keeps short keys for its wallets (W, W2, W3, U). A visitor sees plain names instead, everywhere on the site. The keys stay in the data, in the verify script and in
// its output; the /rescue verify block has one line that maps them (KEY_MAP_LINE), so a person running the script can match a key to a name.
// The order is the record's own: W is armed wallet A, W2 is B, W3 is C. U is the one that never armed.

export const WALLET_NAMES: Readonly<Record<string, string>> = {
  W: 'Armed wallet A',
  W2: 'Armed wallet B',
  W3: 'Armed wallet C',
  U: 'Unarmed wallet',
};

/** The record's key in the form it is written in the record's text ("W3"). */
const keyOf = (key: string): string => key.toUpperCase();

/** The plain name of a wallet of the record. A key this module does not know is returned as it came (it is shown as it is, never guessed). */
export const walletName = (key: string): string => WALLET_NAMES[keyOf(key)] ?? key;

/**
 * The names the board's API gives to our own wallets, said plainly: "the replay's wallet W (run 6)" becomes "Armed wallet A of the recorded rescue (run 6)", "our own check wallet on
 * Stack 2, run 5" becomes "Run 5's check wallet (Stack 2)". The API's own words are not changed (its JSON stays as it is); only what a visitor reads is.
 */
export function plainLabel(label: string): string {
  const replay = /^the replay's wallet (\w+) \(run (\d+)\)$/.exec(label);
  if (replay !== null) return `${walletName(replay[1] as string)} of the recorded rescue (run ${replay[2]})`;
  const check = /^our own check wallet on Stack (\d)(?:, run (\d+))?$/.exec(label);
  if (check !== null) return check[2] !== undefined ? `Run ${check[2]}'s check wallet (Stack ${check[1]})` : `The check wallet of Stack ${check[1]}`;
  return label.replace(/^our own /, 'Our own ');
}

const ARMED_LETTER: Readonly<Record<string, string>> = { W: 'A', W2: 'B', W3: 'C' };
const KEY = '(?:W[23]?|U)';
const KEY_RUN = new RegExp(`\\b${KEY}(?:(?:, | and )${KEY})+\\b|\\b${KEY}\\b`, 'g');

/**
 * Replaces the keys in a sentence that was written with them: "W and W2" becomes "Armed wallets A and B", "wallets U and W3" becomes "wallets Unarmed wallet and Armed wallet C"
 * (a mixed list keeps each full name). A letter on its own is never touched elsewhere: only the four keys, only as whole words.
 */
export function plainNames(text: string): string {
  return text.replace(KEY_RUN, (run) => {
    const keys = run.split(/, | and /);
    const separators = [...run.matchAll(/, | and /g)].map((m) => m[0]);
    if (keys.length > 1 && keys.every((k) => k in ARMED_LETTER)) {
      const letters = keys.map((k) => ARMED_LETTER[k] as string);
      return `Armed wallets ${letters.slice(0, -1).join(', ')} and ${letters[letters.length - 1] as string}`;
    }
    return keys.map((k, i) => `${walletName(k)}${separators[i] ?? ''}`).join('');
  });
}

/** Several wallets of the record named together: ["W", "W2"] is "Armed wallets A and B", ["W"] is "Armed wallet A", a mix keeps each whole name. */
export function walletList(keys: readonly string[]): string {
  const run = keys.length <= 1 ? keys.join('') : `${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1] as string}`;
  return plainNames(run);
}

/** True when a visible text still has one of the record's bare keys in it. */
export const hasBareKey = (text: string): boolean => new RegExp(`\\b${KEY}\\b`).test(text);

/** The line on the /rescue verify block that maps the keys the verify script prints to the names the page uses. */
export const KEY_MAP_LINE = `The script prints the record's own keys: W is ${WALLET_NAMES.W}, W2 is ${WALLET_NAMES.W2}, W3 is ${WALLET_NAMES.W3}, U is the ${WALLET_NAMES.U?.toLowerCase()}.`;

/** Maps every string of a structure of text (the record's own text builder returns sentences, rows and links) through plainNames; a link's address is never touched. */
export function plainDeep<T>(value: T): T {
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === 'string') return key === 'href' ? v : plainNames(v);
    if (Array.isArray(v)) return v.map((item) => walk(item));
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, walk(item, k)]));
    return v;
  };
  return walk(value) as T;
}
