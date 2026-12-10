// What the scripts that use the practice stack share: its recorded addresses, the accounts, and wallets whose
// passkeys are kept in the secrets directory so that a second run finds the same wallet.
import { addr, i128 } from './chain.ts';
import type { Chain } from './chain.ts';
import type { Accounts } from './accounts.ts';
import { loadAccounts } from './accounts.ts';
import { tokenBalance } from './blend.ts';
import { loadSecretJson, saveSecretJson } from './keys.ts';
import { UserError } from './log.ts';
import { readManifest } from './manifest.ts';
import type { Manifest } from './manifest.ts';
import { SoftWallet, newSoftPasskey } from './wallet.ts';
import type { SoftPasskey } from './wallet.ts';

export interface Practice {
  manifest: Manifest;
  accounts: Accounts;
  viewer: string;
  policy: string;
  helper: string;
  observer: string;
  market: string;
  pool: string;
  backstop: string;
  /** Asset contract by symbol, XLM included. */
  assets: Record<string, string>;
  /** Index of each reserve in the pool, by asset contract. */
  index: Map<string, number>;
}

export async function loadPractice(chain: Chain): Promise<Practice> {
  const manifest = readManifest(undefined, chain.network.passphrase);
  const practice = manifest?.practice;
  const { exitPolicy, batchHelper, observer, practiceMarket } = manifest?.contracts ?? {};
  if (!manifest || !practice?.pool || !exitPolicy || !batchHelper || !observer || !practiceMarket || !manifest.blend) {
    throw new UserError('The practice stack is not set up. Run scripts/deploy-contracts.ts and scripts/setup-practice.ts first.');
  }
  const accounts = await loadAccounts(chain);
  return {
    manifest,
    accounts,
    viewer: accounts.operator.publicKey(),
    policy: exitPolicy.id,
    helper: batchHelper.id,
    observer: observer.id,
    market: practiceMarket.id,
    pool: practice.pool.id,
    backstop: manifest.blend.backstop,
    assets: practice.assets,
    index: new Map(practice.pool.reserves.map((reserve) => [reserve.asset, reserve.index])),
  };
}

/**
 * A wallet for a named purpose, created on first use with a software passkey kept in the secrets directory (so the same
 * name is the same wallet on every run) and funded with XLM by friendbot.
 */
export async function namedWallet(chain: Chain, practice: Practice, name: string): Promise<{ wallet: SoftWallet; created: boolean }> {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new UserError('A wallet name is lower case letters, digits and hyphens only (at most 40).');
  const file = `${name}-passkey.json`;
  const stored = loadSecretJson<SoftPasskey>(chain.network.secretsDir, file);
  const passkey = stored ?? newSoftPasskey();
  // written only when new: an existing passkey is the key of a deployed wallet and is never rewritten
  if (!stored) saveSecretJson(chain.network.secretsDir, file, passkey);
  const made = await SoftWallet.create(chain, practice.accounts.feePayer, passkey);
  // funded by balance, not by "just created": a run that died between the two is finished by the next one
  const xlm = practice.assets['XLM'] as string;
  if ((await tokenBalance(chain, practice.viewer, xlm, made.wallet.address)) < 150n * 10_000_000n) await chain.friendbot(made.wallet.address);
  return made;
}

/** Mints practice tokens to a wallet (the operator issues them) until it holds at least `amount`. */
export async function topUp(chain: Chain, practice: Practice, symbol: string, wallet: string, amount: bigint): Promise<void> {
  const token = practice.assets[symbol] as string;
  const held = await tokenBalance(chain, practice.viewer, token, wallet);
  if (held < amount) await chain.invoke(practice.accounts.operator, token, 'mint', [addr(wallet), i128(amount - held)], { label: `mint ${symbol} to the wallet`, quiet: true });
}
