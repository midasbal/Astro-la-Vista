// The bot's log: JSON lines with a fixed vocabulary. An event has a name from the list and fields from the list, nothing else; any
// other field is dropped, and a text that looks like a secret key is replaced. A key cannot reach a log line by being passed along.

import { describeError } from '@astro/chain';

export const EVENTS = [
  'start', 'stop', 'tick', 'alarm', 'skip-busy', 'no-source', 'budget', 'observe', 'cleared', 'nothing', 'sized', 'prepared',
  'sent', 'landed', 'refused', 'retry', 'error', 'idle', 'overflow', 'dropped', 'admitted', 'heartbeat', 'recovered', 'ticket', 'keys',
  'liveness', 'keeper', 'shutdown', 'episode', 'aside', 'cover', 'practice',
] as const;
export type EventName = (typeof EVENTS)[number];

export const FIELDS = ['stack', 'ledger', 'wallet', 'rule', 'alarm', 'asset', 'amount', 'hash', 'fee', 'ms', 'count', 'reason', 'source', 'delta', 'held', 'empty', 'run'] as const;
export type FieldName = (typeof FIELDS)[number];
export type Fields = Partial<Record<FieldName, string | number | bigint | boolean | undefined>>;

const SECRET = /S[A-Z2-7]{55}/g;
const MAX_TEXT = 200;

/** A value as it may appear in a line: bigints as text, long text cut, anything shaped like a secret key replaced. */
export function clean(value: string | number | bigint | boolean): string | number | boolean {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value.replace(SECRET, '[removed]').slice(0, MAX_TEXT);
  return value;
}

export type Sink = (line: string) => void;

export interface Logger {
  log(event: EventName, fields?: Fields): void;
}

/** `CBJKLM...XYZ`: the start and the end of an address, for a sentence. The full address stays in its own field. */
export const short = (value: string | number | bigint | boolean | undefined): string => {
  const text = String(value ?? '?');
  return text.length > 12 ? `${text.slice(0, 4)}...${text.slice(-3)}` : text;
};

const lumens = (stroops: string | number | bigint | boolean | undefined): string => {
  if (stroops === undefined) return '? lumens';
  const n = Number(stroops);
  return Number.isFinite(n) ? `${(n / 1e7).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')} lumens` : String(stroops);
};

type Clean = Record<string, string | number | boolean>;

/** "1 ledger" or "7 ledgers". */
const ledgers = (n: string | number | boolean | undefined): string => `${String(n ?? 0)} ${Number(n) === 1 ? 'ledger' : 'ledgers'}`;

const plural = (n: string | number | boolean | undefined, noun: string): string => `${String(n ?? 0)} ${noun}${Number(n) === 1 ? '' : 's'}`;

/** The reasons for dropping a wallet that are the normal course of things. */
const NORMAL_DROP = /^no longer armed/;

/** The level Railway shows: errors are errors, things the bot declined or retried are warnings, the rest is information (an exit already in flight is normal, so it is information). */
export function levelOf(event: EventName, reason?: string | number | boolean): 'info' | 'warn' | 'error' {
  if (event === 'error') return 'error';
  // a wallet that is no longer armed (its owner disarmed it) is a normal end; any other reason for dropping a wallet is worth a look
  // a keeper pass that failed, or the last lines of its output after a failure, is worth a look; a pass that ended well is information
  if (event === 'keeper') return typeof reason === 'string' && (/^output: /.test(reason) || /^pass stopped/.test(reason) || /^pass ended with exit code (?!0$)/.test(reason)) ? 'warn' : 'info';
  // the second cover: a queue put back, or noted, is information; a key that is missing or a failed check is worth a look
  // the practice price follower: a step or a wait is information; a missing key, a step it cannot take, or a stop is worth a look
  if (event === 'practice') return typeof reason === 'string' && /(could not|not stepping|PRACTICE_TRADER_SECRET)/.test(reason) ? 'warn' : 'info';
  if (event === 'cover') return typeof reason === 'string' && /^(could not|COVER2_SECRET)/.test(reason) ? 'warn' : 'info';
  if (event === 'dropped') return typeof reason === 'string' && NORMAL_DROP.test(reason) ? 'info' : 'warn';
  if (event === 'refused' || event === 'retry' || event === 'budget' || event === 'no-source' || event === 'overflow') return 'warn';
  return 'info';
}

/**
 * One plain sentence for a line, built only from what the fields mean. Railway shows this as the line's text (its field named `message`);
 * every other field stays as it is.
 */
export function describe(event: EventName, f: Clean): string {
  const on = f.stack !== undefined ? ` on ${String(f.stack)}` : '';
  const who = f.wallet !== undefined ? `wallet ${short(f.wallet)}${f.rule !== undefined ? ` rule ${String(f.rule)}` : ''}` : 'a wallet';
  const at = f.ledger !== undefined ? ` at ledger ${String(f.ledger)}` : '';
  const why = f.reason !== undefined ? `: ${String(f.reason)}` : '';
  switch (event) {
    case 'start':
      return `service started, ${String(f.count ?? 0)} wallets served${f.reason !== undefined ? ` (${String(f.reason)})` : ''}`;
    case 'stop':
      return 'service stopped';
    case 'shutdown':
      return `shutting down${why}`;
    case 'heartbeat':
      return `heartbeat, ${String(f.count ?? 0)} wallets watched, ${String(f.delta ?? '?')} paying accounts free, ${lumens(f.fee)} spent in the last day`;
    case 'keys':
      return f.source !== undefined ? `paying account ${short(f.source)}` : `paying accounts: ${String(f.count ?? 0)}${why}`;
    case 'alarm':
      return `alarm ${String(f.alarm)} read for ${who}${on}${at}`;
    case 'skip-busy':
      return `${who} is still being handled, skipped${at}`;
    case 'episode':
      return `alarm ${String(f.alarm)}${on}${f.run !== undefined ? ` run ${String(f.run)}` : ''}${at}: ${plural(f.held, 'wallet')} with a position, ${String(f.empty ?? 0)} with nothing to exit`;
    case 'aside':
      return `${who} set aside${on}: ${f.run !== undefined ? `on run ${String(f.run)}` : 'on a pool that is not one of its runs'}, which this bot does not serve`;
    case 'no-source':
      return `no free paying account for ${who}${on}${why}`;
    case 'budget':
      return `budget stopped a send for ${who}${on}${why}`;
    case 'observe':
      return `observing reserve ${short(f.asset)} before exiting ${who}${on}`;
    case 'cleared':
      return `alarm gone after observing, nothing to exit for ${who}${on}`;
    case 'nothing':
      return `nothing to exit for ${who}${on}${why}`;
    case 'sized':
      return `exit sized for ${who}${on}: ${f.amount !== undefined ? `${lumens(f.amount)} of ` : ''}reserve ${short(f.asset)}`;
    case 'prepared':
      return `exit prepared for ${who}${on}, fee about ${lumens(f.fee)}`;
    case 'ticket':
      return `exit for ${who}${on} needs the policy's ticket, asked for it`;
    case 'sent':
      return `exit sent for ${who}${on}, transaction ${short(f.hash)}`;
    case 'landed':
      return `exit landed for ${who}${on}${f.delta !== undefined ? `, ${ledgers(f.delta)} after the alarm was read` : ''}, transaction ${short(f.hash)}, fee ${lumens(f.fee)}`;
    case 'refused':
      return `exit refused for ${who}${on}${why}`;
    case 'retry':
      return `exit for ${who}${on} will be tried again${why}`;
    case 'recovered':
      return `${who} had an exit in the air before the restart (transaction ${short(f.hash)}), waiting for it`;
    case 'admitted':
      return `${who} admitted${on}${at}`;
    case 'dropped':
      return `${who} dropped${on}${why}`;
    case 'overflow':
      return `${String(f.count ?? 0)} armed wallets beyond the cap are not served${on}`;
    case 'liveness':
      return `proof of life written${on}${at}, reserve ${short(f.asset)}`;
    case 'keeper':
      return `keeper ${String(f.reason ?? '')}${f.ms !== undefined ? ` (${Math.round(Number(f.ms) / 1000)} s)` : ''}`;
    case 'practice':
      return `${String(f.reason ?? '')}${at}${f.hash !== undefined ? `, transaction ${short(f.hash)}` : ''}`;
    case 'cover':
      return `second cover: ${String(f.reason ?? '')}${at}${f.hash !== undefined ? `, transaction ${short(f.hash)}` : ''}`;
    case 'error':
      return `error${f.wallet !== undefined ? ` for ${who}` : ''}${on}${at}${why}`;
    case 'tick':
    case 'idle':
      return `${event}${on}${at}`;
  }
}

export function makeLogger(sink: Sink = (line) => console.log(line), now: () => Date = () => new Date()): Logger {
  const allowed = new Set<string>(FIELDS);
  const events = new Set<string>(EVENTS);
  return {
    log(event, fields = {}) {
      if (!events.has(event)) throw new Error(`Unknown log event ${String(event)}.`);
      const kept: Clean = {};
      for (const [name, value] of Object.entries(fields)) {
        if (value === undefined || !allowed.has(name)) continue;
        kept[name] = clean(value);
      }
      // `level` and `message` are the two names Railway reads; the rest of the line is unchanged
      const line: Record<string, string | number | boolean> = { t: now().toISOString(), level: levelOf(event, kept.reason), event, message: String(clean(describe(event, kept))), ...kept };
      sink(JSON.stringify(line));
    },
  };
}

/** A short plain description of an error for a `reason` field: its first line only, never its stack or its cause. */
export const reasonOf = (error: unknown): string => {
  // a refusal for the fee carries the plain sentence for a visitor; the log wants the numbers
  const over = error as { overCap?: unknown; detail?: unknown } | undefined;
  return over?.overCap === true && typeof over.detail === 'string' ? describeError(new Error(over.detail)) : describeError(error);
};
