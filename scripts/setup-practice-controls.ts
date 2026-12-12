// Makes the two practice accounts of the site (Round 4.3) and gives them what they need, on testnet:
//   JUMPER     moves the practice price (a swap on our practice market) and puts it back. It needs practice QUSD, which our operator issues.
//   DISPENSER  sends a fixed small amount of practice funds to a wallet of ours. It needs XLM (Stack 1) and practice PUSDC (Stack 2).
// Their secret keys go to <secrets dir>/jumper.secret and dispenser.secret (mode 600, outside the repository) and are never printed;
// only the public keys are. Safe to run again: an existing key is reused, and each balance is topped up only when it is below its target.
// The two accounts are labelled practice exceptions: they are the only keys the site's server holds, and they hold practice money only.
// Only our own accounts and contracts are written. Friendbot funds the two new accounts of ours. Blend's faucet is never used.
//
// Usage: SECRETS_DIR=/root/astro-secrets node scripts/setup-practice-controls.ts
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Asset, Keypair, Operation, xdr } from '@stellar/stellar-sdk';
import { loadAccounts } from './lib/accounts.ts';
import { tokenBalance } from './lib/blend.ts';
import { Chain, addr, i128 } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { readManifest, writeManifest } from './lib/manifest.ts';

const UNIT = 10_000_000n;
/** What each account is brought up to (whole units). */
export const TARGETS = { jumperQusd: 2_000n, dispenserPusd: 2_000_000n, dispenserXlm: 6_000 } as const;

/** Reads a `.secret` file (one key and a newline) or makes it, mode 600. Returns the keypair; the secret itself never leaves this function except in the file. */
export function ensureSecretFile(dir: string, name: 'jumper' | 'dispenser' | 'cover2'): { keypair: Keypair; created: boolean } {
  const path = join(dir, `${name}.secret`);
  if (existsSync(path)) {
    const mode = statSync(path).mode & 0o777;
    if ((mode & 0o077) !== 0) throw new UserError(`${path} has mode ${mode.toString(8)}; others can read it. Run: chmod 600 ${path}`);
    return { keypair: Keypair.fromSecret(readFileSync(path, 'utf8').trim()), created: false };
  }
  const keypair = Keypair.random();
  writeFileSync(path, `${keypair.secret()}\n`, { mode: 0o600, flag: 'wx' });
  return { keypair, created: true };
}

/** A classic account holds a practice token only through a trustline; the asset must be the operator's, and its contract id the manifest's. */
export async function ensureTrust(chain: Chain, account: Keypair, operator: Keypair, symbol: string, contract: string): Promise<void> {
  const asset = new Asset(symbol, operator.publicKey());
  if (asset.contractId(chain.network.passphrase) !== contract) throw new UserError(`${symbol} is not issued by the operator: its contract id differs from the manifest's.`);
  const key = xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId: account.xdrAccountId(), asset: asset.toTrustLineXDRObject() }));
  if ((await chain.entry(key)) === undefined) await chain.sendClassic(account, [Operation.changeTrust({ asset })], `trustline ${symbol} for ${account.publicKey().slice(0, 6)}`);
}

async function main(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  const s1 = manifest?.practice?.assets;
  const s2 = manifest?.stack2?.tokens;
  if (!manifest || !s1 || !s2) throw new UserError('Both stacks must be set up first (deploy-contracts, setup-practice, setup-stack2).');
  const accounts = await loadAccounts(chain);
  const operator = accounts.operator;
  const viewer = operator.publicKey();
  
  step('The two practice accounts');
  const jumper = ensureSecretFile(network.secretsDir, 'jumper');
  const dispenser = ensureSecretFile(network.secretsDir, 'dispenser');
  for (const [name, made] of [['JUMPER', jumper], ['DISPENSER', dispenser]] as const) {
    say(`  ${name}: ${made.keypair.publicKey()} (${made.created ? 'new key made' : 'key read from its file'}; mode 600, not printed)`);
    if ((await chain.xlmBalance(made.keypair.publicKey())) === undefined) await chain.friendbot(made.keypair.publicKey());
  }

  step('Recording the two public keys in the deployment record');
  manifest.practiceControls = { ...manifest.practiceControls, jumper: jumper.keypair.publicKey(), dispenser: dispenser.keypair.publicKey() };
  say(writeManifest(manifest) ? '  deployments/testnet.json updated (public keys only)' : '  deployments/testnet.json already has them');

  step('Practice QUSD for the jumper (issued by our operator; the jumper needs trustlines for QUSD and PRAC)');
  const qusd = s1['QUSD'] as string;
  await ensureTrust(chain, jumper.keypair, operator, 'QUSD', qusd);
  await ensureTrust(chain, jumper.keypair, operator, 'PRAC', s1['PRAC'] as string);
  const haveQusd = await tokenBalance(chain, viewer, qusd, jumper.keypair.publicKey());
  if (haveQusd < TARGETS.jumperQusd * UNIT) await chain.invoke(operator, qusd, 'mint', [addr(jumper.keypair.publicKey()), i128(TARGETS.jumperQusd * UNIT - haveQusd)], { label: 'mint QUSD to the jumper', quiet: true });
  say(`  jumper QUSD: ${Number(await tokenBalance(chain, viewer, qusd, jumper.keypair.publicKey())) / 1e7}`);

  step('Practice PUSDC for the dispenser (Stack 2; issued by our operator)');
  const pusdc = s2['PUSDC'] as string;
  await ensureTrust(chain, dispenser.keypair, operator, 'PUSDC', pusdc);
  const havePusdc = await tokenBalance(chain, viewer, pusdc, dispenser.keypair.publicKey());
  if (havePusdc < TARGETS.dispenserPusd * UNIT) await chain.invoke(operator, pusdc, 'mint', [addr(dispenser.keypair.publicKey()), i128(TARGETS.dispenserPusd * UNIT - havePusdc)], { label: 'mint PUSDC to the dispenser', quiet: true });
  say(`  dispenser PUSDC: ${Number(await tokenBalance(chain, viewer, pusdc, dispenser.keypair.publicKey())) / 1e7}`);

  step('XLM for the dispenser (Stack 1 drips)');
  const haveXlm = (await chain.xlmBalance(dispenser.keypair.publicKey())) ?? 0;
  say(`  dispenser XLM: ${haveXlm.toFixed(1)} (friendbot gave the first 10,000; friendbot is never used again for it)`);
  // Top-up step (run by Midas when the dispenser falls below the target): our own operator pays our own dispenser. At most 3,000 in one run,
  // and never so much that the operator is left with less than 2,000.
  if (haveXlm < TARGETS.dispenserXlm) {
    const operatorXlm = (await chain.xlmBalance(operator.publicKey())) ?? 0;
    const amount = Math.floor(Math.min(TARGETS.dispenserXlm - haveXlm, 3_000, operatorXlm - 2_000));
    if (amount >= 1) {
      await chain.sendClassic(operator, [Operation.payment({ destination: dispenser.keypair.publicKey(), asset: Asset.native(), amount: String(amount) })], `operator pays ${amount} XLM to the dispenser`);
      say(`  sent ${amount} XLM from the operator; the dispenser now holds ${((await chain.xlmBalance(dispenser.keypair.publicKey())) ?? 0).toFixed(1)}`);
    } else say('  the operator cannot spare lumens above its 2,000 floor; nothing sent');
  }
}

if (import.meta.main) run(main);
