// Rebuilds the contracts and compares them with deployments/testnet.json and with the chain:
//   - the wasm just built must hash to the manifest's value,
//   - the deployed instance must run that same hash,
//   - every contract's address must be the one its code, its constructor arguments (the pinned factory, backstop,
//     observer and reference feed) and the operator give, so a contract with the same code but other
//     arguments cannot be put in the manifest,
//   - the smart account wasm the tests use must be the deployed one,
//   - Stack 2 (our own Blend instance): every address is recomputed, every Blend contract must run Blend's published
//     hash (config.ts BLEND_WASM, which no script of ours builds), and the factory, backstop, pools and policy must refer to
//     each other and to nothing of Stack 1.
// Usage: node scripts/verify-wasm.ts [--no-build] [--clean] [--manifest <path>]
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Asset, Address } from '@stellar/stellar-sdk';
import { Chain } from './lib/chain.ts';
import { BLEND_WASM, KNOWN, PRACTICE, loadNetwork } from './lib/config.ts';
import { contractIdFor, contractSalt, sha256 } from './lib/deploy.ts';
import { addr, u32, vec } from './lib/chain.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import type { Manifest } from './lib/manifest.ts';
import { manifestPath, repoRoot, wasmPath } from './lib/paths.ts';
import { factoryStorageProblems, instanceStorage, stack2Ids } from './lib/stack2.ts';
import type { Stack2Ids } from './lib/stack2.ts';

/** The address a revoked comet controller was set to: the zero contract. */
const ZERO_CONTROLLER = Address.contract(Buffer.alloc(32)).toString();

export interface Problem {
  what: string;
  expected: string;
  actual: string;
}

/**
 * The addresses the contracts must have: deployment is deterministic in the operator, the label, the code and the
 * constructor arguments, so recomputing them from the pinned constants shows what arguments each was deployed with.
 * Needs the built hashes and the operator's public address (recorded in the manifest).
 */
export function expectedIds(manifest: Manifest, built: Record<string, string>): Record<string, string> {
  const operator = manifest.practice?.operator;
  const out: Record<string, string> = {};
  if (!operator) return out;
  const id = (label: string, crate: string, args: ReturnType<typeof addr>[]): string => contractIdFor(manifest.passphrase, operator, contractSalt(label, Buffer.from(built[crate] ?? '', 'hex'), args));
  const observer = id('observer', 'observer', [addr(KNOWN.blendFactory), addr(KNOWN.blendBackstop)]);
  out['observer'] = observer;
  out['exitPolicy'] = id('exit-policy', 'exit_policy', [addr(KNOWN.blendFactory), addr(KNOWN.blendBackstop), addr(observer), vec([addr(KNOWN.reflectorDexFeed)])]);
  out['batchHelper'] = id('batch-helper', 'batch_helper', []);
  const prac = manifest.practice?.assets['PRAC'];
  const qusd = manifest.practice?.assets['QUSD'];
  if (prac && qusd) out['practiceMarket'] = id('practice-market', 'practice_market', [addr(prac), addr(qusd), u32(PRACTICE.marketRoundSeconds)]);
  return out;
}

/** Compares recorded hashes with what was built and what the chain runs. Pure, so it can be tested. */
export function findProblems(
  manifest: Manifest,
  built: Record<string, string>,
  onChain: Record<string, string | undefined>,
  fixtureHash: string,
  expected: Record<string, string> = {},
): Problem[] {
  const problems: Problem[] = [];
  const crates: [string, 'exitPolicy' | 'practiceMarket' | 'observer' | 'batchHelper'][] = [
    ['exit_policy', 'exitPolicy'],
    ['practice_market', 'practiceMarket'],
    ['observer', 'observer'],
    ['batch_helper', 'batchHelper'],
  ];
  for (const [crate, key] of crates) {
    const recorded = manifest.contracts[key];
    if (!recorded) {
      problems.push({ what: `${key} is not in the manifest`, expected: 'an entry', actual: 'none' });
      continue;
    }
    const address = expected[key];
    if (address !== undefined && recorded.id !== address) problems.push({ what: `${key}: manifest address against the address its code, constructor arguments and operator give`, expected: address, actual: recorded.id });
    if (built[crate] !== recorded.wasmHash) problems.push({ what: `${crate}: built wasm against manifest`, expected: recorded.wasmHash, actual: built[crate] ?? 'not built' });
    if (onChain[key] !== recorded.wasmHash) problems.push({ what: `${key}: deployed instance (${recorded.id}) against manifest`, expected: recorded.wasmHash, actual: onChain[key] ?? 'not found' });
  }
  if (fixtureHash !== KNOWN.accountWasmHash) problems.push({ what: 'smart account fixture against the deployed account wasm', expected: KNOWN.accountWasmHash, actual: fixtureHash });
  return problems;
}

/** The addresses Stack 2's contracts must have, recomputed from the built hashes and the manifest's own constants. Empty when the manifest has no Stack 2. */
export function expectedStack2Ids(manifest: Manifest, built: Record<string, string>): Stack2Ids | undefined {
  const stack2 = manifest.stack2;
  const practice = manifest.practice;
  if (!stack2 || !practice || !stack2.adapter) return undefined;
  return stack2Ids({
    passphrase: manifest.passphrase,
    operator: practice.operator,
    poolAdmin: practice.poolAdmin,
    tokens: stack2.tokens,
    hashes: { market: built['practice_market'] ?? '', adapter: stack2.adapter.wasmHash, observer: built['observer'] ?? '', policy: built['exit_policy'] ?? '' },
    comet: stack2.blend.comet,
  });
}

/** What is read from the chain about Stack 2. */
export interface Stack2Observed {
  /** Code hash of each contract's instance, by the manifest's name for it (pools as `pool:<run>`). */
  hashes: Record<string, string | undefined>;
  backstopToken?: string;
  factoryProblems: string[];
  pools: { run: number; isPool: boolean; oracle?: string }[];
  /** What our comet factory and the comet say about the comet. */
  comet: { isOurs: boolean; tokens: string[]; controller?: string };
}

/** Compares Stack 2 with what its code, arguments and Blend's published hashes give. Pure, so it can be tested. */
export function findStack2Problems(manifest: Manifest, built: Record<string, string>, observed: Stack2Observed): Problem[] {
  const stack2 = manifest.stack2;
  if (!stack2) return [];
  const problems: Problem[] = [];
  const check = (what: string, expected: string, actual: string | undefined): void => {
    if (actual !== expected) problems.push({ what, expected, actual: actual ?? 'not found' });
  };
  const expected = expectedStack2Ids(manifest, built);
  if (!expected) return [{ what: 'stack2: the manifest has no adapter or no Stack 1 accounts to recompute addresses from', expected: 'both', actual: 'missing' }];
  const blend: [string, string, keyof typeof BLEND_WASM, string][] = [
    ['cometFactory', stack2.blend.cometFactory, 'cometFactory', expected.cometFactory],
    ['emitter', stack2.blend.emitter, 'emitter', expected.emitter],
    ['factory', stack2.blend.factory, 'factory', expected.factory],
    ['backstop', stack2.blend.backstop, 'backstop', expected.backstop],
  ];
  for (const [name, recorded, publishedName, address] of blend) {
    check(`stack2 ${name}: manifest address against the address its code and arguments give`, address, recorded);
    check(`stack2 ${name} (${recorded}): deployed code against Blend's published hash`, BLEND_WASM[publishedName], observed.hashes[name]);
    check(`stack2 ${name}: recorded hash against Blend's published hash`, BLEND_WASM[publishedName], stack2.blend.wasmHashes[publishedName]);
  }
  check(`stack2 comet (${stack2.blend.comet}): deployed code against Blend's published hash`, BLEND_WASM.comet, observed.hashes['comet']);
  check('stack2 comet: made by our own comet factory', 'true', String(observed.comet.isOurs));
  check('stack2 comet: holds PBLND and PUSDC and nothing else', [stack2.tokens['PBLND'], stack2.tokens['PUSDC']].join(','), observed.comet.tokens.join(','));
  check('stack2 comet: controller revoked (zero address)', ZERO_CONTROLLER, observed.comet.controller);
  // practice only: every token is an asset the operator issues, and the quote is Stack 1's
  for (const code of ['PBLND', 'PUSDC', 'PCOL']) {
    const operator = manifest.practice?.operator ?? '';
    check(`stack2 token ${code}: the contract of the asset ${code} issued by the operator`, operator ? new Asset(code, operator).contractId(manifest.passphrase) : '', stack2.tokens[code]);
  }
  check('stack2 token QUSD: the same as Stack 1\'s', manifest.practice?.assets['QUSD'] ?? '', stack2.tokens['QUSD']);
  if (!stack2.pools.some((pool) => pool.run === stack2.run)) problems.push({ what: 'stack2: the default run has no pool, so the keeper would skip Stack 2', expected: `a pool for run ${stack2.run}`, actual: 'none' });
  check('stack2 comet: the backstop names it as its backstop token', stack2.blend.comet, observed.backstopToken);
  for (const message of observed.factoryProblems) problems.push({ what: `stack2 factory: ${message}`, expected: 'the factory made with this stack\'s backstop, BLND and Blend\'s pool code', actual: 'different' });
  const ours: [string, string | undefined, string, string, string][] = [
    ['market (PCOL)', stack2.markets.collateral, 'practice_market', expected.collateralMarket, 'marketCollateral'],
    ['market (PUSDC)', stack2.markets.stable, 'practice_market', expected.stableMarket, 'marketStable'],
    ['observer', stack2.observer?.id, 'observer', expected.observer, 'observer'],
    ['exit policy', stack2.exitPolicy?.id, 'exit_policy', expected.policy, 'exitPolicy'],
    ['adapter', stack2.adapter?.id, '', expected.adapter, 'adapter'],
  ];
  for (const [name, recorded, crate, address, key] of ours) {
    check(`stack2 ${name}: manifest address against the address its code and arguments give`, address, recorded);
    const wantHash = crate === '' ? (stack2.adapter?.wasmHash ?? '') : (built[crate] ?? '');
    check(`stack2 ${name}: deployed code against ${crate === '' ? 'the adapter hash in the manifest' : 'the built wasm'}`, wantHash, observed.hashes[key]);
  }
  check('stack2 adapter: same code as Stack 1\'s adapter', manifest.practice?.adapter?.wasmHash ?? '', stack2.adapter?.wasmHash);
  for (const [name, recorded] of [['observer', stack2.observer], ['exit policy', stack2.exitPolicy]] as const) {
    check(`stack2 ${name}: manifest hash against the built wasm`, built[name === 'observer' ? 'observer' : 'exit_policy'] ?? '', recorded?.wasmHash);
  }
  if (stack2.pools.length === 0) problems.push({ what: 'stack2 has no pool', expected: 'at least one', actual: 'none' });
  const seen = new Set<number>();
  for (const pool of stack2.pools) {
    if (seen.has(pool.run)) problems.push({ what: `stack2: run ${pool.run} appears twice`, expected: 'one pool per run', actual: 'two' });
    seen.add(pool.run);
    const watched = observed.pools.find((entry) => entry.run === pool.run);
    check(`stack2 pool of run ${pool.run} (${pool.id}): deployed code against Blend's published hash`, BLEND_WASM.pool, observed.hashes[`pool:${pool.run}`]);
    check(`stack2 pool of run ${pool.run}: recorded hash against Blend's published hash`, BLEND_WASM.pool, pool.wasmHash);
    check(`stack2 pool of run ${pool.run}: our own factory made it`, 'true', String(watched?.isPool));
    check(`stack2 pool of run ${pool.run}: its price feed is our adapter`, expected.adapter, watched?.oracle);
  }
  const stack1 = new Set([KNOWN.blendFactory, KNOWN.blendBackstop, manifest.contracts.exitPolicy?.id, manifest.contracts.observer?.id].filter((id): id is string => id !== undefined));
  for (const [name, id] of [['factory', stack2.blend.factory], ['backstop', stack2.blend.backstop], ['observer', stack2.observer?.id], ['exit policy', stack2.exitPolicy?.id]] as const) {
    if (id !== undefined && stack1.has(id)) problems.push({ what: `stack2 ${name} is the same contract as one of Stack 1`, expected: 'separate contracts', actual: id });
  }
  return problems;
}

async function readStack2(chain: Chain, manifest: Manifest): Promise<Stack2Observed | undefined> {
  const stack2 = manifest.stack2;
  if (!stack2) return undefined;
  const viewer = manifest.practice?.operator ?? KNOWN.reflectorFeed;
  const hashes: Record<string, string | undefined> = {};
  const named: [string, string | undefined][] = [
    ['cometFactory', stack2.blend.cometFactory], ['comet', stack2.blend.comet], ['emitter', stack2.blend.emitter], ['factory', stack2.blend.factory], ['backstop', stack2.blend.backstop],
    ['marketCollateral', stack2.markets.collateral], ['marketStable', stack2.markets.stable], ['adapter', stack2.adapter?.id], ['observer', stack2.observer?.id], ['exitPolicy', stack2.exitPolicy?.id],
    ...stack2.pools.map((pool): [string, string] => [`pool:${pool.run}`, pool.id]),
  ];
  for (const [name, id] of named) hashes[name] = id ? await chain.wasmHashOf(id) : undefined;
  const backstopToken = await chain.view<string>(viewer, stack2.blend.backstop, 'backstop_token').catch(() => undefined);
  const factoryProblems = factoryStorageProblems(await instanceStorage(chain, stack2.blend.factory), stack2.blend.backstop, stack2.tokens['PBLND'] ?? '');
  const pools: Stack2Observed['pools'] = [];
  for (const pool of stack2.pools) {
    const isPool = await chain.view<boolean>(viewer, stack2.blend.factory, 'is_pool', [addr(pool.id)]).catch(() => false);
    const config = await chain.view<{ oracle: string }>(viewer, pool.id, 'get_config').catch(() => undefined);
    pools.push({ run: pool.run, isPool, ...(config ? { oracle: config.oracle } : {}) });
  }
  const isOurs = await chain.view<boolean>(viewer, stack2.blend.cometFactory, 'is_c_pool', [addr(stack2.blend.comet)]).catch(() => false);
  const cometTokens = await chain.view<string[]>(viewer, stack2.blend.comet, 'get_tokens').catch(() => [] as string[]);
  const controller = await chain.view<string>(viewer, stack2.blend.comet, 'get_controller').catch(() => undefined);
  return { hashes, ...(backstopToken ? { backstopToken } : {}), factoryProblems, pools, comet: { isOurs, tokens: cometTokens, ...(controller ? { controller } : {}) } };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const manifestFile = args.includes('--manifest') ? (args[args.indexOf('--manifest') + 1] as string) : manifestPath;
  const manifest = readManifest(manifestFile);
  if (!manifest) throw new UserError(`No manifest at ${manifestFile}. Run scripts/deploy-contracts.ts first.`);

  if (!args.includes('--no-build')) {
    step('Building');
    if (args.includes('--clean')) rmSync(join(repoRoot, 'target', 'wasm32v1-none'), { recursive: true, force: true });
    execFileSync('stellar', ['contract', 'build'], { cwd: repoRoot, stdio: 'inherit' });
  }
  const built: Record<string, string> = {};
  for (const crate of ['exit_policy', 'practice_market', 'observer', 'batch_helper']) built[crate] = sha256(readFileSync(wasmPath(crate))).toString('hex');

  const chain = new Chain(loadNetwork());
  const onChain: Record<string, string | undefined> = {};
  for (const key of ['exitPolicy', 'practiceMarket', 'observer', 'batchHelper'] as const) {
    const id = manifest.contracts[key]?.id;
    onChain[key] = id ? await chain.wasmHashOf(id) : undefined;
  }
  const fixture = sha256(readFileSync(join(repoRoot, 'contracts', 'exit-policy', 'tests', 'fixtures', 'smart_account.wasm'))).toString('hex');

  step('Comparing');
  if (args.includes('--no-build')) say('  (--no-build: the wasm hashed below is whatever file is in target/, not a rebuild of the source)');
  const problems = findProblems(manifest, built, onChain, fixture, expectedIds(manifest, built));
  const observed = await readStack2(chain, manifest);
  if (observed) {
    problems.push(...findStack2Problems(manifest, built, observed));
    say(`  stack 2: ${Object.keys(observed.hashes).length} contracts compared (Blend's ${Object.keys(BLEND_WASM).length} published hashes, our own wasm, ${observed.pools.length} pools)`);
  } else say('  stack 2: not in the manifest, so not compared');
  for (const crate of Object.keys(built)) say(`  ${crate}: built ${built[crate]}`);
  if (problems.length === 0) {
    say('All hashes match the manifest and the chain.');
    return;
  }
  for (const problem of problems) say(`MISMATCH ${problem.what}\n   expected ${problem.expected}\n   actual   ${problem.actual}`);
  process.exitCode = 1;
}

if (import.meta.main) run(main);
