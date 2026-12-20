// The landing's live strip, "the network's heartbeat": its words, and the pure logic behind it. Nothing here touches the page or the network.
// Two reads feed it. The test network's own public node answers the newest ledger number about every 5 seconds: the row is that many ledgers (every number up to the
// newest exists, so every square is a real ledger; nothing is drawn beyond the newest number read). The board (/api/board, cached 20 seconds) answers the three facts, and
// with them the recorded looks at the pool (an exact ledger each) and the recent exits, which are marked on the row where they fall. A read that does not come back stops the row
// and says so; it never invents a ledger and never replaces the last good one.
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
  readonly key: { readonly ledger: string; readonly look: string; readonly exit: string };
  readonly now: string;
  readonly link: { readonly text: string; readonly href: string };
}

export const LIVE: Live = {
  label: 'Live',
  headingParts: { before: 'Is the bot ', mark: 'watching', after: '?', text: 'Is the bot watching?' },
  intro: 'Read from the Stellar test network while you are here: each square is one of its ledgers, with recorded looks at the pool and exits marked where they fall.',
  facts: { bot: 'The last recorded look', pools: 'The pools, now', exit: 'The newest exit' },
  waiting: 'Not read yet.',
  noScript: "This strip needs the page's script to read the network, and the script is off here. It shows nothing rather than a number that may be old.",
  neverRead: 'Could not be read. Nothing has come back yet.',
  // The sage marker is the observer's record of the Stack 1 XLM reserve. The bot writes it about every 5 minutes (BOT_LIVENESS_SEC, 300), but `observe` is open to anyone: the
  // hourly keeper writes it too, and so does the wallet page of a visitor who arms on Stack 1. So it is "a recorded look at the pool", never "a bot check-in" or a proof
  // that the bot runs.
  key: { ledger: 'Each square is a ledger of the Stellar test network, about 5 seconds.', look: 'a recorded look at the pool. The bot makes one about every 5 minutes', exit: 'an exit' },
  now: 'now',
  link: { text: 'Read the whole live board', href: '/live' },
};

/** The test network closes a ledger about every 5 seconds. */
export const LEDGER_SECONDS = 5;
/** How often the page asks the node for the newest ledger. */
export const RPC_MS = 5_000;
/** An ask that has not answered by then is a failed ask (shorter than the interval, so asks never pile up). */
export const RPC_TIMEOUT_MS = 4_000;
/** How often the page asks the board (its own cache lives 20 seconds, so asking faster would only be shown the same read). */
export const BOARD_MS = 20_000;
/** Ledgers across the row: about ten minutes on a wide screen, about four on a phone. */
export const COUNT_WIDE = 120;
export const COUNT_NARROW = 48;
/** Squares kept past the left edge, so that one slides out of view instead of vanishing. */
export const MARGIN = 6;
/** Looks kept: more than the widest row can hold. */
export const MAX_LOOKS = 60;

/** The wait before the board is asked again: its interval, doubling after each failure up to a minute. */
export const nextBoardDelay = (failures: number): number => (failures <= 0 ? BOARD_MS : Math.min(60_000, BOARD_MS * 2 ** failures));

/** The wait before the next ask: the interval after a good read, then doubling after each failure up to half a minute. */
export const nextDelay = (failures: number): number => (failures <= 0 ? RPC_MS : Math.min(30_000, RPC_MS * 2 ** failures));

/** The newest ledger from the node's JSON-RPC answer to getLatestLedger, or undefined if it is not a whole positive ledger number. */
export function parseLatest(body: unknown): number | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const result = (body as { result?: unknown }).result;
  if (typeof result !== 'object' || result === null) return undefined;
  const sequence = (result as { sequence?: unknown }).sequence;
  return typeof sequence === 'number' && Number.isInteger(sequence) && sequence > 0 ? sequence : undefined;
}

// ---- the row of ledgers

export interface BeatState {
  /** The newest ledger read; undefined until one has been. */
  newest?: number;
  /** The ledger at place 0 of the squares drawn: places never change while this stays, so a square only moves with the row. */
  base?: number;
  /** Counts the times the row was laid out afresh (the first read, a jump past the whole row, a change of width): nothing slides then. */
  epoch: number;
  /** The newest ledger when this epoch began: the squares up to it come in as a sweep, the later ones one by one. */
  epochNewest?: number;
  status: 'waiting' | 'ok' | 'failed';
  failures: number;
}

export const BEAT_WAITING: BeatState = { epoch: 0, status: 'waiting', failures: 0 };

const lay = (state: BeatState, newest: number, count: number): BeatState => ({ ...state, newest, base: newest - count - MARGIN + 1, epoch: state.epoch + 1, epochNewest: newest, status: 'ok', failures: 0 });

/**
 * Folds one answer (a ledger number, or undefined for an ask that did not come back) into the state. The first good read lays out the whole row at once. Later reads
 * move the row on by exactly the ledgers they brought, however many; a read that is the same or older (a node a little behind) changes nothing; a jump past the whole row
 * (the tab was away) lays it out afresh instead of sliding through hundreds of ledgers. A failed ask changes nothing but the status.
 */
export function applyLedger(state: BeatState, answer: number | undefined, count: number): BeatState {
  if (answer === undefined) return { ...state, status: 'failed', failures: state.failures + 1 };
  if (state.newest === undefined || state.base === undefined) return lay(state, answer, count);
  if (answer > state.newest + count) return lay(state, answer, count);
  if (answer <= state.newest) return { ...state, status: 'ok', failures: 0 };
  return { ...state, newest: answer, status: 'ok', failures: 0 };
}

/** The row laid out again for a different number of ledgers across it (the window was resized past the narrow/wide line). */
export const reframe = (state: BeatState, count: number): BeatState => (state.newest === undefined ? state : lay(state, state.newest, count));

export interface Pin {
  ledger: number;
  kind: 'look' | 'exit';
  /** Where the square is: its ledger less the base. */
  i: number;
  label: string;
  /** Where on the visible row, 0 (the oldest ledger in view) to 1 (the newest). */
  x: number;
  tx?: string;
}
export interface Square {
  ledger: number;
  i: number;
  /** 0 for the oldest ledger in view to 1 for the newest: the square's brightness follows it. */
  rank: number;
  newest: boolean;
  /** The place in the first sweep (0 for a square that arrives later). */
  sweep: number;
  kind?: 'look' | 'exit';
}
export interface BeatRow {
  count: number;
  from: number;
  to: number;
  /** How many places the row has moved from where it began: the track is this many squares to the left. */
  shift: number;
  squares: Square[];
  pins: Pin[];
}

/** The row for a state: every ledger from the oldest in view (less the margin) to the newest, and the looks and exits that fall on them. */
export function rowOf(state: BeatState, count: number, looks: readonly number[], exits: readonly BoardExit[] | undefined): BeatRow | undefined {
  const { newest, base } = state;
  if (newest === undefined || base === undefined) return undefined;
  const from = newest - count + 1;
  const first = Math.max(base, from - MARGIN);
  const at = (ledger: number): number => (count > 1 ? (ledger - from) / (count - 1) : 1);
  const kinds = new Map<number, 'look' | 'exit'>();
  for (const c of looks) kinds.set(c, 'look');
  const exitAt = new Map<number, BoardExit>();
  for (const e of exits ?? []) {
    kinds.set(e.ledger, 'exit'); // an exit wins where both fall on one ledger: it is the rarer, and the one a visitor looks for
    exitAt.set(e.ledger, e);
  }
  const epochNewest = state.epochNewest ?? newest;
  const squares: Square[] = [];
  const pins: Pin[] = [];
  for (let ledger = first; ledger <= newest; ledger++) {
    const kind = kinds.get(ledger);
    const rank = Math.min(1, Math.max(0, at(ledger)));
    squares.push({ ledger, i: ledger - base, rank, newest: ledger === newest, sweep: ledger <= epochNewest ? Math.max(0, ledger - from) : 0, ...(kind !== undefined ? { kind } : {}) });
    if (kind === undefined) continue;
    const exit = exitAt.get(ledger);
    pins.push({ ledger, kind, i: ledger - base, x: at(ledger), label: kind === 'exit' ? `exit, alarm ${exit?.alarm ?? ''}`.trim() : 'look', ...(exit?.tx !== undefined ? { tx: exit.tx } : {}) });
  }
  return { count, from, to: newest, shift: from - base, squares, pins };
}

/** The ledger of the recorded look the board names ("it last looked N ledgers ago" at the board's own ledger), or undefined. */
export function lookOf(report: BoardReport & { ledger: number }): number | undefined {
  if (report.bot.state !== 'ok') return undefined;
  const m = /it last looked (\d+) ledgers? ago/.exec(report.bot.text);
  const ago = m === null ? undefined : Number(m[1]);
  return ago === undefined || ago > report.ledger ? undefined : report.ledger - ago;
}

/** Words for the span the row covers: "10 minutes" for 120 ledgers. */
export const spanText = (count: number): string => `${Math.round((count * LEDGER_SECONDS) / 60)} minutes`;

/** What sits beside the big number: how current it is, in words. */
export function beatCaption(state: BeatState): { caption: string; stale: boolean } {
  if (state.newest === undefined) return { caption: state.status === 'failed' ? LIVE.neverRead : LIVE.waiting, stale: state.status === 'failed' };
  if (state.status === 'failed') return { caption: `The latest read did not come back. Last good ledger: ${ledgerId(state.newest)}. Wait a minute; it reads again on its own.`, stale: true };
  return { caption: "The newest ledger of the Stellar test network, from its public node.", stale: false };
}

// ---- the board: the three facts, and the looks and exits to mark

type Answer = BoardReport & { ledger: number };

/** A board answer that came back whole enough to use: a ledger, the stacks and the bot. The route answers without a ledger when the network did not answer. */
export function isGoodRead(x: unknown): x is Answer {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Partial<BoardReport>;
  return typeof r.ledger === 'number' && Number.isInteger(r.ledger) && r.ledger > 0 && Array.isArray(r.stacks) && r.stacks.length > 0 && typeof r.bot === 'object' && r.bot !== null;
}

export interface LiveState {
  /** The last good board answer. */
  report?: Answer;
  /** Every look's ledger this page has seen, oldest first. */
  looks: readonly number[];
  /** `waiting`: nothing asked yet. `ok`: the last ask came back. `failed`: it did not (the last good answer, if any, is still `report`). */
  status: 'waiting' | 'ok' | 'failed';
  failures: number;
}

export const WAITING: LiveState = { looks: [], status: 'waiting', failures: 0 };

/** Folds one board answer (or its failure) in. An answer older than the one held (a cached copy) changes nothing but the status. */
export function applyRead(state: LiveState, answer: unknown): LiveState {
  if (!isGoodRead(answer)) return { ...state, status: 'failed', failures: state.failures + 1 };
  const older = state.report !== undefined && answer.ledger < state.report.ledger;
  const look = older ? undefined : lookOf(answer);
  const looks = look === undefined || state.looks.includes(look) ? state.looks : [...state.looks, look].sort((a, b) => a - b).slice(-MAX_LOOKS);
  return { looks, ...(older ? (state.report !== undefined ? { report: state.report } : {}) : { report: answer }), status: 'ok', failures: 0 };
}

export type FactState = 'quiet' | 'alarm' | 'unread';
export interface Fact {
  state: FactState;
  text: string;
}

/** A count of ledgers is grouped like any count ("41,022 ledgers ago"). A number that names ONE ledger is an identifier and is written plain (see ledgerId). */
export const ledgerText = (n: number): string => n.toLocaleString('en-US');
/** The number of a ledger as an identifier, the way an explorer writes it: digits only ("6312114"). */
export const ledgerId = (n: number): string => String(n);
export const ledgersAgo = (n: number): string => `${ledgerText(n)} ${n === 1 ? 'ledger' : 'ledgers'} ago`;
const stackName = (id: string): string => (id === 'stack1' ? 'Stack 1' : id === 'stack2' ? 'Stack 2' : id);

/**
 * The last recorded look, from the board's sentence ("... it last looked 7 ledgers ago ..."; a test pins the board's wording to this reader). The record shows when the
 * observer last wrote the Stack 1 XLM reserve and nothing about who wrote it: the bot, the hourly keeper or a visitor's wallet page. So a recent look is said as a recent
 * look, never as "the bot is running"; an old one is said as an old one, with "may" where the record cannot say more.
 */
export function botFact(bot: BoardReport['bot']): Fact {
  if (bot.state === 'unknown') return { state: 'unread', text: 'Could not be read. It may read on the next refresh.' };
  if (bot.state === 'bad') {
    const old = /(\d+) ledgers? old/.exec(bot.text);
    return { state: 'alarm', text: old === null ? 'No look is recorded for a long while. The bot may not be running.' : `The last look was ${ledgersAgo(Number(old[1]))}, longer than the bot leaves between looks. It may not be running.` };
  }
  const m = /it last looked (\d+) ledgers? ago/.exec(bot.text);
  return m === null ? { state: 'unread', text: 'Could not be read: the answer was not in the form this page knows.' } : { state: 'quiet', text: `Recorded ${ledgersAgo(Number(m[1]))}, by whoever looked last: the bot, the keeper or a visitor.` };
}

/**
 * The same record where the page gives it in full (the board and the health lines further down). It says what the record shows: when the observer's Stack 1 XLM reserve
 * was last written, which the bot does about every 5 minutes and the hourly keeper and any visitor who arms on Stack 1 do too. So a recent look is "a sign of life, not
 * proof", and an old one "may" mean the bot is down. `ago` is the age in ledgers when the reader had one.
 */
export function lookLine(state: 'ok' | 'bad' | 'unknown', ago: number | undefined, unreadText: string): { text: string; word: string } {
  if (state === 'unknown') return { text: unreadText, word: 'could not be read' };
  if (state === 'ok' && ago !== undefined) return { text: `Last recorded look at the practice pool: ${ledgersAgo(ago)}. The bot makes one about every 5 minutes, and the keeper and visitors who arm can too, so it is a sign of life, not proof.`, word: 'recent' };
  if (ago === undefined) return { text: state === 'ok' ? unreadText : 'No look is recorded at the practice pool. The bot may not be running.', word: state === 'ok' ? 'could not be read' : 'no recent look' };
  return { text: `Last recorded look at the practice pool: ${ledgersAgo(ago)}, older than the bot leaves between looks. The bot may not be running.`, word: 'no recent look' };
}

/** The board's bot line, from its own sentence. */
export function boardLook(bot: BoardReport['bot']): { text: string; word: string } {
  const ok = /it last looked (\d+) ledgers? ago/.exec(bot.text);
  const old = /(\d+) ledgers? old/.exec(bot.text);
  const ago = ok !== null ? Number(ok[1]) : old !== null ? Number(old[1]) : undefined;
  return lookLine(bot.state, ago, bot.state === 'ok' ? 'Could not be read: the answer was not in the form this page knows.' : bot.text);
}

/** The health line of the bot, from the item's own count of ledgers. */
export function healthLook(item: { status: 'ok' | 'warn' | 'bad' | 'unknown'; text: string; ledgersAgo?: number }): { text: string; word: string } {
  return lookLine(item.status === 'ok' ? 'ok' : item.status === 'unknown' ? 'unknown' : 'bad', item.ledgersAgo, item.text);
}

const unknownText = (c: { alarm: number; tag: string }): string => `alarm ${c.alarm} ${c.tag === 'not judged' ? 'not judged' : 'could not be read'}`;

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

/** The newest exit the board lists, by its ledger, how long ago in ledgers, and its transaction. */
export function newestExit(report: Answer): { fact: Fact; exit?: BoardExit } {
  if (report.exits === undefined) return { fact: { state: 'unread', text: 'Could not be read: the events did not come back.' } };
  const newest = [...report.exits.items].sort((a, b) => b.ledger - a.ledger)[0];
  if (newest === undefined) return { fact: { state: 'quiet', text: report.exits.text } };
  return { exit: newest, fact: { state: 'quiet', text: `${stackName(newest.stack)}, under alarm ${newest.alarm}, ${ledgersAgo(Math.max(0, report.ledger - newest.ledger))}.` } };
}

// ---- the strip's reveal, as a function of where it is on the screen

export const LIVE_RISE = 16;
/** One part (a fact, the link) from its own progress. */
export const partState = (p: number): number => phase(p, 0, 0.6);
