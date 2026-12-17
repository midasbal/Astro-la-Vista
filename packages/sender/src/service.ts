// Puts the pieces together from a configuration: keys, sources, budget, journal, and one backend, engine and run per stack. The same
// function serves a hosting service, a server and a laptop; where things live comes from the configuration alone.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Chain } from '@astro/chain';
import type { StackConfig, StacksConfig } from '@astro/chain';
import { StrangerWallet } from '@astro/wallet';
import { ChainBackend, directChain } from './backend.ts';
import { StackRun, listPathFor, runBot } from './bot.ts';
import { Budget } from './budget.ts';
import type { SenderConfig } from './config.ts';
import { Engine, applyPriceScale } from './engine.ts';
import { fileJournal, inflightOf, memoryJournal, readJournalText } from './journal.ts';
import { fundSources, loadOrCreateKeys, sourceOf } from './keys.ts';
import type { Backend } from './engine.ts';
import type { Keypair } from '@stellar/stellar-sdk';
import { makeLogger, reasonOf } from './log.ts';
import type { Logger, Sink } from './log.ts';
import { SourcePool } from './sources.ts';
import { livenessAsset, runLiveness } from './liveness.ts';
import { sleep, withRetry } from './watch.ts';

export function loadStacks(file: string): StacksConfig {
  const data = JSON.parse(readFileSync(resolve(file), 'utf8')) as StacksConfig;
  if (!Array.isArray(data.stacks) || data.network === undefined) throw new Error(`${file} is not an app config (no stacks).`);
  return data;
}

/** The stacks the bot can serve: those with a policy, a pool and an observer. */
export const servable = (stacks: readonly StackConfig[]): StackConfig[] => stacks.filter((s) => s.policy !== undefined && s.pool !== undefined && s.observer !== undefined);

export interface Service {
  chain: Chain;
  runs: StackRun[];
  sources: SourcePool;
  budget: Budget;
  logger: Logger;
  /** Reads each source's balance and sets aside those under the floor. */
  refreshBalances(): Promise<Map<string, number>>;
  run(signal: AbortSignal): Promise<void>;
}

export interface ServiceOptions {
  sink?: Sink;
  /** Serve only these stack ids. */
  only?: readonly string[];
  /** Use these keys for sending instead of the files in the secrets directory. */
  keypairs?: readonly Keypair[];
  /** Do not read the events for armed wallets (serve the stored list and the extras only). */
  noEvents?: boolean;
  /** Change the backend, for example to one that prepares exits and never sends them. */
  wrap?: (backend: ChainBackend) => Backend;
  /** Keep the journal in memory only. */
  memoryOnly?: boolean;
}

export async function startService(config: SenderConfig, options: ServiceOptions = {}): Promise<Service> {
  const logger = makeLogger(options.sink);
  const app = loadStacks(config.stacksFile);
  const network = { name: app.network.name as 'testnet', passphrase: app.network.passphrase, rpcUrl: config.rpcUrl, rpcUrls: config.rpcUrls, friendbotUrl: config.friendbotUrl };
  const chain = directChain(network as never, { log: () => undefined });
  const stacks = servable(app.stacks).filter((s) => options.only === undefined || options.only.includes(s.id));
  if (stacks.length === 0) throw new Error('There is no stack to serve.');
  const { keypairs, created } = options.keypairs !== undefined ? { keypairs: [...options.keypairs], created: 0 } : loadOrCreateKeys(config.secretsDir, config.sources);
  const sources = keypairs.map(sourceOf);
  for (const source of sources) logger.log('keys', { source: source.publicKey(), reason: 'paying account (public key)' });
  logger.log('keys', { count: sources.length, reason: options.keypairs !== undefined ? 'source accounts given by the caller' : created > 0 ? `${created} new source accounts made` : 'source accounts read from files' });
  const pool = new SourcePool(sources, config.floorXlm);
  const balances = await withRetry(() => fundSources(chain, sources));
  for (const [key, xlm] of balances) pool.setBalance(key, xlm);
  const budget = new Budget(config.limits);
  const followPrice = async (): Promise<void> => applyPriceScale(budget, pool, await chain.rentScale());
  await followPrice().catch(() => undefined);
  const journalPath = join(config.stateDir, 'bot-journal.jsonl');
  const journal = options.memoryOnly ? memoryJournal() : fileJournal(journalPath);
  const inflight = options.memoryOnly ? new Map<string, string>() : inflightOf(readJournalText(journalPath));
  const spec = await withRetry(() => StrangerWallet.loadSpec(chain));
  const runs = stacks.map((stack) => {
    const real = new ChainBackend(chain, stack, app.stacks, spec);
    const backend: Backend = options.wrap ? options.wrap(real) : real;
    const engine = new Engine({ backend, sources: pool, budget, journal, logger, stack: stack.id });
    engine.recover(inflight);
    return new StackRun({ stack, backend, engine, listPath: options.memoryOnly ? undefined : listPathFor(config.stateDir, stack), extra: config.extra, priority: new Set(config.priority), ...(options.noEvents ? {} : { events: chain }), cap: config.maxWallets });
  });
  for (const run of runs) {
    // transactions left in the air by the last run are looked up in the background; their wallets wait, the others are served at once
    void run.engine.settleRecovered().catch((error: unknown) => logger.log('error', { reason: `settle: ${reasonOf(error)}` }));
    await withRetry(async () => run.discover(logger, await chain.latestLedger(), true));
  }
  logger.log('start', { count: runs.reduce((sum, run) => sum + run.served.length, 0), reason: `serving ${runs.map((r) => r.stack.id).join(' and ')}` });
  const refreshBalances = async (): Promise<Map<string, number>> => {
    const fresh = new Map<string, number>();
    for (const source of sources) {
      let xlm: number | undefined;
      let failed = false;
      try {
        xlm = await chain.xlmBalance(source.publicKey());
      } catch {
        failed = true;
      }
      // an account that cannot be found has nothing to pay with; a read that failed says nothing
      if (!failed) {
        pool.setBalance(source.publicKey(), xlm ?? 0);
        fresh.set(source.publicKey(), xlm ?? 0);
      }
    }
    return fresh;
  };
  return {
    chain,
    runs,
    sources: pool,
    budget,
    logger,
    refreshBalances,
    async run(signal) {
      const timer = setInterval(() => {
        void followPrice().catch(() => undefined);
        void refreshBalances().catch((error: unknown) => logger.log('error', { reason: `balances: ${reasonOf(error)}` }));
        logger.log('heartbeat', { count: runs.reduce((sum, run) => sum + run.served.length, 0), fee: budget.snapshot().day, delta: pool.free });
      }, 60_000);
      // the proof of life: one reserve of the practice pool, observed on a fixed period
      const liveness = runs
        .filter((run) => run.stack.id === 'stack1' && livenessAsset(run.stack) !== undefined)
        .map((run) =>
          runLiveness({ backend: run.backend, sources: pool, budget, logger, stack: run.stack.id, pool: run.stack.pool as string, asset: livenessAsset(run.stack) as string, healthy: () => Date.now() - run.lastDueAt < 60_000, firstMs: 15_000, everyMs: config.livenessSec * 1000, signal }),
        );
      try {
        await Promise.all([runBot({ runs, logger, concurrency: config.concurrency }, signal), ...liveness]);
      } finally {
        clearInterval(timer);
        // sends already under way are given a short time to finish; one that does not is left in the journal as in the air, which a restart waits for
        await Promise.race([Promise.all(runs.map((run) => run.engine.settled())), sleep(20_000)]);
        logger.log('stop', {});
      }
    },
  };
}

export { sleep };
