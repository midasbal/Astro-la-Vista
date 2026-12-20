'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Facts, Mark, Notice } from '../../components/app/kit.tsx';
import { agoText } from '../../landing/notices.ts';
import { BRIEFS, FEE_BEFORE, WHAT_YOU_SEE, WHY } from '../../landing/wallet-page.ts';
import type { Brief } from '../../landing/wallet-page.ts';
import { feeWords, readyLine } from '../../lib/format.ts';
import { txUrl } from '../../lib/links.ts';
import { ActionButtons } from '../../components/app/ActionButtons.tsx';
import type { ButtonSpec } from '../../components/app/ActionButtons.tsx';
import type { Action } from './useAction.ts';

export { ActionButtons };
export type { ButtonSpec };

/** What an action does before it is confirmed: the passkey prompts, the network fee in the same words every time, and whether it can be undone. */
export function BriefFacts({ brief, action }: { brief: Brief; action?: Action }) {
  const ready = action !== undefined && (action.state.step === 'ready' || action.state.step === 'confirming') ? action.state.summary : undefined;
  return (
    <Facts
      rows={[
        { label: 'Passkey prompts', value: brief.prompts },
        { label: 'Network fee', value: ready !== undefined ? feeWords(ready) : FEE_BEFORE },
        { label: 'Can it be undone?', value: brief.undo },
      ]}
    />
  );
}

/** The details of an action, folded: what it does in full, what the person will see, the passkey prompts, the fee with its limit, and whether it can be undone. */
export function WhatHappens({ brief, action }: { brief: Brief; action?: Action }) {
  return (
    <details className="wp-fold">
      <summary>What happens</summary>
      <div className="wp-fold-body">
        {brief.more !== undefined && <p className="ap-small">{brief.more}</p>}
        <p className="ap-small">{WHAT_YOU_SEE}</p>
        <BriefFacts brief={brief} {...(action !== undefined ? { action } : {})} />
      </div>
    </details>
  );
}

/** Where an action stands, said next to its buttons: what is happening, what is ready, what changed, or what went wrong and what to do. `prompt` is only for an action that asks for more than one passkey prompt. */
export function ActionStatus({ action, prompt, done, next }: { action: Action; prompt?: { n: number; of: number }; done: string; next?: string }) {
  const { state } = action;
  const which = prompt === undefined ? '' : `Prompt ${prompt.n} of ${prompt.of}. `;
  return (
    <div className="ap-flow">
      {state.step === 'preparing' && <p className="ap-status">Checking on the network. Nothing is signed yet.</p>}
      {'notice' in state && state.notice !== undefined && <Notice tone="warning"><p>{state.notice}</p></Notice>}
      {action.lines.length > 0 && state.step !== 'done' && (
        <ul className="ap-flow-lines">
          {action.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {state.step === 'ready' && (
        <p className="ap-status ap-status-ready">
          Checked. {readyLine(action.text, state.summary)} {which}Now press &ldquo;Confirm with passkey&rdquo;.
        </p>
      )}
      {state.step === 'confirming' && <p className="ap-status">{which}Waiting for your passkey, then the network. This takes a few seconds.</p>}
      {state.step === 'done' && (
        <p className="ap-status ap-status-done">
          {done}{' '}
          <a href={txUrl(state.hash)} rel="noopener noreferrer" target="_blank">
            Transaction {state.hash.slice(0, 8)}
          </a>
          .{next !== undefined && ` ${next}`}
        </p>
      )}
      {state.step === 'failed' && (
        <Notice tone="error">
          <p>
            {state.message}
            {action.failure !== undefined && ` ${action.failure.next}`}
          </p>
        </Notice>
      )}
    </div>
  );
}

/**
 * One action of the wallet page, the same everywhere: one plain sentence about it, the form, the two buttons (check, then confirm with the passkey; the one that is next is the main one), and where it
 * stands. Everything else about it is folded under "What happens". `blocked` is why the first button cannot be used now (it says when it will be, if that is known). With `ask`, the first button
 * first asks "are you sure", saying what the action takes away.
 */
export function ActionCard({
  id,
  title,
  brief,
  action,
  prepareLabel,
  onPrepare,
  blocked,
  busyElsewhere,
  visible = true,
  prompt,
  done,
  next,
  children,
}: {
  id: string;
  title: string;
  brief: Brief;
  action: Action;
  prepareLabel: string;
  onPrepare: () => void;
  blocked?: string | undefined;
  /** Another action of the page is working. */
  busyElsewhere?: boolean;
  visible?: boolean;
  /** Only for an action that asks for more than one passkey prompt: which one this card is, of how many. */
  prompt?: { n: number; of: number };
  done: string;
  next?: string;
  children?: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const ask = brief.confirm;
  const own = action.busy;
  const firstBlocked = blocked ?? (own ? 'Working: available again when it finishes.' : busyElsewhere === true ? WHY.busy : undefined);
  const secondBlocked = action.state.step === 'ready' ? undefined : own ? 'Available once the check has finished.' : WHY.needCheck;
  const ready = action.state.step === 'ready';
  return (
    <div className="ap-action" id={id}>
      <h3 className="ap-sub">{title}</h3>
      <p className="ap-sub-text">{brief.what}</p>
      {children}
      {asking && ask !== undefined && (
        <div className="ap-ask" role="group" aria-label={ask.title}>
          <p className="ap-ask-title">{ask.title}</p>
          <p className="ap-ask-text">{ask.text}</p>
          <div className="ap-button-row">
            <button
              type="button"
              className="primary"
              onClick={() => {
                setAsking(false);
                onPrepare();
              }}
            >
              {ask.yes}
            </button>
            <button type="button" onClick={() => setAsking(false)}>
              {ask.no}
            </button>
          </div>
        </div>
      )}
      <ActionButtons
        specs={[
          { key: 'check', label: prepareLabel, onClick: ask !== undefined ? () => setAsking(true) : onPrepare, blocked: firstBlocked, primary: !ready, working: action.state.step === 'preparing' },
          { key: 'confirm', label: 'Confirm with passkey', onClick: () => void action.confirm(), blocked: secondBlocked, primary: ready, working: action.state.step === 'confirming' },
        ]}
      />
      {visible && <ActionStatus action={action} {...(prompt !== undefined ? { prompt } : {})} done={done} {...(next !== undefined ? { next } : {})} />}
      <WhatHappens brief={brief} action={action} />
    </div>
  );
}

/** A labelled form field in the app's style. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="ap-field">
      <span className="ap-field-label">{label}</span>
      {children}
      {hint !== undefined && <span className="ap-hint">{hint}</span>}
    </label>
  );
}

export { BRIEFS };

/** The address of the wallet: short on a phone, whole from 40rem, with a link to the explorer. */
export function WalletAddress({ address, explorer }: { address: string; explorer: string }) {
  return (
    <p className="ap-address">
      <span className="ap-address-label">Wallet</span>
      <code className="ap-addr-full">{address}</code>
      <code className="ap-addr-short" title={address} aria-hidden="true">
        {address.slice(0, 6)}&hellip;{address.slice(-6)}
      </code>
      <a href={explorer} rel="noopener noreferrer" target="_blank">
        Open in explorer
      </a>
    </p>
  );
}

/**
 * What a read of the wallet shows and when it was made, with its Refresh button: while it reads it says so (the button works, visibly), and afterwards it says when the reading is
 * from ("just now", the ledger). Finding g: a Refresh that changed nothing on the screen looked like nothing had happened.
 */
export function ReadLine({ reading, at, ledger, consistent = true, onRefresh, blocked }: { reading: boolean; at: number | undefined; ledger?: number | undefined; consistent?: boolean; onRefresh: () => void; blocked?: string | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  const when = at === undefined ? undefined : agoText(at, now);
  const where = ledger === undefined ? '' : `, at ledger ${ledger}`;
  const line = reading ? 'Reading from the network now...' : when === undefined ? 'Not read yet.' : consistent ? `Read ${when}${where}.` : `Read ${when}${where}, but not all of it at one ledger: tap Refresh to read it again.`;
  return (
    <div className="ap-meta" data-reading={reading ? 'true' : 'false'}>
      <span className="ap-read-line" role="status" aria-live="polite">
        {reading && <Mark tone="unread" />}
        {line}
      </span>
      <ActionButtons specs={[{ key: 'refresh', label: reading ? 'Reading...' : 'Refresh', onClick: onRefresh, blocked: reading ? 'It is reading now. Refresh is available again when it has finished.' : blocked }]} />
    </div>
  );
}
