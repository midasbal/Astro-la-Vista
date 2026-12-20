// The /rescue page's pure parts: the outcome (who got out, who lost what, the window), the cast, the timeline ledger by ledger, the exits and the wallets as records. Nothing is
// invented here: every word that states a fact about the run comes from the committed record through the one text builder (@astro/chain/replay-text), and every figure of the outcome
// is the landing's own (landing/story.ts, landing/facts.ts), so the two pages agree number for number (scripts/test/replay-page.test.ts checks it).
import type { PublicReplay, PublicStep } from '@astro/chain/replay';
import { replayFraming } from '@astro/chain/replay-check';
import { GROUPS, buildReplayView, clockText, stepFacts, txHref } from '@astro/chain/replay-text';
import type { Piece, ReplayView } from '@astro/chain/replay-text';
import type { StatView, Tone } from './app-types.ts';
import { tidy } from '../lib/numbers.ts';
import { plainDeep, plainNames, walletName } from '../lib/wallet-names.ts';
import { windowFacts } from './facts.ts';
import { amountText, lentSymbol, listOf } from './story.ts';
import type { MarkedHeading } from './trust.ts';

/** The text builder's view of the record with the wallets' plain names in every sentence and row (the record keeps its keys; a visitor never sees them). */
export function replayView(data: PublicReplay): ReplayView {
  const view = plainDeep(buildReplayView(data));
  // the first use of "alarm" on the page says what kind: the record's own sentence says only "Alarm 0 means no alarm"
  return { ...view, about: view.about.map((line) => line.replace('Alarm 0 means no alarm.', 'An exit alarm is what the exit rule waits for; alarm 0 means no alarm.')) };
}

export const REPLAY_PAGE = {
  label: 'The recorded rescue',
  headingParts: { before: 'The ', mark: 'recorded', after: ' rescue.', text: 'The recorded rescue.' } satisfies MarkedHeading,
  heading: 'The recorded rescue.',
  notPublished: { lead: 'A staged rerun of the pattern behind the February lending-pool losses, on a practice pool of our own with our own tokens and our own small market, on the test network only.', note: 'The replay has not been published yet.' },
  outcome: { label: 'The outcome', waiting: 'The record has no outcome to show.' },
  cast: {
    id: 'cast',
    label: 'Who is who',
    title: 'The people in it',
    lead: 'Every wallet and account in the replay is ours, on our own practice pool. Three wallets are armed (A, B and C) and one is not; the others are accounts that play a part.',
    terms: {
      title: 'Words you will meet',
      items: [
        { term: 'Armed', text: 'The wallet has an exit rule: while an alarm is on, anyone may send its supply from the pool back to the wallet, and nowhere else.' },
        { term: 'Alarm', text: 'A condition the exit rule watches. Alarm 3 means a price the pool needs is missing; alarm 0 means no alarm.' },
        { term: 'Backstop', text: "The pool's insurance cover. When a loan goes bad it is used first, and what it cannot cover goes to the pool's suppliers." },
        { term: 'Auction', text: "A sale of a borrower's collateral to repay a loan that went bad. A filler is whoever takes it on." },
      ],
    },
  },
  timeline: {
    id: 'timeline',
    label: 'Every step',
    title: 'Ledger by ledger',
    lead: 'Each step carries the ledger it landed in and its time. A green mark is an exit; a crimson mark is the attacker moving or an alarm flashing; no mark is setup or clean-up.',
    sender: 'The record names who sent a transaction only for the exits. The other steps are the staged setup and attack, run by our replay script.',
    groups: {
      'The setup': 'The practice pool is filled: a lender supplies the cash, the unarmed wallet and Armed wallet C supply too (Armed wallet C arms), and the filler supplies collateral.',
      'The quiet borrower (B1) and the false alarm': "A borrower's market falls. The price feed gives no price for a moment, which sets off alarm 3 for Armed wallet C: the bot exits it, nothing is lost, and it is a false alarm. The rest is a liquidation and its clean-up.",
      'The attack': 'Armed wallets A and B arm. The attacker puts up collateral and pumps a thin market, the alarm trips, the bot exits both, the pool accepts the price, and the attacker borrows.',
      'The aftermath': 'The attacker sells back and is liquidated. The auction leaves bad debt, which goes to the backstop and then to suppliers, and the keeper reads the alarms that follow.',
      'The closing steps': 'The replay settles up and each wallet takes out what it can.',
    } as Readonly<Record<string, string>>,
  },
  exits: { id: 'exits', label: 'Who sent the exits', title: 'The exits, one by one', lead: 'An exit sends a wallet\'s supply from the pool back to the wallet. These are all of them in this run, with the ledger each landed in.' },
  wallets: { id: 'wallets', label: 'The wallets', title: 'What each wallet ended with', lead: 'Supplied, returned and lost, in practice USDC. Each name opens that wallet\'s status page, read from the chain now.' },
  limits: { id: 'limits', label: 'Limits', title: 'What this does not show' },
  closing: { label: 'Where next', links: [{ text: 'Check a wallet', href: '/check' }, { text: 'See the live board', href: '/live' }, { text: 'Try it yourself', href: '/wallet' }] },
} as const;

const upper = (id: string): string => id.toUpperCase();

export interface Outcome {
  /** the one sentence that answers "who got out and who lost": its tone is the exit's (back) */
  readonly verdict: string;
  readonly stats: readonly StatView[];
  /** the landing's own sentence on the window and the lead (replayFraming), and the record's own sentence on the window (view.window) */
  readonly framing: string | undefined;
  readonly window: string | undefined;
}

/**
 * Who got out, who lost what, the window. "Armed wallets" are the ones the bot exited between the manipulation and the pool accepting the price, which is how the landing counts them; a
 * wallet the bot exited earlier, for a false alarm, is in the exits and the wallets but not in this sentence. Undefined when the record lacks what a sentence needs.
 */
export function buildOutcome(data: PublicReplay, view: ReplayView = replayView(data)): Outcome | undefined {
  const window = data.window;
  const facts = windowFacts(data);
  const pump = data.steps.find((s) => s.id === 'pump');
  const unarmed = data.wallets.find((w) => w.role === 'unarmed');
  if (window === undefined || facts === undefined || pump === undefined || unarmed === undefined) return undefined;
  const inWindow = data.exits.filter((e) => e.by === 'bot' && e.ledger !== undefined && e.tx !== undefined && e.ledger >= pump.ledger && e.ledger <= window.acceptedLedger);
  if (inWindow.length === 0) return undefined;
  const names = [...new Set(inWindow.map((e) => upper(e.wallet)))];
  const wallets = names.map((n) => data.wallets.find((w) => upper(w.wallet) === n));
  const returned = wallets[0]?.returned;
  const same = returned !== undefined && wallets.every((w) => w?.returned === returned);
  const symbol = lentSymbol(data);
  // the first amount on the page names the token in words; after that the symbol is enough
  let named = false;
  const money = (stroops: string): string => {
    const unit = symbol === undefined ? '' : !named && symbol === 'PUSDC' ? ' practice USDC (PUSDC)' : ` ${symbol}`;
    named = true;
    return `${amountText(stroops)}${unit}`;
  };
  const botExits = data.exits.filter((e) => e.by === 'bot').length;
  const strangerExits = data.exits.filter((e) => e.by !== 'owner').length;
  const who = `${listOf(names.map(walletName))} ${names.length === 1 ? 'was' : 'were'}`;
  const una = walletName(unarmed.wallet).toLowerCase();
  const lostPart = `The ${una}, which had not armed, lost ${money(unarmed.lost)}.`;
  const stats: StatView[] = [
    {
      id: 'armed',
      label: 'Armed wallets out in time',
      value: String(names.length),
      unit: names.length === 1 ? 'wallet' : 'wallets',
      state: 'back',
      text: `${listOf(names.map(walletName))} left the pool before the borrow${same && returned !== undefined ? `, each with ${money(returned)}` : ''}`,
    },
    {
      id: 'lost',
      label: `Lost by the ${una}`,
      value: amountText(unarmed.lost),
      ...(symbol !== undefined ? { unit: symbol } : {}),
      state: 'alarm',
      text: `The ${una} put in ${money(unarmed.supplied)} and got ${money(unarmed.returned)} back`,
    },
    { id: 'window', label: 'The window', value: String(facts.ledgers), unit: facts.ledgers === 1 ? 'ledger' : 'ledgers', state: 'none', text: `about ${facts.seconds} seconds from the pool accepting the price to the borrow` },
    {
      id: 'bot',
      label: 'Exits sent by the bot',
      value: String(botExits),
      unit: `of ${strangerExits}`,
      state: 'back',
      text: botExits === strangerExits ? 'The script waited and had to send none itself' : `${strangerExits - botExits} sent by the replay script`,
    },
  ];
  return { verdict: `${who} out before the borrow. ${lostPart}`, stats, framing: replayFraming(data), window: view.window };
}

/** The "who is who" line where the names first appear on the page: which wallets have the exit rule and which does not, from the record's own roles. */
export function whoLine(data: PublicReplay): string {
  const armed = data.wallets.filter((w) => w.role === 'armed').map((w) => walletName(w.wallet));
  const unarmed = data.wallets.filter((w) => w.role === 'unarmed').map((w) => walletName(w.wallet).toLowerCase());
  const head = armed.length === 0 ? '' : `${listOf(armed)} ${armed.length === 1 ? 'has' : 'have'} the exit rule`;
  const tail = unarmed.length === 0 ? '' : `the ${unarmed.join(' and the ')} ${unarmed.length === 1 ? 'does' : 'do'} not`;
  return `Who is who: ${[head, tail].filter((t) => t !== '').join('; ')}. The full cast is below.`;
}

/** How the sender of an exit is said on a step: short, from the record's own `by`. */
const BY_SHORT: Record<string, string> = { bot: 'the bot', script: 'the replay script', owner: "the wallet's owner", other: 'another account', unknown: 'not found' };

export interface StepTx {
  readonly text: string;
  readonly href: string;
  /** "W's exit, sent by the bot" for a transaction that is an exit of the record; nothing for the others */
  readonly note?: string;
}
export interface StepRecord {
  readonly id: string;
  readonly ledger: number;
  readonly time: string;
  readonly title: string;
  readonly facts: readonly string[];
  readonly backstop: readonly string[];
  readonly txs: readonly StepTx[];
  readonly tone: Tone;
}
export interface GroupRecord {
  readonly title: string;
  readonly intro: string | undefined;
  readonly steps: readonly StepRecord[];
  readonly firstLedger: number;
  readonly lastLedger: number;
  /** only the attack starts open: the rest is a click away */
  readonly open: boolean;
}

/** The steps whose mark is the attacker moving, or an alarm flashing. */
const ATTACK_STEPS: readonly string[] = ['b1-flash', 'pump', 'accepted', 'borrow'];

function recordOf(step: PublicStep, data: PublicReplay): StepRecord {
  const { facts, backstop } = stepFacts(step);
  const txs: StepTx[] = step.txs.map((tx) => {
    const exit = data.exits.find((e) => e.tx === tx);
    return { text: `${tx.slice(0, 6)}...${tx.slice(-4)}`, href: txHref(tx), ...(exit !== undefined ? { note: `${walletName(exit.wallet)}'s exit, sent by ${BY_SHORT[exit.by] ?? exit.by}` } : {}) };
  });
  const isExit = step.txs.some((tx) => data.exits.some((e) => e.tx === tx && e.by !== 'owner'));
  return { id: step.id, ledger: step.ledger, time: clockText(step.time), title: plainNames(step.label), facts: facts.map(plainNames), backstop: backstop.map(plainNames), txs, tone: isExit ? 'back' : ATTACK_STEPS.includes(step.id) ? 'alarm' : 'none' };
}

/** The steps in their story groups, in the order the record has them (the same grouping the text builder uses); a step no group names joins the last group. */
export function buildTimeline(data: PublicReplay): GroupRecord[] {
  const known = new Set(GROUPS.flatMap((g) => g.ids));
  const out: { title: string; steps: StepRecord[] }[] = [];
  for (const group of GROUPS) {
    const mine = data.steps.filter((s) => group.ids.includes(s.id));
    if (mine.length > 0) out.push({ title: group.title, steps: mine.map((s) => recordOf(s, data)) });
  }
  const loose = data.steps.filter((s) => !known.has(s.id));
  if (loose.length > 0) {
    const last = out[out.length - 1];
    if (last !== undefined) last.steps.push(...loose.map((s) => recordOf(s, data)));
    else out.push({ title: 'Other steps', steps: loose.map((s) => recordOf(s, data)) });
  }
  return out.map((g) => ({
    title: g.title,
    intro: REPLAY_PAGE.timeline.groups[g.title],
    steps: g.steps,
    firstLedger: Math.min(...g.steps.map((s) => s.ledger)),
    lastLedger: Math.max(...g.steps.map((s) => s.ledger)),
    open: g.title === 'The attack',
  }));
}

const textOf = (piece: Piece | undefined): string => (piece === undefined ? '' : typeof piece === 'string' ? piece : piece.text);
const linkOf = (piece: Piece | undefined): { text: string; href: string } | undefined => (piece === undefined || typeof piece === 'string' ? undefined : piece);

export interface ExitRecord {
  readonly key: string;
  readonly name: string;
  /** the status page of the wallet, with the stack of this run */
  readonly statusHref: string | undefined;
  readonly alarm: string;
  readonly when: string;
  readonly sentBy: string;
  readonly tone: Tone;
  readonly ledger: string;
  readonly afterTrigger: string;
  readonly afterRead: string;
  readonly returned: string;
  readonly account: { text: string; href: string } | undefined;
  readonly tx: { text: string; href: string } | undefined;
}

/** The exits as records, the words taken from the text builder's own table (its columns, cell by cell), so the table and the page cannot say different things. */
export function exitRecords(data: PublicReplay, view: ReplayView, stackId: string | undefined, symbol: string | undefined): ExitRecord[] {
  return data.exits.map((exit, i) => {
    const row = view.exits.rows[i] ?? [];
    const wallet = data.wallets.find((w) => w.wallet.toLowerCase() === exit.wallet.toLowerCase());
    const address = wallet?.address;
    return {
      key: `${exit.wallet}-${exit.tx ?? i}`,
      name: textOf(row[0]),
      statusHref: address === undefined ? undefined : `/check/${address}${stackId === undefined ? '' : `?stack=${stackId}`}`,
      alarm: exit.alarm >= 0 ? `Alarm ${exit.alarm}` : 'Its own withdrawal',
      when: textOf(row[1]),
      sentBy: textOf(row[2]),
      tone: exit.by === 'owner' ? 'none' : 'back',
      ledger: textOf(row[5]),
      afterTrigger: textOf(row[6]),
      afterRead: textOf(row[7]),
      returned: `${tidy(textOf(row[8]))}${symbol === undefined ? '' : ` ${symbol}`}`,
      account: linkOf(row[3]),
      tx: linkOf(row[9]),
    };
  });
}

export interface WalletRecord {
  readonly key: string;
  readonly name: string;
  readonly role: string;
  readonly statusHref: string | undefined;
  readonly address: { text: string; href: string } | undefined;
  readonly supplied: string;
  readonly returned: string;
  readonly stillInPool: string;
  readonly lost: string;
  readonly tone: Tone;
}

export function walletRecords(data: PublicReplay, view: ReplayView, stackId: string | undefined, symbol: string | undefined): WalletRecord[] {
  const unit = symbol === undefined ? '' : ` ${symbol}`;
  return data.wallets.map((wallet, i) => {
    const row = view.wallets.rows[i] ?? [];
    const lost = BigInt(wallet.lost);
    return {
      key: wallet.wallet,
      name: textOf(row[0]),
      role: textOf(row[1]),
      statusHref: wallet.address === undefined ? undefined : `/check/${wallet.address}${stackId === undefined ? '' : `?stack=${stackId}`}`,
      address: linkOf(row[2]),
      supplied: `${tidy(textOf(row[3]))}${unit}`,
      returned: `${tidy(textOf(row[4]))}${unit}`,
      stillInPool: `${tidy(textOf(row[5]))}${unit}`,
      lost: `${tidy(textOf(row[6]))}${/^none|rounding/.test(textOf(row[6])) ? '' : unit}`,
      tone: lost > 10n ? 'alarm' : 'back',
    };
  });
}

export interface CastItem {
  readonly name: string;
  readonly text: string;
}

/** Who is who: the wallets from the record by their role, then the accounts that play a part (words that state only what the record's own step labels say). */
export function buildCast(data: PublicReplay): CastItem[] {
  const armed = data.wallets.filter((w) => w.role === 'armed').map((w) => upper(w.wallet));
  const unarmed = data.wallets.filter((w) => w.role === 'unarmed').map((w) => upper(w.wallet));
  const sentinel = armed.includes('W3') ? walletName('W3') : undefined;
  const items: CastItem[] = [];
  if (armed.length > 0) items.push({ name: listOf(armed.map(walletName)), text: `Each supplied to the pool and armed the exit rule.${sentinel !== undefined ? ` ${sentinel} is the sentinel: it supplied first, and the bot exited it for the false alarm.` : ''}` });
  if (unarmed.length > 0) items.push({ name: listOf(unarmed.map(walletName)), text: 'Supplied the same as the armed ones and did not arm, so nobody may exit it while an alarm is on.' });
  items.push(
    { name: 'The attacker', text: 'Pumps a thin market of ours, then borrows as much as the pool allows.' },
    { name: 'B1', text: "A quiet borrower. Its market falls early on, which flashes the false alarm." },
    { name: 'The filler', text: 'Takes the liquidation auctions, so that bad debt can form and be settled.' },
    { name: 'The lender', text: 'Supplies the cash the attacker later borrows.' },
  );
  return items;
}

/** The ledgers between two ledgers, for a group's summary line. */
export const spanText = (first: number, last: number, steps: number): string => `${steps} ${steps === 1 ? 'step' : 'steps'}, ${first === last ? `ledger ${first}` : `ledgers ${first} to ${last}`}`;
