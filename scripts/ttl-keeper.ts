// Keeps the contracts of the practice stack alive. Extends every entry it knows of that has fewer than
// --min-days left (default 40), or that would end before 2027-01-31, to --extend-days from now (default 87).
// Anyone may extend any entry, so Blend's and Reflector's contracts are included.
//
// Entries: the manifest's contracts and their code, our assets, adapter, pool and wallets, Blend's
// factory, backstop and LP token, Reflector's testnet feed, the account wasm and passkey verifier, the
// policy's armed record of every wallet on the keeper's stored list (and the check wallet), the observer's
// reading of every reserve of the practice pool and its pool debt record, and every persistent entry in the
// footprint of a read of each wallet's alarm and rule. `scripts/keeper.ts` runs this after observing.
//
// Usage: node scripts/ttl-keeper.ts [--dry-run] [--min-days N] [--extend-days N] [--include-third-party] [--probe-max]
//   Only our own contracts and entries are written to. Entries of Blend, Reflector and the shared wallet code are listed with
//   their days left and left alone unless --include-third-party is given.
//   --probe-max   finds the longest extension the network really accepts, by trying it on the practice market.
import { Address, Operation, xdr } from '@stellar/stellar-sdk';
import { ensureFunded } from './lib/accounts.ts';
import { ensureKey } from './lib/keys.ts';
import { Chain, SimulationError, addr, persistentKey, sym, u32, instanceKey, codeKey } from './lib/chain.ts';
import { KNOWN, loadNetwork } from './lib/config.ts';
import { run, say, step, UserError } from './lib/log.ts';
import { loadState, stateDir } from './lib/keeper-state.ts';
import { readManifest } from './lib/manifest.ts';
import type { Manifest } from './lib/manifest.ts';

const LEDGER_SECONDS = 5;
const DAY = 17_280;
/** Judging ends on 2026-12-30; the aim is to stay alive past the end of January. */
const MUST_REACH = '2027-01-31';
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

async function addContract(chain: Chain, into: Collector, label: string, id: string, external = false): Promise<void> {
  into.add(`${label} instance`, instanceKey(id), external);
  const hash = await chain.wasmHashOf(id);
  if (hash) into.add(`${label} code`, codeKey(Buffer.from(hash, 'hex')), external);
}

/** The contract ids this project owns: what the manifest records, the practice assets and the armed wallets. */
export function ownIds(manifest: Manifest, wallets: { account: string }[]): Set<string> {
  const { contracts, practice } = manifest;
  const ids = [contracts.exitPolicy?.id, contracts.observer?.id, contracts.batchHelper?.id, contracts.practiceMarket?.id, practice?.adapter?.id, practice?.pool?.id, practice?.checkWallet?.id, ...Object.values(practice?.assets ?? {}), ...wallets.map((wallet) => wallet.account)];
  return new Set(ids.filter((id): id is string => typeof id === 'string'));
}

/** The wasm hashes this project uploaded (never the shared smart-account code or Blend's and Reflector's). */
export function ownCode(manifest: Manifest): Set<string> {
  const hashes = [...Object.values(manifest.contracts).map((contract) => contract?.wasmHash), manifest.practice?.adapter?.wasmHash, manifest.practice?.pool?.wasmHash];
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

/** The wallets to keep alive when this script runs alone: the keeper's stored list, if there is one, and the check wallet. */
function storedWallets(chain: Chain, manifest: Manifest): WalletRef[] {
  const found = new Map<string, WalletRef>();
  const check = manifest.practice?.checkWallet;
  if (check) found.set(`${check.id}/${check.armedRule}`, { account: check.id, rule: check.armedRule });
  const policy = manifest.contracts.exitPolicy?.id;
  if (policy) {
    const state = loadState(stateDir(process.env, chain.network.secretsDir), policy);
    for (const wallet of state?.wallets ?? []) found.set(`${wallet.account}/${wallet.rule}`, wallet);
  }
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

export async function collect(chain: Chain, manifest: Manifest, source: string, wallets: WalletRef[]): Promise<Item[]> {
  const items = new Collector();
  const { contracts, practice, blend } = manifest;
  if (contracts.exitPolicy) await addContract(chain, items, 'exit policy', contracts.exitPolicy.id);
  if (contracts.observer) await addContract(chain, items, 'observer', contracts.observer.id);
  if (contracts.batchHelper) await addContract(chain, items, 'batch helper', contracts.batchHelper.id);
  if (contracts.practiceMarket) await addContract(chain, items, 'practice market', contracts.practiceMarket.id);
  if (practice) {
    for (const [code, id] of Object.entries(practice.assets)) items.add(`${code} asset contract`, instanceKey(id));
    if (practice.adapter) await addContract(chain, items, 'price adapter', practice.adapter.id);
    if (practice.pool) await addContract(chain, items, 'practice pool', practice.pool.id);
    if (practice.checkWallet) await addContract(chain, items, 'check wallet', practice.checkWallet.id);
  }
  if (blend) {
    await addContract(chain, items, 'Blend factory', blend.factory, true);
    await addContract(chain, items, 'Blend backstop', blend.backstop, true);
    await addContract(chain, items, 'Blend LP token', blend.cometLp, true);
  }
  await addContract(chain, items, 'Reflector testnet feed', KNOWN.reflectorFeed, true);
  await addContract(chain, items, 'passkey verifier', KNOWN.passkeyVerifier, true);
  items.add('smart account wasm', codeKey(Buffer.from(KNOWN.accountWasmHash, 'hex')), true);

  if (contracts.observer && practice?.pool) {
    for (const item of observerKeys(contracts.observer.id, practice.pool.id, practice.pool.reserves.map((reserve) => reserve.asset))) items.add(item.label, item.key);
  }

  const policy = contracts.exitPolicy?.id;
  if (policy) {
    for (const { account, rule } of wallets) {
      items.add(`armed record of ${account.slice(0, 6)} rule ${rule}`, persistentKey(policy, xdr.ScVal.scvVec([sym('Armed'), addr(account), u32(rule)])));
      const reads = [
        ...(await footprintOf(chain, source, policy, 'alarm', [addr(account), u32(rule)])),
        ...(await footprintOf(chain, source, account, 'get_context_rule', [u32(rule)])),
      ];
      const ids = ownIds(manifest, wallets);
      const code = ownCode(manifest);
      for (const key of reads) {
        const type = key.type;
        const persistent = type === 'contractCode' || (type === 'contractData' && key.contractData.durability.name === 'persistent');
        if (persistent) items.add(`read by ${account.slice(0, 6)} rule ${rule}`, key, !isOwnKey(key, ids, code));
      }
    }
  }
  return items.all();
}

interface Reading extends Item {
  liveUntil: number | undefined;
}

async function readTtls(chain: Chain, items: Item[]): Promise<Reading[]> {
  const until = new Map<string, number>();
  for (let at = 0; at < items.length; at += 50) {
    const response = await chain.server.getLedgerEntries(...items.slice(at, at + 50).map((item) => item.key));
    for (const entry of response.entries) until.set(keyId(entry.key), entry.liveUntilLedgerSeq ?? 0);
  }
  return items.map((item) => ({ ...item, liveUntil: until.get(keyId(item.key)) }));
}

const daysLeft = (liveUntil: number, latest: number): number => ((liveUntil - latest) * LEDGER_SECONDS) / 86_400;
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
  /** Also extend entries of contracts that are not ours (Blend, Reflector, shared wallet code). Off unless asked for. */
  includeThirdParty?: boolean;
}

export interface KeepAliveResult {
  entries: number;
  missing: Item[];
  extended: number;
  /** True when the shortest extended entry still ends before the date the stack must reach. */
  tooShort: boolean;
  /** Entries of contracts that are not ours that are due, and were left alone. */
  foreign: Item[];
}

/** Extends what is due, over the contracts, the wallets' records and the observer's records. */
export async function keepAlive(chain: Chain, manifest: Manifest, payer: Parameters<Chain['send']>[0], wallets: WalletRef[], options: KeepAlive): Promise<KeepAliveResult> {
  const { minDays, extendDays, dry, includeThirdParty = false } = options;
  const max = await chain.maxEntryTtl();
  const extendTo = Math.min(extendDays * DAY, max - 1);
  step('Collecting entries');
  const items = await collect(chain, manifest, payer.publicKey(), wallets);
  let latest = await chain.latestLedger();
  const before = await readTtls(chain, items);
  say(`  ${items.length} entries, ledger ${latest}, minimum ${minDays} days, extending to ${(extendTo / DAY).toFixed(0)} days`);
  step('Before');
  for (const reading of before) {
    say(`  ${reading.liveUntil === undefined ? 'missing (archived or never existed)'.padEnd(36) : `${daysLeft(reading.liveUntil, latest).toFixed(1).padStart(6)} days (until ${dateOf(daysLeft(reading.liveUntil, latest))})`.padEnd(36)} ${reading.label}`);
  }
  const wanted = before.filter((reading) => reading.liveUntil !== undefined && (daysLeft(reading.liveUntil, latest) < minDays || dateOf(daysLeft(reading.liveUntil, latest)) < MUST_REACH));
  const foreign = includeThirdParty ? [] : wanted.filter((reading) => reading.external);
  const due = includeThirdParty ? wanted : wanted.filter((reading) => !reading.external);
  if (foreign.length > 0) {
    say(`\n  ${foreign.length} entries of contracts that are not ours are due and were NOT extended (only our own contracts are written to; pass --include-third-party to extend them):`);
    for (const reading of foreign) say(`    ${reading.label}: ${daysLeft(reading.liveUntil as number, latest).toFixed(1)} days left`);
  }
  const missing = before.filter((reading) => reading.liveUntil === undefined);
  if (missing.length > 0) say(`\n  ${missing.length} entries not found; they may be archived (the restore step handles those) or not written yet.`);
  if (due.length === 0) {
    say(`\nNothing to extend: every entry has at least ${minDays} days left.`);
    return { entries: items.length, missing, extended: 0, tooShort: false, foreign };
  }
  if (dry) {
    say(`\nDry run: would extend ${due.length} entries to ${extendDays} days.`);
    return { entries: items.length, missing, extended: 0, tooShort: false, foreign };
  }
  step(`Extending ${due.length} entries`);
  for (let at = 0; at < due.length; at += BATCH) {
    const batch = due.slice(at, at + BATCH);
    await chain.send(payer, Operation.extendFootprintTtl({ extendTo }), { footprint: batch.map((reading) => reading.key), label: `extend ${batch.length} entries`, maxFee: BATCH_FEE_CAP });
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
  return { entries: items.length, missing, extended: due.length, tooShort, foreign };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const chain = new Chain(loadNetwork());
  const manifest = readManifest(undefined, chain.network.passphrase);
  if (!manifest) throw new UserError('No manifest. Run scripts/deploy-contracts.ts first.');
  const feePayer = ensureKey(chain.network.secretsDir, 'fee-payer').keypair;
  await ensureFunded(chain, feePayer, 'fee payer', 20);

  if (args.includes('--probe-max')) {
    await probeMax(chain, manifest, feePayer);
    return;
  }
  const result = await keepAlive(chain, manifest, feePayer, storedWallets(chain, manifest), {
    dry: args.includes('--dry-run'),
    minDays: option(args, '--min-days', 40),
    extendDays: option(args, '--extend-days', 87),
    includeThirdParty: args.includes('--include-third-party'),
  });
  if (result.tooShort) process.exitCode = 1;
}

if (import.meta.main) run(main);
