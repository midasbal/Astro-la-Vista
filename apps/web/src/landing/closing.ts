// The landing's closing section: a heading with one key word on the block, one sentence, the watcher above the main button, "Enter the app", one quiet link, and a ring of
// ledger squares in orbit round all of it (the "Astro" of the name; one of its squares is crimson, the window). The words are written once, here. None holds a figure.
import type { MarkedHeading } from './trust.ts';

export interface Closing {
  readonly label: string;
  readonly headingParts: MarkedHeading;
  readonly sentence: string;
  readonly primary: { readonly text: string; readonly href: string };
  readonly quiet: { readonly text: string; readonly href: string };
}

const marked = (before: string, mark: string, after: string): MarkedHeading => ({ before, mark, after, text: `${before}${mark}${after}` });

export const CLOSING: Closing = {
  label: 'Your turn',
  headingParts: marked('Keep your ', 'exit', ' open.'),
  sentence: 'Make a passkey wallet, arm an exit rule and watch the pool, all on the test network with play money.',
  primary: { text: 'Enter the app', href: '/wallet' },
  quiet: { text: 'Check any wallet', href: '/check' },
};
