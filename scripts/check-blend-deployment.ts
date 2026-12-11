// Compares the Blend contracts we depend on, and our pool's risk settings, with the values recorded in
// deployments/testnet.json. Run it before submission: Blend changed its contracts once this year.
// Usage: node scripts/check-blend-deployment.ts [--manifest <path>]
import { readReserves } from './lib/blend.ts';
import type { ReserveRecord } from './lib/blend.ts';
import { Chain, addr } from './lib/chain.ts';
import { KNOWN, loadNetwork } from './lib/config.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import type { Manifest } from './lib/manifest.ts';
import { manifestPath } from './lib/paths.ts';

export interface Difference {
  what: string;
  recorded: string;
  now: string;
}

export interface Observed {
  hashes: Record<string, string | undefined>;
  mainnetAdapterHash: string | undefined;
  poolOracle: string;
  poolStatus: number;
  isPool: boolean;
  reserves: ReserveRecord[];
}

/** Everything that differs between the recorded facts and what the chain shows now. Pure, so it can be tested. */
export function findDifferences(manifest: Manifest, observed: Observed): Difference[] {
  const differences: Difference[] = [];
  const blend = manifest.blend;
  const practice = manifest.practice;
  if (!blend || !practice?.pool || !practice.adapter) throw new UserError('The manifest has no recorded Blend facts. Run scripts/setup-practice.ts first.');
  for (const [name, recorded] of Object.entries(blend.wasmHashes)) {
    const now = observed.hashes[name] ?? 'not found';
    if (now !== recorded) differences.push({ what: `${name} wasm hash`, recorded, now });
  }
  if (observed.mainnetAdapterHash !== practice.adapter.wasmHash) {
    differences.push({ what: 'Blend price adapter bytecode on mainnet against the one installed for the practice pool', recorded: practice.adapter.wasmHash, now: observed.mainnetAdapterHash ?? 'not found' });
  }
  if (observed.poolOracle !== practice.adapter.id) differences.push({ what: 'pool oracle', recorded: practice.adapter.id, now: observed.poolOracle });
  if (observed.poolStatus !== 2) differences.push({ what: 'pool status', recorded: '2', now: String(observed.poolStatus) });
  if (!observed.isPool) differences.push({ what: 'factory still lists our pool', recorded: 'true', now: 'false' });
  const line = (r: ReserveRecord): string => `${r.asset} index ${r.index} c ${r.cFactor} l ${r.lFactor}`;
  const recordedLines = practice.pool.reserves.map(line);
  const nowLines = observed.reserves.map(line);
  for (const text of recordedLines) if (!nowLines.includes(text)) differences.push({ what: 'reserve settings', recorded: text, now: 'changed or removed' });
  for (const text of nowLines) if (!recordedLines.includes(text)) differences.push({ what: 'reserve settings', recorded: 'not recorded', now: text });
  return differences;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const manifestFile = args.includes('--manifest') ? (args[args.indexOf('--manifest') + 1] as string) : manifestPath;
  const manifest = readManifest(manifestFile);
  if (!manifest?.blend || !manifest.practice?.pool || !manifest.practice.adapter) throw new UserError(`No recorded Blend facts in ${manifestFile}. Run scripts/setup-practice.ts first.`);
  const chain = new Chain(loadNetwork());
  const viewer = manifest.practice.operator;
  const pool = manifest.practice.pool.id;

  step('Reading the chain');
  const ids: Record<string, string> = {
    factory: manifest.blend.factory,
    backstop: manifest.blend.backstop,
    cometLp: manifest.blend.cometLp,
    pool,
    adapter: manifest.practice.adapter.id,
    reflectorFeed: KNOWN.reflectorFeed,
  };
  const hashes: Record<string, string | undefined> = {};
  for (const [name, id] of Object.entries(ids)) hashes[name] = await chain.wasmHashOf(id);
  const mainnet = new Chain({ ...chain.network, rpcUrl: chain.network.mainnetRpcUrl, rpcUrls: [chain.network.mainnetRpcUrl] });
  const mainnetHash = await mainnet.wasmHashOf(manifest.practice.adapter.sourceContract);
  const config = await chain.view<{ oracle: string; status: number }>(viewer, pool, 'get_config');
  const observed: Observed = {
    hashes,
    mainnetAdapterHash: mainnetHash,
    poolOracle: config.oracle,
    poolStatus: config.status,
    isPool: await chain.view<boolean>(viewer, manifest.blend.factory, 'is_pool', [addr(pool)]),
    reserves: await readReserves(chain, viewer, pool),
  };

  step('Comparing with the recorded values');
  const differences = findDifferences(manifest, observed);
  if (differences.length === 0) {
    say(`No differences: ${Object.keys(manifest.blend.wasmHashes).length} wasm hashes, the mainnet adapter, the pool's oracle and status and its ${observed.reserves.length} reserves match.`);
    return;
  }
  for (const d of differences) say(`DIFFERENT ${d.what}\n   recorded ${d.recorded}\n   now      ${d.now}`);
  process.exitCode = 1;
}

if (import.meta.main) run(main);
