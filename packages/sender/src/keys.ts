// The bot's own accounts: plain testnet accounts made by the bot itself, funded by friendbot, kept in a mode 600 file each. They hold
// worthless testnet lumens and pay fees; they own nothing else. A key is only ever read back by this code; only its public part is shown.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { UserError } from '@astro/chain';
import type { Chain, TxSource } from '@astro/chain';

/** Reads a secret key file. Refuses one that anyone but its owner can open. Names the path and mode, never the content. */
export function loadKeyFile(path: string): Keypair {
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o077) !== 0) throw new UserError(`${path} has mode ${mode.toString(8)}; others can read it. Run: chmod 600 ${path}`);
  try {
    return Keypair.fromSecret(readFileSync(path, 'utf8').trim());
  } catch {
    throw new UserError(`${path} does not hold a valid secret key.`);
  }
}

/** The bot's source keys `bot-source-1.key` to `bot-source-N.key` in `dir`: read when they exist, made when they do not. */
export function loadOrCreateKeys(dir: string, count: number): { keypairs: Keypair[]; created: number } {
  if (!Number.isInteger(count) || count < 1 || count > 32) throw new UserError('The number of sources must be a whole number from 1 to 32.');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const keypairs: Keypair[] = [];
  let created = 0;
  for (let i = 1; i <= count; i++) {
    const path = join(dir, `bot-source-${i}.key`);
    if (existsSync(path)) {
      keypairs.push(loadKeyFile(path));
      continue;
    }
    const keypair = Keypair.random();
    try {
      // "wx": two first starts at once cannot both write, and an existing key is never overwritten
      writeFileSync(path, `${keypair.secret()}\n`, { mode: 0o600, flag: 'wx' });
      keypairs.push(keypair);
      created += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      keypairs.push(loadKeyFile(path));
    }
  }
  return { keypairs, created };
}

/** Gives every source account friendbot's lumens if it does not exist yet. Returns the balances in lumens. */
export async function fundSources(chain: Pick<Chain, 'friendbot' | 'xlmBalance'>, sources: readonly TxSource[]): Promise<Map<string, number>> {
  const balances = new Map<string, number>();
  for (const source of sources) {
    const key = source.publicKey();
    let balance = await chain.xlmBalance(key);
    if (balance === undefined) {
      await chain.friendbot(key);
      balance = (await chain.xlmBalance(key)) ?? 0;
    }
    balances.set(key, balance);
  }
  return balances;
}

/** A source for a signing key: only the transaction hash is ever signed. */
export const sourceOf = (keypair: Keypair): TxSource => ({ publicKey: () => keypair.publicKey(), sign: (hash) => keypair.sign(hash as Buffer) });
