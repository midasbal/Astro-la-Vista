// Whose messages are on the screen. Each action of the pool panel (arm, re-arm, disarm, withdraw, exit now) owns its own messages: starting one
// action hides what another said, and the result of the last action that finished is one line that belongs to it alone.

export type ActionName = 'arm' | 'rearm' | 'disarm' | 'withdraw' | 'exit' | 'more' | 'moreRearm';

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
  more: 'Supplied. One step is left: re-arm, so that the exit rule is taken again from today\'s prices.',
  moreRearm: 'Supplied and re-armed: the exit rule now covers everything the wallet has supplied here.',
};

/** The one line for the result of the last action. */
export const resultLine = (action: ActionName): string => DONE[action];

/**
 * Whether the line for the last action's result may still be shown next to what the page now reads. A line about arming must not stand beside a
 * wallet that reads as not armed, nor a line about disarming beside one that is armed: whatever happened since (the bot's exit, a disarm on
 * another device) the state is the one on the page, and the line about an earlier transaction goes.
 */
export function resultStillTrue(action: ActionName, state: { armed: boolean; hasSupplied: boolean }): boolean {
  switch (action) {
    case 'arm':
    case 'rearm':
    case 'more':
    case 'moreRearm':
      return state.armed;
    case 'disarm':
      return !state.armed;
    case 'withdraw':
    case 'exit':
      return true;
  }
}

/** Where a wallet stands on one stack, for the words that depend on it. */
export type ArmedState = 'unknown' | 'not-armed' | 'armed-with-position' | 'armed-empty';

export function armedStateOf(read: { armed: boolean; hasSupplied: boolean } | undefined): ArmedState {
  if (read === undefined) return 'unknown';
  if (!read.armed) return 'not-armed';
  return read.hasSupplied ? 'armed-with-position' : 'armed-empty';
}

/**
 * The sentence at the foot of a practice panel, worded from the wallet's state on that stack: it says what to do next, never what is already done.
 * On the wallet page it ends with a link to the status page (`link` is its label, put between `before` and `after`); on the status page itself
 * the alarm and the exit are "above".
 */
export function practiceNext(state: ArmedState, stackName: string, action: 'pull the cover' | 'move the price', where: 'wallet' | 'status'): { before: string; link?: string; after: string } {
  const watch = where === 'wallet' ? { tail: ' on the', link: 'status page', after: ' of your wallet.' } : { tail: ' above', link: undefined, after: '.' };
  const ending = (lead: string) => ({ before: `${lead}${watch.tail}`, ...(watch.link !== undefined ? { link: watch.link } : {}), after: watch.after });
  switch (state) {
    case 'armed-with-position':
      return ending(`Your wallet is armed on ${stackName} with something supplied. You can ${action} now and watch the alarm and the exit`);
    case 'armed-empty':
      return ending(`Your wallet is armed on ${stackName}, but nothing is supplied there, so a rescue would have nothing to take out. Supply more first (on your wallet page), then ${action}. The alarm and the exit show`);
    case 'not-armed':
      return ending(`Your wallet is not armed on ${stackName} yet. Supply and arm it first (on your wallet page), then ${action} and watch the alarm and the exit`);
    case 'unknown':
      return { before: `Once your wallet has been read on ${stackName}, this says what to do next.`, after: '' };
  }
}
