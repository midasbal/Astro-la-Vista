// The keeper: one pass per run, safe to run every hour. Scheduling it is not part of this script.
// It serves every stack in the manifest (Stack 1, and Stack 2 when it is set up), steps 1 to 4 once per stack with one stored wallet
// list per stack, then one keep-alive pass over everything.
//   1. wallets   reads the policy's `armed` events into the stored list of armed wallets (see lib/keeper-state.ts)
//   2. restore   simulates the reads the exit and the observer depend on and restores any archived entry they would touch
//   3. forget    drops listed wallets whose rule the policy no longer knows (only on the policy's own "not installed")
//   4. observe   records every reserve of every pool it serves with the observer, unless it was observed very recently
//   5. keep alive extends the lifetime of every contract (the observer and the batch helper included), the wallets'
//                armed records and the observer's records, when under 40 days are left
// Only our own contracts and code built from our source are written to (see ttl-keeper.ts); entries of others that our stacks
// depend on are listed with their days left, and the run exits non-zero when any has under 30 days left.
// Every transaction is paid by the fee payer account and refused above a fee ceiling (12M stroops is the arming
// ceiling of the relay; observations and restores are held to 5M, the ceiling for exits and observations).
// Usage: node scripts/keeper.ts [--dry-run] [--force] [--no-observe] [--no-keepalive] [--min-gap N] [--stack stack1|stack2]
//   --force      observes even a reserve observed within the last N ledgers (default N is 300, about 25 minutes; see packages/chain/src/keeper-timing.ts)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Operation } from '@stellar/stellar-sdk';
import type { Keypair, xdr } from '@stellar/stellar-sdk';
import { ensureFunded } from './lib/accounts.ts';
import { Chain, SimulationError, addr, u32 } from './lib/chain.ts';
import { KNOWN, loadNetwork } from './lib/config.ts';
import { ensureKey } from './lib/keys.ts';
import { loadState, mergeWallets, saveState, scanArmedEvents, stateDir } from './lib/keeper-state.ts';
import type { KeeperState, StackName } from './lib/keeper-state.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import type { Manifest } from './lib/manifest.ts';
import { newTally, summaryLine } from './lib/keeper-summary.ts';
import type { Tally } from './lib/keeper-summary.ts';
import { KEEPER_TIMING, describeError, judgeCover, readCoverFacts, scaledCap } from '@astro/chain';
import { coverGuardFor } from '@astro/sender';
import { isOwnKey, keepAlive, option, ownCode, ownIds, ownWallets, stackViews } from './ttl-keeper.ts';
import type { StackView, WalletRef, WalletsByStack } from './ttl-keeper.ts';

/** The ceiling for an observation or a restore, in stroops: the relay's ceiling for exits and observations. */
export const OBSERVE_FEE_CEILING = 5_000_000;
/** An observation newer than this many ledgers is not repeated by a run without `--force`. */
export const DEFAULT_MIN_GAP = KEEPER_TIMING.skipWindow;
/** Blend's error for a rule that is not armed on the policy (the policy's `NotInstalled`). */
const NOT_INSTALLED = 4;
/** The most wallets one run serves; the stored ones come first. */
export const MAX_WALLETS = 200;

/** Whether a reserve is due: never observed, or last observed at least `minGap` ledgers ago, or forced. */
export function observationDue(lastLedger: number | undefined, latest: number, minGap: number, force: boolean): boolean {
  return force || lastLedger === undefined || latest - lastLedger >= minGap;
}

export interface Read {
  label: string;
  op: ReturnType<typeof Operation.invokeContractFunction>;
}

/** Restores whatever the reads would touch if it is archived, one read at a time. Returns what was restored. */
export async function restoreArchived(chain: Pick<Chain, 'restoreIfNeeded'>, payer: Keypair, reads: Read[], allow?: (key: xdr.LedgerKey) => boolean, skipped?: string[]): Promise<{ label: string; hash: string }[]> {
  const restored: { label: string; hash: string }[] = [];
  for (const read of reads) {
    try {
      const result = await chain.restoreIfNeeded(payer, read.op, { allow, maxFee: await scaledCap(chain, OBSERVE_FEE_CEILING) });
      if (result.restored) restored.push({ label: read.label, hash: result.hash ?? '' });
      else if (result.skipped) skipped?.push(`${read.label} (${result.skipped} archived entries that are not ours)`);
    } catch (error) {
      // a read that fails for another reason (a rule that no longer exists) is not this step's business
      if (!(error instanceof SimulationError)) throw error;
    }
  }
  return restored;
}

/** `--stack stack1|stack2`: serve one stack only (the demos use it to run the real observe step on Stack 2 alone). */
export function stackFilter(args: string[]): StackName | undefined {
  if (args.some((arg) => arg.startsWith('--stack='))) throw new UserError('--stack needs a space before its value, not an equals sign.');
  const at = args.indexOf('--stack');
  if (at < 0) return undefined;
  const value = args[at + 1];
  if (value !== 'stack1' && value !== 'stack2') throw new UserError('--stack takes stack1 or stack2.');
  return value;
}

export interface Served {
  wallets: WalletRef[];
  observed: number;
}

const call = (contract: string, fn: string, args: Parameters<typeof Operation.invokeContractFunction>[0]['args'] = []) => Operation.invokeContractFunction({ contract, function: fn, args });

/**
 * Step 4 for one stack: every reserve of every pool the stack serves (the default run and the other served runs), unless it was observed
 * within `minGap` ledgers. One transaction per reserve, each held to the observation ceiling. Returns how many were sent.
 */
export async function observePools(
  chain: Pick<Chain, 'latestLedger' | 'invoke' | 'view'>,
  view: Pick<StackView, 'name' | 'observer' | 'pools'>,
  payer: Keypair,
  reserveLists: ReadonlyMap<string, string[]>,
  options: { dry: boolean; force: boolean; minGap: number; allowRestore: (key: xdr.LedgerKey) => boolean; tally?: Tally },
): Promise<number> {
  const viewer = payer.publicKey();
  const latest = await chain.latestLedger();
  let observed = 0;
  for (const pool of view.pools) {
    if (view.pools.length > 1) say(`  ${view.name} pool${pool.run !== undefined ? ` of run ${pool.run}` : ''}`);
    let skipped = 0;
    for (const asset of reserveLists.get(pool.id) ?? []) {
      // one reserve failing (a node that answered with an error just then) must not leave the rest of the pass undone: it is said, counted as a failure
      // (the service then runs another pass soon), and the next reserve goes on
      try {
        const reading = await chain.view<{ ledger: number } | null>(viewer, view.observer, 'reading', [addr(pool.id), addr(asset)]);
        if (options.tally) options.tally.reserves += 1;
        if (!observationDue(reading?.ledger, latest, options.minGap, options.force)) {
          skipped += 1;
          if (options.tally) options.tally.fresh += 1;
          continue;
        }
        if (options.dry) {
          say(`  dry run: would observe ${asset}`);
          continue;
        }
        const tx = await chain.invoke(payer, view.observer, 'observe', [addr(pool.id), addr(asset)], {
          label: `observe ${asset.slice(0, 6)}`,
          maxFee: await scaledCap(chain, OBSERVE_FEE_CEILING),
          quiet: true,
          allowRestore: options.allowRestore,
        });
        observed += 1;
        if (options.tally) {
          options.tally.fresh += 1;
          options.tally.sent += 1;
          options.tally.feeStroops += Number(tx.feeCharged);
        }
        say(`  observed ${asset}: tx ${tx.hash}, ${tx.instructions} instructions, fee charged ${tx.feeCharged}`);
      } catch (error) {
        say(`  ${asset} could not be observed: ${describeError(error)}`);
        if (options.tally) problem(options.tally);
      }
    }
    if (skipped > 0) say(`  ${skipped} reserves observed within the last ${options.minGap} ledgers were left alone (use --force to observe them anyway)`);
  }
  return observed;
}

/** A thing that makes this pass exit non-zero: counted for the summary line. */
function problem(tally: Tally): void {
  tally.failures += 1;
  process.exitCode = 1;
}

async function serveStack(chain: Chain, manifest: Manifest, view: StackView, payer: Keypair, options: { dry: boolean; force: boolean; minGap: number; noObserve: boolean; tally: Tally }): Promise<Served> {
  const { dry, force, minGap } = options;
  const { policy, observer } = view;
  const pools = view.pools;
  const network = chain.network;
  const viewer = payer.publicKey();

  step(`${view.name}. 1. Armed wallets: the stored list and the policy events`);
  const dir = stateDir(process.env, network.secretsDir);
  const stored = loadState(dir, policy, view.stateName);
  const scan = await scanArmedEvents(chain, policy, stored?.fromLedger ?? 0);
  const check = view.checkWallet;
  const known = [...(stored?.wallets ?? []), ...(check ? [{ account: check.account, rule: check.rule, seenAtLedger: 0 }] : [])];
  // anyone can arm a wallet on our policy, so the list is bounded and every new entry is checked below before it is served
  let wallets = mergeWallets(known, scan.wallets).slice(0, MAX_WALLETS);
  say(`  list: ${stored ? `${stored.wallets.length} wallets stored` : 'none stored yet'}, ${scan.wallets.length} armed events read, ${wallets.length} wallets now`);
  if (mergeWallets(known, scan.wallets).length > MAX_WALLETS) say(`  more than ${MAX_WALLETS} wallets: the rest are not served in this run`);
  const accountCode = KNOWN.accountWasmHash;
  const checked = [];
  for (const wallet of wallets) {
    // only the standard smart account can be armed in a way our exit works for
    if ((await chain.wasmHashOf(wallet.account)) === accountCode) checked.push(wallet);
    else say(`  ignored ${wallet.account}: not the smart-account code`);
  }
  wallets = checked;

  step(`${view.name}. 2. Restore archived entries`);
  const reserveLists = new Map<string, string[]>();
  for (const pool of pools) reserveLists.set(pool.id, await chain.view<string[]>(viewer, pool.id, 'get_reserve_list'));
  const nameOf = (pool: { id: string; run?: number }): string => (pool.run !== undefined ? ` of run ${pool.run}` : '');
  const reads: Read[] = [
    { label: 'policy sources', op: call(policy, 'sources') },
    { label: 'observer config', op: call(observer, 'config') },
    ...pools.flatMap((pool) => [
      { label: `observer pool debt${nameOf(pool)}`, op: call(observer, 'pool_debt', [addr(pool.id)]) },
      ...(reserveLists.get(pool.id) ?? []).map((asset) => ({ label: `observer reading of ${asset.slice(0, 6)}${nameOf(pool)}`, op: call(observer, 'reading', [addr(pool.id), addr(asset)]) })),
    ]),
    ...wallets.map((wallet) => ({ label: `alarm of ${wallet.account.slice(0, 6)} rule ${wallet.rule}`, op: call(policy, 'alarm', [addr(wallet.account), u32(wallet.rule)]) })),
  ];
  if (dry) say(`  dry run: ${reads.length} reads would be checked for archived entries`);
  else {
    const ids = ownIds(manifest, ownWallets(manifest, wallets));
    const code = ownCode(manifest);
    const skipped: string[] = [];
    const restored = await restoreArchived(chain, payer, reads, (key) => isOwnKey(key, ids, code), skipped);
    if (restored.length === 0 && skipped.length === 0) say(`  ${reads.length} reads checked, nothing archived`);
    for (const item of restored) say(`  restored for ${item.label}: tx ${item.hash}`);
    for (const item of skipped) say(`  NOT restored (not ours; restoring it is someone else's to do): ${item}`);
    if (skipped.length > 0) problem(options.tally);
  }

  step(`${view.name}. 3. Forget wallets whose rule is gone`);
  const kept = [];
  for (const wallet of wallets) {
    try {
      const armed = await chain.view<{ pool: string }>(viewer, policy, 'armed', [addr(wallet.account), u32(wallet.rule)]);
      // a wallet armed on a pool the keeper does not serve (a run that is not listed) is not one this keeper serves
      if (pools.some((pool) => pool.id === armed.pool)) kept.push(wallet);
      else say(`  dropped ${wallet.account} rule ${wallet.rule}: armed on another pool`);
    } catch (error) {
      // only the policy's own "not installed" removes a wallet; a network or RPC failure keeps it
      if (error instanceof SimulationError && error.codes.includes(NOT_INSTALLED)) say(`  dropped ${wallet.account} rule ${wallet.rule}: no longer armed on this policy`);
      else kept.push(wallet);
    }
  }
  wallets = kept;
  const next: KeeperState = { version: 1, policy, fromLedger: scan.throughLedger, wallets };
  if (!dry) saveState(dir, next, view.stateName);
  say(`  ${wallets.length} wallets kept; list ${dry ? 'not written (dry run)' : `written to ${dir}`}`);

  let observed = 0;
  if (!options.noObserve) {
    step(`${view.name}. 4. Observe every reserve of every served pool`);
    observed = await observePools(chain, view, payer, reserveLists, {
      dry,
      force,
      minGap,
      tally: options.tally,
      allowRestore: (key) => isOwnKey(key, ownIds(manifest, ownWallets(manifest, wallets)), ownCode(manifest)),
    });
  }
  return { wallets, observed };
}

/**
 * Step 6, the second line of the stuck-queue guard (the first is the bot service's own loop, every minute): a queue of the second cover
 * that has stood longer than COVER_LIMITS.maxStanding is put back. Needs the cover's key (COVER2_SECRET, or cover2.secret in the secrets
 * directory); without it the step says so and does nothing. A dry run only says what it would do.
 */
async function coverLine(chain: Chain, manifest: Manifest, dry: boolean, tally: Tally): Promise<void> {
  step('6. The second cover: a queue that stands too long is put back');
  const stack2 = manifest.stack2;
  const cover2 = manifest.practiceControls?.cover2;
  if (!stack2 || !cover2) {
    say('  the deployment record has no second cover; nothing to look at');
    return;
  }
  const pool = stack2.pools.find((entry) => entry.run === stack2.run)?.id;
  const file = join(chain.network.secretsDir, 'cover2.secret');
  const env = { ...process.env, ...(process.env['COVER2_SECRET'] === undefined && existsSync(file) ? { COVER2_SECRET: readFileSync(file, 'utf8').trim() } : {}) };
  const app = { stacks: [{ id: 'stack2', backstop: stack2.blend.backstop, ...(pool !== undefined ? { pool } : {}) }], practiceControls: { cover2 } };
  if (dry) {
    // a dry run looks and says; it never sends
    if (pool === undefined) return;
    const facts = await readCoverFacts(chain, { backstop: stack2.blend.backstop, pool, who: cover2 }, { pulls: false });
    const verdict = judgeCover(facts);
    say(`  ${verdict.ok ? verdict.text : verdict.reason} (dry run: nothing sent)`);
    return;
  }
  const guard = coverGuardFor(app as never, chain, env, (reason) => say(`  ${reason}`), (reason) => say(`  ${reason}`));
  if (guard === undefined) return;
  const result = await guard.tick();
  if (result === 'failed') problem(tally);
  else if (result === 'quiet') say('  no queue of the second cover stands');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry-run');
  const force = args.includes('--force');
  const minGap = option(args, '--min-gap', DEFAULT_MIN_GAP);
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest: Manifest | undefined = readManifest(undefined, network.passphrase);
  const only = stackFilter(args);
  const all = manifest ? stackViews(manifest) : [];
  if (!manifest || !all.some((view) => view.name === 'stack 1')) throw new UserError('The manifest has no policy, observer and practice pool. Run scripts/deploy-contracts.ts and scripts/setup-practice.ts first.');
  const views = only ? all.filter((view) => view.stateName === only) : all;
  if (views.length === 0) throw new UserError(`The manifest has no ${only}.`);
  const payer = ensureKey(network.secretsDir, 'fee-payer').keypair;
  await ensureFunded(chain, payer, 'fee payer', 20);

  const byStack: WalletsByStack = {};
  const tally = newTally();
  let observed = 0;
  for (const view of views) {
    // one stack failing must not stop the other's keep-alive: the failure is shown, the exit code says so
    try {
      const served = await serveStack(chain, manifest, view, payer, { dry, force, minGap, noObserve: args.includes('--no-observe'), tally });
      byStack[view.stateName] = served.wallets;
      observed += served.observed;
    } catch (error) {
      say(`  ${view.name} could not be served: ${describeError(error)}`);
      problem(tally);
      byStack[view.stateName] = [];
    }
  }

  if (!args.includes('--no-keepalive')) {
    step('5. Keep everything alive (both stacks)');
    const result = await keepAlive(chain, manifest, payer, byStack.stack1 ?? [], { dry, minDays: 40, extendDays: 87, walletsByStack: byStack });
    tally.entries = result.entries;
    tally.extended = result.extended;
    tally.shortestDays = result.shortestDays ?? 0;
    tally.feeStroops += result.feeStroops ?? 0;
    if (result.tooShort || result.externalLow.length > 0 || result.ownMissing.length > 0) problem(tally);
  }

  if (only === undefined || only === 'stack2') await coverLine(chain, manifest, dry, tally);

  step('Result');
  say(views.map((view) => `${view.name}: ${(byStack[view.stateName] ?? []).length} wallets listed`).join('; ') + `; ${observed} reserves observed.`);
  // the last line of the pass, of a fixed shape: the service that runs this program as a child logs it (see lib/keeper-summary.ts)
  say(summaryLine(tally));
}

if (import.meta.main) run(main);
