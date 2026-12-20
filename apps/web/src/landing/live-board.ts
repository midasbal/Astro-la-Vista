// The live page's pure parts: what the page says first (is anything wrong right now) from what the board and the health lines returned, and how an exit is shown as a record.
// Nothing here touches the page or the network. Every sentence about a recorded look comes from the landing's own readers (botFact, lookLine), so the words are the ones already used.
import type { BoardExit, BoardReport, HealthReport } from '@astro/chain';
import { plainLabel } from '../lib/wallet-names.ts';
import { LIVE, botFact, ledgerId, ledgerText } from './live.ts';
import type { FactState } from './live.ts';

export type Board = BoardReport & { readAt?: string };
/** What the page holds for the board: nothing asked yet, an answer, or an ask that did not come back. */
export type BoardRead = Board | 'failed' | undefined;
export type Condition = BoardReport['stacks'][number]['conditions'][number];

export const stackName = (id: string): string => (id === 'stack1' ? 'Stack 1' : id === 'stack2' ? 'Stack 2' : id);

/** A long address or hash for reading: the start and the end in the number face; the full value stays in the title and the accessible name. */
export function shortAddress(value: string, head = 8, tail = 6): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}\u2026${value.slice(-tail)}`;
}

export interface Stat {
  readonly id: 'ledger' | 'look' | 'pools' | 'alarms';
  readonly label: string;
  readonly value: string;
  /** a small word after the figure: "ledgers ago" */
  readonly unit?: string;
  readonly state: FactState;
  readonly text: string;
}
export interface Summary {
  readonly verdict: { readonly state: FactState; readonly text: string };
  readonly stats: readonly Stat[];
}

export const SUMMARY_WORDS = {
  waiting: 'Reading the chain.',
  failed: 'The board could not be read, so nothing here says whether anything is wrong. Wait a minute and try again; it reads again on its own.',
  labels: { ledger: 'Latest ledger', look: 'Last recorded look', pools: 'Pools read', alarms: 'Exit alarms on' },
} as const;

const live = (r: Board): Condition[] => r.stacks.flatMap((s) => s.conditions).filter((c) => c.state !== 'na');

/** The words for the alarms that are on: "alarm 2 in Stack 2". */
export const alarmsOn = (r: Board): string[] => r.stacks.flatMap((s) => s.conditions.filter((c) => c.state === 'on').map((c) => `alarm ${c.alarm} in ${stackName(s.id)}`));

/** The look's headline: how long ago, in ledgers (the figure and its unit), or that there is none to show. */
function lookValue(bot: BoardReport['bot']): { value: string; unit?: string } {
  const ago = /it last looked (\d+) ledgers? ago/.exec(bot.text) ?? /(\d+) ledgers? old/.exec(bot.text);
  if (bot.state === 'unknown') return { value: 'Not read' };
  if (ago === null) return { value: bot.state === 'bad' ? 'None recent' : 'Not read' };
  return { value: ledgerText(Number(ago[1])), unit: Number(ago[1]) === 1 ? 'ledger ago' : 'ledgers ago' };
}

/** The four figures the page opens with and the one plain sentence over them. Calm when it is calm; an alarm is said first. */
export function summarise(read: BoardRead): Summary {
  const label = SUMMARY_WORDS.labels;
  if (read === undefined || read === 'failed') {
    const failed = read === 'failed';
    const value = failed ? 'Not read' : LIVE.waiting;
    const text = failed ? LIVE.neverRead : '';
    return {
      verdict: { state: 'unread', text: failed ? SUMMARY_WORDS.failed : SUMMARY_WORDS.waiting },
      stats: (['ledger', 'look', 'pools', 'alarms'] as const).map((id) => ({ id, label: label[id], value, state: 'unread' as const, text })),
    };
  }
  const conditions = live(read);
  const on = conditions.filter((c) => c.state === 'on');
  const unread = conditions.filter((c) => c.state === 'unknown');
  const names = alarmsOn(read);
  const look = botFact(read.bot);
  const alarmState: FactState = on.length > 0 ? 'alarm' : unread.length > 0 ? 'unread' : 'quiet';
  const alarmText = on.length > 0 ? `${names.join(', ')}.` : unread.length > 0 ? `None on in what could be read; ${unread.length} could not be read or ${unread.length === 1 ? 'is' : 'are'} not judged.` : 'None on.';
  const verdictState: FactState = on.length > 0 ? 'alarm' : unread.length > 0 || look.state !== 'quiet' ? 'unread' : 'quiet';
  const parts: string[] = [];
  if (on.length > 0) parts.push(`${on.length === 1 ? 'An alarm is' : `${on.length} alarms are`} on: ${names.join(', ')}.`);
  else parts.push('No alarm is on' + (unread.length > 0 ? ' in what could be read.' : '.'));
  if (on.length === 0 && unread.length > 0) parts.push(`${unread.length} ${unread.length === 1 ? 'condition' : 'conditions'} not read or not judged.`);
  if (look.state === 'alarm') parts.push('The last recorded look is old: the bot may not be running.');
  else if (look.state === 'unread') parts.push('The last recorded look could not be read.');
  return {
    verdict: { state: verdictState, text: parts.join(' ') },
    stats: [
      { id: 'ledger', label: label.ledger, value: read.ledger === undefined ? 'Not read' : ledgerId(read.ledger), state: read.ledger === undefined ? 'unread' : 'quiet', text: read.ledger === undefined ? LIVE.neverRead : 'The newest ledger the board read.' },
      { id: 'look', label: label.look, ...lookValue(read.bot), state: look.state, text: look.text },
      { id: 'pools', label: label.pools, value: String(read.stacks.length), state: 'quiet', text: read.stacks.map((s) => stackName(s.id)).join(', ') + '.' },
      { id: 'alarms', label: label.alarms, value: String(on.length), state: alarmState, text: alarmText },
    ],
  };
}

export interface ExitRecord {
  readonly key: string;
  readonly stack: string;
  readonly alarm: string;
  readonly ledger: string;
  readonly who: string;
  readonly address: string;
  readonly short: string;
  readonly by: string;
  readonly text: string;
  readonly tx?: string;
}

/** An exit as a record: its own sentence, and its parts as labelled values. */
export function exitRecord(exit: BoardExit): ExitRecord {
  return {
    key: `${exit.stack}-${exit.ledger}-${exit.tx ?? ''}`,
    stack: stackName(exit.stack),
    alarm: `Alarm ${exit.alarm}`,
    ledger: ledgerId(exit.ledger),
    who: exit.label === undefined ? 'A wallet' : plainLabel(exit.label),
    address: exit.wallet,
    short: shortAddress(exit.wallet),
    by: exit.by === 'bot' ? 'The bot' : exit.by === 'other' ? 'Another account' : 'Not read',
    text: exit.text,
    ...(exit.tx !== undefined ? { tx: exit.tx } : {}),
  };
}

/** The state of a pool, said in one word for the head of its record: quiet, which alarms are on, or what could not be read. */
export function poolState(conditions: readonly Condition[]): { state: FactState; word: string } {
  const lived = conditions.filter((c) => c.state !== 'na');
  const on = lived.filter((c) => c.state === 'on');
  if (on.length > 0) return { state: 'alarm', word: on.map((c) => `alarm ${c.alarm} on`).join(', ') };
  if (lived.length === 0) return { state: 'unread', word: 'could not be read' };
  const unknown = lived.filter((c) => c.state === 'unknown');
  return unknown.length > 0 ? { state: 'unread', word: 'some not read or not judged' } : { state: 'quiet', word: 'quiet' };
}

/** A health item's state for its mark, and the word the page used for it before: fine, worth a look, NOT fine, unknown. */
export const HEALTH_STATE = { ok: 'quiet', warn: 'alarm', bad: 'alarm', unknown: 'unread' } as const;
export const HEALTH_WORD = { ok: 'fine', warn: 'worth a look', bad: 'NOT fine', unknown: 'unknown' } as const;
export type HealthRead = HealthReport | 'failed' | undefined;
