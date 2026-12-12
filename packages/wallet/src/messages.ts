// Whose messages are on the screen. Each action of the pool panel (arm, re-arm, disarm, withdraw, exit now) owns its own messages: starting one
// action hides what another said, and the result of the last action that finished is one line that belongs to it alone.

export type ActionName = 'arm' | 'rearm' | 'disarm' | 'withdraw' | 'exit';

export interface Messages {
  /** The action whose lines, ready sentence and result are shown. */
  owner?: ActionName;
  /** The last action that went through and its transaction. */
  result?: { action: ActionName; hash: string };
}

export type MessageEvent = { type: 'start'; action: ActionName } | { type: 'done'; action: ActionName; hash: string } | { type: 'clear' };

export function messages(_state: Messages, event: MessageEvent): Messages {
  switch (event.type) {
    case 'start':
      // the last result belongs to the last action: a new one starts clean
      return { owner: event.action };
    case 'done':
      return { owner: event.action, result: { action: event.action, hash: event.hash } };
    case 'clear':
      return {};
  }
}

/** Whether an action's own messages may be shown. */
export const owns = (state: Messages, action: ActionName): boolean => state.owner === action;

const DONE: Readonly<Record<ActionName, string>> = {
  arm: 'Supplied and armed.',
  rearm: 'Re-armed.',
  disarm: 'Disarmed: the exit rule is removed. Your passkey rule stays.',
  withdraw: 'Withdrawn to your wallet.',
  exit: 'A round of Exit now went through: funds are back in your wallet.',
};

/** The one line for the result of the last action. */
export const resultLine = (action: ActionName): string => DONE[action];
