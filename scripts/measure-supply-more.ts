// Read-only: simulates the wallet's own plain supply to a pool (the first step of "Supply more") with the network recording the authorizations, and
// says the fee against the ceiling the page uses for it. Nothing is signed or sent. The simulation does not run the wallet's rule check (nobody
// has signed), so it shows that the pool call and the token transfer under it are valid for this wallet and what they cost, not that a passkey is accepted.
//
// Usage: node scripts/measure-supply-more.ts --wallet C... [--stack 1|2] [--amount whole units, default 1]
//   --wallet  the wallet contract address (required)
//   --stack   1 or 2 (default 2)
//   --amount  how much to supply in whole units of the first asset the wallet holds (default 1)
import { FEE_CEILING, REQ, request, rpcUrlsFrom, submitArgs, testnetNetwork, tokenBalance, ReadChain, READER_ADDRESS } from '@astro/chain';
import { Operation } from '@stellar/stellar-sdk';
import { buildAppConfig } from './make-app-config.ts';
import { readManifest } from './lib/manifest.ts';
import { UserError, run, say } from './lib/log.ts';

const FLAGS = new Set(['--wallet', '--stack', '--amount']);

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] as string;
    if (!FLAGS.has(flag)) throw new UserError(`Unknown flag ${flag}. Flags: --wallet, --stack, --amount.`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UserError(`${flag} needs a value.`);
    values.set(flag, value);
  }
  const wallet = values.get('--wallet');
  if (wallet === undefined || !/^C[A-Z2-7]{55}$/.test(wallet)) throw new UserError('--wallet must be a contract address.');
  const id = (values.get('--stack') ?? '2') === '1' ? 'stack1' : 'stack2';
  const amount = BigInt(Math.round(Number(values.get('--amount') ?? '1') * 1e7));
  if (amount <= 0n) throw new UserError('--amount must be more than 0.');
  const manifest = readManifest(undefined, 'Test SDF Network ; September 2015');
  if (!manifest) throw new UserError('deployments/testnet.json is missing.');
  const config = buildAppConfig(manifest, { commit: 'measure', builtAt: new Date().toISOString() });
  const stack = config.stacks.find((s) => s.id === id);
  if (stack?.pool === undefined) throw new UserError(`The build has no pool on ${id}.`);
  const urls = process.env['STELLAR_RPC_URLS'] || process.env['STELLAR_RPC_URL'] ? rpcUrlsFrom(process.env) : config.network.rpcs;
  const chain = new ReadChain(testnetNetwork(urls));
  for (const reserve of [...stack.reserves].sort((a, b) => a.index - b.index)) {
    const held = await tokenBalance(chain, READER_ADDRESS, reserve.asset, wallet);
    if (held < amount) continue;
    try {
      const sim = await chain.simulateDirect(Operation.invokeContractFunction({ contract: stack.pool, function: 'submit', args: submitArgs(wallet, [request(REQ.supply, reserve.asset, amount)]) }));
      const fee = Number(sim.minResourceFee) + 100_000;
      say(`${id}: supply ${Number(amount) / 1e7} of ${reserve.asset.slice(0, 6)}... (wallet holds ${Number(held) / 1e7}) simulates; fee ${fee} stroops against the basic ceiling ${FEE_CEILING.basic} (${Math.round((100 * fee) / FEE_CEILING.basic)} percent)`);
    } catch (error) {
      say(`${id}: supply of ${reserve.asset.slice(0, 6)}... does not simulate: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    }
    return;
  }
  say(`${id}: the wallet holds none of the pool's assets in that amount; nothing was simulated.`);
}

run(main);
