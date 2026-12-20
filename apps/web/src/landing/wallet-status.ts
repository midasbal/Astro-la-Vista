// The wallet status page's pure parts (/check/<address>): which stack to show, the one sentence that answers "is this wallet protected right now", what each state means and what to do
// next, and the alarm rows. Nothing here touches the page or the network; the numbers come from the policy, the pool and the backstop (readPoolStatus) and are only worded here.
// Every sentence says what a state means and what the visitor can do about it; none shows an error code.
import { ALARMS, ALARM_2_NOTE, ALARM_3_NOTE, ALARM_6_NOTE, unservedRunText } from '@astro/chain';
import type { PoolStatus } from '@astro/wallet';
import { boardText } from '../lib/board-text.ts';
import type { Tone } from './app-types.ts';

export type StackKey = 'stack1' | 'stack2';

/** A stack named in the link (?stack=stack1 or stack2) is kept: an old link keeps its meaning. Without one, the page picks the stack where the wallet is armed or holds money. */
export const namedStack = (value: string | string[] | undefined): StackKey | undefined => {
  const one = Array.isArray(value) ? value[0] : value;
  return one === 'stack1' || one === 'stack2' ? one : undefined;
};

/** How much a stack has to say about a wallet: armed (3), money supplied (2), a wallet and nothing more (1), no wallet (0). */
export type Relevance = 0 | 1 | 2 | 3;

/** What the picking needs of a reading: the rest of a PoolStatus is not looked at. */
export type Reading = Pick<PoolStatus, 'wallet' | 'armed' | 'unservedRun' | 'position'>;

export function relevance(status: Reading, dust: bigint): Relevance {
  if (!status.wallet.exists) return 0;
  if (status.armed !== undefined || status.unservedRun !== undefined) return 3;
  if (status.position !== undefined && status.position.value >= dust) return 2;
  return 1;
}

export interface Picked {
  /** The stack shown, or undefined when no stack could be read. */
  readonly id: StackKey | undefined;
  /** True when the visitor's link named the stack (?stack=) and it was read: it is shown even if the wallet does more on the other. */
  readonly named: boolean;
  /** The other stacks where the wallet is armed or holds money, which a quiet line offers to show instead. */
  readonly others: readonly StackKey[];
}

/**
 * Which stack to show for a wallet read on every stack of the site: the one where it is armed, else the one where it holds money in the pool, else the first where a wallet
 * exists, else the first that was read. A stack named in the link is shown as named (an old link keeps its meaning). A stack that could not be read is never picked.
 */
export function pickStack(reads: readonly { id: StackKey; status?: Reading }[], dust: bigint, named?: StackKey): Picked {
  const read = reads.filter((r): r is { id: StackKey; status: Reading } => r.status !== undefined);
  if (read.length === 0) return { id: undefined, named: false, others: [] };
  const rank = (r: { status: Reading }): Relevance => relevance(r.status, dust);
  const forced = named === undefined ? undefined : read.find((r) => r.id === named);
  // the highest relevance wins; on a tie the earlier stack (Stack 1 first)
  const best = read.reduce((a, b) => (rank(b) > rank(a) ? b : a));
  const chosen = forced ?? best;
  const others = read.filter((r) => r.id !== chosen.id && rank(r) >= 2).map((r) => r.id);
  return { id: chosen.id, named: forced !== undefined, others };
}

export type AnswerKind = 'no-wallet' | 'not-armed' | 'quiet' | 'alarm' | 'exited' | 'unserved' | 'empty' | 'alarm-empty';

export interface Answer {
  readonly kind: AnswerKind;
  readonly tone: Tone;
  /** The sentence that answers the question, in large type. */
  readonly headline: string;
  /** What it means and what the visitor can do next, in plain words. */
  readonly next: string;
  /** One honest limit of the answer, when it has one. */
  readonly caveat?: string;
}

/** What the answer is read from: the status, and the newest exit the policy recorded for this wallet when there is one (read apart, so it may not be here yet). */
export interface AnswerInput {
  readonly status: Pick<PoolStatus, 'wallet' | 'armed' | 'alarm' | 'unservedRun' | 'position' | 'stack'>;
  readonly dust: bigint;
  readonly lastExit?: string | undefined;
}

/** The alarms that read prices (they can trip before anyone has borrowed) and the ones that read the pool's cash, backstop and debt (they can come after the cash is gone). */
export const EARLY = [3, 4, 5] as const;
export const LATE = [2, 6, 7] as const;

export const STATUS_WORDS = {
  /** the whole answer for a late alarm: the exit is allowed, the money may not be there */
  lateCaveat: "This alarm reads the pool's cash, its backstop or its debt, so it can come after the pool's cash is gone: the exit is allowed, but the pool may not have the money to pay it in full.",
  earlyNext: "The exit rule is doing what it is for: anyone can now send this wallet's supply back into the wallet, and our bot is built to do so within a few ledgers. The rule cannot send it anywhere else.",
  quietNext: "If an alarm goes on, anyone can send this wallet's supply back into the wallet, and our bot is built to do so within a few ledgers. The rule cannot send it anywhere else, and only while an alarm is on.",
  quietCaveat: 'Protected here means the exit exists, not that the pool is safe: the late alarms (2, 6 and 7) can come after the pool has lent out its cash.',
  notArmedNext: 'Without a rule, only the owner can move the money; nobody can step in when an alarm goes on. Arming adds a rule that lets anyone send the supply back into the wallet, and only there, while an alarm is on.',
  notArmedWhere: 'The owner arms it from the wallet page, with their passkey, when supplying.',
  notArmedEmpty: 'Nothing is supplied in the pool, so there is nothing for a rule to protect yet.',
  noWalletNext: "Check the address for a typo: a wallet made on this site starts with C and is 56 characters long. If the wallet is yours and you have not made it yet, you can make one on the wallet page.",
  emptyNext: 'There is nothing to protect right now. The owner can supply again from the wallet page; the same rule watches the new supply.',
  exitedNext: "The money is back in the wallet itself, shown below. The exit did what it is for: it moved the supply out of the pool while the alarm was on.",
  alarmEmptyNext: 'No money is supplied in the pool, so there is nothing to exit.',
} as const;

/** The sentence that answers "is this wallet protected right now, and what would happen if an alarm tripped", from the status. */
export function answerOf({ status, dust, lastExit }: AnswerInput): Answer {
  const supplied = status.position !== undefined && status.position.value >= dust;
  if (!status.wallet.exists) return { kind: 'no-wallet', tone: 'unread', headline: 'There is no wallet at this address.', next: STATUS_WORDS.noWalletNext };
  if (status.alarm === undefined && status.unservedRun !== undefined) {
    return { kind: 'unserved', tone: 'unread', headline: 'Armed, but on a pool our bot does not watch.', next: unservedRunText(status.unservedRun) };
  }
  if (status.armed === undefined || status.alarm === undefined) {
    return supplied
      ? { kind: 'not-armed', tone: 'none', headline: 'Not protected: this wallet has money in the pool and no exit rule.', next: `${STATUS_WORDS.notArmedNext} ${STATUS_WORDS.notArmedWhere}` }
      : { kind: 'not-armed', tone: 'none', headline: 'Not protected: this wallet has no exit rule.', next: `${STATUS_WORDS.notArmedEmpty} ${STATUS_WORDS.notArmedNext} ${STATUS_WORDS.notArmedWhere}` };
  }
  if (status.alarm > 0) {
    const late = (LATE as readonly number[]).includes(status.alarm);
    return supplied
      ? { kind: 'alarm', tone: 'alarm', headline: `Alarm ${status.alarm} is on. Anyone can exit this wallet now.`, next: STATUS_WORDS.earlyNext, ...(late ? { caveat: STATUS_WORDS.lateCaveat } : {}) }
      : { kind: 'alarm-empty', tone: 'alarm', headline: `Alarm ${status.alarm} is on, and nothing is supplied in the pool.`, next: STATUS_WORDS.alarmEmptyNext };
  }
  if (!supplied) {
    return lastExit !== undefined
      ? { kind: 'exited', tone: 'back', headline: 'Exited: an alarm went on and this wallet was moved out of the pool.', next: `${lastExit} ${STATUS_WORDS.exitedNext}` }
      : { kind: 'empty', tone: 'none', headline: 'The exit rule is armed, but nothing is supplied in the pool.', next: STATUS_WORDS.emptyNext };
  }
  return { kind: 'quiet', tone: 'quiet', headline: 'Protected: the exit rule is armed and no alarm is on.', next: STATUS_WORDS.quietNext, caveat: STATUS_WORDS.quietCaveat };
}

/** The note that goes with the alarm that is on (the three the policy has a longer explanation for). */
export function alarmNote(alarm: number | undefined): string | undefined {
  return alarm === 2 ? ALARM_2_NOTE : alarm === 3 ? ALARM_3_NOTE : alarm === 6 ? ALARM_6_NOTE : undefined;
}

export interface AlarmRow {
  readonly n: number;
  readonly tone: Tone;
  readonly tag: string;
  readonly text: string;
}

/**
 * The six alarms as rows. Armed and quiet: every row quiet. An alarm on: that row is on and the others say "not reported", because the policy names one alarm at a time, the
 * first it finds, and another may be on as well. No rule armed: the rows are only what each alarm means (no mark means a state), since no alarm is read for a wallet without a rule.
 */
export function alarmRows(group: readonly number[], status: Pick<PoolStatus, 'armed' | 'alarm'> | undefined): AlarmRow[] {
  const reading = status !== undefined && status.armed !== undefined && status.alarm !== undefined ? status.alarm : undefined;
  return group.map((n) => {
    const text = ALARMS[n]?.text ?? `Alarm ${n}.`;
    if (reading === undefined) return { n, tone: 'none', tag: '', text };
    if (reading === 0) return { n, tone: 'quiet', tag: 'quiet', text };
    return n === reading ? { n, tone: 'alarm', tag: 'ON', text } : { n, tone: 'none', tag: 'not reported', text };
  });
}

export const ALARM_WORDS = {
  early: { title: 'Early alarms: they read prices', text: 'Alarms 3, 4 and 5 read the prices the pool depends on. They can trip before anyone has borrowed from the pool, which is why the exit can come in time.' },
  late: { title: 'Late alarms: they read the pool', text: "Alarms 2, 6 and 7 read the pool's cash, its backstop (the pool's insurance cover) and its bad debt. They can come after the cash is gone, so the exit is allowed but the pool may not be able to pay it." },
  armedOne: 'The policy names one alarm at a time, the first it finds. Another alarm can be on as well.',
  notArmed: 'No exit rule is armed on this pool, so no alarm is read for this wallet. This is only what each alarm means.',
} as const;

/** The plain sentence for the policy's verdict on a stranger's exit now (never a number). */
export function verdictLine(verdict: { code: number; text: string }): { tone: Tone; text: string } {
  return verdict.code === 0
    ? { tone: 'alarm', text: 'An alarm is on, so the policy would let an exit through now. That is not a promise that the whole transaction will succeed.' }
    : { tone: 'quiet', text: `The policy would refuse an exit now: ${boardText(verdict.text)} That is the rule working: only the owner can move the money while no alarm is on.` };
}

/** The words of the page that are not an answer to anything: the lookup, the section titles and their leads, the links onward. */
export const STATUS_PAGE = {
  label: 'Check a wallet',
  headingParts: { before: 'Check a ', mark: 'wallet', after: '.', text: 'Check a wallet.' },
  lead: 'Paste a wallet address to see, from the chain, whether its exit rule is armed, whether an exit alarm is on, and what would happen if one went on. Test network only. Nothing here is signed.',
  lookup: {
    label: 'Wallet address',
    hint: 'It starts with C and is 56 characters long.',
    button: 'Check this wallet',
    invalid: 'That is not a wallet address. A wallet address starts with C and is 56 characters long. Check that you copied all of it, with no spaces.',
    empty: 'Paste an address first. A wallet address starts with C and is 56 characters long.',
    example: 'No address at hand? Try Armed wallet A from the recorded rescue',
  },
  what: {
    label: 'What this reads',
    title: 'What you will see',
    items: [
      'Whether the wallet has an exit rule armed, on which pool, and at what level.',
      'Whether an alarm is on for it right now, and what that alarm means.',
      'What the wallet has supplied to the pool and what it holds itself.',
      'What the network would say if a stranger sent its exit: a check, nothing is sent.',
    ],
  },
  statusHeadingParts: { before: 'Wallet ', mark: 'status', after: '.', text: 'Wallet status.' },
  statusLead: 'Read from the chain when this page opened, on every pool this site serves. Test network only. Nothing here is signed with the wallet.',
  invalidHeading: { before: 'Not a ', mark: 'wallet', after: ' address.', text: 'Not a wallet address.' },
  invalidNext: 'Check the address and try again.',
  reading: (names: readonly string[]): string => `Reading this wallet on ${names.join(' and ')} from the chain.`,
  readFailed: 'The chain could not be read just now, so nothing is known about this wallet from this page. Nothing was changed. Wait a minute, then press Refresh to try again.',
  partFailed: (name: string): string => `${name} could not be read just now, so this answer may leave something out. Wait a minute, then press Refresh to read it again.`,
  alsoOn: (name: string): string => `This wallet is also armed or holds money on ${name}.`,
  noneOn: 'This wallet is not armed and holds no money on any pool this site serves.',
  rule: { id: 'rule', label: 'The exit rule', title: 'The rule on this wallet', lead: 'An exit rule is a rule on the wallet that lets anyone send its supply from a pool back into the wallet while an alarm is on, and nowhere else.' },
  alarms: { id: 'alarms', label: 'The alarms', title: 'What would set it off', lead: 'An alarm is a condition the exit rule watches. While none is on, only the owner can move the money.' },
  money: { id: 'money', label: 'The money', title: 'What the wallet holds', lead: 'What it has supplied to the pool (it earns interest there) and what it holds in the wallet itself.' },
  prices: { title: 'Prices the rule watches', text: "These are the pool's reserves that count as collateral, plus the one supplied. A move in any of them can set an alarm off." },
  stranger: { id: 'stranger', label: 'The stranger check', title: 'Could a stranger exit it now?', lead: 'If an alarm is on, anyone may send the exit. This asks the network whether it would accept one today. Nothing is sent.' },
  practice: { id: 'practice', label: 'Practice', title: 'Trip an alarm yourself', lead: "These buttons are sent by a practice account of this site, not by your wallet. They move the practice price so that an alarm can go on and you can watch the exit." },
  closing: { label: 'Where next', links: [{ text: 'See the live board', href: '/live' }, { text: 'Watch the recorded rescue', href: '/rescue' }, { text: 'Enter the app (for the owner)', href: '/wallet' }] },
} as const;

/** The wallet's state in plain words, for the facts (never the internal name). */
export const STATE_WORDS = {
  'no-wallet': 'No wallet at this address',
  created: 'Created, nothing in it yet',
  funded: 'Funded, nothing supplied to the pool',
  supplied: 'Money supplied to the pool, no exit rule',
  armed: 'Armed, no alarm is on',
  alarm: 'Armed, and an alarm is on',
} as const;

/** The four figures at the head of the answer, before anything has been read and when the read did not come back: no number is shown for either. */
export const STAT_LABELS = { rule: 'Exit rule', alarm: 'Alarm now', pool: 'In the pool', wallet: 'In the wallet' } as const;
export const STAT_WAIT = 'Not read yet.';
export const STAT_FAILED = 'Not read';

export const STACK2_NOTE = 'Stack 2 is a lab: our own copy of Blend with practice tokens, so that borrowing and an attack can be shown without touching anything real.';
