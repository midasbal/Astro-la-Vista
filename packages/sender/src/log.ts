// The bot's log: JSON lines with a fixed vocabulary. An event has a name from the list and fields from the list, nothing else; any
// other field is dropped, and a text that looks like a secret key is replaced. A key cannot reach a log line by being passed along.

export const EVENTS = [
  'start', 'stop', 'tick', 'alarm', 'skip-busy', 'no-source', 'budget', 'observe', 'cleared', 'nothing', 'sized', 'prepared',
  'sent', 'landed', 'refused', 'retry', 'error', 'idle', 'overflow', 'dropped', 'admitted', 'heartbeat', 'recovered', 'ticket', 'keys',
  'liveness', 'keeper', 'shutdown',
] as const;
export type EventName = (typeof EVENTS)[number];

export const FIELDS = ['stack', 'ledger', 'wallet', 'rule', 'alarm', 'asset', 'amount', 'hash', 'fee', 'ms', 'count', 'reason', 'source', 'delta'] as const;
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

export function makeLogger(sink: Sink = (line) => console.log(line), now: () => Date = () => new Date()): Logger {
  const allowed = new Set<string>(FIELDS);
  const events = new Set<string>(EVENTS);
  return {
    log(event, fields = {}) {
      if (!events.has(event)) throw new Error(`Unknown log event ${String(event)}.`);
      const line: Record<string, string | number | boolean> = { t: now().toISOString(), event };
      for (const [name, value] of Object.entries(fields)) {
        if (value === undefined || !allowed.has(name)) continue;
        line[name] = clean(value);
      }
      sink(JSON.stringify(line));
    },
  };
}

/** A short plain description of an error for a `reason` field: its first line only, never its stack or its cause. */
export const reasonOf = (error: unknown): string => (error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error));
