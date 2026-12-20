'use client';

// One two-tap action of the page (prepare, then confirm with the passkey), kept in one place so every flow behaves the same:
// confirm goes straight to `PreparedCall.confirm()` with no network wait before the passkey prompt, a refusal by the network after a
// clean check re-prepares and asks again (at most three times), and changing the form throws a prepared call away.
// Every phase is also said as a notice (components/app/Notices.tsx): checking, ready to confirm, confirming, done, failed, each with its step.
import { useReducer, useRef, useState } from 'react';
import { noteLedger } from '@astro/chain';
import { RetryNeeded, start, twoTap } from '@astro/wallet';
import type { PreparedCall } from '@astro/wallet';
import { useNotify } from '../../components/app/Notices.tsx';
import { explain } from '../../landing/wallet-errors.ts';
import type { Explained, Known } from '../../landing/wallet-errors.ts';
import { readyLine } from '../../lib/format.ts';

/** How many times a refused call is prepared and signed again before the page gives up and says so. */
export const MAX_AGAIN = 3;

/** What a notice about this action says; read fresh at every phase (the form may have changed since). */
export interface ActionMeta {
  /** One notice per action: every phase of this action updates the notice with this id. */
  id: string;
  /** The action's short name: "Supply and arm". */
  name: string;
  /** The sentence for a finished action, in plain words, and the next sensible step. */
  done: string;
  next?: string;
  /** The steps of the whole flow this action is part of: where this action's two steps begin (0 for the first) and how many there are in all (2 for a single action, 4 for Supply more). */
  first?: number;
  of?: number;
  /** False when another action of the same flow follows (the supply of Supply more): the notice goes on working instead of finishing. */
  final?: boolean;
  /** The contracts of the stack, so that a refusal by the policy or the batch helper is said with its own words. */
  known: Known;
}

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

export function useAction(onDone: (hash: string) => Promise<void>, meta: () => ActionMeta) {
  const [state, dispatch] = useReducer(twoTap, start);
  const [lines, setLines] = useState<string[]>([]);
  const [failure, setFailure] = useState<Explained | undefined>();
  const [doneAt, setDoneAt] = useState<number | undefined>();
  const { notify, drop } = useNotify();
  const prepared = useRef<PreparedCall | undefined>(undefined);
  const make = useRef<((how: Preparing) => Promise<Prepared>) | undefined>(undefined);
  // the latest tap: an answer that comes back for an older prepare, or after the form changed, is thrown away
  const latest = useRef(0);
  const [text, setText] = useState('');
  const again = useRef(0);

  const first = (): number => meta().first ?? 0;
  const of = (): number => meta().of ?? 2;
  const step = (n: 1 | 2): { n: number; of: number } => ({ n: first() + n, of: of() });
  const progress = (line: string) => {
    setLines((all) => [...all, line]);
    const m = meta();
    notify({ id: m.id, action: m.name, state: 'working', text: line, step: step(1), waiting: 'the network' });
  };

  async function prepare(how: (how: Preparing) => Promise<Prepared>, fresh = true) {
    if (fresh && (state.step === 'preparing' || state.step === 'confirming')) return;
    const mine = ++latest.current;
    if (fresh) {
      again.current = 0;
      setLines([]);
    }
    setFailure(undefined);
    make.current = how;
    prepared.current = undefined;
    dispatch({ type: 'prepare' });
    const m = meta();
    notify({ id: m.id, action: m.name, state: 'working', text: `Checking ${m.name.toLowerCase()} on the network. Nothing is signed yet.`, step: step(1), waiting: 'the network' });
    try {
      const made = await how({ progress: (line) => mine === latest.current && progress(line), fresh });
      if (mine !== latest.current) return;
      prepared.current = made.call;
      setText(made.text);
      const summary = { label: made.call.label, fee: made.call.fee, cap: made.call.cap, prompts: made.call.prompts, ...(made.call.note ? { note: made.call.note } : {}) };
      dispatch({ type: 'prepared', summary });
      const again2 = meta();
      notify({ id: again2.id, action: again2.name, state: 'working', label: 'Ready to confirm', text: readyLine(made.text, summary), step: step(2), waiting: 'you: press "Confirm with passkey" when you are ready' });
    } catch (error) {
      if (mine === latest.current) fail(error);
    }
  }

  function fail(error: unknown) {
    const m = meta();
    const said = explain(error, m.known);
    setFailure(said);
    dispatch({ type: 'failed', message: said.text });
    notify({ id: m.id, action: m.name, state: 'failed', text: said.text, next: said.next });
  }

  async function confirm() {
    const call = prepared.current;
    if (!call || state.step !== 'ready') return;
    // taken at once: a second tap in the same moment finds nothing to confirm
    prepared.current = undefined;
    // nothing is awaited before the passkey is asked: a phone browser counts the tap as the person's only for a moment
    dispatch({ type: 'confirm' });
    const m = meta();
    notify({ id: m.id, action: m.name, state: 'working', text: `Confirming ${m.name.toLowerCase()}: approve the passkey prompt, then the network takes it in. This takes a few seconds.`, step: step(2), waiting: 'your passkey, then the network' });
    try {
      const done = await call.confirm();
      // from here on a read at an older ledger than this transaction's is a node that is behind, and is read again
      noteLedger(done.ledger);
      dispatch({ type: 'confirmed', hash: done.hash, signatures: done.passkeySignatures });
      setDoneAt(done.ledger);
      const d = meta();
      if (d.final === false) notify({ id: d.id, action: d.name, state: 'working', text: d.done, ...(first() + 3 <= of() ? { step: { n: first() + 3, of: of() } } : {}), waiting: 'the network', tx: done.hash, ledger: done.ledger });
      else notify({ id: d.id, action: d.name, state: 'done', text: d.done, ...(d.next !== undefined ? { next: d.next } : {}), tx: done.hash, ledger: done.ledger });
      await onDone(done.hash);
    } catch (error) {
      if (error instanceof RetryNeeded) {
        dispatch({ type: 'retry', signatures: error.signatures, hash: error.hash });
        again.current += 1;
        if (again.current > MAX_AGAIN || make.current === undefined) {
          const said = { text: 'The network refused this again and again. Nothing changed.', next: 'Try again in a minute.' };
          setFailure(said);
          dispatch({ type: 'failed', message: said.text });
          const f = meta();
          notify({ id: f.id, action: f.name, state: 'failed', text: said.text, next: said.next });
          return;
        }
        const r = meta();
        notify({ id: r.id, action: r.name, state: 'working', label: 'Checking again', text: 'The network refused this after a clean check. Nothing changed. It is being checked again; press "Confirm with passkey" once more and the passkey will ask again.', step: step(1), waiting: 'the network' });
        await prepare(make.current, false);
        return;
      }
      fail(error);
    }
  }

  function reset() {
    // a call being signed cannot be taken back; anything else prepared or still being prepared is dropped
    if (state.step === 'confirming') return;
    latest.current += 1;
    prepared.current = undefined;
    setLines([]);
    setText('');
    setFailure(undefined);
    dispatch({ type: 'reset' });
    // its working notice (checking, or ready to confirm) goes; a finished one stays and is in Recent
    drop(meta().id);
  }

  return { state, lines, text, failure, doneAt, prepare, confirm, reset, busy: state.step === 'preparing' || state.step === 'confirming' };
}

export type Action = ReturnType<typeof useAction>;
