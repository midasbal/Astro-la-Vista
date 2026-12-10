import type { Keypair } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { ensureKey } from './keys.ts';
import { UserError, say } from './log.ts';

/**
 * Makes sure a classic account exists and holds at least `minXlm`. A missing account is funded from
 * friendbot (testnet only). An account that exists but holds too little stops the script with a message.
 */
export async function ensureFunded(chain: Chain, keypair: Keypair, role: string, minXlm: number): Promise<number> {
  let balance = await chain.xlmBalance(keypair.publicKey());
  if (balance === undefined) {
    say(`  ${role} account ${keypair.publicKey()} does not exist yet, funding it from friendbot`);
    await chain.friendbot(keypair.publicKey());
    balance = await chain.xlmBalance(keypair.publicKey());
  }
  if (balance === undefined || balance < minXlm) {
    throw new UserError(
      `The ${role} account ${keypair.publicKey()} holds ${(balance ?? 0).toFixed(1)} XLM and this step needs at least ${minXlm}.\n` +
        'Fund it (on testnet: friendbot) and run the script again. Nothing was changed by this check.',
    );
  }
  return balance;
}

export interface Accounts {
  operator: Keypair;
  poolAdmin: Keypair;
  trader: Keypair;
  feePayer: Keypair;
}

/** The four keys of the practice stack, created on first use and funded on testnet. */
export async function loadAccounts(chain: Chain): Promise<Accounts> {
  const dir = chain.network.secretsDir;
  const accounts: Accounts = {
    operator: ensureKey(dir, 'operator').keypair,
    poolAdmin: ensureKey(dir, 'pool-admin').keypair,
    trader: ensureKey(dir, 'trader').keypair,
    feePayer: ensureKey(dir, 'fee-payer').keypair,
  };
  await ensureFunded(chain, accounts.operator, 'operator', 200);
  await ensureFunded(chain, accounts.poolAdmin, 'pool admin', 50);
  await ensureFunded(chain, accounts.trader, 'trader', 50);
  await ensureFunded(chain, accounts.feePayer, 'fee payer', 50);
  return accounts;
}

