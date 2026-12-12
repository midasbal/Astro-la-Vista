// Keeps the contracts of both stacks alive. Extends every entry of ours that has fewer than --min-days left
// (default 40), or that would end before 2027-01-31, to --extend-days from now (default 87).
//
// What is ours: our own contract instances (Stack 1, and Stack 2 including our own instances of Blend's contracts) and the
// code entries of wasm built from this repository's source. A code entry that an instance of another party may run on
// (Blend's published code, the adapter code, the smart account code) is not ours: it is listed with its days left and never
// extended, and neither are Blend testnet's own instances and Reflector's. If any such entry has fewer than --external-min-days
// (default 30) left, or is missing, the run exits non-zero so that someone who owns it, or Midas, can decide.
//
// Entries: the manifest's contracts and their code, our assets, adapters, pools, markets and wallets, Blend's
// factory, backstop and LP token (Stack 1), Reflector's testnet feed, the account wasm and passkey verifier, the
// policy's armed record of every wallet on each stack's stored list (and the check wallets), the observer's
// reading of every reserve of each stack's pool and its pool debt record, the backstop's and the pool's records of Stack 2's
// current pool, and every persistent entry in the footprint of a read of each wallet's alarm and rule.
// `scripts/keeper.ts` runs this after observing.
//
// Usage: node scripts/ttl-keeper.ts [--dry-run] [--min-days N] [--extend-days N] [--external-min-days N] [--include-third-party] [--third-party-under-days N] [--probe-max]
//   --third-party-under-days N   the scoped extension: writes ONLY to entries of others with fewer than N days left (N up to 45, at most 5 entries,
//                                nothing else, not even our own entries); for the one case Midas approved (notes/25 section 1)
//   Only our own contracts and entries are written to. Third-party entries are extended only with --include-third-party,
//   which is for Midas to give.
//   --probe-max   finds the longest extension the network really accepts, by trying it on the practice market.
import { Address, Asset, Operation, xdr } from '@stellar/stellar-sdk';
import { userBalanceKey } from '@astro/chain';
import { ensureFunded } from './lib/accounts.ts';
import { ensureKey } from './lib/keys.ts';
import { Chain, SimulationError, addr, persistentKey, sym, u32, instanceKey, codeKey } from './lib/chain.ts';
import { KNOWN, loadNetwork } from './lib/config.ts';
import { run, say, step, UserError } from './lib/log.ts';
import { loadState, stateDir } from './lib/keeper-state.ts';
import type { StackName } from './lib/keeper-state.ts';
import { readManifest, servedRunsIn } from './lib/manifest.ts';
import type { Manifest } from './lib/manifest.ts';

const LEDGER_SECONDS = 5;
const DAY = 17_280;
/** Judging ends on 2026-12-30; the aim is to stay alive past the end of January. */
const MUST_REACH = '2027-01-31';
/** The scoped extension may name at most this many days (every entry of others with more than this is out of its reach) and this many entries. */
export const SCOPED_MAX_DAYS = 45;
export const SCOPED_MAX_ENTRIES = 5;
/** A scoped extension of entries of others never reaches further than this many days (the keeper's default is 87). */
export const SCOPED_MAX_EXTEND_DAYS = 90;

/** `--third-party-under-days N`: a whole number from 1 to the maximum. */
export function scopedDays(args: string[]): number {
  const at = args.indexOf('--third-party-under-days');
  const value = Number(args[at + 1]);
  if (at < 0 || !Number.isInteger(value) || value < 1 || value > SCOPED_MAX_DAYS) throw new UserError(`--third-party-under-days needs a whole number from 1 to ${SCOPED_MAX_DAYS}.`);
  return value;
}

/** Entries of others that our stacks depend on must have at least this many days left, or the run exits non-zero. */
export const EXTERNAL_MIN_DAYS = 30;
const BATCH = 20;
/** Rent for months of the large Blend wasm entries is a few hundred XLM per batch on testnet, where XLM is free. */
const BATCH_FEE_CAP = 3_000_000_000;

export interface Item {
  label: string;
  key: xdr.LedgerKey;
  /** True for an entry of a contract or code that is not ours (Blend, Reflector, the shared wallet code). */
  external?: boolean;
}

const keyId = (key: xdr.LedgerKey): string => key.toXDR('base64');


/** Refuses what would silently turn a scoped run into a different one: the `--flag=value` form (not parsed) and the probe together with a third-party extension. */
export function checkArgs(args: string[]): void {
  const equalsForm = args.find((arg) => /^--[a-z-]+=/.test(arg));
  if (equalsForm) throw new UserError(`${equalsForm.split('=')[0]} needs a space before its value, not an equals sign.`);
  if (args.includes('--probe-max') && (args.includes('--third-party-under-days') || args.includes('--include-third-party'))) throw new UserError('--probe-max cannot be combined with a third-party extension.');
}

/** A numeric option; a missing or non-numeric value stops the run instead of turning into NaN. */
export function option(args: string[], name: string, fallback: number): number {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  const value = Number(args[at + 1]);
  if (args[at + 1] === undefined || !Number.isFinite(value) || value < 0) throw new UserError(`${name} needs a number, for example ${name} ${fallback}.`);
  return value;
}

class Collector {
  private readonly items = new Map<string, Item>();
  add(label: string, key: xdr.LedgerKey, external = false): void {
    if (!this.items.has(keyId(key))) this.items.set(keyId(key), { label, key, external });
  }
  all(): Item[] {
    return [...this.items.values()];
  }
}

/** The instance is ours or not as the caller says; the code entry is ours only if it is code built from our own source (another party's instance may run on any other). */
async function addContract(chain: Chain, into: Collector, label: string, id: string, ownInstance: boolean, code: Set<string>): Promise<void> {
  into.add(`${label} instance`, instanceKey(id), !ownInstance);
  const hash = await chain.wasmHashOf(id);
  if (hash) into.add(`${label} code`, codeKey(Buffer.from(hash, 'hex')), !code.has(hash));
}

/**
 * The contract ids this project owns: what the manifest records for Stack 1 and Stack 2 (our own instances of Blend's
 * contracts included), the practice tokens and the armed wallets. Blend testnet's own instances are not in it.
 */
export function ownIds(manifest: Manifest, wallets: { account: string }[]): Set<string> {
  const { contracts, practice, stack2 } = manifest;
  // the network's own XLM contract is in the practice assets but is nobody's to keep alive
  const xlm = nativeContract(manifest);
  const ids = [
    contracts.exitPolicy?.id,
    contracts.observer?.id,
    contracts.batchHelper?.id,
    contracts.practiceMarket?.id,
    practice?.adapter?.id,
    practice?.pool?.id,
    practice?.checkWallet?.id,
    ...Object.entries(practice?.assets ?? {}).filter(([, id]) => id !== xlm).map(([, id]) => id),
    ...(stack2
      ? [
          ...Object.values(stack2.tokens),
          stack2.blend.cometFactory,
          stack2.blend.comet,
          stack2.blend.emitter,
          stack2.blend.factory,
          stack2.blend.backstop,
          stack2.markets.collateral,
          stack2.markets.stable,
          stack2.adapter?.id,
          stack2.observer?.id,
          stack2.exitPolicy?.id,
          ...stack2.pools.flatMap((pool) => [pool.id, pool.checkWallet?.id]),
        ]
      : []),
    ...wallets.map((wallet) => wallet.account),
  ];
  return new Set(ids.filter((id): id is string => typeof id === 'string'));
}

const nativeContract = (manifest: Manifest): string => Asset.native().contractId(manifest.passphrase);

/**
 * The wallets that are ours: the check wallets recorded in the manifest. Anyone can arm a wallet on our policy and the keeper
 * lists it, but a stranger's wallet instance and its rule entries are theirs: only the policy's own `Armed` record of it (an
 * entry of our policy contract) is kept alive, and nothing of the wallet itself is written.
 */
export function ownWallets(manifest: Manifest, wallets: WalletRef[]): WalletRef[] {
  const ours = new Set([manifest.practice?.checkWallet?.id, ...(manifest.stack2?.pools ?? []).map((pool) => pool.checkWallet?.id)].filter((id): id is string => id !== undefined));
  return wallets.filter((wallet) => ours.has(wallet.account));
}

/**
 * The wasm hashes of code built from this repository's source: the exit policy, observer, batch helper and practice market.
 * Not the adapter (Blend's), not Blend's contracts, not the smart account: an instance of another party may run on those,
 * so their entries are not ours to extend.
 */
export function ownCode(manifest: Manifest): Set<string> {
  const hashes = [...Object.values(manifest.contracts).map((contract) => contract?.wasmHash), manifest.stack2?.observer?.wasmHash, manifest.stack2?.exitPolicy?.wasmHash];
  return new Set(hashes.filter((hash): hash is string => typeof hash === 'string' && hash !== ''));
}

/** Whether a ledger key belongs to something this project owns. Used to hold every write to our own contracts. */
export function isOwnKey(key: xdr.LedgerKey, ids: Set<string>, code: Set<string>): boolean {
  if (key.type === 'contractCode') return code.has(Buffer.from(key.contractCode.hash.toXDR()).toString('hex'));
  if (key.type !== 'contractData') return false;
  return ids.has(Address.fromScAddress(key.contractData.contract).toString());
}

export interface WalletRef {
  account: string;
  rule: number;
}

/** One pool the keeper serves: its run (Stack 2 only), address and reserve assets. */
export interface ViewPool {
  run?: number;
  id: string;
  reserves: string[];
}

/** What one stack presents to the keeper: its policy, observer, current pool and the wallet that reads alarm 0 on it. */
export interface StackView {
  name: 'stack 1' | 'stack 2';
  stateName: StackName;
  policy: string;
  observer: string;
  pool: string;
  backstop: string;
  /** Our own observer reads and the pool's reserves, as recorded. */
  reserves: string[];
  /** Every pool the keeper serves for this stack: the default run's first, then the other served runs. Stack 1 has its one pool. */
  pools: ViewPool[];
  checkWallet?: WalletRef;
}

/** The stacks the manifest holds, Stack 1 first. A stack that is not (fully) set up is not in the list. */
export function stackViews(manifest: Manifest): StackView[] {
  const views: StackView[] = [];
  const { contracts, practice, blend, stack2 } = manifest;
  if (contracts.exitPolicy && contracts.observer && practice?.pool && blend) {
    views.push({
      name: 'stack 1',
      stateName: 'stack1',
      policy: contracts.exitPolicy.id,
      observer: contracts.observer.id,
      pool: practice.pool.id,
      backstop: blend.backstop,
      reserves: practice.pool.reserves.map((reserve) => reserve.asset),
      pools: [{ id: practice.pool.id, reserves: practice.pool.reserves.map((reserve) => reserve.asset) }],
      ...(practice.checkWallet ? { checkWallet: { account: practice.checkWallet.id, rule: practice.checkWallet.armedRule } } : {}),
    });
  }
  const current = stack2?.pools.find((pool) => pool.run === stack2.run);
  if (stack2?.exitPolicy && stack2.observer && current) {
    // the served runs, the default first; the damaged runs are never in the list
    const served = servedRunsIn(stack2);
    const pools = [current, ...stack2.pools.filter((pool) => pool.run !== current.run && served.includes(pool.run))].map((pool) => ({ run: pool.run, id: pool.id, reserves: pool.reserves.map((reserve) => reserve.asset) }));
    views.push({
      name: 'stack 2',
      stateName: 'stack2',
      policy: stack2.exitPolicy.id,
      observer: stack2.observer.id,
      pool: current.id,
      backstop: stack2.blend.backstop,
      reserves: current.reserves.map((reserve) => reserve.asset),
      pools,
      ...(current.checkWallet ? { checkWallet: { account: current.checkWallet.id, rule: current.checkWallet.armedRule } } : {}),
    });
  }
  return views;
}

/** The wallets to keep alive for one stack when this script runs alone: the keeper's stored list for it, and its check wallet. */
function storedWallets(chain: Chain, view: StackView): WalletRef[] {
  const found = new Map<string, WalletRef>();
  if (view.checkWallet) found.set(`${view.checkWallet.account}/${view.checkWallet.rule}`, view.checkWallet);
  const state = loadState(stateDir(process.env, chain.network.secretsDir), view.policy, view.stateName);
  for (const wallet of state?.wallets ?? []) found.set(`${wallet.account}/${wallet.rule}`, wallet);
  return [...found.values()];
}

/** The storage keys the observer keeps for a pool: one reading per reserve and one pool debt record. */
export function observerKeys(observer: string, pool: string, reserves: string[]): Item[] {
  return [
    ...reserves.map((asset) => ({ label: `observer reading of ${asset.slice(0, 6)}`, key: persistentKey(observer, xdr.ScVal.scvVec([sym('Reading'), addr(pool), addr(asset)])) })),
    { label: 'observer pool debt record', key: persistentKey(observer, xdr.ScVal.scvVec([sym('PoolDebt'), addr(pool)])) },
  ];
}

async function footprintOf(chain: Chain, source: string, contract: string, fn: string, args: xdr.ScVal[]): Promise<xdr.LedgerKey[]> {
  try {
    const sim = await chain.simulate(source, Operation.invokeContractFunction({ contract, function: fn, args }));
    const footprint = sim.transactionData.build().resources.footprint;
    return [...footprint.readOnly, ...footprint.readWrite];
  } catch (error) {
    if (error instanceof SimulationError) return [];
    throw error;
  }
}

export type WalletsByStack = Partial<Record<StackName, WalletRef[]>>;

/** Adds the persistent entries a read touches. Whether each is ours is decided by whose contract it belongs to. */
function addReads(items: Collector, label: string, keys: xdr.LedgerKey[], ids: Set<string>, code: Set<string>): void {
  for (const key of keys) {
    const persistent = key.type === 'contractCode' || (key.type === 'contractData' && key.contractData.durability.name === 'persistent');
    if (persistent) items.add(label, key, !isOwnKey(key, ids, code));
  }
}

async function addWalletRecords(chain: Chain, items: Collector, view: StackView, source: string, wallets: WalletRef[], ids: Set<string>, code: Set<string>): Promise<void> {
  for (const { account, rule } of wallets) {
    items.add(`${view.name}: armed record of ${account.slice(0, 6)} rule ${rule}`, persistentKey(view.policy, xdr.ScVal.scvVec([sym('Armed'), addr(account), u32(rule)])));
    if (!ids.has(account)) continue;
    const reads = [
      ...(await footprintOf(chain, source, view.policy, 'alarm', [addr(account), u32(rule)])),
      ...(await footprintOf(chain, source, account, 'get_context_rule', [u32(rule)])),
    ];
    addReads(items, `${view.name}: read by ${account.slice(0, 6)} rule ${rule}`, reads, ids, code);
  }
}

export async function collect(chain: Chain, manifest: Manifest, source: string, wallets: WalletRef[], more: WalletsByStack = {}): Promise<Item[]> {
  const items = new Collector();
  const { contracts, practice, blend, stack2 } = manifest;
  const stack1Wallets = more.stack1 ?? wallets;
  const stack2Wallets = more.stack2 ?? [];
  const ids = ownIds(manifest, ownWallets(manifest, [...stack1Wallets, ...stack2Wallets]));
  const code = ownCode(manifest);
  if (contracts.exitPolicy) await addContract(chain, items, 'exit policy', contracts.exitPolicy.id, true, code);
  if (contracts.observer) await addContract(chain, items, 'observer', contracts.observer.id, true, code);
  if (contracts.batchHelper) await addContract(chain, items, 'batch helper', contracts.batchHelper.id, true, code);
  if (contracts.practiceMarket) await addContract(chain, items, 'practice market', contracts.practiceMarket.id, true, code);
  if (practice) {
    for (const [name, id] of Object.entries(practice.assets)) items.add(`${name} asset contract`, instanceKey(id), id === nativeContract(manifest));
    if (practice.adapter) await addContract(chain, items, 'price adapter', practice.adapter.id, true, code);
    if (practice.pool) await addContract(chain, items, 'practice pool', practice.pool.id, true, code);
    if (practice.checkWallet) await addContract(chain, items, 'check wallet', practice.checkWallet.id, true, code);
  }
  if (blend) {
    await addContract(chain, items, 'Blend factory', blend.factory, false, code);
    await addContract(chain, items, 'Blend backstop', blend.backstop, false, code);
    await addContract(chain, items, 'Blend LP token', blend.cometLp, false, code);
  }
  await addContract(chain, items, 'Reflector testnet feed', KNOWN.reflectorFeed, false, code);
  await addContract(chain, items, 'passkey verifier', KNOWN.passkeyVerifier, false, code);
  items.add('smart account wasm', codeKey(Buffer.from(KNOWN.accountWasmHash, 'hex')), true);
  if (stack2) {
    for (const [name, id] of Object.entries(stack2.tokens)) items.add(`stack 2 ${name} asset contract`, instanceKey(id));
    const ours: [string, string | undefined][] = [
      ['stack 2 comet factory', stack2.blend.cometFactory],
      ['stack 2 comet (backstop token)', stack2.blend.comet],
      ['stack 2 emitter', stack2.blend.emitter],
      ['stack 2 pool factory', stack2.blend.factory],
      ['stack 2 backstop', stack2.blend.backstop],
      ['stack 2 PCOL market', stack2.markets.collateral],
      ['stack 2 PUSDC market', stack2.markets.stable],
      ['stack 2 price adapter', stack2.adapter?.id],
      ['stack 2 observer', stack2.observer?.id],
      ['stack 2 exit policy', stack2.exitPolicy?.id],
    ];
    for (const [label, id] of ours) if (id) await addContract(chain, items, label, id, true, code);
  }

  for (const view of stackViews(manifest)) {
    for (const pool of view.pools) {
      for (const item of observerKeys(view.observer, pool.id, pool.reserves)) items.add(`${view.name}${pool.run !== undefined ? ` run ${pool.run}` : ''}: ${item.label}`, item.key);
      if (view.name === 'stack 2') {
        // each served pool and its records in our own backstop: what a read of the pool and of the backstop's data for it touches
        await addContract(chain, items, `stack 2 pool of run ${pool.run}`, pool.id, true, code);
        const reads = [
          ...(await footprintOf(chain, source, view.backstop, 'pool_data', [addr(pool.id)])),
          ...(await footprintOf(chain, source, pool.id, 'get_config', [])),
          ...(await footprintOf(chain, source, pool.id, 'get_reserve_list', [])),
          ...(await Promise.all(pool.reserves.map((asset) => footprintOf(chain, source, pool.id, 'get_reserve', [addr(asset)])))).flat(),
        ];
        addReads(items, `stack 2 run ${pool.run}: read of the pool and its backstop data`, reads, ids, code);
      }
    }
    await addWalletRecords(chain, items, view, source, view.name === 'stack 1' ? stack1Wallets : stack2Wallets, ids, code);
  }
  // the second cover's own record in our backstop (the queue and dequeue of the practice panel read and write it)
  const cover2 = manifest.practiceControls?.cover2;
  const defaultRun = stack2?.pools.find((pool) => pool.run === stack2.run);
  if (cover2 !== undefined && stack2 !== undefined && defaultRun !== undefined) items.add('stack 2: second cover balance in the backstop', userBalanceKey({ backstop: stack2.blend.backstop, pool: defaultRun.id, who: cover2 }));
  return items.all();
}

export interface Reading extends Item {
  liveUntil: number | undefined;
}

export async function readTtls(chain: Chain, items: Item[]): Promise<Reading[]> {
  const until = new Map<string, number>();
  for (let at = 0; at < items.length; at += 50) {
    const response = await chain.server.getLedgerEntries(...items.slice(at, at + 50).map((item) => item.key));
    for (const entry of response.entries) until.set(keyId(entry.key), entry.liveUntilLedgerSeq ?? 0);
  }
  return items.map((item) => ({ ...item, liveUntil: until.get(keyId(item.key)) }));
}

export const daysLeft = (liveUntil: number, latest: number): number => ((liveUntil - latest) * LEDGER_SECONDS) / 86_400;
const dateOf = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function probeMax(chain: Chain, manifest: Manifest, payer: Parameters<Chain['send']>[0]): Promise<void> {
  const market = manifest.contracts.practiceMarket?.id;
  if (!market) throw new UserError('No practice market in the manifest to try the extension on.');
  const max = await chain.maxEntryTtl();
  step(`Probing the longest extension, on the practice market instance (network max_entry_ttl ${max})`);
  const key = instanceKey(market);
  const before = (await chain.entry(key))?.liveUntil ?? 0;
  say(`  before: live until ledger ${before} (${daysLeft(before, await chain.latestLedger()).toFixed(1)} days left)`);
  for (const extendTo of [max * 2, max + 1, max, max - 1]) {
    try {
      await chain.send(payer, Operation.extendFootprintTtl({ extendTo }), { footprint: [key], label: `extend to ${extendTo}`, quiet: true });
      const after = (await chain.entry(key))?.liveUntil ?? 0;
      say(`  extendTo ${extendTo}: ACCEPTED, now live until ledger ${after} (${daysLeft(after, await chain.latestLedger()).toFixed(1)} days left)`);
      return;
    } catch (error) {
      say(`  extendTo ${extendTo}: refused (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`);
    }
  }
  throw new UserError('No extension was accepted.');
}

export interface KeepAlive {
  minDays: number;
  extendDays: number;
  dry: boolean;
  /** Also extend entries of contracts that are not ours (Blend, Reflector, shared wallet code). Off unless asked for, and only Midas asks. */
  includeThirdParty?: boolean;
  /**
   * The scoped extension (Midas's decision D-1 of notes/24): extend ONLY entries of others that have fewer than `underDays` days left,
   * and nothing else (no entry of ours, no other entry of others). `maxEntries` stops the run before anything is sent if more entries match,
   * so a wrong number cannot widen it to everything.
   */
  scopedThirdParty?: { underDays: number; maxEntries: number };
  /** Entries of others with fewer days than this left (or missing) make the run fail. Default 30. */
  externalMinDays?: number;
  /** The armed wallets of each stack. `wallets` is Stack 1's when this is not given. */
  walletsByStack?: WalletsByStack;
}

export interface KeepAliveResult {
  entries: number;
  missing: Item[];
  extended: number;
  /** True when the shortest extended entry still ends before the date the stack must reach. */
  tooShort: boolean;
  /** Entries of contracts that are not ours that are due, and were left alone. */
  foreign: Item[];
  /** Entries of others that our stacks depend on with fewer than the minimum days left, or missing. Non-empty means the run fails. */
  externalLow: Item[];
  /** Entries of ours that were not found (archived, or not written): the restore step has to deal with them. Non-empty fails the run. */
  ownMissing: Item[];
  /** What was sent for extension. Empty when nothing was due, or on a dry run. */
  extendedItems?: Item[];
  /** The fewest days left among all the entries read, after any extension, and the fees charged for extending. */
  shortestDays?: number;
  feeStroops?: number;
}

/** The entries of others (not ours) with fewer than `minDays` left, or not found at all. Pure, so it is tested. */
export function externalBelow(readings: { label: string; key: xdr.LedgerKey; external?: boolean; liveUntil: number | undefined }[], latest: number, minDays: number): Item[] {
  return readings
    .filter((reading) => reading.external === true && (reading.liveUntil === undefined || daysLeft(reading.liveUntil, latest) < minDays))
    .map(({ label, key }) => ({ label, key, external: true }));
}

/** Extends what is due, over the contracts, the wallets' records and the observer's records. */
export async function keepAlive(chain: Chain, manifest: Manifest, payer: Parameters<Chain['send']>[0], wallets: WalletRef[], options: KeepAlive): Promise<KeepAliveResult> {
  const { minDays, extendDays, dry, includeThirdParty = false, externalMinDays = EXTERNAL_MIN_DAYS, scopedThirdParty: scoped } = options;
  if (scoped && includeThirdParty) throw new UserError('--third-party-under-days and --include-third-party are different things; use one.');
  if (scoped && extendDays > SCOPED_MAX_EXTEND_DAYS) throw new UserError(`A scoped extension extends to at most ${SCOPED_MAX_EXTEND_DAYS} days, not ${extendDays}.`);
  const max = await chain.maxEntryTtl();
  const extendTo = Math.min(extendDays * DAY, max - 1);
  step('Collecting entries');
  const items = await collect(chain, manifest, payer.publicKey(), wallets, options.walletsByStack ?? {});
  let latest = await chain.latestLedger();
  const before = await readTtls(chain, items);
  say(`  ${items.length} entries, ledger ${latest}, minimum ${minDays} days, extending to ${(extendTo / DAY).toFixed(0)} days`);
  step('Before');
  for (const reading of before) {
    say(`  ${reading.liveUntil === undefined ? 'missing (archived or never existed)'.padEnd(36) : `${daysLeft(reading.liveUntil, latest).toFixed(1).padStart(6)} days (until ${dateOf(daysLeft(reading.liveUntil, latest))})`.padEnd(36)} ${reading.label}${reading.external ? ' (not ours)' : ''}`);
  }
  const reportExternal = (readings: Reading[], at: number): Item[] => {
    const low = externalBelow(readings, at, externalMinDays);
    const count = readings.filter((reading) => reading.external).length;
    say(`\n  ${count} entries that others own and our stacks depend on; ${low.length} with fewer than ${externalMinDays} days left or missing${low.length > 0 ? ' (this run will exit non-zero):' : '.'}`);
    for (const item of low) say(`    ${item.label}: ${(() => { const found = readings.find((reading) => keyId(reading.key) === keyId(item.key)); return found?.liveUntil === undefined ? 'missing' : `${daysLeft(found.liveUntil, at).toFixed(1)} days left`; })()}`);
    return low;
  };
  const wanted = scoped
    ? before.filter((reading) => reading.external === true && reading.liveUntil !== undefined && daysLeft(reading.liveUntil, latest) < scoped.underDays)
    : before.filter((reading) => reading.liveUntil !== undefined && (daysLeft(reading.liveUntil, latest) < minDays || dateOf(daysLeft(reading.liveUntil, latest)) < MUST_REACH));
  if (scoped && wanted.length > scoped.maxEntries) {
    throw new UserError(`${wanted.length} entries of others have fewer than ${scoped.underDays} days left, more than the ${scoped.maxEntries} this scoped run may extend. Nothing was sent.`);
  }
  if (scoped) {
    say(`\n  scoped extension: ${wanted.length} entries of others with fewer than ${scoped.underDays} days left; nothing else will be written:`);
    for (const reading of wanted) say(`    ${reading.label}: ${describeKey(reading.key)}, ${daysLeft(reading.liveUntil as number, latest).toFixed(2)} days left`);
  }
  const foreign = includeThirdParty || scoped ? [] : wanted.filter((reading) => reading.external);
  const due = includeThirdParty || scoped ? wanted : wanted.filter((reading) => !reading.external);
  if (foreign.length > 0) {
    say(`\n  ${foreign.length} entries of contracts that are not ours are due and were NOT extended (only our own contracts are written to; pass --include-third-party to extend them):`);
    for (const reading of foreign) say(`    ${reading.label}: ${daysLeft(reading.liveUntil as number, latest).toFixed(1)} days left`);
  }
  const missing = before.filter((reading) => reading.liveUntil === undefined);
  const shortestOf = (readings: Reading[], at: number): number => {
    const days = readings.filter((reading) => reading.liveUntil !== undefined).map((reading) => daysLeft(reading.liveUntil as number, at));
    return days.length > 0 ? Math.min(...days) : 0;
  };
  const ownMissing = (list: Reading[]): Item[] => list.filter((reading) => reading.external !== true).map(({ label, key }) => ({ label, key }));
  if (missing.length > 0) say(`\n  ${missing.length} entries not found; they may be archived (the restore step handles those) or not written yet.`);
  if (due.length === 0) {
    say(`\nNothing to extend: every entry has at least ${minDays} days left.`);
    return { entries: items.length, missing, extended: 0, tooShort: false, foreign, externalLow: reportExternal(before, latest), ownMissing: ownMissing(missing), shortestDays: shortestOf(before, latest), feeStroops: 0 };
  }
  if (dry) {
    say(`\nDry run: would extend ${due.length} entries to ${extendDays} days.`);
    return { entries: items.length, missing, extended: 0, tooShort: false, foreign, externalLow: reportExternal(before, latest), ownMissing: ownMissing(missing), shortestDays: shortestOf(before, latest), feeStroops: 0 };
  }
  step(`Extending ${due.length} entries`);
  let fee = 0;
  for (let at = 0; at < due.length; at += BATCH) {
    const batch = due.slice(at, at + BATCH);
    const sent = await chain.send(payer, Operation.extendFootprintTtl({ extendTo }), { footprint: batch.map((reading) => reading.key), label: `extend ${batch.length} entries`, maxFee: BATCH_FEE_CAP });
    fee += Number(sent.feeCharged ?? 0);
  }
  latest = await chain.latestLedger();
  const after = await readTtls(chain, items);
  step('After (extended entries)');
  let shortest = Infinity;
  for (const reading of due) {
    const now = after.find((candidate) => keyId(candidate.key) === keyId(reading.key))?.liveUntil;
    const was = reading.liveUntil as number;
    if (now === undefined) {
      say(`  ${reading.label}: not found after extending`);
      continue;
    }
    shortest = Math.min(shortest, daysLeft(now, latest));
    say(`  ${reading.label}: ${daysLeft(was, latest).toFixed(1)} days left before, ${daysLeft(now, latest).toFixed(1)} after (until ${dateOf(daysLeft(now, latest))})`);
  }
  // an entry that is gone after extending (or nothing extended at all) counts as too short: it is not alive
  const tooShort = !Number.isFinite(shortest) || dateOf(shortest) < MUST_REACH;
  if (tooShort) say(`\nWARNING: ${Number.isFinite(shortest) ? `the shortest extended entry now ends ${dateOf(shortest)}, before ${MUST_REACH}` : 'no extended entry could be read back'}.`);
  return { entries: items.length, missing, extended: due.length, tooShort, foreign, externalLow: reportExternal(includeThirdParty || scoped ? after : before, latest), ownMissing: ownMissing(missing), shortestDays: shortestOf(after, latest), feeStroops: fee, extendedItems: due.map(({ label, key }) => ({ label, key })) };
}

/** A ledger key in words: the code hash, or the contract the data belongs to. */
export function describeKey(key: xdr.LedgerKey): string {
  if (key.type === 'contractCode') return `code ${Buffer.from(key.contractCode.hash.toXDR()).toString('hex')}`;
  if (key.type === 'contractData') return `${key.contractData.durability.name} data of ${Address.fromScAddress(key.contractData.contract).toString()}`;
  return key.type;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const chain = new Chain(loadNetwork());
  const manifest = readManifest(undefined, chain.network.passphrase);
  if (!manifest) throw new UserError('No manifest. Run scripts/deploy-contracts.ts first.');
  const feePayer = ensureKey(chain.network.secretsDir, 'fee-payer').keypair;
  await ensureFunded(chain, feePayer, 'fee payer', 20);

  checkArgs(args);
  if (args.includes('--probe-max')) {
    await probeMax(chain, manifest, feePayer);
    return;
  }
  const views = stackViews(manifest);
  const byStack: WalletsByStack = {};
  for (const view of views) byStack[view.stateName] = storedWallets(chain, view);
  const result = await keepAlive(chain, manifest, feePayer, byStack.stack1 ?? [], {
    dry: args.includes('--dry-run'),
    minDays: option(args, '--min-days', 40),
    extendDays: option(args, '--extend-days', 87),
    externalMinDays: option(args, '--external-min-days', EXTERNAL_MIN_DAYS),
    includeThirdParty: args.includes('--include-third-party'),
    ...(args.includes('--third-party-under-days') ? { scopedThirdParty: { underDays: scopedDays(args), maxEntries: SCOPED_MAX_ENTRIES } } : {}),
    walletsByStack: byStack,
  });
  if (result.tooShort || result.externalLow.length > 0 || result.ownMissing.length > 0) process.exitCode = 1;
}

if (import.meta.main) run(main);
