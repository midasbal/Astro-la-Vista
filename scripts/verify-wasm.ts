// Rebuilds the contracts and compares them with deployments/testnet.json and with the chain:
//   - the wasm just built must hash to the manifest's value,
//   - the deployed instance must run that same hash,
//   - every contract's address must be the one its code, its constructor arguments (the pinned factory, backstop,
//     observer and reference feed) and the operator give, so a contract with the same code but other
//     arguments cannot be put in the manifest,
//   - the smart account wasm the tests use must be the deployed one.
// Usage: node scripts/verify-wasm.ts [--no-build] [--clean] [--manifest <path>]
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Chain } from './lib/chain.ts';
import { KNOWN, PRACTICE, loadNetwork } from './lib/config.ts';
import { contractIdFor, contractSalt, sha256 } from './lib/deploy.ts';
import { addr, u32, vec } from './lib/chain.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import type { Manifest } from './lib/manifest.ts';
import { manifestPath, repoRoot, wasmPath } from './lib/paths.ts';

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
  for (const crate of Object.keys(built)) say(`  ${crate}: built ${built[crate]}`);
  if (problems.length === 0) {
    say('All hashes match the manifest and the chain.');
    return;
  }
  for (const problem of problems) say(`MISMATCH ${problem.what}\n   expected ${problem.expected}\n   actual   ${problem.actual}`);
  process.exitCode = 1;
}

if (import.meta.main) run(main);
