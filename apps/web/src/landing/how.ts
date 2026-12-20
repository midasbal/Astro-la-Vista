// The landing's "How it works" section: the visitor's path in four steps. The words are written here once. None holds a digit (a test checks that); the
// buttons and sections they name are the app's own (a test reads the app's sources for every name below). What each claim was checked against is in the
// round's notes, outside the repo.
import type { MarkedHeading } from './trust.ts';

export type SceneId = 'key' | 'supply' | 'alarm' | 'exit';

export interface HowStep {
  readonly id: SceneId;
  readonly title: string;
  readonly text: string;
}

export interface How {
  readonly label: string;
  readonly headingParts: MarkedHeading;
  readonly intro: string;
  readonly steps: readonly HowStep[];
  readonly primary: { readonly text: string; readonly href: string };
}

/** The app's own names that the words use: buttons and headings of /wallet, and the name of the status page's address. A test finds each in the app. */
export const APP_NAMES = ['Create a wallet', 'Send 100 test XLM', 'Supply and arm', 'Try an alarm', 'Stack 1', 'Stack 2', 'Move the practice price', 'Pull the cover', 'Put the price back', 'Put the cover back'] as const;

export const HOW: How = {
  label: 'How it works',
  headingParts: { before: 'Try the ', mark: 'rescue', after: ' yourself.', text: 'Try the rescue yourself.' },
  intro: 'Four steps on the test network, with play money. You use your passkey twice: to create the wallet, and to supply and arm.',
  steps: [
    {
      id: 'key',
      title: 'Make a passkey wallet',
      text: "Tap Create a wallet and approve one passkey prompt: your device's own unlock, or your password manager's. No seed phrase, and nothing to pay: a temporary account that this browser keeps, paid with free test XLM, covers the fees. Then tap Send 100 test XLM.",
    },
    {
      id: 'supply',
      title: 'Supply and arm',
      text: 'Put play money into a Blend pool, a pot that others borrow from, and arm your exit rule, in one passkey signature. Once armed the rule is fixed: it can only ever bring your own supply back to your wallet.',
    },
    {
      id: 'alarm',
      title: 'Trip an exit alarm',
      text: "Under Try an alarm, tap Move the practice price (Stack 1, Blend's own test pool with our practice market) or Pull the cover (Stack 2, our own copy of Blend with practice tokens). Within a minute the alarm turns on for every wallet armed in that practice pool, other people's too.",
    },
    {
      id: 'exit',
      title: 'Watch it come back',
      text: "In our practice runs the bot has sent the exit within a few ledgers of the alarm, and anyone can send it. Your money returns to your wallet, and only there. Watch it on your wallet's status page, then tap Put the price back, or Put the cover back on Stack 2, so the pool is quiet for the next visitor.",
    },
  ],
  primary: { text: 'Try it yourself', href: '/wallet' },
};
