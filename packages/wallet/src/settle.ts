// Reading again after a write. A node that answers a read a moment after a transaction was reported done may still show the old
// state, so the page reads until the change shows (or gives up after a few tries and says it could not confirm yet).

export interface SettleOptions {
  /** How many reads at most. */
  tries?: number;
  /** Milliseconds between reads. */
  waitMs?: number;
  pause?: (ms: number) => Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads until `done` accepts the value. Returns the last value read and whether it was accepted. A failed read counts as a try, and the last error is thrown only if no read ever worked. */
export async function settle<T>(read: () => Promise<T>, done: (value: T) => boolean, options: SettleOptions = {}): Promise<{ value: T; settled: boolean }> {
  const tries = options.tries ?? 6;
  const wait = options.pause ?? sleep;
  let last: { value: T } | undefined;
  let failure: unknown;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const value = await read();
      last = { value };
      if (done(value)) return { value, settled: true };
    } catch (error) {
      failure = error;
    }
    if (attempt < tries) await wait(options.waitMs ?? 1500);
  }
  if (last === undefined) throw failure;
  return { value: last.value, settled: false };
}

/** The first read of something that was just made (a wallet, a transaction's effect): tried again for a few seconds until one read works. Throws only if none did. */
export async function readFirst<T>(read: () => Promise<T>, options: SettleOptions = {}): Promise<T> {
  return (await settle(read, () => true, options)).value;
}
