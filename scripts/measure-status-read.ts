// Read-only timing of the public status page's reads for one wallet: how long `readPoolStatus` takes on a stack, how many requests it makes to
// the RPC node, and what each kind of request cost. Nothing is signed or sent; it asks the public RPC node only. Used to compare the status
// page before and after a change (the output is the evidence in the notes).
//
// Usage: node scripts/measure-status-read.ts --wallet C... [--stack 1|2] [--runs n] [--chain plain|fast]
//   --wallet  the wallet contract address to read (required)
//   --stack   1 or 2 (default 2)
//   --runs    how many times to read, one after the other (default 3, at most 10)
//   --chain   plain: the library's own Chain; fast: the chain the site uses now (default fast)
// Environment: STELLAR_RPC_URLS (comma separated) or STELLAR_RPC_URL; default the endpoints of the site's own configuration.
import { Chain, ReadChain, rpcUrlsFrom, testnetNetwork } from '@astro/chain';
import { readLastExit, readPoolStatus } from '@astro/wallet';
import type { PoolRead } from '@astro/wallet';
import { buildAppConfig } from './make-app-config.ts';
import { readManifest } from './lib/manifest.ts';
import { UserError, run, say } from './lib/log.ts';

const KNOWN_FLAGS = new Set(['--wallet', '--stack', '--runs', '--chain']);

function parse(argv: string[]): { wallet: string; stack: 'stack1' | 'stack2'; runs: number; chain: 'plain' | 'fast' } {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] as string;
    if (!KNOWN_FLAGS.has(flag)) throw new UserError(`Unknown flag ${flag}. Flags: --wallet, --stack, --runs, --chain.`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UserError(`${flag} needs a value.`);
    values.set(flag, value);
  }
  const wallet = values.get('--wallet');
  if (wallet === undefined || !/^C[A-Z2-7]{55}$/.test(wallet)) throw new UserError('--wallet must be a contract address (C and 55 more characters).');
  const stack = values.get('--stack') ?? '2';
  if (stack !== '1' && stack !== '2') throw new UserError('--stack must be 1 or 2.');
  const runs = Number(values.get('--runs') ?? '3');
  if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw new UserError('--runs must be a whole number from 1 to 10.');
  const chain = values.get('--chain') ?? 'fast';
  if (chain !== 'plain' && chain !== 'fast') throw new UserError('--chain must be plain or fast.');
  return { wallet, stack: stack === '1' ? 'stack1' : 'stack2', runs, chain };
}

/** Counts and times every request the chain's server object makes. */
function counted(chain: Chain): { calls: Map<string, { n: number; ms: number }> } {
  const calls = new Map<string, { n: number; ms: number }>();
  const server = chain.server as unknown as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(server))) {
    const original = server[name];
    if (typeof original !== 'function' || !/^(get|simulate|send)/.test(name)) continue;
    server[name] = async (...args: unknown[]) => {
      const started = performance.now();
      try {
        return await (original as (...a: unknown[]) => Promise<unknown>).apply(server, args);
      } finally {
        const entry = calls.get(name) ?? { n: 0, ms: 0 };
        entry.n += 1;
        entry.ms += performance.now() - started;
        calls.set(name, entry);
      }
    };
  }
  return { calls };
}

async function main(): Promise<void> {
  const options = parse(process.argv.slice(2));
  const manifest = readManifest(undefined, 'Test SDF Network ; September 2015');
  if (!manifest) throw new UserError('deployments/testnet.json is missing.');
  const config = buildAppConfig(manifest, { commit: 'measure', builtAt: new Date().toISOString() });
  const urls = process.env['STELLAR_RPC_URLS'] || process.env['STELLAR_RPC_URL'] ? rpcUrlsFrom(process.env) : config.network.rpcs;
  const network = testnetNetwork(urls);
  const chain = options.chain === 'fast' ? new ReadChain(network) : new Chain(network);
  const { calls } = counted(chain);
  const stacks = config.stacks as PoolRead['stacks'] extends readonly (infer S)[] ? S[] : never;
  const stack = stacks.find((s) => s.id === options.stack);
  if (stack === undefined) throw new UserError(`The build has no ${options.stack}.`);
  const read: PoolRead = { chain, stack, stacks, viewer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF' };
  say(`Reading ${options.wallet} on ${options.stack} with the ${options.chain} chain, ${options.runs} time(s), from ${urls.join(', ')}`);
  for (let i = 1; i <= options.runs; i++) {
    calls.clear();
    const started = performance.now();
    const status = await readPoolStatus(read, options.wallet);
    const status_ms = performance.now() - started;
    const exitStarted = performance.now();
    if (status.armed !== undefined) await readLastExit(read, options.wallet, status.armed.armedLedger).catch(() => undefined);
    const exit_ms = performance.now() - exitStarted;
    const total = [...calls.values()].reduce((sum, c) => sum + c.n, 0);
    const parts = [...calls.entries()].map(([name, c]) => `${name} ${c.n} (${Math.round(c.ms)} ms summed)`).join(', ');
    say(`run ${i}: status ${Math.round(status_ms)} ms, last exit ${Math.round(exit_ms)} ms, ${total} requests: ${parts}; state ${status.wallet.state}, alarm ${status.alarm ?? 'none'}, position ${status.position === undefined ? 'none' : 'some'}`);
  }
}

run(main);
