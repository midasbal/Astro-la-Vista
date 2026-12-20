// What went wrong, in plain words and with a next step, for the errors a wallet page can meet. Never a raw code, a contract address or a stack.
// The numbers of the exit policy and the batch helper are the contracts' own: `contracts/exit-policy/src/types.rs` (Error) and `contracts/batch-helper/src/lib.rs` (Error);
// scripts/test/wallet-errors.test.ts reads those files and fails when a sentence here is missing for a number there. Blend's pool errors are not in this repository, so a
// refusal that comes from the pool is said in general words and never given a meaning that was not checked.
import { SimulationError, UserError } from '@astro/chain';

export interface Explained {
  /** What happened, in a sentence or two. */
  text: string;
  /** What to do next (always given). */
  next: string;
}

/** Which contracts of the stack are the wallet's own, so that an error number is read as theirs and not as another contract's. */
export interface Known {
  policy?: string | undefined;
  helper?: string | undefined;
}

const SETTLE = 'After a practice move or a pulled cover it clears by itself, about two minutes after the price or the cover is put back (the price feed needs a round to close).';

/** The exit policy's error numbers (types.rs `Error`). */
export const POLICY_WORDS: Readonly<Record<number, Explained>> = {
  1: { text: 'The exit was refused because every alarm is quiet. Someone other than you can move a wallet\'s funds out only while an alarm is on.', next: 'Nothing was changed. To take your own money out, use Exit now or Withdraw: they need only your passkey.' },
  2: { text: 'That call is not a plain withdrawal from the pool the exit rule watches, so the rule would not allow it.', next: 'Nothing was changed. Use Withdraw or Exit now to take money out.' },
  3: { text: 'A withdrawal under the exit rule has to start from your wallet and end in your wallet, and this one did not.', next: 'Nothing was changed. Use Withdraw or Exit now: they send the money back to your wallet.' },
  4: { text: 'The wallet has no exit rule with that number any more. It was probably removed or replaced a moment ago.', next: 'Tap Refresh and look at what the wallet shows now.' },
  5: { text: 'The wallet\'s own rule could not carry an exit rule, so nothing was armed.', next: 'Tap Refresh and try again. If it happens again, the wallet may be in a state this page does not expect: nothing was changed.' },
  6: { text: 'A price the exit rule must watch is not available right now, so the wallet cannot be armed. This is the error called NoPrice: the pool had no usable price for one of its assets. After the practice price has been moved or put back, the price feed has none until its next round closes.', next: 'Wait about two minutes and try again. Nothing was signed.' },
  7: { text: 'This pool was not made by the pool factory that the exit rule trusts, so it cannot be armed.', next: 'Choose one of the two pools on this page. Nothing was signed.' },
  8: { text: 'The pool, the asset or the level you chose cannot be armed.', next: 'Check the asset and the level you chose, then try again. Nothing was signed.' },
  9: { text: 'The wallet has no plain supply of this asset in the pool, so there is nothing to arm over or to re-arm.', next: 'Supply and arm first. Nothing was signed.' },
  10: { text: 'An alarm is on right now, so the wallet cannot be armed or re-armed until it is quiet.', next: `Wait for the alarm to go quiet, then try again. ${SETTLE} Nothing was signed.` },
};

/** The batch helper's error numbers (lib.rs `Error`). */
export const HELPER_WORDS: Readonly<Record<number, Explained>> = {
  1: { text: 'The amount to supply must be more than zero.', next: 'Type an amount above zero and try again.' },
  2: { text: 'The rule that was to be replaced is not the exit rule of this pool, so nothing was replaced.', next: 'Tap Refresh to see the wallet\'s rules as they are now.' },
};

const NOT_SIGNED = 'Nothing was signed.';

/** Passkey and browser errors, by their standard names. */
function browserWords(error: unknown): Explained | undefined {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (name === 'NotAllowedError') return { text: 'The passkey prompt was cancelled, or it timed out before it was approved.', next: 'Nothing was changed. Press the button again and approve the prompt when it opens.' };
  if (name === 'InvalidStateError') return { text: 'This device already has a passkey for this site.', next: 'Use "Sign in with passkey" instead of creating a new one.' };
  if (name === 'SecurityError') return { text: 'The browser would not use a passkey for this page address.', next: 'Open the official site address and try again.' };
  if (name === 'NotSupportedError') return { text: 'This browser or device cannot make the kind of passkey this wallet needs (one the device itself unlocks, with a screen lock).', next: 'Turn on a screen lock on this device, or try another browser or device.' };
  if (name === 'AbortError') return { text: 'The passkey request was stopped before it finished.', next: 'Nothing was changed. Press the button again.' };
  if (error instanceof TypeError || /failed to fetch|networkerror|load failed|network request failed|timed? ?out|ECONN|ENOTFOUND/i.test(message)) {
    return { text: 'This device could not reach the network just now.', next: 'Check the connection, wait a minute and try again: the public test network node may be busy. If you had already confirmed with your passkey, tap Refresh before trying again: the change may have gone through.' };
  }
  return undefined;
}

/** A message that is already a sentence for a person: anything that still looks like a code, an address or a dump is not one. */
export const looksRaw = (message: string): boolean => /Error\(|#\d+\b|HostError|\bC[A-Z2-7]{55}\b|\bG[A-Z2-7]{55}\b|0x[0-9a-f]{6,}|\bat \S+:\d+|\{.*"[a-z_]+":/i.test(message) || message.length > 400;

/**
 * Turns whatever a flow threw into what the visitor reads. A refusal by one of our contracts is said with its own words; any other refusal by the network is said in general
 * words; a message that was written for a person (a UserError) is kept as it is. The fallback never repeats an unknown message when it looks like a code.
 */
export function explain(error: unknown, known: Known = {}): Explained {
  if (error instanceof SimulationError) {
    const first = error.firstError();
    if (first !== undefined && first.contract === known.policy && POLICY_WORDS[first.code] !== undefined) return POLICY_WORDS[first.code] as Explained;
    if (first !== undefined && first.contract === known.helper && HELPER_WORDS[first.code] !== undefined) return HELPER_WORDS[first.code] as Explained;
    return {
      text: first !== undefined && first.contract !== known.policy && first.contract !== known.helper ? `The pool did not accept this request. ${NOT_SIGNED}` : `The network checked this before it was signed and refused it. ${NOT_SIGNED}`,
      next: 'Tap Refresh, check the amount against what the wallet holds, and try again. If it keeps happening, wait a minute: the pool may be busy.',
    };
  }
  if (error instanceof UserError) {
    return looksRaw(error.message) ? { text: `This could not be done. ${NOT_SIGNED}`, next: 'Tap Refresh and try again in a minute.' } : { text: error.message, next: nextFor(error.message) };
  }
  const browser = browserWords(error);
  if (browser !== undefined) return browser;
  const message = error instanceof Error ? error.message : String(error);
  return looksRaw(message) ? { text: 'Something unexpected went wrong. Nothing was changed on your side.', next: 'Tap Refresh and try again in a minute.' } : { text: message.endsWith('.') ? message : `${message}.`, next: 'Tap Refresh and try again.' };
}

/** A next step for a sentence that was written without one: what its own words imply. */
function nextFor(message: string): string {
  if (/Nothing was (signed|sent|changed)/.test(message)) return 'Fix what the sentence says, or tap Refresh and try again.';
  if (/not shown it yet|Refresh/.test(message)) return 'Tap Refresh in a few seconds.';
  return 'Tap Refresh and try again.';
}

/** One string for a place that has room for one: the sentence and its next step. */
export const explainedText = (e: Explained): string => `${e.text} ${e.next}`;
