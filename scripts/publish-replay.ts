// Turns the private record of a replay (~/astro-state/demo-replay-run<N>.json, written by demo-replay.ts, never inside the repository) into
// the public file the site's /replay page shows: apps/web/src/replay/published.json, a COMMITTED file (apps/web/src/generated/ is
// not committed, so it cannot be used for this).
// Usage: publish-replay.ts --run N [--write]
//   Without --write it only reads the record, builds the public form, checks it and prints a summary: nothing is written.
//   With --write it writes the file (atomically). It never reads a secret, never touches a chain and sends nothing.
// The public form is built by an allow-list (packages/chain/src/replay-record.ts): a field that is not named there is not copied, and a
// string that looks like a key, a secret, a path or a long opaque value stops the run with a message that says where, never what.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ledgersText } from '@astro/chain';
import { buildPublicReplay } from '@astro/chain/replay';
import type { PrivateRecordLike, PublicReplay } from '@astro/chain/replay';
import { loadNetwork } from './lib/config.ts';
import { stateDir } from './lib/keeper-state.ts';
import { UserError, run, say } from './lib/log.ts';

/** Where the page reads the published record from. */
export const PUBLISHED_PATH = new URL('../apps/web/src/replay/published.json', import.meta.url).pathname;

export interface PublishArgs {
  run: number;
  write: boolean;
}

const USAGE = 'Usage: publish-replay.ts --run N [--write]   (without --write nothing is written)';

export function parsePublishArgs(argv: string[]): PublishArgs {
  let runNumber: number | undefined;
  let write = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--write') write = true;
    else if (arg === '--run') {
      const value = argv[i + 1];
      if (value === undefined || !/^[1-9][0-9]{0,5}$/.test(value)) throw new UserError(USAGE);
      runNumber = Number(value);
      i += 1;
    } else throw new UserError(`${USAGE}\nUnknown argument: ${arg.slice(0, 40)}`);
  }
  if (runNumber === undefined) throw new UserError(USAGE);
  return { run: runNumber, write };
}

/** Reads the private record at `path` and builds the public record. Throws a ReplayRefusal (or a UserError for a missing file) with nothing secret in the message. */
export function publishFrom(path: string, now: string): PublicReplay {
  if (!existsSync(path)) throw new UserError(`There is no record at ${path}. Run demo-replay.ts --run N first.`);
  let raw: PrivateRecordLike;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as PrivateRecordLike;
  } catch {
    throw new UserError(`${path} is not valid JSON.`);
  }
  return buildPublicReplay(raw, now);
}

/** Writes the public record next to its final name first, then renames it, so a page build never sees half a file. */
export function writePublished(path: string, record: PublicReplay): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.published.${process.pid}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(record, null, 1)}\n`, { mode: 0o644 });
  chmodSync(temporary, 0o644);
  renameSync(temporary, path);
}

export function summary(record: PublicReplay): string[] {
  const bot = record.exits.filter((e) => e.by === 'bot').length;
  const script = record.exits.filter((e) => e.by === 'script').length;
  return [
    `run ${record.run}, pool ${record.pool}, mode ${record.mode}, revision ${record.revision}${record.laterRevisions ? ` then ${record.laterRevisions.join(', ')}` : ''}`,
    `${record.steps.length} steps, ${record.steps.reduce((sum, step) => sum + step.txs.length, 0)} transaction links, ${record.wallets.length} wallets`,
    `${record.exits.length} exits: ${bot} sent by the bot, ${script} by the script`,
    record.window ? `window from the accepted price to the borrow: ${ledgersText(record.window.ledgers)}` : 'no window recorded (the replay stopped before the borrow)',
    record.divergence ? `STOPPED at a divergence after: ${record.divergence.at}` : 'ran to the end',
  ];
}

async function main(): Promise<void> {
  const args = parsePublishArgs(process.argv.slice(2));
  const network = loadNetwork();
  const path = join(stateDir(process.env, network.secretsDir), `demo-replay-run${args.run}.json`);
  const record = publishFrom(path, new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z'));
  for (const line of summary(record)) say(`  ${line}`);
  if (!args.write) {
    say('Checked. Nothing was written (add --write to write apps/web/src/replay/published.json).');
    return;
  }
  writePublished(PUBLISHED_PATH, record);
  say(`Written: ${PUBLISHED_PATH}. Commit it (and the page shows it after the next deploy).`);
}

if (import.meta.main) run(main);
