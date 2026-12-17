// Makes (or finds) the probe wallet that `check-live` uses to try a visitor's supply and arm without sending anything, tops it up, and records
// its address in the deployment record (deployments/testnet.json, `practice.probeWallet`).
//
// The probe wallet is a smart wallet of ours, made like a visitor's (a software passkey kept as `probe-wallet-passkey` in the secrets directory,
// the public deployer, the site's own deployment path). It is never armed: it holds a little XLM (Stack 1's supply) and practice USDC
// (Stack 2's supply, from the practice dispenser, the way a visitor's drip works) so that a simulated supply never fails for want of a balance.
// The check only simulates; the wallet's key is not needed for it.
//
// Usage: node scripts/setup-probe-wallet.ts        (no arguments; it refuses any)
// Environment: SECRETS_DIR (required: the directory with the keys; it needs filler.key, dispenser.secret and, for a repeat run, probe-wallet-passkey).
// It sends at most three transactions (deploy, lumens, practice USDC) and only when the wallet lacks what it should hold. Prints addresses and hashes only.
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, PRACTICE_LIMITS, UserError, addr, deployerKeypair, i128, standardRestore } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { deployWallet, fundWallet } from '@astro/wallet';
import { newSoftPasskey, softSigner } from '@astro/wallet/soft';
import type { SoftPasskey } from '@astro/wallet/soft';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tokenBalance } from './lib/blend.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { ensureKey, loadSecretJson, saveSecretJson } from './lib/keys.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest, writeManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';

const UNIT = 10_000_000n;
/** What the probe wallet should hold: lumens for Stack 1's supply, practice USDC for Stack 2's. */
export const PROBE_HOLDS = { xlm: 30n * UNIT, xlmAtLeast: 20n * UNIT, pusdc: 1_000n * UNIT, pusdcAtLeast: 500n * UNIT } as const;

export function parseArgs(argv: readonly string[]): void {
  if (argv.length > 0) throw new UserError(`This script takes no arguments (got ${argv.join(' ')}). SECRETS_DIR is an environment variable; see the top of the file.`);
}

async function main(): Promise<void> {
  parseArgs(process.argv.slice(2));
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest?.practice) throw new UserError('The deployment record has no practice accounts.');
  const config = buildAppConfig(manifest, { commit: 'probe wallet', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const pusdc = stacks.find((s) => s.id === 'stack2')?.assets['PUSDC'];
  if (pusdc === undefined) throw new UserError('Stack 2 does not list practice USDC.');
  const payer = ensureKey(network.secretsDir, 'filler').keypair;
  const xlm = Asset.native().contractId(network.passphrase);

  step('The probe wallet');
  const kept = loadSecretJson<SoftPasskey>(network.secretsDir, 'probe-wallet-passkey');
  const passkey = kept ?? newSoftPasskey();
  if (kept === undefined) saveSecretJson(network.secretsDir, 'probe-wallet-passkey', passkey);
  const made = await deployWallet({ chain, payer, xlm }, deployerKeypair(), softSigner(passkey));
  const wallet = made.wallet.address;
  say(`  wallet ${wallet}${made.created ? `, deploy tx ${made.hash}` : ' (already there)'}`);

  const lumens = await tokenBalance(chain, DEPLOYER_ADDRESS, xlm, wallet);
  if (lumens < PROBE_HOLDS.xlmAtLeast) {
    const sent = await fundWallet({ chain, payer, xlm }, wallet, PROBE_HOLDS.xlm - lumens);
    say(`  lumens: topped up to ${Number(PROBE_HOLDS.xlm) / 1e7}, tx ${sent.hash}`);
  } else say(`  lumens: holds ${Number(lumens) / 1e7}`);

  const usdc = await tokenBalance(chain, DEPLOYER_ADDRESS, pusdc, wallet);
  if (usdc < PROBE_HOLDS.pusdcAtLeast) {
    const path = join(network.secretsDir, 'dispenser.secret');
    if (!existsSync(path)) throw new UserError(`There is no ${path}, so practice USDC cannot be sent.`);
    if ((statSync(path).mode & 0o077) !== 0) throw new UserError(`${path} can be read by others. Run: chmod 600 ${path}`);
    const dispenser = Keypair.fromSecret(readFileSync(path, 'utf8').trim());
    const amount = PRACTICE_LIMITS.drip.pusdc;
    const sent = await chain.invoke(dispenser, pusdc, 'transfer', [addr(dispenser.publicKey()), addr(wallet), i128(amount)], {
      label: 'practice USDC for the probe wallet',
      maxFee: PRACTICE_LIMITS.maxFee,
      allowRestore: standardRestore([pusdc, wallet]),
    });
    say(`  practice USDC: sent ${Number(amount) / 1e7}, tx ${sent.hash}`);
  } else say(`  practice USDC: holds ${Number(usdc) / 1e7}`);

  step('The deployment record');
  const recorded = manifest.practice.probeWallet?.id;
  if (recorded !== undefined && recorded !== wallet) throw new UserError(`The record already names another probe wallet (${recorded}); it is left alone. Remove it by hand to change it.`);
  manifest.practice.probeWallet = { id: wallet };
  say(writeManifest(manifest) ? '  recorded in deployments/testnet.json' : '  already recorded');
}

if (import.meta.main) run(main);
