// Deploys the exit policy and the practice market, and records them in deployments/testnet.json.
// Safe to run again: anything already deployed is left alone and the file is not rewritten.
import { Asset } from '@stellar/stellar-sdk';
import { ensureFunded } from './lib/accounts.ts';
import { Chain, addr, u32 } from './lib/chain.ts';
import { KNOWN, PRACTICE, loadNetwork } from './lib/config.ts';
import { ensureAssetContract, ensureContract, ensureWasm, loadWasm, toolVersions } from './lib/deploy.ts';
import { ensureKey } from './lib/keys.ts';
import { run, say, step } from './lib/log.ts';
import { emptyManifest, readManifest, writeManifest } from './lib/manifest.ts';
import type { Deployed, Manifest } from './lib/manifest.ts';

/** Deploys both contracts and returns the manifest with them recorded. Used by setup-practice as well. */
export async function deployContracts(chain: Chain, manifest: Manifest): Promise<{ manifest: Manifest; changed: string[] }> {
  const { secretsDir } = chain.network;
  const operator = ensureKey(secretsDir, 'operator').keypair;
  await ensureFunded(chain, operator, 'operator', 50);
  const changed: string[] = [];
  const next: Manifest = structuredClone(manifest);

  step('Practice market tokens');
  const prac = await ensureAssetContract(chain, operator, new Asset('PRAC', operator.publicKey()));
  const qusd = await ensureAssetContract(chain, operator, new Asset('QUSD', operator.publicKey()));
  say(`  PRAC ${prac.id}${prac.deployed ? ' (deployed)' : ''}`);
  say(`  QUSD ${qusd.id}${qusd.deployed ? ' (deployed)' : ''}`);
  if (prac.deployed || qusd.deployed) changed.push('practice tokens');

  const record = (existing: Deployed | undefined, id: string, wasm: Buffer, wasmHash: Buffer, ledger: number | undefined, args: Deployed['constructorArgs']): Deployed =>
    existing?.id === id
      ? existing
      : { id, wasmHash: wasmHash.toString('hex'), wasmBytes: wasm.length, deployedAtLedger: ledger ?? 0, tools: toolVersions(), constructorArgs: args };

  step('Practice market');
  const marketWasm = loadWasm('practice_market');
  const market = await ensureWasm(chain, operator, marketWasm, 'practice market');
  const marketArgs = [addr(prac.id), addr(qusd.id), u32(PRACTICE.marketRoundSeconds)];
  const marketContract = await ensureContract(chain, operator, 'practice-market', market.hash, marketArgs);
  say(`  ${marketContract.id} ${marketContract.deployed ? '(deployed)' : '(already there)'}`);
  if (marketContract.deployed) changed.push('practice market');
  next.contracts.practiceMarket = record(manifest.contracts.practiceMarket, marketContract.id, marketWasm, market.hash, marketContract.ledger, {
    practiceAsset: prac.id,
    quote: qusd.id,
    roundSeconds: PRACTICE.marketRoundSeconds,
  });

  step('Exit policy');
  const policyWasm = loadWasm('exit_policy');
  const policy = await ensureWasm(chain, operator, policyWasm, 'exit policy');
  const policyArgs = [addr(KNOWN.blendFactory), addr(KNOWN.blendBackstop)];
  const policyContract = await ensureContract(chain, operator, 'exit-policy', policy.hash, policyArgs);
  say(`  ${policyContract.id} ${policyContract.deployed ? '(deployed)' : '(already there)'}`);
  if (policyContract.deployed) changed.push('exit policy');
  next.contracts.exitPolicy = record(manifest.contracts.exitPolicy, policyContract.id, policyWasm, policy.hash, policyContract.ledger, {
    factory: KNOWN.blendFactory,
    backstop: KNOWN.blendBackstop,
  });
  return { manifest: next, changed };
}

if (import.meta.main) {
  run(async () => {
    const chain = new Chain(loadNetwork());
    const before = readManifest() ?? emptyManifest(chain.network.passphrase);
    const { manifest, changed } = await deployContracts(chain, before);
    const written = writeManifest(manifest);
    step('Result');
    say(changed.length === 0 && !written ? 'Nothing to do: everything is deployed and the manifest is unchanged.' : `Deployed: ${changed.join(', ') || 'nothing new'}. Manifest ${written ? 'updated' : 'unchanged'}.`);
  });
}
