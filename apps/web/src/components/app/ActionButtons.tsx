'use client';

import { useId } from 'react';

/** One button of a row. `blocked` is the plain reason it cannot be used now: a button without one is available, a button with one is shown as unavailable with that reason under it. */
export interface ButtonSpec {
  key: string;
  label: string;
  onClick: () => void;
  blocked?: string | undefined;
  primary?: boolean;
  /** This button's own action is working: its squares fill while the notice tells the story. */
  working?: boolean;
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
            aria-busy={s.working === true ? 'true' : undefined}
            data-working={s.working === true ? 'true' : undefined}
            aria-describedby={s.blocked !== undefined ? `${base}-${s.key}` : undefined}
            onClick={() => {
              if (s.blocked === undefined) s.onClick();
            }}
          >
            {s.working === true && (
              <span className="wp-working" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
            )}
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
