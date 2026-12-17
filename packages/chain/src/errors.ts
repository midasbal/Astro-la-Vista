// Errors with a meaning, and what a failure says in one plain line.

/** A failure whose message is already a sentence for a person: shown as it is, never with a stack. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

/**
 * A call that would cost more than its ceiling. The message is what a visitor reads: when the network's storage price is the reason it is the one plain
 * sentence, otherwise the numbers. `detail` always holds the numbers (for the logs), and `overCap` lets the bot tell this refusal from any other.
 */
export class FeeOverCap extends UserError {
  readonly overCap = true;
  readonly detail: string;
  readonly fee: number;
  readonly cap: number;
  /** True when the network's storage price is the reason (the message is then the plain sentence). */
  readonly rent: boolean;
  constructor(message: string, detail: string, fee: number, cap: number, rent = false) {
    super(message);
    this.name = 'FeeOverCap';
    this.detail = detail;
    this.fee = fee;
    this.cap = cap;
    this.rent = rent;
  }
}

/** A call that would cost more than its ceiling. */
export function feeOverCap(label: string, verb: 'sent' | 'signed', fee: number, cap: number, rentNote: string, extra = ''): FeeOverCap {
  const detail = `${label} would cost ${fee} stroops, above the cap of ${cap}${extra}. Nothing was ${verb}.`;
  return new FeeOverCap(rentNote !== '' ? `${label} was not ${verb}. ${rentNote}` : detail, detail, fee, cap, rentNote !== '');
}

/** A transaction that simulated cleanly, was accepted and then failed on the network, when the caller asked not to simulate again (a passkey flow signs again). */
export class FailedOnChain extends Error {
  readonly label: string;
  readonly hash: string;
  constructor(label: string, hash: string) {
    super(`${label} failed on chain (${hash}).`);
    this.name = 'FailedOnChain';
    this.label = label;
    this.hash = hash;
  }
}

// What a failure says, in one plain line, whatever was thrown. The RPC library throws a plain object ({ code, message }) for a JSON-RPC error,
// and String() of that is "[object Object]"; some code throws a bare string. Everything that prints, logs or judges a failure goes through
// here, so no line ever reads "[object Object]" and no secret key can be carried into a line by an error text.

const SECRET = /S[A-Z2-7]{55}/g;
const MAX = 300;

const clean = (text: string): string => text.replace(SECRET, '[removed]').replace(/\s+/g, ' ').trim().slice(0, MAX);

/**
 * One line for a failure: an Error gives its message (first line); a JSON-RPC error object gives `RPC error <code>: <message>`; a string
 * is itself; anything else is said to be of unknown shape. Cut to 300 characters, secret key shaped text removed.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const first = error.message.split('\n')[0] ?? '';
    return clean(first === '' ? error.name : first);
  }
  if (typeof error === 'string') return clean(error === '' ? 'an empty error' : (error.split('\n')[0] as string));
  if (typeof error === 'object' && error !== null) {
    const { code, message, status, statusText } = error as { code?: unknown; message?: unknown; status?: unknown; statusText?: unknown };
    const words = typeof message === 'string' && message !== '' ? message.split('\n')[0] : typeof statusText === 'string' && statusText !== '' ? statusText : undefined;
    const number = typeof code === 'number' || typeof code === 'string' ? code : typeof status === 'number' ? status : undefined;
    if (words !== undefined || number !== undefined) return clean(`RPC error${number !== undefined ? ` ${String(number)}` : ''}${words !== undefined ? `: ${words}` : ''}`);
    return 'an error of unknown shape (no message)';
  }
  return clean(String(error));
}

/** The numeric code of a JSON-RPC error object, when it has one. */
export const rpcCodeOf = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null || error instanceof Error) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'number' ? code : undefined;
};

/**
 * Runs a read; when it fails, waits a moment and runs it once more before giving up. The second failure is thrown as an Error whose message
 * names what was being read and what went wrong ("could not read <what> (tried twice): RPC error -32603: ..."), never an object.
 */
export async function readTwice<T>(work: () => Promise<T>, options: { what?: string; pauseMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  try {
    return await work();
  } catch {
    await (options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(options.pauseMs ?? 2_000);
  }
  try {
    return await work();
  } catch (error) {
    if (options.what === undefined) throw error;
    throw new Error(`could not read ${options.what} (tried twice): ${describeError(error)}`, { cause: error });
  }
}
