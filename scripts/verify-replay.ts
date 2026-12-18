// Checks the published replay against Horizon, the test network's public history service: for each exit transaction, that it succeeded, that it
// is in the ledger the record says, that its source account is the one the record names (one of the bot's paying accounts for the bot's exits),
// and that the ledgers between the alarm and the exit are the ones the record shows. It reads two committed files (the published record and the
// deployment record's list of the bot's paying accounts) and sends GET requests to Horizon; it needs no key, writes nothing and sends nothing.
// What it cannot check: our model's comparison with the chain is our own computation. Horizon keeps these transactions; the RPC node forgets
// them after about 7 days.
// Usage: node scripts/verify-replay.ts      (no arguments: any argument is refused)
// Exit code: 0 when every transaction checks out, 1 when one differs from the record (the first is named), 2 when Horizon could not be read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPublicReplay } from '@astro/chain/replay';
import { horizonFetcher, summaryOf, verifyReplay } from '@astro/chain/replay-check';
import { UserError } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { repoRoot } from './lib/paths.ts';

export async function main(argv: string[], fetchFn: typeof fetch = fetch): Promise<number> {
  if (argv.length > 0) throw new UserError('This script takes no arguments. Run it as: node scripts/verify-replay.ts');
  const data: unknown = JSON.parse(readFileSync(join(repoRoot, 'apps', 'web', 'src', 'replay', 'published.json'), 'utf8'));
  if (!isPublicReplay(data)) throw new UserError('apps/web/src/replay/published.json is not a published replay.');
  const botSources = readManifest()?.practice?.botSources ?? [];
  if (botSources.length === 0) throw new UserError("The deployment record lists no paying accounts of the bot (practice.botSources), so the sender cannot be checked.");
  const verdicts = await verifyReplay(data, botSources, horizonFetcher(fetchFn));
  for (const verdict of verdicts) {
    console.log(`${verdict.state === 'ok' ? 'OK' : verdict.state === 'mismatch' ? 'DIFFERS' : 'COULD NOT CHECK'}  ${verdict.wallet}  ${verdict.tx}`);
    for (const line of verdict.lines) console.log(`    ${line.state === 'ok' ? 'ok' : line.state === 'mismatch' ? 'DIFFERS' : line.state === 'unchecked' ? 'could not check' : 'n/a'}: ${line.text}`);
  }
  console.log(summaryOf(verdicts));
  const first = verdicts.find((v) => v.state === 'mismatch');
  if (first !== undefined) {
    console.log(`First difference: ${first.wallet} ${first.tx}: ${first.lines.find((l) => l.state === 'mismatch')?.text ?? ''}`);
    return 1;
  }
  return verdicts.some((v) => v.state === 'unchecked') ? 2 : 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof UserError ? error.message : error);
      process.exit(2);
    },
  );
}
