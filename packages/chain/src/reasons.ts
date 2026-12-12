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

/** What an exit was for, one clause per alarm number, for the sentence that names the cause of an exit. */
const EXIT_CAUSES: Readonly<Record<number, string>> = {
  2: "the pool's insurance cover (the backstop) was leaving or had shrunk a lot",
  3: 'the price feed gave no price',
  4: 'a watched price had moved outside its limits',
  5: "the pool's price differed from the independent price feed",
  6: 'bad debt that the pool may pass on to suppliers had been seen',
  7: 'suppliers in this pool had lost value',
};

/** "Exited at ledger 123 under alarm 3: the price feed gave no price." The alarm number is the one the policy recorded in its exit event. */
export function exitCauseText(ledger: number, alarm: number): string {
  if (!(alarm > 0)) return `Exited at ledger ${ledger}. The exit did not record an alarm number.`;
  const cause = EXIT_CAUSES[alarm];
  return cause === undefined ? `Exited at ledger ${ledger} under alarm ${alarm}.` : `Exited at ledger ${ledger} under alarm ${alarm}: ${cause}.`;
}

/**
 * Why alarm 3 exists, said plainly where it is explained. A large legitimate price move can leave the price feed without a price for a
 * round; that is deliberate, because a price nobody can use is treated as danger, and an exit only ever moves funds back to the owner.
 */
export const ALARM_3_NOTE =
  "A large, legitimate price move can leave the price feed without a price for a round. That sets off alarm 3 and can lead to an exit. This is deliberate: a price nobody can use is treated as danger, and an exit only ever moves your funds back into your own wallet.";

/** A short form of the same for a place with little room. */
export const ALARM_3_SHORT = 'A big price move can leave the feed without a price for a round; that sets off alarm 3 and can lead to an exit. It is deliberate: an unusable price counts as danger, and an exit only moves funds back to your wallet.';

/** Alarm 6 can outlive the thing it reports: the record of a bad debt stays until the next observation. */
export const ALARM_6_NOTE = 'Alarm 6 can be a leftover record after an auction. Our bot observes the pool and reads the alarm again before it moves anyone.';

/** The status page's sentence for a wallet armed on a run our bot does not serve. */
export const unservedRunText = (run: number): string =>
  `This wallet is armed on run ${run} of Stack 2. Our exit bot does not watch that pool, so we will not send the exit for you. If an alarm goes on, anyone can still send the exit with any Stellar tool; no key of yours is needed, and the policy only lets them move your funds back into your own wallet.`;

/** What alarm 2 means, in plain words, where the cover is pulled and where an alarm 2 is shown. */
export const ALARM_2_NOTE = "Alarm 2 means the pool's insurance cover (the backstop) is leaving, so suppliers would carry more of any loss.";
