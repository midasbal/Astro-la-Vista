// The landing's replay section, worked out from the committed replay record and nothing else: six steps of the attack part of the recorded run, each
// a title and a few sentences, and the timeline they are drawn on. Every figure in the text is taken from the record (a ledger, an amount, a count of
// ledgers between two of them) and put into a sentence whose own words hold no digit (a test checks that). When the record lacks something a
// step needs, there is no story at all: a section that says less than the record is not shown half.
import { ledgersText } from '@astro/chain';
import type { PublicExit, PublicReplay, PublicStep, PublicWallet } from '@astro/chain/replay';
import { percentText, unitsText } from '@astro/chain/replay-text';
import { trimZeros } from '../lib/numbers.ts';
import { walletName } from '../lib/wallet-names.ts';
import { countWord } from './facts.ts';
import { KEPT_SQUARES } from './replay-math.ts';
import type { Kept, Marker, Span, Timeline } from './replay-math.ts';

/** About how long a ledger lasts, as the record's own sentences count it (a fifth of a ledger is not shown). */
export const SECONDS_PER_LEDGER = 5;

export interface StoryStep {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

export interface Story {
  readonly label: string;
  readonly sub: string;
  readonly steps: readonly StoryStep[];
  readonly scope: string;
  /** the one link inside the scene; the checks are the band after it (landing/verify.ts) */
  readonly links: { readonly all: { readonly text: string; readonly href: string } };
  readonly timeline: Timeline;
  /** the number of texts the scroll walks through: the introduction under the heading, then the steps */
  readonly slots: number;
  /** every figure the text and the picture hold, as written (the test removes them and finds no digit left) */
  readonly figures: readonly string[];
}

/** The words of the section that hold no figure; the figures come from the record. */
export const STORY_WORDS = {
  label: 'The recorded rescue',
  allLink: 'Every ledger, every transaction',
  playMoney: 'play dollars',
  collateral: 'the collateral token of the practice pool',
  scopeLead: 'A staged replay on our own practice pool, on the test network.',
  scopeTail: 'Every figure here is read from the recorded run.',
  markers: { armed: 'armed', pump: 'pump', alarm: 'alarm readable', exits: 'bot exits', accepted: 'price accepted', borrow: 'borrow' },
} as const;

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** An amount for a sentence: whole units to two decimals, the decimals dropped when they are zero. */
export const amountText = (stroops: string): string => trimZeros(unitsText(stroops));
/** The alarms that read the price, so that they can trip before a borrow; the others (2, 6, 7) read the pool's cash and debt, and may trip after it. */
export const EARLY_ALARMS: readonly number[] = [3, 4, 5];

/**
 * The wallets named in a sentence, from their plain names: "Armed wallet A", "Armed wallets A and B", "Armed wallets A, B and C". Names that are not all armed wallets are joined whole
 * ("Armed wallet A and Unarmed wallet").
 */
export function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  const prefix = 'Armed wallet ';
  if (names.every((n) => n.startsWith(prefix))) {
    const letters = names.map((n) => n.slice(prefix.length));
    return `Armed wallets ${letters.slice(0, -1).join(', ')} and ${letters[letters.length - 1] as string}`;
  }
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] as string}`;
}

/** A wallet's name inside a short label on a scene: "wallet A", "wallet B", "unarmed wallet". */
export const shortName = (key: string): string => walletName(key).replace(/^Armed wallet /, 'wallet ').replace(/^Unarmed wallet$/, 'unarmed wallet');

const stepOf = (replay: PublicReplay, id: string): PublicStep | undefined => replay.steps.find((step) => step.id === id);
const walletOf = (replay: PublicReplay, id: string): PublicWallet | undefined => replay.wallets.find((w) => w.wallet.toLowerCase() === id.toLowerCase());
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** The symbol the record uses for the lent asset ("PUSDC"), read from the lender's step, or undefined. */
export function lentSymbol(replay: PublicReplay): string | undefined {
  return /supplies [\d,]+ ([A-Z][A-Z0-9]{2,7})\b/.exec(stepOf(replay, 'base-lender')?.label ?? '')?.[1];
}
/** The symbol and the level the attacker pushed the thin market to, read from the pump step's own label ("pumps the thin PCOL market to 100"). */
export function pumpFacts(replay: PublicReplay): { asset: string | undefined; level: string | undefined } {
  const label = stepOf(replay, 'pump')?.label ?? '';
  return { asset: /thin ([A-Z][A-Z0-9]{2,7}) market/.exec(label)?.[1], level: /market to ([\d.,]+)\b/.exec(label)?.[1]?.replace(/[.,]$/, '') };
}

export function buildStory(replay: PublicReplay): Story | undefined {
  const window = replay.window;
  const pump = stepOf(replay, 'pump');
  const borrow = stepOf(replay, 'borrow');
  const baseU = stepOf(replay, 'base-u');
  if (window === undefined || pump === undefined || borrow === undefined || baseU === undefined) return undefined;
  if (!(window.ledgers >= 1) || borrow.ledger !== window.borrowLedger || window.acceptedLedger <= pump.ledger) return undefined;
  const exits: PublicExit[] = replay.exits.filter((e) => e.by === 'bot' && e.ledger !== undefined && e.tx !== undefined && e.ledger >= pump.ledger && e.ledger <= window.acceptedLedger);
  if (exits.length === 0) return undefined;
  const exitLedger = Math.max(...exits.map((e) => e.ledger as number));
  const armedIds = [...new Set(exits.map((e) => e.wallet.toLowerCase()))];
  const arming = armedIds.map((id) => ({ id, name: walletName(id), key: id, step: stepOf(replay, `arm-${id}`), wallet: walletOf(replay, id) }));
  const unarmed = replay.wallets.find((w) => w.role === 'unarmed');
  if (arming.some((a) => a.step === undefined || a.wallet === undefined) || unarmed === undefined) return undefined;
  const alarmNumber = exits[0]?.alarm;
  const seen = exits.map((e) => e.alarmSeenLedger).filter((v): v is number => v !== undefined);
  const reads = exits.map((e) => e.deltaFromRead).filter((v): v is number => v !== undefined);
  if (alarmNumber === undefined || alarmNumber < 0 || exits[0]?.tx === undefined) return undefined;
  const borrowed = borrow.numbers.borrowed;
  const withdrawable = borrow.numbers.withdrawable;
  if (typeof borrowed !== 'string' || typeof withdrawable !== 'string') return undefined;
  const uSteps = replay.exits.filter((e) => e.wallet.toLowerCase() === unarmed.wallet.toLowerCase() && e.by === 'owner' && e.ledger !== undefined);
  const uFirst = uSteps.find((e) => e.ledger !== undefined && e.ledger > window.borrowLedger);
  if (uFirst === undefined) return undefined;

  const figures: string[] = [];
  /** A figure in a sentence: remembered, so that the test can take every figure out of the text and look for a digit left over. */
  const f = (value: string | number): string => {
    const text = String(value);
    figures.push(text);
    return text;
  };
  /** A count of ledgers in a sentence, its figure remembered. */
  const led = (n: number): string => {
    figures.push(String(n));
    return ledgersText(n);
  };
  const symbol = lentSymbol(replay);
  const money = (stroops: string): string => `${f(amountText(stroops))}${symbol === undefined ? '' : ` ${symbol}`}`;
  const { asset, level } = pumpFacts(replay);
  const supplied = arming.map((a) => a.wallet?.supplied as string);
  const same = supplied.every((s) => s === supplied[0]);
  const names = arming.map((a) => a.name);
  const una = capital(`the ${walletName(unarmed.wallet).toLowerCase()}`);
  const gap = window.acceptedLedger - exitLedger;
  const sinceRead = reads.length > 0 && reads.every((r) => r === reads[0]) ? (reads[0] as number) : undefined;
  const utilisation = num(borrow.numbers.utilizationPercent);
  const count = countWord(window.ledgers);
  const armLedgers = arming.map((a) => a.step?.ledger as number);
  const returnedByArmed = arming[0]?.wallet?.returned ?? '0';
  const sameReturn = arming.every((a) => a.wallet?.returned === returnedByArmed);

  // the early alarms (3, 4, 5) read the price before any borrow; the late ones (2, 6, 7) read the pool's cash and debt, and can come after the cash is gone
  const alarmText = `alarm ${f(alarmNumber)}, ${EARLY_ALARMS.includes(alarmNumber) ? 'an early one: ' : ''}no usable price`;
  const steps: StoryStep[] = [
    {
      id: 'armed',
      title: `${capital(countWord(arming.length))} wallet${arming.length === 1 ? '' : 's'} armed. One did not.`,
      text: `${listOf(names)} ${same ? `each put in ${money(supplied[0] as string)}${symbol === undefined ? '' : ` (${STORY_WORDS.playMoney})`} and ` : ''}armed the exit rule, which lets anyone move their supply back to their wallet while an alarm is on. ${una} put in the same and did not arm.`,
    },
    {
      id: 'pump',
      title: 'A thin market is pumped.',
      text: `The attacker pushed the price of ${asset === undefined ? 'the collateral' : `${asset} (${STORY_WORDS.collateral})`}${level === undefined ? '' : ` to ${f(level)}`} on a thin market of ours, one with so few trades that a single buyer can move the price. The pool did not take that price yet.`,
    },
    {
      id: 'bot',
      title: 'The alarm trips. The bot moves.',
      text: `The exit alarm (${alarmText}) became readable, and the bot's exits for ${listOf(names)} landed ${sinceRead === undefined ? `${led(exitLedger - pump.ledger)} after the pump` : `${led(sinceRead)} later, about ${f(sinceRead * SECONDS_PER_LEDGER)} seconds, and ${led(exitLedger - pump.ledger)} after the pump`}.`,
    },
    {
      id: 'accepted',
      title: 'The pool accepts the price.',
      text: `${capital(led(gap))} after the bot's exits, about ${f(gap * SECONDS_PER_LEDGER)} seconds, the pool took the pumped price as its own. ${listOf(names)} ${names.length === 1 ? 'was' : 'were'} already out.`,
    },
    {
      id: 'borrow',
      title: `${capital(count)} ledger${window.ledgers === 1 ? '' : 's'} later, the borrow.`,
      text: `The attacker borrowed ${money(borrowed)}, as much as the pool allowed${utilisation === undefined ? '' : `, which left it ${f(percentText(utilisation))} percent lent out`}. From then on the most a withdrawal could take was ${money(withdrawable)}, armed or not.`,
    },
    {
      id: 'kept',
      title: 'What each wallet kept.',
      text: `${listOf(names)} ${sameReturn ? (names.length === 1 ? 'took' : 'each took') : 'took'} out ${money(returnedByArmed)} before the borrow. ${una} took out ${money(uFirst.returned)} right after it and got ${money(unarmed.returned)} of its ${f(amountText(unarmed.supplied))} back in the end. It lost ${money(unarmed.lost)}.`,
    },
  ];

  // the timeline: one square per ledger, from three before the first arming to three after the borrow
  const first = Math.min(...armLedgers) - 3;
  const last = borrow.ledger + 3;
  const alarmLedger = seen.length > 0 ? Math.min(...seen) : undefined;
  const w = window.acceptedLedger;
  const emphasis: Readonly<Record<string, readonly number[]>> = {
    armed: [1, 1, 0.35, 0.2, 0.15, 0.12, 0],
    pump: [1, 0.6, 1, 0.7, 0.3, 0.2, 0],
    alarm: [1, 0.5, 0.6, 1, 0.5, 0.3, 0],
    exits: [1, 0.5, 0.6, 1, 0.9, 0.3, 0],
    accepted: [1, 0.5, 0.4, 0.6, 1, 1, 0],
    borrow: [1, 0.5, 0.4, 0.4, 0.7, 1, 0],
  };
  const marker = (id: string, key: string, ledger: number, name: string): Marker => ({ id, ledger, name, number: String(ledger), emphasis: emphasis[key] as readonly number[] });
  const markers: Marker[] = [
    ...arming.map((a, i) => marker(`armed-${a.id}`, 'armed', armLedgers[i] as number, `${shortName(a.key)} ${STORY_WORDS.markers.armed}`)),
    marker('pump', 'pump', pump.ledger, STORY_WORDS.markers.pump),
    ...(alarmLedger === undefined ? [] : [marker('alarm', 'alarm', alarmLedger, STORY_WORDS.markers.alarm)]),
    marker('exits', 'exits', exitLedger, STORY_WORDS.markers.exits),
    marker('accepted', 'accepted', w, STORY_WORDS.markers.accepted),
    marker('borrow', 'borrow', borrow.ledger, STORY_WORDS.markers.borrow),
  ];
  const secondsText = (n: number): string => `${f(n)} seconds`;
  const spans: Span[] = [
    { id: 'gap', from: exitLedger, to: w, text: `${led(gap)}, about ${secondsText(gap * SECONDS_PER_LEDGER)}`, shown: [0, 0, 0, 0, 1, 0, 0] },
    { id: 'window', from: w, to: window.borrowLedger, text: `${count} ledger${window.ledgers === 1 ? '' : 's'}, about ${secondsText(window.seconds)}`, shown: [0, 0, 0, 0, 0, 1, 0] },
  ];
  const bars: Kept[] = [
    ...arming.map((a): Kept => ({ name: a.name, filled: filledOf(a.wallet?.returned, a.wallet?.supplied), amount: money(a.wallet?.returned as string) })),
    { name: walletName(unarmed.wallet), filled: filledOf(unarmed.returned, unarmed.supplied), amount: money(unarmed.returned) },
  ];
  const overview: [number, number] = [first, last + 1];
  const timeline: Timeline = {
    first,
    last,
    markers,
    spans,
    kept: bars,
    views: [overview, overview, [pump.ledger - 4, borrow.ledger + 4], [pump.ledger - 2, exitLedger + 4], [exitLedger - 1, w + 2], [w - 2, window.borrowLedger + 2], overview],
    lit: [undefined, undefined, { from: pump.ledger, to: borrow.ledger }, { from: pump.ledger, to: exitLedger }, { from: exitLedger + 1, to: w - 1 }, { from: w, to: w }, undefined],
    alarm: alarmLedger === undefined ? undefined : { ledger: alarmLedger, slot: 3 },
    window: { ledger: w, slot: 4 },
  };
  return {
    label: STORY_WORDS.label,
    sub: `Run ${f(replay.run)}`,
    steps,
    scope: `${STORY_WORDS.scopeLead} ${STORY_WORDS.scopeTail}`,
    links: { all: { text: STORY_WORDS.allLink, href: '/rescue' } },
    timeline,
    slots: steps.length + 1,
    figures,
  };
}

/** How many of the bar's squares are filled for what a wallet got back of what it put in (one in twenty is the finest it says). */
export function filledOf(returned: string | undefined, supplied: string | undefined): number {
  if (returned === undefined || supplied === undefined) return 0;
  const put = BigInt(supplied);
  if (put <= 0n) return 0;
  return Math.max(0, Math.min(KEPT_SQUARES, Number((BigInt(returned) * BigInt(KEPT_SQUARES) * 2n + put) / (put * 2n))));
}
