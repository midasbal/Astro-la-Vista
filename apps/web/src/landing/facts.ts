// What the second landing section says, worked out from the committed replay record and nothing else: how long the pool accepted the manipulated
// price before the attacker's borrow, and how many ledgers before that the bot had the armed wallets out. The rule for the second number is the
// one the board's framing sentence uses (replayFraming in @astro/chain): the bot's exits from the manipulation's first step up to the ledger where
// the pool accepted the price. When the record lacks what a sentence needs, that sentence is not made.
import { ledgersText } from '@astro/chain';
import type { PublicReplay } from '@astro/chain/replay';

export interface WindowFacts {
  /** ledgers from the pool accepting the price to the borrow, and the seconds the record gives for them */
  readonly ledgers: number;
  readonly seconds: number;
  /** ledgers between the bot's last exit before the window and the pool accepting the price; and how many wallets the bot had out */
  readonly lead?: { readonly ledgers: number; readonly wallets: number };
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'] as const;
/** A small count as a word, a larger one as digits. */
export const countWord = (n: number): string => (Number.isInteger(n) && n >= 0 && n <= 10 ? (WORDS[n] as string) : String(n));
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function windowFacts(replay: PublicReplay): WindowFacts | undefined {
  const window = replay.window;
  if (window === undefined || !(window.ledgers >= 1) || !(window.seconds >= 1)) return undefined;
  const pump = replay.steps.find((step) => step.id === 'pump');
  const exits = pump?.ledger === undefined ? [] : replay.exits.filter((exit) => exit.by === 'bot' && exit.ledger !== undefined && exit.ledger >= pump.ledger && exit.ledger <= window.acceptedLedger);
  const base = { ledgers: window.ledgers, seconds: window.seconds };
  if (exits.length === 0) return base;
  const last = Math.max(...exits.map((exit) => exit.ledger as number));
  return { ...base, lead: { ledgers: window.acceptedLedger - last, wallets: exits.length } };
}

export interface RevealCopy {
  /** the heading, in the two lines it is set in, with the accent word (the count) at the start of the second */
  readonly lineOne: string;
  readonly accent: string;
  readonly lineTwo: string;
  /** the plain text of the heading */
  readonly heading: string;
  /** the sentences under it */
  readonly line: string;
}

/** What a ledger is, said once where the heading first uses the word (no figure: the seconds are the record's own, said before it). */
export const LEDGER_GLOSS = 'A ledger is one block of the Stellar chain, a few seconds long.';

export function revealCopy(facts: WindowFacts): RevealCopy {
  const count = countWord(facts.ledgers);
  const lineTwo = `${facts.ledgers === 1 ? 'ledger' : 'ledgers'}.`;
  const who = facts.lead === undefined ? '' : facts.lead.wallets === 1 ? 'the armed wallet' : facts.lead.wallets === 2 ? 'both armed wallets' : `all ${facts.lead.wallets} armed wallets`;
  const first = `About ${plural(facts.seconds, 'second')} passed between the pool accepting a manipulated price and the attacker's borrow.`;
  const second = facts.lead === undefined ? '' : ` The bot had ${who} out ${ledgersText(facts.lead.ledgers)} before the pool accepted that price.`;
  return { lineOne: 'The window was', accent: count, lineTwo, heading: `The window was ${count} ${lineTwo}`, line: `${first}${second} ${LEDGER_GLOSS}` };
}
