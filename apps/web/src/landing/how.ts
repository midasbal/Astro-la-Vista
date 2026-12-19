// The landing's "How it works" section: the visitor's path in four steps. The words are written here once. None holds a digit (a test checks that); the
// buttons and sections they name are the app's own (a test reads the app's sources for every name below). What each claim was checked against is in the
// round's notes, outside the repo.
import { CHECK_HREF } from './trust.ts';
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
  readonly quiet: { readonly text: string; readonly href: string };
}

/** The app's own names that the words use: buttons and headings of /w, and the name of the status page's address. A test finds each in the app. */
export const APP_NAMES = ['Create wallet', 'Send 100 test lumens', 'Supply and arm', 'Practice controls', 'Stack 1', 'Stack 2', 'Move the practice price', 'Pull the cover', 'Put the price back'] as const;

export const HOW: How = {
  label: 'How it works',
  headingParts: { before: 'Try the ', mark: 'rescue', after: ' yourself.', text: 'Try the rescue yourself.' },
  intro: 'Four steps on the test network, with play money. You use your passkey twice: to create the wallet, and to supply and arm.',
  steps: [
    {
      id: 'key',
      title: 'Make a passkey wallet',
      text: 'Tap Create wallet and approve one passkey prompt, on your device or in your password manager. No seed phrase, and nothing to pay: a throwaway account in your browser covers the fees. Then tap Send 100 test lumens.',
    },
    {
      id: 'supply',
      title: 'Supply and arm',
      text: 'Put play money into a Blend pool and arm your exit rule, in one passkey signature. Once armed the rule is fixed: it can only ever bring your own supply back to your wallet.',
    },
    {
      id: 'alarm',
      title: 'Trip an exit alarm',
      text: 'Under Practice controls, tap Move the practice price (Stack 1) or Pull the cover (Stack 2). Once the new price or the missing cover has counted, a minute or two, the alarm turns on for every wallet armed in that practice pool, other people\'s too.',
    },
    {
      id: 'exit',
      title: 'Watch it come back',
      text: 'Our bot sends the exit within a few ledgers of the alarm, and your money returns to your wallet, and only there. Watch it on your wallet\'s status page, then tap Put the price back so the pool is quiet for the next visitor.',
    },
  ],
  primary: { text: 'Try it yourself', href: '/w' },
  quiet: { text: 'Check any wallet', href: CHECK_HREF },
};
