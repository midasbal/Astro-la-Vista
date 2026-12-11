'use client';

import { txUrl } from '../../lib/client.ts';
import { readyLine } from '../../lib/format.ts';
import type { Action } from './useAction.ts';

/**
 * The two buttons of a signing flow and everything it says: tap one prepares (the checks and the simulated fee against its limit), tap
 * two asks for the passkey. The sentence under the buttons is the one written when the call was prepared.
 */
export function TwoTapPanel({ action, prepareLabel, onPrepare, disabled, visible = true }: { action: Action; prepareLabel: string; onPrepare: () => void; disabled?: boolean; visible?: boolean }) {
  const { state } = action;
  return (
    <div>
      <button disabled={disabled === true || action.busy} onClick={onPrepare}>
        1. {prepareLabel}
      </button>
      <button disabled={state.step !== 'ready'} onClick={() => void action.confirm()}>
        2. Confirm with passkey
      </button>
      {visible && (
        <>
          {state.step === 'preparing' && <p role="status">Checking...</p>}
          {state.step === 'ready' && (
            <p role="status" className="ready">
              {readyLine(action.text, state.summary)}
            </p>
          )}
          {'notice' in state && state.notice !== undefined && <p role="alert">{state.notice}</p>}
          {action.lines.length > 0 && (
            <ul>
              {action.lines.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          {state.step === 'confirming' && <p role="status">Waiting for your passkey and the network...</p>}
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
        </>
      )}
    </div>
  );
}
