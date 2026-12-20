'use client';

import { useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Facts, Mark, Notice } from '../../components/app/kit.tsx';
import { agoText } from '../../landing/notices.ts';
import { BRIEFS, FEE_BEFORE, WHY } from '../../landing/wallet-page.ts';
import type { Brief } from '../../landing/wallet-page.ts';
import { feeWords, readyLine } from '../../lib/format.ts';
import { txUrl } from '../../lib/client.ts';
import type { Action } from './useAction.ts';

/** One button of a row. `blocked` is the plain reason it cannot be used now: a button without one is available, a button with one is shown as unavailable with that reason under it. */
export interface ButtonSpec {
  key: string;
  label: string;
  onClick: () => void;
  blocked?: string | undefined;
  primary?: boolean;
}

/**
 * The buttons of one action. A button that cannot be used is never silently greyed: it stays reachable by keyboard (aria-disabled, not disabled), does nothing, and the reason it
 * is unavailable, and when it will be, is written under the row and tied to the button. This is the only place on the wallet pages that makes a button, so that no button can be
 * unavailable without a reason (scripts/test/wallet-page.test.ts pins it).
 */
export function ActionButtons({ specs }: { specs: readonly ButtonSpec[] }) {
  const base = useId();
  const blocked = specs.filter((s) => s.blocked !== undefined);
  return (
    <div className="ap-actions">
      <div className="ap-button-row">
        {specs.map((s) => (
          <button
            key={s.key}
            type="button"
            className={s.primary === true ? 'primary' : undefined}
            aria-disabled={s.blocked !== undefined ? 'true' : undefined}
            aria-describedby={s.blocked !== undefined ? `${base}-${s.key}` : undefined}
            onClick={() => {
              if (s.blocked === undefined) s.onClick();
            }}
          >
            {s.label}
          </button>
        ))}
      </div>
      {blocked.length > 0 && (
        <ul className="ap-why">
          {blocked.map((s) => (
            <li key={s.key} id={`${base}-${s.key}`}>
              {specs.length > 1 && <strong>{s.label}: </strong>}
              {s.blocked}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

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

/** Where an action stands, said next to its buttons: what is happening (step N of M, what is waited for), what is ready, what changed, or what went wrong and what to do. */
export function ActionStatus({ action, steps = { first: 0, of: 2 }, done, next }: { action: Action; steps?: { first: number; of: number }; done: string; next?: string }) {
  const { state } = action;
  const at = (n: number) => `Step ${steps.first + n} of ${steps.of}`;
  return (
    <div className="ap-flow">
      {state.step === 'preparing' && (
        <p className="ap-status">
          {at(1)}: checking on the network. Nothing is signed yet.
        </p>
      )}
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
          Checked ({at(1).toLowerCase()}). {readyLine(action.text, state.summary)} Next, {at(2).toLowerCase()}: press &ldquo;Confirm with passkey&rdquo;.
        </p>
      )}
      {state.step === 'confirming' && (
        <p className="ap-status">
          {at(2)}: waiting for your passkey, then the network. This takes a few seconds.
        </p>
      )}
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
 * One action of the wallet page, the same everywhere: what it does and costs (before), the form, the two buttons, and where it stands (during and after). `blocked` is why the
 * first button cannot be used now (it says when it will be, if that is known). With `ask`, the first button first asks "are you sure", saying what the action takes away.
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
  steps,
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
  steps?: { first: number; of: number };
  done: string;
  next?: string;
  children?: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const ask = brief.confirm;
  const own = action.busy;
  const firstBlocked = blocked ?? (own ? 'Working: available again when it finishes.' : busyElsewhere === true ? WHY.busy : undefined);
  const secondBlocked = action.state.step === 'ready' ? undefined : own ? 'Available once the check has finished.' : WHY.needCheck;
  return (
    <div className="ap-action" id={id}>
      <h3 className="ap-sub">{title}</h3>
      <p className="ap-sub-text">{brief.what}</p>
      {children}
      <BriefFacts brief={brief} action={action} />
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
          { key: 'check', label: `1. ${prepareLabel}`, onClick: ask !== undefined ? () => setAsking(true) : onPrepare, blocked: firstBlocked },
          { key: 'confirm', label: '2. Confirm with passkey', onClick: () => void action.confirm(), blocked: secondBlocked, primary: true },
        ]}
      />
      {visible && <ActionStatus action={action} {...(steps !== undefined ? { steps } : {})} done={done} {...(next !== undefined ? { next } : {})} />}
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
