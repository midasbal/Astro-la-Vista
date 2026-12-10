// Keeps the contracts of the practice stack alive. Extends every entry it knows of that has fewer than
// --min-days left (default 40), or that would end before 2027-01-31, to --extend-days from now (default 87).
// Anyone may extend any entry, so Blend's and Reflector's contracts are included.
//
// Entries: the manifest's contracts and their code, our assets, adapter, pool and wallets, Blend's
// factory, backstop and LP token, Reflector's testnet feed, the account wasm and passkey verifier, the
// policy's armed record of every wallet seen in its `armed` events (and the check wallet), and every
// persistent entry in the footprint of a read of each wallet's alarm and rule.
//
// Usage: node scripts/ttl-keeper.ts [--dry-run] [--min-days N] [--extend-days N] [--probe-max]
//   --probe-max   finds the longest extension the network really accepts, by trying it on the practice market.
import { Operation, scValToNative, xdr } from '@stellar/stellar-sdk';
import { loadAccounts } from './lib/accounts.ts';
import { Chain, SimulationError, addr, persistentKey, sym, u32, instanceKey, codeKey } from './lib/chain.ts';
import { KNOWN, loadNetwork } from './lib/config.ts';
import { run, say, step, UserError } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import type { Manifest } from './lib/manifest.ts';

const LEDGER_SECONDS = 5;
const DAY = 17_280;
/** Judging ends on 2026-12-30; the aim is to stay alive past the end of January. */
const MUST_REACH = '2027-01-31';
const BATCH = 20;
/** Rent for months of the large Blend wasm entries is a few hundred XLM per batch on testnet, where XLM is free. */
const BATCH_FEE_CAP = 3_000_000_000;

interface Item {
  label: string;
  key: xdr.LedgerKey;
}

const keyId = (key: xdr.LedgerKey): string => key.toXDR('base64');

function option(args: string[], name: string, fallback: number): number {
  const at = args.indexOf(name);
  return at >= 0 ? Number(args[at + 1]) : fallback;
}

class Collector {
  private readonly items = new Map<string, Item>();
  add(label: string, key: xdr.LedgerKey): void {
    if (!this.items.has(keyId(key))) this.items.set(keyId(key), { label, key });
  }
  all(): Item[] {
    return [...this.items.values()];
  }
}

async function addContract(chain: Chain, into: Collector, label: string, id: string): Promise<void> {
  into.add(`${label} instance`, instanceKey(id));
  const hash = await chain.wasmHashOf(id);
  if (hash) into.add(`${label} code`, codeKey(Buffer.from(hash, 'hex')));
}

/** Wallets (account, rule) that armed the policy within the events the RPC still keeps, plus the check wallet. */
async function armedWallets(chain: Chain, manifest: Manifest): Promise<{ account: string; rule: number }[]> {
  const found = new Map<string, { account: string; rule: number }>();
  const check = manifest.practice?.checkWallet;
  if (check) found.set(`${check.id}/${check.armedRule}`, { account: check.id, rule: check.armedRule });
  const policy = manifest.contracts.exitPolicy?.id;
  if (policy) {
    try {
      const latest = await chain.latestLedger();
      const filters = [{ type: 'contract' as const, contractIds: [policy], topics: [[xdr.ScVal.scvSymbol('armed').toXDR('base64'), '*', '*']] }];
      // every page: one page of 200 would let a crowd of junk arming events push a real wallet out of the list. The RPC
      // keeps about 7 days of events, so a wallet armed longer ago is only found if the check wallet or a stored list names it.
      let cursor: string | undefined;
      for (let page = 0; page < 50; page++) {
        const events = await chain.server.getEvents(cursor ? { filters, cursor, limit: 200 } : { startLedger: Math.max(1, latest - 120_000), filters, limit: 200 });
        for (const event of events.events) {
          const [, account, rule] = event.topic.map((topic) => scValToNative(topic) as unknown);
          if (typeof account === 'string' && typeof rule === 'number') found.set(`${account}/${rule}`, { account, rule });
        }
        if (events.events.length < 200 || !events.cursor) break;
        cursor = events.cursor;
      }
    } catch {
      say('  (the RPC could not list armed events; using the check wallet only)');
    }
  }
  return [...found.values()];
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

async function collect(chain: Chain, manifest: Manifest, source: string): Promise<Item[]> {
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
    await addContract(chain, items, 'Blend factory', blend.factory);
    await addContract(chain, items, 'Blend backstop', blend.backstop);
    await addContract(chain, items, 'Blend LP token', blend.cometLp);
  }
  await addContract(chain, items, 'Reflector testnet feed', KNOWN.reflectorFeed);
  await addContract(chain, items, 'passkey verifier', KNOWN.passkeyVerifier);
  items.add('smart account wasm', codeKey(Buffer.from(KNOWN.accountWasmHash, 'hex')));

  const policy = contracts.exitPolicy?.id;
  if (policy) {
    for (const { account, rule } of await armedWallets(chain, manifest)) {
      items.add(`armed record of ${account.slice(0, 6)} rule ${rule}`, persistentKey(policy, xdr.ScVal.scvVec([sym('Armed'), addr(account), u32(rule)])));
      const reads = [
        ...(await footprintOf(chain, source, policy, 'alarm', [addr(account), u32(rule)])),
        ...(await footprintOf(chain, source, account, 'get_context_rule', [u32(rule)])),
      ];
      for (const key of reads) {
        const type = key.type;
        const persistent = type === 'contractCode' || (type === 'contractData' && key.contractData.durability.name === 'persistent');
        if (persistent) items.add(`read by ${account.slice(0, 6)} rule ${rule}`, key);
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

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry-run');
  const minDays = option(args, '--min-days', 40);
  const extendDays = option(args, '--extend-days', 87);
  const chain = new Chain(loadNetwork());
  const manifest = readManifest();
  if (!manifest) throw new UserError('No manifest. Run scripts/deploy-contracts.ts first.');
  const { feePayer } = await loadAccounts(chain);

  if (args.includes('--probe-max')) {
    await probeMax(chain, manifest, feePayer);
    return;
  }

  const max = await chain.maxEntryTtl();
  const extendTo = Math.min(extendDays * DAY, max - 1);
  step('Collecting entries');
  const items = await collect(chain, manifest, feePayer.publicKey());
  let latest = await chain.latestLedger();
  const before = await readTtls(chain, items);
  say(`  ${items.length} entries, ledger ${latest}, minimum ${minDays} days, extending to ${(extendTo / DAY).toFixed(0)} days`);
  step('Before');
  for (const reading of before) {
    say(`  ${reading.liveUntil === undefined ? 'missing (archived or never existed)'.padEnd(36) : `${daysLeft(reading.liveUntil, latest).toFixed(1).padStart(6)} days (until ${dateOf(daysLeft(reading.liveUntil, latest))})`.padEnd(36)} ${reading.label}`);
  }
  const due = before.filter((reading) => reading.liveUntil !== undefined && (daysLeft(reading.liveUntil, latest) < minDays || dateOf(daysLeft(reading.liveUntil, latest)) < MUST_REACH));
  const missing = before.filter((reading) => reading.liveUntil === undefined);
  if (missing.length > 0) say(`\n  ${missing.length} entries not found; they may be archived and need a restore.`);
  if (due.length === 0) {
    say(`\nNothing to extend: every entry has at least ${minDays} days left.`);
    return;
  }
  if (dry) {
    say(`\nDry run: would extend ${due.length} entries to ${extendDays} days.`);
    return;
  }
  step(`Extending ${due.length} entries`);
  for (let at = 0; at < due.length; at += BATCH) {
    const batch = due.slice(at, at + BATCH);
    await chain.send(feePayer, Operation.extendFootprintTtl({ extendTo }), { footprint: batch.map((reading) => reading.key), label: `extend ${batch.length} entries`, maxFee: BATCH_FEE_CAP });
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
  if (dateOf(shortest) < MUST_REACH) {
    say(`\nWARNING: the shortest extended entry now ends ${dateOf(shortest)}, before ${MUST_REACH}.`);
    process.exitCode = 1;
  }
}

if (import.meta.main) run(main);
