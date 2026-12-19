// The landing's live strip ("is it alive right now"): its words, and the pure logic that turns what /api/board answers into what the strip shows. Nothing here
// touches the page or the network. The rule that runs through it: a ledger is drawn only if this page actually read it (or, for an exit, the chain's own event
// says so); a read that does not come back is said in words and never replaces the last good one; nothing stale is shown as current.
import type { BoardExit, BoardReport } from '@astro/chain';
import { phase } from './trust-math.ts';
import type { MarkedHeading } from './trust.ts';

export interface Live {
  readonly label: string;
  readonly headingParts: MarkedHeading;
  readonly intro: string;
  readonly facts: { readonly bot: string; readonly pools: string; readonly exit: string };
  readonly waiting: string;
  readonly noScript: string;
  readonly neverRead: string;
  readonly link: { readonly text: string; readonly href: string };
}

export const LIVE: Live = {
  label: 'Live',
  headingParts: { before: 'Is the bot ', mark: 'watching', after: '?', text: 'Is the bot watching?' },
  intro: 'Read from the chain while you are here: each square is a ledger this page has looked at.',
  facts: { bot: "The bot's last look", pools: 'The pools, now', exit: 'The newest exit' },
  waiting: 'Not read yet.',
  noScript: 'This strip is read from the chain by the page\'s script, which is off here. It shows nothing rather than a number that may be old.',
  neverRead: 'Could not be read. Nothing has come back yet.',
  link: { text: 'Read the whole live board', href: '#live-board' },
};

/** How often the page asks: the board's own cache lives 20 seconds, so asking faster would only be shown the same read. */
export const POLL_MS = 20_000;
/** Ledgers shown across the row (about five minutes at one ledger in five seconds). */
export const WINDOW = 60;
/** Reads kept: more than the window can hold. */
export const MAX_LOOKS = 40;
/** Ledgers kept just past the left edge of the row, so that a square slides out of view instead of vanishing. */
export const MARGIN = 10;

type Answer = BoardReport & { ledger: number };

/** A read that came back whole enough to use: a ledger, the stacks and the bot. The route answers without a ledger when the network did not answer. */
export function isGoodRead(x: unknown): x is Answer {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Partial<BoardReport>;
  return typeof r.ledger === 'number' && Number.isInteger(r.ledger) && r.ledger > 0 && Array.isArray(r.stacks) && r.stacks.length > 0 && typeof r.bot === 'object' && r.bot !== null;
}

export interface LiveState {
  /** The ledgers this page read, oldest first. */
  looks: readonly number[];
  /** The last good answer. */
  report?: Answer;
  /** `waiting`: nothing asked yet. `ok`: the last ask came back. `failed`: the last ask did not (the last good read, if any, is still `report`). */
  status: 'waiting' | 'ok' | 'failed';
  /** Asks in a row that did not come back. */
  failures: number;
}

export const WAITING: LiveState = { looks: [], status: 'waiting', failures: 0 };

/**
 * Folds one answer (or its failure) into the state. A new ledger adds one square, however many ledgers it jumped: nothing is drawn between reads. An answer for
 * a ledger already seen adds none; an answer older than one already seen (a cached copy) changes nothing but the status.
 */
export function applyRead(state: LiveState, answer: unknown): LiveState {
  if (!isGoodRead(answer)) return { ...state, status: 'failed', failures: state.failures + 1 };
  const last = state.looks[state.looks.length - 1];
  const looks = last === undefined || answer.ledger > last ? [...state.looks, answer.ledger].slice(-MAX_LOOKS) : state.looks;
  const report = last !== undefined && answer.ledger < last ? state.report : answer;
  return { looks, ...(report !== undefined ? { report } : {}), status: 'ok', failures: 0 };
}

export interface RowSquare {
  ledger: number;
  /** Where on the row, 0 (the oldest ledger in view) to 1 (the newest). */
  x: number;
  /** How many ledgers after the read before it (0 for the first read of the visit). */
  jump: number;
  latest: boolean;
}
export interface RowExit {
  ledger: number;
  x: number;
  alarm: number;
  label: string;
  tx?: string;
}
export interface Row {
  from: number;
  to: number;
  squares: RowSquare[];
  exits: RowExit[];
}

/** The row: the last `WINDOW` ledgers up to the newest read, the squares for the reads in it, and every recent exit whose ledger falls inside. Both reach `MARGIN` ledgers past the left edge (x below 0: out of view). */
export function rowOf(looks: readonly number[], exits: readonly BoardExit[] | undefined): Row | undefined {
  const to = looks[looks.length - 1];
  if (to === undefined) return undefined;
  const from = to - WINDOW;
  const at = (ledger: number): number => (ledger - from) / WINDOW;
  const squares = looks.flatMap((ledger, i) => (ledger < from - MARGIN ? [] : [{ ledger, x: at(ledger), jump: i === 0 ? 0 : ledger - (looks[i - 1] as number), latest: ledger === to }]));
  const inside = (exits ?? []).filter((e) => e.ledger >= from - MARGIN && e.ledger <= to).sort((a, b) => a.ledger - b.ledger);
  return {
    from,
    to,
    squares,
    exits: inside.map((e) => ({ ledger: e.ledger, x: at(e.ledger), alarm: e.alarm, label: `exit, alarm ${e.alarm}`, ...(e.tx !== undefined ? { tx: e.tx } : {}) })),
  };
}

// ---- words and states of the three facts

export type FactState = 'quiet' | 'alarm' | 'unread';
export interface Fact {
  state: FactState;
  text: string;
}

export const ledgerText = (n: number): string => n.toLocaleString('en-US');
export const ledgersAgo = (n: number): string => `${ledgerText(n)} ${n === 1 ? 'ledger' : 'ledgers'} ago`;
const stackName = (id: string): string => (id === 'stack1' ? 'Stack 1' : id === 'stack2' ? 'Stack 2' : id);

/** The bot's last look, from the board's sentence ("... it last looked 7 ledgers ago ..."; a test pins the board's wording to this reader). */
export function botFact(bot: BoardReport['bot']): Fact {
  if (bot.state === 'unknown') return { state: 'unread', text: 'Could not be read. It may read on the next refresh.' };
  if (bot.state === 'bad') return { state: 'alarm', text: `${bot.text.replace(/^Exit bot: /, '').replace(/^./, (c) => c.toUpperCase())}` };
  const m = /it last looked (\d+) ledgers? ago/.exec(bot.text);
  return m === null ? { state: 'unread', text: 'Could not be read: the answer was not in the form this page knows.' } : { state: 'quiet', text: `Last looked ${ledgersAgo(Number(m[1]))}. It is running.` };
}

/** One line per stack: quiet, or which alarm conditions are on, or which could not be read or are not judged. Alarms that do not apply are left out. */
export function poolFacts(stacks: BoardReport['stacks']): (Fact & { name: string })[] {
  return stacks.map((stack) => {
    const name = stackName(stack.id);
    const live = stack.conditions.filter((c) => c.state !== 'na');
    const on = live.filter((c) => c.state === 'on');
    const unknown = live.filter((c) => c.state === 'unknown');
    if (on.length > 0) return { name, state: 'alarm', text: `${on.map((c) => `alarm ${c.alarm} is on`).join(', ')}${unknown.length > 0 ? `; ${unknown.map(unknownText).join(', ')}` : ''}` };
    if (live.length === 0) return { name, state: 'unread', text: 'Could not be read.' };
    if (unknown.length > 0) return { name, state: 'unread', text: `${live.length - unknown.length === 0 ? '' : 'the rest quiet; '}${unknown.map(unknownText).join(', ')}` };
    return { name, state: 'quiet', text: 'quiet' };
  });
}
const unknownText = (c: { alarm: number; tag: string }): string => `alarm ${c.alarm} ${c.tag === 'not judged' ? 'not judged' : 'could not be read'}`;

/** The newest exit the board lists, by its ledger, how long ago in ledgers, and its transaction. */
export function newestExit(report: Answer): { fact: Fact; exit?: BoardExit } {
  if (report.exits === undefined) return { fact: { state: 'unread', text: 'Could not be read: the events did not come back.' } };
  const newest = [...report.exits.items].sort((a, b) => b.ledger - a.ledger)[0];
  if (newest === undefined) return { fact: { state: 'quiet', text: report.exits.text } };
  return { exit: newest, fact: { state: 'quiet', text: `${stackName(newest.stack)}, under alarm ${newest.alarm}, ${ledgersAgo(Math.max(0, report.ledger - newest.ledger))}.` } };
}

/** What sits above the row: the number, and the words that say how current it is. */
export function headline(state: LiveState): { number?: string; caption: string; stale: boolean } {
  if (state.report === undefined) return { caption: state.status === 'failed' ? LIVE.neverRead : LIVE.waiting, stale: state.status === 'failed' };
  const ledger = ledgerText(state.report.ledger);
  if (state.status === 'failed') return { number: ledger, caption: `The latest read did not come back. Last good read: ledger ${ledger}.`, stale: true };
  return { number: ledger, caption: 'The newest ledger this page has read.', stale: false };
}

// ---- the strip's reveal, as a function of where it is on the screen

export const LIVE_RISE = 16;
/** One part (the panel, a fact, the link) from its own progress. */
export const partState = (p: number): number => phase(p, 0, 0.6);
