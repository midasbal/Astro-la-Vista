'use client';

import { useId, useState } from 'react';

/**
 * The exit rule's two states as one small diagram: a call arrives, the rule checks it, and only one kind of call goes through, and only while an alarm is on. The switch is a real
 * button (pressed or not) and the sentence under it is read out when it changes. It starts quiet, which is what the server sends.
 */
export function Mechanism() {
  const [alarm, setAlarm] = useState(false);
  const id = useId();
  return (
    <div className="dg dg-mech" data-alarm={alarm ? 'on' : 'off'}>
      <div className="dg-mech-bar">
        <span className="dg-key" id={`${id}-k`}>
          Exit alarm
        </span>
        <button type="button" className="dg-switch" role="switch" aria-checked={alarm} aria-labelledby={`${id}-k`} onClick={() => setAlarm((v) => !v)}>
          <i aria-hidden="true" />
          <span>{alarm ? 'On' : 'Off'}</span>
        </button>
      </div>
      <div className="dg-mech-flow">
        <div className="dg-node">
          <p className="dg-node-title">Anyone</p>
          <p className="dg-node-text">our bot, a stranger, you</p>
        </div>
        <i className="dg-link" aria-hidden="true" />
        <div className="dg-gate">
          <p className="dg-node-title">
            <i className="dg-sq" aria-hidden="true" />
            The exit rule
          </p>
          <ul>
            <li>the armed pool</li>
            <li>all parties are your wallet</li>
            <li>withdrawals of supply only</li>
            <li data-live="">an alarm is on</li>
          </ul>
        </div>
        <i className="dg-link" aria-hidden="true" />
        <div className="dg-outs">
          <div className="dg-out" data-kind="allowed">
            <p className="dg-node-title">Withdraw your own supply</p>
            <p className="dg-node-text">into your own wallet</p>
          </div>
          <div className="dg-out" data-kind="refused">
            <p className="dg-node-title">Any other call</p>
            <p className="dg-node-text">any other destination, any other pool</p>
          </div>
        </div>
      </div>
      <p className="dg-mech-state" aria-live="polite">
        {alarm ? 'An alarm is on. The plain withdrawal back to your wallet goes through. Everything else is still refused.' : 'No alarm is on. Every call from anyone but you is refused, even the withdrawal.'}
      </p>
    </div>
  );
}
