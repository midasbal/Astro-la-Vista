'use client';

// One two-tap action of the page (prepare, then confirm with the passkey), kept in one place so every flow behaves the same:
// confirm goes straight to `PreparedCall.confirm()` with no network wait before the passkey prompt, a refusal by the network after a
// clean check re-prepares and asks again (at most three times), and changing the form throws a prepared call away.
import { useReducer, useRef, useState } from 'react';
import { SimulationError, UserError, noteLedger } from '@astro/chain';
import { RetryNeeded, start, twoTap } from '@astro/wallet';
import type { PreparedCall } from '@astro/wallet';
import { describePasskeyError } from '@astro/wallet/browser';

/** How many times a refused call is prepared and signed again before the page gives up and says so. */
export const MAX_AGAIN = 3;

export const messageOf = (error: unknown): string =>
  error instanceof UserError ? error.message : error instanceof SimulationError ? `The network refused this in its check: ${error.message}. Nothing was changed.` : describePasskeyError(error);

/** What a prepare gives back: the call, and the sentence that says in words what confirming will do (written from what was prepared, not from the form as it is later). */
export interface Prepared {
  call: PreparedCall;
  text: string;
}

export interface Preparing {
  /** What is happening, one plain line at a time. */
  progress: (line: string) => void;
  /** False on the second and later try of the same call. */
  fresh: boolean;
}

export function useAction(onDone: (hash: string) => Promise<void>) {
  const [state, dispatch] = useReducer(twoTap, start);
  const [lines, setLines] = useState<string[]>([]);
  const prepared = useRef<PreparedCall | undefined>(undefined);
  const make = useRef<((how: Preparing) => Promise<Prepared>) | undefined>(undefined);
  // the latest tap: an answer that comes back for an older prepare, or after the form changed, is thrown away
  const latest = useRef(0);
  const [text, setText] = useState('');
  const again = useRef(0);

  const progress = (line: string) => setLines((all) => [...all, line]);

  async function prepare(how: (how: Preparing) => Promise<Prepared>, fresh = true) {
    if (fresh && (state.step === 'preparing' || state.step === 'confirming')) return;
    const mine = ++latest.current;
    if (fresh) {
      again.current = 0;
      setLines([]);
    }
    make.current = how;
    prepared.current = undefined;
    dispatch({ type: 'prepare' });
    try {
      const made = await how({ progress: (line) => mine === latest.current && progress(line), fresh });
      if (mine !== latest.current) return;
      prepared.current = made.call;
      setText(made.text);
      dispatch({ type: 'prepared', summary: { label: made.call.label, fee: made.call.fee, cap: made.call.cap, prompts: made.call.prompts, ...(made.call.note ? { note: made.call.note } : {}) } });
    } catch (error) {
      if (mine === latest.current) dispatch({ type: 'failed', message: messageOf(error) });
    }
  }

  async function confirm() {
    const call = prepared.current;
    if (!call || state.step !== 'ready') return;
    // taken at once: a second tap in the same moment finds nothing to confirm
    prepared.current = undefined;
    // nothing is awaited before the passkey is asked: a phone browser counts the tap as the person's only for a moment
    dispatch({ type: 'confirm' });
    try {
      const done = await call.confirm();
      // from here on a read at an older ledger than this transaction's is a node that is behind, and is read again
      noteLedger(done.ledger);
      dispatch({ type: 'confirmed', hash: done.hash, signatures: done.passkeySignatures });
      await onDone(done.hash);
    } catch (error) {
      if (error instanceof RetryNeeded) {
        dispatch({ type: 'retry', signatures: error.signatures, hash: error.hash });
        again.current += 1;
        if (again.current > MAX_AGAIN || make.current === undefined) {
          dispatch({ type: 'failed', message: 'The network refused this again and again. Nothing changed. Try again in a minute.' });
          return;
        }
        await prepare(make.current, false);
        return;
      }
      dispatch({ type: 'failed', message: messageOf(error) });
    }
  }

  function reset() {
    // a call being signed cannot be taken back; anything else prepared or still being prepared is dropped
    if (state.step === 'confirming') return;
    latest.current += 1;
    prepared.current = undefined;
    setLines([]);
    setText('');
    dispatch({ type: 'reset' });
  }

  return { state, lines, text, prepare, confirm, reset, busy: state.step === 'preparing' || state.step === 'confirming' };
}

export type Action = ReturnType<typeof useAction>;
