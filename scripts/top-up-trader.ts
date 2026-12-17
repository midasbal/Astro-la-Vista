// Tops up the practice trader (the account the follower trades with) with practice tokens from our operator: the operator is the issuer of PRAC and QUSD
// and mints them. The trader needs QUSD to push the practice price up and PRAC to push it down; a step moves well under 1 QUSD or 0.1 PRAC, so a top-up is rare.
// Nothing is sent unless --send is given; without it the script only reads and says what it would do.
// Usage: SECRETS_DIR=<keys directory> node scripts/top-up-trader.ts [--prac UNITS] [--qusd UNITS] [--send]
//   --prac UNITS   mint this many whole PRAC to the trader (default 0; at most 100)
//   --qusd UNITS   mint this many whole QUSD to the trader (default 0; at most 10,000)
//   --send         really mint (without it: a dry run that reads the balances and prints the plan)
import { addr, i128 } from '@astro/chain';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { ensureKey } from './lib/keys.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';

const UNIT = 10_000_000n;
const MAX = { prac: 100n, qusd: 10_000n } as const;

export interface TopUp {
  prac: bigint;
  qusd: bigint;
  send: boolean;
}

/** The arguments, strictly: a flag this script does not define is an error, never ignored. */
export function parseArgs(args: readonly string[]): TopUp {
  const out: TopUp = { prac: 0n, qusd: 0n, send: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg === '--send') out.send = true;
    else if (arg === '--prac' || arg === '--qusd') {
      const value = args[i + 1];
      if (value === undefined || !/^\d{1,6}$/.test(value)) throw new UserError(`${arg} needs a whole number of units.`);
      const units = BigInt(value);
      const key = arg === '--prac' ? 'prac' : 'qusd';
      if (units > MAX[key]) throw new UserError(`${arg} is at most ${MAX[key]} units.`);
      out[key] = units * UNIT;
      i += 1;
    } else throw new UserError(`Unknown argument ${arg}. See the top of scripts/top-up-trader.ts.`);
  }
  return out;
}

async function main(): Promise<void> {
  const want = parseArgs(process.argv.slice(2));
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest?.practice) throw new UserError('The deployment record has no practice stack.');
  const operator = ensureKey(network.secretsDir, 'operator').keypair;
  if (operator.publicKey() !== manifest.practice.operator) throw new UserError('The operator key in the secrets directory is not the account the deployment record names.');
  const trader = manifest.practice.trader;
  const tokens = { PRAC: manifest.practice.assets['PRAC'] as string, QUSD: manifest.practice.assets['QUSD'] as string };
  step('The trader now');
  for (const [name, token] of Object.entries(tokens)) say(`  ${name}: ${Number(BigInt(await chain.read<bigint>(token, 'balance', [addr(trader)]))) / 1e7}`);
  step(want.send ? 'Mint' : 'Dry run (nothing is sent; add --send to mint)');
  for (const [name, amount] of [['PRAC', want.prac], ['QUSD', want.qusd]] as const) {
    if (amount === 0n) continue;
    say(`  ${name}: ${want.send ? 'minting' : 'would mint'} ${Number(amount) / 1e7} to the trader`);
    if (want.send) {
      const done = await chain.invoke(operator, tokens[name], 'mint', [addr(trader), i128(amount)], { label: `mint ${name} to the trader`, quiet: true });
      say(`  tx ${done.hash}`);
    }
  }
  if (want.prac === 0n && want.qusd === 0n) say('  nothing asked for (--prac and --qusd are both 0)');
}

if (import.meta.main) run(main);
