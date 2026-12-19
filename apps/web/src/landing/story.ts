// The landing's replay section, worked out from the committed replay record and nothing else: six steps of the attack part of the recorded run, each
// a title and a few sentences, and the timeline they are drawn on. Every figure in the text is taken from the record (a ledger, an amount, a count of
// ledgers between two of them) and put into a sentence whose own words hold no digit (a test checks that). When the record lacks something a
// step needs, there is no story at all: a section that says less than the record is not shown half.
import { ledgersText } from '@astro/chain';
import type { PublicExit, PublicReplay, PublicStep, PublicWallet } from '@astro/chain/replay';
import { percentText, unitsText } from '@astro/chain/replay-text';
import { horizonTxUrl } from '@astro/chain/replay-check';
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
  readonly links: { readonly all: { readonly text: string; readonly href: string }; readonly check: { readonly text: string; readonly href: string } };
  readonly timeline: Timeline;
  /** every figure the text holds, as written (the test removes them and finds no digit left) */
  readonly figures: readonly string[];
}

/** The words of the section that hold no figure; the figures come from the record. */
export const STORY_WORDS = {
  label: 'The recorded rescue',
  allLink: 'Every ledger, every transaction',
  checkLink: 'Check it yourself',
  scopeLead: 'A staged replay on our own practice pool, on the test network.',
  scopeTail: 'Every figure above is read from the recorded run.',
  markers: { armed: 'armed', pump: 'pump', alarm: 'alarm readable', exits: 'bot exits', accepted: 'price accepted', borrow: 'borrow' },
  gapSpan: 'between the exits and the price',
} as const;

/** An amount for a sentence: whole units to two decimals, the decimals dropped when they are zero. */
export const amountText = (stroops: string): string => unitsText(stroops).replace(/\.00$/, '');
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const upper = (id: string): string => id.toUpperCase();

/** The wallets named in a sentence: "W", "W and W2", "W, W2 and W4". */
export function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] as string}`;
}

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
  const arming = armedIds.map((id) => ({ id, name: upper(id), step: stepOf(replay, `arm-${id}`), wallet: walletOf(replay, id) }));
  const unarmed = replay.wallets.find((w) => w.role === 'unarmed');
  if (arming.some((a) => a.step === undefined || a.wallet === undefined) || unarmed === undefined) return undefined;
  const alarmNumber = exits[0]?.alarm;
  const seen = exits.map((e) => e.alarmSeenLedger).filter((v): v is number => v !== undefined);
  const reads = exits.map((e) => e.deltaFromRead).filter((v): v is number => v !== undefined);
  const horizon = horizonTxUrl(exits[0]?.tx ?? '');
  if (alarmNumber === undefined || alarmNumber < 0 || horizon === undefined) return undefined;
  const borrowed = borrow.numbers.borrowed;
  const withdrawable = borrow.numbers.withdrawable;
  if (typeof borrowed !== 'string' || typeof withdrawable !== 'string') return undefined;
  const uSteps = replay.exits.filter((e) => e.wallet.toLowerCase() === unarmed.wallet.toLowerCase() && e.by === 'owner' && e.ledger !== undefined);
  const uFirst = uSteps.find((e) => e.ledger !== undefined && e.ledger > window.borrowLedger);
  const uLast = uSteps.length > 1 ? uSteps[uSteps.length - 1] : undefined;
  if (uFirst === undefined || uLast === undefined || uFirst === uLast) return undefined;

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
  const gap = window.acceptedLedger - exitLedger;
  const sinceRead = reads.length > 0 && reads.every((r) => r === reads[0]) ? (reads[0] as number) : undefined;
  const sinceReadText = sinceRead === undefined ? '' : `: ${led(sinceRead)} later, about ${f(sinceRead * SECONDS_PER_LEDGER)} seconds, and ${led(exitLedger - pump.ledger)} after the pump`;
  const utilisation = num(borrow.numbers.utilizationPercent);
  const count = countWord(window.ledgers);
  const armLedgers = arming.map((a) => a.step?.ledger as number);

  const steps: StoryStep[] = [
    {
      id: 'armed',
      title: `${capital(countWord(arming.length))} wallet${arming.length === 1 ? '' : 's'} armed. One did not.`,
      text: `${listOf(names)} ${same ? `each put in ${money(supplied[0] as string)} and ` : ''}armed the exit rule: ${listOf(arming.map((a) => `${a.name} at ledger ${f(a.step?.ledger as number)}`))}. ${unarmed.wallet} put in ${money(unarmed.supplied)} too, at ledger ${f(baseU.ledger)}, and did not arm.`,
    },
    {
      id: 'pump',
      title: 'A thin market is pumped.',
      text: `At ledger ${f(pump.ledger)} the attacker pumped ${asset ?? 'the collateral'}${level === undefined ? '' : ` to ${f(level)}`} on a thin market of ours. The pool did not take that price until ledger ${f(window.acceptedLedger)}, ${led(window.acceptedLedger - pump.ledger)} later.`,
    },
    {
      id: 'bot',
      title: 'The alarm trips. The bot moves.',
      text: `The exit alarm, alarm ${f(alarmNumber)} (no usable price), was first read at ledger ${f(Math.min(...(seen.length > 0 ? seen : [exitLedger])))}. The bot's exits for ${listOf(names)} landed at ledger ${f(exitLedger)}${sinceReadText === '' ? `, ${led(exitLedger - pump.ledger)} after the pump` : sinceReadText}.`,
    },
    {
      id: 'accepted',
      title: 'The pool accepts the price.',
      text: `At ledger ${f(window.acceptedLedger)} the pool took the pumped price as its own: ${led(gap)} after the bot's exits, about ${f(gap * SECONDS_PER_LEDGER)} seconds. ${listOf(names)} ${names.length === 1 ? 'was' : 'were'} already out.`,
    },
    {
      id: 'borrow',
      title: `${capital(count)} ledger${window.ledgers === 1 ? '' : 's'} later, the borrow.`,
      text: `At ledger ${f(borrow.ledger)} the attacker borrowed ${money(borrowed)}, as much as the pool allowed${utilisation === undefined ? '' : `, which left it ${f(percentText(utilisation))} percent lent out`}. From then on the most a withdrawal could take was ${money(withdrawable)}, armed or not.`,
    },
    {
      id: 'kept',
      title: 'What each wallet kept.',
      text: `${listOf(names)} ${names.length === 1 ? 'took' : 'each took'} out ${money(arming[0]?.wallet?.returned ?? '0')} at ledger ${f(exitLedger)}, before the borrow. ${unarmed.wallet}, who had not armed, took out ${money(uFirst.returned)} at ledger ${f(uFirst.ledger as number)}, then the rest it could get at the end of the run: ${f(amountText(unarmed.returned))} of its ${f(amountText(unarmed.supplied))} in all, and ${f(amountText(unarmed.lost))} lost.`,
    },
  ];

  // the timeline
  const armedAt = arming.map((a, i) => ({ a, ledger: armLedgers[i] as number }));
  const first = Math.min(...armLedgers) - 3;
  const last = borrow.ledger + 3;
  const alarmLedger = seen.length > 0 ? Math.min(...seen) : undefined;
  const markers: Marker[] = [
    ...armedAt.map(({ a, ledger }, i): Marker => ({ id: `armed-${a.id}`, ledger, name: `${a.name} ${STORY_WORDS.markers.armed}`, number: String(ledger), tier: i % 2 === 0 ? 'up' : 'down', accent: false })),
    { id: 'pump', ledger: pump.ledger, name: STORY_WORDS.markers.pump, number: String(pump.ledger), tier: 'up', accent: false },
    ...(alarmLedger === undefined ? [] : [{ id: 'alarm', ledger: alarmLedger, name: STORY_WORDS.markers.alarm, number: String(alarmLedger), tier: 'down' as const, accent: true }]),
    { id: 'exits', ledger: exitLedger, name: STORY_WORDS.markers.exits, number: String(exitLedger), tier: 'up', accent: false },
    { id: 'accepted', ledger: window.acceptedLedger, name: STORY_WORDS.markers.accepted, number: String(window.acceptedLedger), tier: 'up', accent: false },
    { id: 'borrow', ledger: borrow.ledger, name: STORY_WORDS.markers.borrow, number: String(borrow.ledger), tier: 'down', accent: false },
  ];
  const spans: Span[] = [
    { id: 'gap', from: exitLedger, to: window.acceptedLedger, text: `${ledgersText(gap)}, about ${gap * SECONDS_PER_LEDGER} seconds` },
    { id: 'window', from: window.acceptedLedger, to: window.borrowLedger, text: `${count} ledger${window.ledgers === 1 ? '' : 's'}, about ${window.seconds} seconds` },
  ];
  const bars: Kept[] = [
    ...arming.map((a): Kept => ({ name: a.name, filled: filledOf(a.wallet?.returned, a.wallet?.supplied) })),
    { name: unarmed.wallet, filled: filledOf(unarmed.returned, unarmed.supplied) },
  ];
  const w = window.acceptedLedger;
  const views: [number, number][] = [
    [first, last + 1],
    [pump.ledger - 4, borrow.ledger + 4],
    [pump.ledger - 2, exitLedger + 4],
    [exitLedger - 1, w + 2],
    [w - 2, window.borrowLedger + 2],
    [first, last + 1],
  ];
  const timeline: Timeline = {
    first,
    last,
    markers,
    spans,
    kept: bars,
    views,
    focus: [undefined, { from: pump.ledger, to: borrow.ledger }, { from: pump.ledger, to: exitLedger }, { from: exitLedger + 1, to: w - 1 }, { from: w, to: w }, undefined],
    alarmLedger,
    windowLedger: w,
  };
  const label = STORY_WORDS.label;
  return {
    label,
    sub: `Run ${replay.run} on our practice pool, test network`,
    steps,
    scope: `${STORY_WORDS.scopeLead} ${STORY_WORDS.scopeTail}`,
    links: { all: { text: STORY_WORDS.allLink, href: '/replay' }, check: { text: STORY_WORDS.checkLink, href: horizon } },
    timeline,
    figures: [...figures, String(replay.run)],
  };
}

/** How many of the bar's squares are filled for what a wallet got back of what it put in (one in twenty is the finest it says). */
export function filledOf(returned: string | undefined, supplied: string | undefined): number {
  if (returned === undefined || supplied === undefined) return 0;
  const put = BigInt(supplied);
  if (put <= 0n) return 0;
  return Math.max(0, Math.min(KEPT_SQUARES, Number((BigInt(returned) * BigInt(KEPT_SQUARES) * 2n + put) / (put * 2n))));
}
