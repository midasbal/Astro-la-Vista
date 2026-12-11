'use client';

import { txUrl } from '../../lib/client.ts';
import { lumens } from '../../lib/format.ts';
import type { Action } from './useAction.ts';

/**
 * The two buttons of a signing flow and everything it says: tap one prepares (the checks and the simulated fee against its limit), tap
 * two asks for the passkey. The sentence under the buttons is the one written when the call was prepared.
 */
export function TwoTapPanel({ action, prepareLabel, onPrepare, disabled }: { action: Action; prepareLabel: string; onPrepare: () => void; disabled?: boolean }) {
  const { state } = action;
  return (
    <div>
      <button disabled={disabled === true || action.busy} onClick={onPrepare}>
        1. {prepareLabel}
      </button>
      <button disabled={state.step !== 'ready'} onClick={() => void action.confirm()}>
        2. Confirm with passkey
      </button>
      {state.step === 'preparing' && <p>Checking...</p>}
      {action.lines.length > 0 && (
        <ul>
          {action.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {'notice' in state && state.notice !== undefined && <p role="alert">{state.notice}</p>}
      {state.step === 'ready' && (
        <p>
          {action.text} The network fee is at least {lumens(state.summary.fee)} lumens (the limit is {lumens(state.summary.cap)}). Confirming shows {state.summary.prompts} passkey prompt{state.summary.prompts === 1 ? '' : 's'}.
        </p>
      )}
      {state.step === 'confirming' && <p>Waiting for your passkey and the network...</p>}
      {state.step === 'done' && (
        <p>
          Done. <a href={txUrl(state.hash)} rel="noopener noreferrer" target="_blank">Transaction {state.hash.slice(0, 8)}</a>, passkey signatures used: {state.signatures}.
        </p>
      )}
      {state.step === 'failed' && (
        <p role="alert" className="alert">
          {state.message}
        </p>
      )}
    </div>
  );
}
