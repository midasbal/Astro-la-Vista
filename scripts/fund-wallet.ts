// Sends practice tokens to a wallet address on Stack 2, with the operator key. Node only, on the server: the operator is the admin of
// the practice tokens, so its key never goes near the browser, and a page can only tell a person to ask for this.
//
// Usage: node scripts/fund-wallet.ts <wallet address> --stack 2 [--asset PUSDC|PCOL] [--amount N]
//   --asset   PUSDC (default) or PCOL: the two tokens Stack 2's pool takes
//   --amount  whole tokens, default 1,000, at most 100,000
// Only a contract address (a wallet) is accepted, and only on Stack 2.
import { StrKey } from '@stellar/stellar-sdk';
import { KNOWN } from '@astro/chain';
import { addr, i128 } from './lib/chain.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { loadKey } from './lib/keys.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { tokenBalance } from './lib/blend.ts';

const UNIT = 10_000_000n;
export const DEFAULT_AMOUNT = 1_000n;
export const MAX_AMOUNT = 100_000n;
export const ASSETS = ['PUSDC', 'PCOL'] as const;

export interface Request {
  wallet: string;
  asset: (typeof ASSETS)[number];
  amount: bigint;
}

/** Reads the command line. Anything unclear is refused: this script moves practice money with an admin key. */
export function parseArgs(args: string[]): Request {
  const wallet = args.find((arg) => !arg.startsWith('--') && args[args.indexOf(arg) - 1] !== '--stack' && args[args.indexOf(arg) - 1] !== '--asset' && args[args.indexOf(arg) - 1] !== '--amount');
  const option = (name: string): string | undefined => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : args[at + 1];
  };
  if (option('--stack') !== '2') throw new UserError('Only Stack 2 can be funded from here: pass --stack 2. (Stack 1 wallets are funded with test lumens from the page.)');
  if (wallet === undefined || !StrKey.isValidContract(wallet)) throw new UserError('Give the wallet address (a contract address starting with C) as the first argument.');
  const asset = option('--asset') ?? 'PUSDC';
  if (!(ASSETS as readonly string[]).includes(asset)) throw new UserError(`--asset is one of ${ASSETS.join(', ')}.`);
  const text = option('--amount') ?? String(DEFAULT_AMOUNT);
  if (!/^[1-9]\d{0,5}$/.test(text)) throw new UserError('--amount is a whole number of tokens, from 1 to 100000.');
  const amount = BigInt(text);
  if (amount > MAX_AMOUNT) throw new UserError('--amount is at most 100000.');
  return { wallet, asset: asset as Request['asset'], amount };
}

async function main(): Promise<void> {
  const request = parseArgs(process.argv.slice(2));
  const chain = new Chain(loadNetwork());
  const manifest = readManifest(undefined, chain.network.passphrase);
  const token = manifest?.stack2?.tokens[request.asset];
  if (token === undefined) throw new UserError('Stack 2 is not set up. Run scripts/setup-stack2.ts first.');
  // the operator key must already exist: a fresh key cannot mint and would only fail in a confusing way
  const operator = loadKey(chain.network.secretsDir, 'operator');
  if ((await chain.wasmHashOf(request.wallet)) !== KNOWN.accountWasmHash) throw new UserError('There is no wallet of ours at that address (it must run the shared smart account code).');
  step(`Send ${request.amount} ${request.asset} (practice token, Stack 2) to ${request.wallet}`);
  const before = await tokenBalance(chain, operator.publicKey(), token, request.wallet);
  const tx = await chain.invoke(operator, token, 'mint', [addr(request.wallet), i128(request.amount * UNIT)], { label: `mint ${request.asset} to the wallet`, quiet: true });
  const after = await tokenBalance(chain, operator.publicKey(), token, request.wallet);
  if (after - before !== request.amount * UNIT) throw new UserError(`The wallet's balance changed by ${Number(after - before) / 1e7}, not ${request.amount}.`);
  say(`  tx ${tx.hash}: the wallet now holds ${Number(after) / 1e7} ${request.asset}`);
}

if (import.meta.main) run(main);
