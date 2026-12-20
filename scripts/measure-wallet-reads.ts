// Read-only count of the requests the wallet page makes to the public RPC node for each kind of read, so that the page's reading schedule can be stated in requests per minute.
// Nothing is signed or sent; it asks the public RPC node only (simulations and ledger reads, as the page does).
//
// Usage: node scripts/measure-wallet-reads.ts --wallet C... [--stack 1|2] [--runs n]
//   --wallet  the wallet contract address to read (required)
//   --stack   1 or 2 (default 1)
//   --runs    how many times each read is made, one after the other (default 3, at most 10)
// Environment: STELLAR_RPC_URLS (comma separated) or STELLAR_RPC_URL; default the endpoints of the site's own configuration.
import { ReadChain, alarmOf, positions, readContextFor, readSnapshot, readWalletFast, rpcUrlsFrom, testnetNetwork, readMoveFacts, readCoverFacts, coverTargetOf, DEPLOYER_ADDRESS } from '@astro/chain';
import type { Chain, StackConfig } from '@astro/chain';
import { loadPoolState, readRule, readRuleZero } from '@astro/wallet';
import type { RuleFound } from '@astro/wallet';
import type { PoolRead } from '@astro/wallet';
import { buildAppConfig } from './make-app-config.ts';
import { readManifest } from './lib/manifest.ts';
import { UserError, run, say } from './lib/log.ts';

const KNOWN_FLAGS = new Set(['--wallet', '--stack', '--runs']);

function parse(argv: string[]): { wallet: string; stack: 'stack1' | 'stack2'; runs: number } {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] as string;
    if (!KNOWN_FLAGS.has(flag)) throw new UserError(`Unknown flag ${flag}. Flags: --wallet, --stack, --runs.`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UserError(`${flag} needs a value.`);
    values.set(flag, value);
  }
  const wallet = values.get('--wallet');
  if (wallet === undefined || !/^C[A-Z2-7]{55}$/.test(wallet)) throw new UserError('--wallet must be a contract address (C and 55 more characters).');
  const stack = values.get('--stack') ?? '1';
  if (stack !== '1' && stack !== '2') throw new UserError('--stack must be 1 or 2.');
  const runs = Number(values.get('--runs') ?? '3');
  if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw new UserError('--runs must be a whole number from 1 to 10.');
  return { wallet, stack: stack === '1' ? 'stack1' : 'stack2', runs };
}

/** Counts every request the chain's server object makes. */
function counted(chain: Chain): Map<string, number> {
  const calls = new Map<string, number>();
  const server = chain.server as unknown as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(server))) {
    const original = server[name];
    if (typeof original !== 'function' || !/^(get|simulate|send)/.test(name)) continue;
    server[name] = async (...args: unknown[]) => {
      calls.set(name, (calls.get(name) ?? 0) + 1);
      return (original as (...a: unknown[]) => Promise<unknown>).apply(server, args);
    };
  }
  return calls;
}

async function main(): Promise<void> {
  const options = parse(process.argv.slice(2));
  const manifest = readManifest(undefined, 'Test SDF Network ; September 2015');
  if (!manifest) throw new UserError('deployments/testnet.json is missing.');
  const config = buildAppConfig(manifest, { commit: 'measure', builtAt: new Date().toISOString() });
  const urls = process.env['STELLAR_RPC_URLS'] || process.env['STELLAR_RPC_URL'] ? rpcUrlsFrom(process.env) : config.network.rpcs;
  const chain = new ReadChain(testnetNetwork(urls));
  const calls = counted(chain);
  const stacks = config.stacks as unknown as StackConfig[];
  const stack1 = stacks.find((s) => s.id === 'stack1') as StackConfig;
  const stack = stacks.find((s) => s.id === options.stack);
  if (stack === undefined) throw new UserError(`The build has no ${options.stack}.`);
  const poolRead = (c: Chain): PoolRead => ({ chain: c, stack, stacks: stacks as unknown as PoolRead['stacks'], viewer: DEPLOYER_ADDRESS });
  const xlm = stack1.assets['XLM'] as string;
  const controls = config.practiceControls;
  const reads: Record<string, () => Promise<unknown>> = {
    'full read (wallet block, rule 0 and pool, as one snapshot)': () =>
      readSnapshot(chain, async (c) => Promise.all([readWalletFast(readContextFor(c, stack1, DEPLOYER_ADDRESS), options.wallet, { pool: stack1.pool as string, asset: xlm }), readRuleZero(c, DEPLOYER_ADDRESS, options.wallet), loadPoolState(poolRead(c), options.wallet)])),
    'light read (the pool state: holdings, exit rule and alarm, supplied)': () => readSnapshot(chain, (c) => loadPoolState(poolRead(c), options.wallet)),
    'light watch (the alarm of the known exit rule, and the raw position: what the page asks every 10 seconds)': async () => {
      const found = (await readRule(poolRead(chain), options.wallet)) as RuleFound | undefined;
      calls.clear();
      const ctx = readContextFor(chain, stack, DEPLOYER_ADDRESS);
      return readSnapshot(chain, (c) => Promise.all([found === undefined ? undefined : alarmOf({ ...ctx, chain: c }, options.wallet, found.rule), positions(c, DEPLOYER_ADDRESS, stack.pool as string, options.wallet)]));
    },
    'exit rule and alarm only (readRule)': () => readSnapshot(chain, (c) => readRule(poolRead(c), options.wallet)),
    'wallet block only (readWalletFast: lumens, position, exit rule)': () => readSnapshot(chain, (c) => readWalletFast(readContextFor(c, stack1, DEPLOYER_ADDRESS), options.wallet, { pool: stack1.pool as string, asset: xlm })),
    ...(controls !== undefined ? { 'practice price facts (Stack 1)': () => readMoveFacts(chain, stack1, controls.jumper) } : {}),
    ...(controls?.cover2 !== undefined ? { 'practice cover facts (Stack 2)': () => readCoverFacts(chain, coverTargetOf(stacks.find((s) => s.id === 'stack2') as StackConfig, controls.cover2 as string) as NonNullable<ReturnType<typeof coverTargetOf>>, { pulls: false }) } : {}),
  };
  say(`Counting reads of ${options.wallet} on ${options.stack}, ${options.runs} time(s) each, from ${urls.join(', ')}`);
  for (const [name, read] of Object.entries(reads)) {
    const totals: number[] = [];
    let detail = '';
    for (let i = 0; i < options.runs; i++) {
      calls.clear();
      await read().catch((error: unknown) => say(`  (a read failed: ${error instanceof Error ? error.message.slice(0, 80) : 'error'})`));
      totals.push([...calls.values()].reduce((sum, n) => sum + n, 0));
      detail = [...calls.entries()].map(([method, n]) => `${method} ${n}`).join(', ');
    }
    say(`${name}: ${totals.join(', ')} requests per read (last: ${detail})`);
  }
}

run(main);
