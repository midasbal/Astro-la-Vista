// Plain-language text for the policy's alarm numbers and error numbers. The numbers are the contract's own
// (contracts/exit-policy/src/alarm.rs `Reason` and types.rs `Error`); a test reads those files and fails if a table drifts.
// Nothing here decides anything: the alarm and the verdict come from the policy's views.

export interface Reason {
  /** The Rust enum variant, as written in the contract. */
  name: string;
  /** One plain sentence. */
  text: string;
}

/** Alarm numbers from `alarm`, `status.reason` and the policy's refusal reasons. 1 is not an alarm number. */
export const ALARMS: Readonly<Record<number, Reason>> = {
  0: { name: 'Quiet', text: 'No alarm is on. Only you can move this position.' },
  2: { name: 'Backstop', text: "The pool's backstop cover is leaving or has shrunk a lot." },
  3: { name: 'NoPrice', text: 'A price the pool needs is missing or too old.' },
  4: { name: 'OutsideBand', text: 'A watched price has moved outside its limits since arming.' },
  5: { name: 'Diverged', text: "The pool's price differs from an independent price feed." },
  6: { name: 'BadDebt', text: 'Bad debt that the pool may pass on to suppliers has been seen.' },
  7: { name: 'ShareLoss', text: 'Suppliers in this pool have lost value since arming.' },
};

/** Policy error numbers returned by `exit_verdict` and by refused calls. */
export const POLICY_ERRORS: Readonly<Record<number, Reason>> = {
  1: { name: 'NoAlarm', text: 'The alarm is quiet, so nobody may exit the position yet.' },
  2: { name: 'NotExit', text: 'The call is not a plain withdrawal from the armed pool.' },
  3: { name: 'WrongTarget', text: 'The withdrawal does not start from and end at the wallet.' },
  4: { name: 'NotInstalled', text: 'No rule with this id is armed for this wallet.' },
  5: { name: 'BadRule', text: 'The wallet rule cannot carry the exit rule.' },
  6: { name: 'NoPrice', text: 'A watched asset has no usable price, so it cannot be armed.' },
  7: { name: 'NotPool', text: 'The pool was not deployed by the pool factory.' },
  8: { name: 'BadParams', text: 'The pool, asset or level cannot be armed.' },
  9: { name: 'NotSupplied', text: 'The wallet holds no plain supply of the asset in the pool.' },
  10: { name: 'AlarmOn', text: 'An alarm is already on, so the wallet cannot be armed now.' },
};

/** Text for an alarm number; an unknown number is said to be unknown, never guessed. */
export const alarmText = (alarm: number): string => ALARMS[alarm]?.text ?? `Unknown alarm number ${alarm}.`;

/** Text for a policy error number, with 0 read as "the policy would accept", which is not a promise that the transaction will succeed. */
export function verdictText(verdict: number): string {
  if (verdict === 0) return 'The policy would accept this call. That is not a promise that the transaction will succeed.';
  return POLICY_ERRORS[verdict]?.text ?? `Unknown policy error number ${verdict}.`;
}
