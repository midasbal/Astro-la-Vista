// The journal: one JSON line for each thing the bot sent or saw land, so that a restart knows what is still in the air. It holds
// public data only (wallet addresses, rule numbers, transaction hashes, ledgers). Mode 600, append only, cut when it grows large.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export type JournalEntry =
  | { t: string; ev: 'sent'; key: string; hash: string; ledger?: number }
  | { t: string; ev: 'landed'; key: string; hash: string; ledger: number; ok: boolean };

type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;
export type JournalInput = Without<JournalEntry, 't'>;

export interface Journal {
  append(entry: JournalInput): void;
}

const MAX_BYTES = 5_000_000;

export function fileJournal(path: string, now: () => Date = () => new Date()): Journal {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  return {
    append(entry) {
      if (existsSync(path) && statSync(path).size > MAX_BYTES) renameSync(path, `${path}.1`);
      appendFileSync(path, `${JSON.stringify({ t: now().toISOString(), ...entry })}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
    },
  };
}

export function memoryJournal(): Journal & { lines: string[] } {
  const lines: string[] = [];
  return { lines, append: (entry) => void lines.push(JSON.stringify({ t: new Date(0).toISOString(), ...entry })) };
}

/** What was sent and not seen to land, from the journal's text: the keys and hashes still in the air. A damaged line is skipped. */
export function inflightOf(text: string): Map<string, string> {
  const air = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const entry = JSON.parse(line) as Partial<JournalEntry>;
      if (typeof entry.key !== 'string' || typeof entry.hash !== 'string') continue;
      if (entry.ev === 'sent') air.set(entry.key, entry.hash);
      else if (entry.ev === 'landed' && air.get(entry.key) === entry.hash) air.delete(entry.key);
    } catch {
      // a half-written last line after a crash says nothing
    }
  }
  return air;
}

/** The journal as text: the rotated file first (if there is one), then the live file, so a send is found whichever file it is in. */
export const readJournalText = (path: string): string => `${existsSync(`${path}.1`) ? readFileSync(`${path}.1`, 'utf8') : ''}${existsSync(path) ? readFileSync(path, 'utf8') : ''}`;
