// Read only: runs the bot's own discovery and admission code (StackRun.discover and checkPositions, over the real backend's reads) against
// the live chain and says who the bot would serve and who it would set aside, each with its run. It has no key and no paying account
// (an engine with no source and a budget of one stroop), so nothing can be signed or sent; it is not the bot and does not race it.
// It exits non-zero when an armed wallet with a position is not served, or when a wallet named with --expect is not served.
// Usage: node scripts/check-admission.ts [--expect CWALLET ...]      Environment: STELLAR_RPC_URLS (as for the bot)
import { READER_ADDRESS, positionOf, readContextFor, runOfPool } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { Budget, ChainBackend, Engine, SourcePool, StackRun, directChain, loadConfig, makeLogger, mapLimit, memoryJournal, scanArmed, withRetry } from '@astro/sender';
import { StrangerWallet } from '@astro/wallet';
import { loadNetwork } from './lib/config.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';

/** A position under this many stroops is dust, as for the bot and check-live. */
const DUST_STROOPS = 10_000n;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const expected = args.includes('--expect') ? args.slice(args.indexOf('--expect') + 1).filter((a) => !a.startsWith('--')) : [];
  const network = loadNetwork();
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest) throw new Error('There is no deployment manifest.');
  const app = buildAppConfig(manifest, { commit: 'check-admission', builtAt: new Date().toISOString() });
  const settings = loadConfig();
  const chain = directChain({ name: 'testnet', passphrase: app.network.passphrase, rpcUrl: settings.rpcUrl, rpcUrls: settings.rpcUrls, friendbotUrl: settings.friendbotUrl } as never, { log: () => undefined });
  const spec = await StrangerWallet.loadSpec(chain);
  const lines: string[] = [];
  const logger = makeLogger((line) => lines.push(line));
  const found = new Set<string>();
  let problems = 0;

  for (const stack of app.stacks as StackConfig[]) {
    if (stack.policy === undefined || stack.pool === undefined || stack.observer === undefined) continue;
    const servedRuns = (stack.runs ?? []).filter((r) => r.served).map((r) => r.run);
    step(`${stack.id}: ${servedRuns.length > 0 ? `served runs ${servedRuns.join(', ')} (default ${stack.run})` : 'one pool'}`);
    const backend = new ChainBackend(chain, stack, app.stacks, spec);
    const engine = new Engine({ backend, sources: new SourcePool([], 1), budget: new Budget({ hour: 1, day: 1, perWalletPerHour: 1 }), journal: memoryJournal(), logger, stack: stack.id });
    const stackRun = new StackRun({ stack, backend, engine, listPath: undefined, events: chain, cap: 400 });
    const latest = await chain.latestLedger();
    await stackRun.discover(logger, latest, true);
    await stackRun.checkPositions(logger, latest);
    const served = new Set(stackRun.served.map((w) => `${w.account}:${w.rule}`));

    const runOf = async (account: string, rule: number): Promise<{ run: string; pool: string } | undefined> => {
      const info = await withRetry(() => backend.armedOf({ account, rule, seenAtLedger: 0 }));
      return info === 'not-installed' ? undefined : { run: stack.runs === undefined ? 'one pool' : String(runOfPool(stack, info.pool) ?? 'unknown'), pool: info.pool };
    };
    const byRun = new Map<string, number>();
    for (const wallet of stackRun.served) {
      const where = await runOf(wallet.account, wallet.rule);
      byRun.set(where?.run ?? '?', (byRun.get(where?.run ?? '?') ?? 0) + 1);
      found.add(wallet.account);
    }
    say(`  the bot would serve ${served.size} wallets (by run: ${[...byRun].sort().map(([r, n]) => `${r}: ${n}`).join(', ') || 'none'})`);

    // the wallets it did not admit, from the policy's own armed events: each one named, with its run and position
    const base = readContextFor(chain as never, stack, READER_ADDRESS);
    const read = { ...base, own: new Set([...(base.own ?? []), ...(stack.runs ?? []).map((r) => r.pool)]) };
    const scan = await scanArmed(chain, stack.policy, 0);
    const rest = scan.wallets.filter((w) => !served.has(`${w.account}:${w.rule}`));
    const aside = await mapLimit(rest, 6, async (w) => {
      const info = await withRetry(() => backend.armedOf(w));
      if (info === undefined || info === 'not-installed') return undefined;
      let value = 0n;
      for (const asset of info.guarded) value += (await withRetry(() => positionOf(read, info.pool, w.account, asset))).value;
      return { text: `${w.account.slice(0, 4)}...${w.account.slice(-3)} rule ${w.rule} on run ${runOfPool(stack, info.pool) ?? 'unknown'} holds ${(Number(value) / 1e7).toFixed(2)}`, funded: value >= DUST_STROOPS };
    });
    const kept = aside.filter((a): a is { text: string; funded: boolean } => a !== undefined);
    say(`  armed but not served: ${kept.length} (${kept.filter((a) => a.funded).length} with a position)`);
    for (const item of kept) {
      say(`    ${item.funded ? 'PROBLEM ' : ''}${item.text}`);
      if (item.funded) problems += 1;
    }
    for (const line of lines.splice(0)) {
      const entry = JSON.parse(line) as { event: string; message: string };
      if (entry.event === 'aside') say(`  log line: ${entry.message}`);
    }
  }
  for (const wallet of expected) {
    const ok = found.has(wallet);
    say(`expected wallet ${wallet.slice(0, 4)}...${wallet.slice(-3)}: ${ok ? 'admitted' : 'NOT admitted'}`);
    if (!ok) problems += 1;
  }
  if (problems > 0) process.exitCode = 1;
  say(problems > 0 ? `check-admission: ${problems} problem(s).` : 'check-admission: every armed wallet with a position is served.');
}

if (import.meta.main) run(main);
