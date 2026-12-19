// The landing's trust section, worked out from the committed replay record and the words below. Every claim the words make is one the code or the
// record shows (the evidence is in the round's notes, outside the repo); the figures (the wallet's name, its supplied amount, the delay of the bot's
// exit) come from the record and are put into sentences whose own words hold no digit (a test checks that). When the record lacks what the card
// needs, there is no section: it shows a recorded wallet or nothing, never a made-up one.
import { ledgersText } from '@astro/chain';
import type { PublicReplay } from '@astro/chain/replay';
import { amountText, lentSymbol, SECONDS_PER_LEDGER } from './story.ts';

/** The name of the level the recorded armed wallets were armed with: level 0 of the wallet package's LEVELS (a test reads the replay script and the package to keep it true). */
export const ARMED_LEVEL_NAME = 'Standard';

/** Where a visitor can look at any wallet's own status. */
export const CHECK_HREF = '/s';

/** The four parts of the card, top to bottom. A note points at one of them. */
export type PartId = 'wallet' | 'supplied' | 'rule' | 'alarm';
export const PARTS: readonly PartId[] = ['wallet', 'supplied', 'rule', 'alarm'];

export type NoteId = 'passkey' | 'rule' | 'anyone' | 'cannot';
/** Which side of the card a note sits on, and which part of the card its line ends at (the layout reads both). */
export const NOTE_PLACE: Readonly<Record<NoteId, { side: 'left' | 'right'; part: PartId }>> = {
  passkey: { side: 'left', part: 'wallet' },
  rule: { side: 'left', part: 'rule' },
  anyone: { side: 'right', part: 'alarm' },
  cannot: { side: 'right', part: 'supplied' },
};

export interface TrustNote {
  readonly id: NoteId;
  readonly title: string;
  readonly text: string;
}

export interface Trust {
  readonly label: string;
  readonly heading: string;
  readonly card: {
    readonly walletLabel: string;
    readonly wallet: string;
    readonly suppliedLabel: string;
    readonly amount: string;
    readonly unit: string | undefined;
    readonly ruleLabel: string;
    readonly rule: string;
    readonly level: string;
    readonly alarmLabel: string;
    readonly alarm: string;
    readonly caption: string;
  };
  readonly notes: readonly TrustNote[];
  readonly still: { readonly title: string; readonly items: readonly string[]; readonly link: { readonly text: string; readonly href: string } };
  /** every figure the text holds, as written */
  readonly figures: readonly string[];
}

/** The words of the section that hold no figure. */
export const TRUST_WORDS = {
  label: 'Trust',
  heading: 'What you are trusting.',
  walletLabel: 'Passkey wallet',
  suppliedLabel: 'Supplied',
  ruleLabel: 'Exit rule',
  ruleState: 'Armed',
  alarmLabel: 'Alarm',
  alarm: 'Quiet',
  captionTail: 'from the recorded rescue, as it stood before the alarm tripped.',
  passkey: { title: 'Your passkey', text: 'Only your passkey can sign for this wallet. There is no seed phrase, and no key of yours on our servers.' },
  rule: { title: 'Your exit rule', text: 'Fixed once armed, even by us. It allows one move only: your own supply, back to your wallet, and only while an exit alarm is on. Only your passkey can remove it or arm it again.' },
  anyone: { title: 'Anyone can send it', lead: 'When an exit alarm trips, anyone may send that move, and the sender pays its fee. Our bot watches for it.' },
  cannot: { title: 'What it cannot do', text: 'Send your money anywhere else, borrow, or change your rule. The only call it accepts is a withdrawal of your own supply to your own wallet.' },
  stillTitle: 'What you are still trusting',
  still: [
    'That the pool still has cash. A rescue works only before a borrow takes it: after one, a withdrawal can take no more than what is left.',
    "Blend's contracts, which hold the pool and everything in it.",
    "The price feeds the alarms read: the pool's own, and an independent one from Reflector.",
    "The code of the wallet, an OpenZeppelin smart account, and of the exit rule.",
    'The test network. Everything here is play money.',
    'Someone sending the exit. Our bot does, and anyone can. If no one does, nothing moves.',
  ],
  checkLink: 'Check any wallet',
} as const;

export function buildTrust(replay: PublicReplay): Trust | undefined {
  // the wallet shown: the first armed wallet the bot exited in the recorded rescue (W), which supplied an amount and was armed by a step of the record
  const exit = replay.exits.find((e) => e.by === 'bot' && e.alarm !== undefined && e.alarm >= 2 && e.deltaFromRead !== undefined && e.tx !== undefined && replay.steps.some((s) => s.id === `arm-${e.wallet.toLowerCase()}`));
  if (exit === undefined) return undefined;
  const wallet = replay.wallets.find((w) => w.wallet.toLowerCase() === exit.wallet.toLowerCase() && w.role === 'armed');
  const delta = exit.deltaFromRead;
  if (wallet === undefined || delta === undefined || !(delta >= 1) || !/^\d+$/.test(wallet.supplied) || BigInt(wallet.supplied) <= 0n) return undefined;

  const figures: string[] = [];
  const f = (value: string | number): string => {
    const text = String(value);
    figures.push(text);
    return text;
  };
  const name = wallet.wallet.toUpperCase();
  f(name);
  const amount = f(amountText(wallet.supplied));
  const ledgers = ledgersText(delta);
  f(delta);
  const seconds = f(delta * SECONDS_PER_LEDGER);
  const anyone = `${TRUST_WORDS.anyone.lead} In the recorded rescue its exit landed ${ledgers}, about ${seconds} seconds, after the alarm could be read.`;
  return {
    label: TRUST_WORDS.label,
    heading: TRUST_WORDS.heading,
    card: {
      walletLabel: TRUST_WORDS.walletLabel,
      wallet: name,
      suppliedLabel: TRUST_WORDS.suppliedLabel,
      amount,
      unit: lentSymbol(replay),
      ruleLabel: TRUST_WORDS.ruleLabel,
      rule: TRUST_WORDS.ruleState,
      level: ARMED_LEVEL_NAME,
      alarmLabel: TRUST_WORDS.alarmLabel,
      alarm: TRUST_WORDS.alarm,
      caption: `Wallet ${name} ${TRUST_WORDS.captionTail}`,
    },
    notes: [
      { id: 'passkey', ...TRUST_WORDS.passkey },
      { id: 'rule', ...TRUST_WORDS.rule },
      { id: 'anyone', title: TRUST_WORDS.anyone.title, text: anyone },
      { id: 'cannot', ...TRUST_WORDS.cannot },
    ],
    still: { title: TRUST_WORDS.stillTitle, items: TRUST_WORDS.still, link: { text: TRUST_WORDS.checkLink, href: CHECK_HREF } },
    figures,
  };
}
