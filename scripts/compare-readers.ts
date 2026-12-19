// Read-only: runs the original readers (the ones the bot uses) and the faster ones (the ones the website uses) on the same wallet, one after the other, and says
// whether they gave the same answers and how many requests each made. Sends nothing.
//
// Usage: node scripts/compare-readers.ts --wallet C... [--stack 1|2]
//   --wallet  the wallet contract address (required)
//   --stack   1 or 2 (default 2)
import { Chain, findExitRule, findExitRuleFast, positionOf, positionOfFast, readContextFor, readWallet, readWalletFast, rpcUrlsFrom, testnetNetwork } from '@astro/chain';
import { buildAppConfig } from './make-app-config.ts';
import { readManifest } from './lib/manifest.ts';
import { UserError, run, say } from './lib/log.ts';

const FLAGS = new Set(['--wallet', '--stack']);

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] as string;
    if (!FLAGS.has(flag)) throw new UserError(`Unknown flag ${flag}. Flags: --wallet, --stack.`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UserError(`${flag} needs a value.`);
    values.set(flag, value);
  }
  const wallet = values.get('--wallet');
  if (wallet === undefined || !/^C[A-Z2-7]{55}$/.test(wallet)) throw new UserError('--wallet must be a contract address.');
  const id = (values.get('--stack') ?? '2') === '1' ? 'stack1' : 'stack2';
  const manifest = readManifest(undefined, 'Test SDF Network ; September 2015');
  if (!manifest) throw new UserError('deployments/testnet.json is missing.');
  const config = buildAppConfig(manifest, { commit: 'compare', builtAt: new Date().toISOString() });
  const stack = config.stacks.find((s) => s.id === id);
  if (stack?.pool === undefined || stack.policy === undefined) throw new UserError(`The build has no pool on ${id}.`);
  const urls = process.env['STELLAR_RPC_URLS'] || process.env['STELLAR_RPC_URL'] ? rpcUrlsFrom(process.env) : config.network.rpcs;
  const chain = new Chain(testnetNetwork(urls));
  let requests = 0;
  const server = chain.server as unknown as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(server))) {
    const original = server[name];
    if (name === 'constructor' || typeof original !== 'function') continue;
    server[name] = (...args: unknown[]) => {
      requests += 1;
      return (original as (...a: unknown[]) => unknown).apply(server, args);
    };
  }
  const ctx = readContextFor(chain, stack, 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF');
  const asset = [...stack.reserves].sort((a, b) => a.index - b.index)[0]?.asset;
  if (asset === undefined) throw new UserError('The stack has no asset.');
  const json = (value: unknown): string => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));
  const measure = async <T>(label: string, work: () => Promise<T>): Promise<{ label: string; value: T; requests: number; ms: number }> => {
    const before = requests;
    const start = Date.now();
    const value = await work();
    return { label, value, requests: requests - before, ms: Date.now() - start };
  };
  const pairs: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
    ['positionOf', () => positionOf(ctx, stack.pool as string, wallet, asset), () => positionOfFast(ctx, stack.pool as string, wallet, asset)],
    ['findExitRule', () => findExitRule(ctx, wallet, stack.pool as string, stack.policy as string), () => findExitRuleFast(ctx, wallet, stack.pool as string, stack.policy as string)],
    ['readWallet', () => readWallet(ctx, wallet, { pool: stack.pool as string, asset }), () => readWalletFast(ctx, wallet, { pool: stack.pool as string, asset })],
  ];
  for (const [name, original, fast] of pairs) {
    const a = await measure(name, original);
    const b = await measure(`${name}Fast`, fast);
    // the two reads are a moment apart, so a value that moved between them (a rate that accrues) is said, not hidden
    say(`${id} ${name}: ${json(a.value) === json(b.value) ? 'same answer' : 'DIFFERENT ANSWER'}; original ${a.requests} requests ${a.ms} ms; fast ${b.requests} requests ${b.ms} ms`);
    if (json(a.value) !== json(b.value)) say(`  original: ${json(a.value).slice(0, 300)}\n  fast:     ${json(b.value).slice(0, 300)}`);
  }
}

run(main);
