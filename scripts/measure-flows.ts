// Simulates every flow a visitor or the service can start, today, and sets each fee against its ceiling. Reads only: nothing is signed or sent, no key is read.
// The wallet flows use the probe wallet (`practice.probeWallet` in deployments/testnet.json, made by setup-probe-wallet.ts); the practice routes use the
// public addresses of the jumper, the trader, the dispenser and cover2 as sources (a simulation needs no signature).
// A flow that needs a state the chain is not in (a withdraw needs a position, an exit needs an alarm) is reported as such, never skipped silently.
//
// Usage: node scripts/measure-flows.ts       (no arguments; it refuses any)       Optional environment: LOG (a file to append the table to)
import { appendFileSync } from 'node:fs';
import { Asset, Networks, Operation } from '@stellar/stellar-sdk';
import {
  FEE_CEILING,
  PRACTICE_LIMITS,
  PROBE_INCLUSION_BID,
  READER_ADDRESS,
  UNIT,
  UserError,
  addr,
  bool,
  capFor,
  coverCall,
  coverTargetOf,
  i128,
  readCoverFacts,
  readRentStatus,
  u32,
} from '@astro/chain';
import type { Flow, StackConfig } from '@astro/chain';
import { DirectChain } from '@astro/sender';
import { loadNetwork } from './lib/config.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';

interface Row {
  flow: string;
  stack: string;
  fee?: number;
  ceiling?: number;
  note?: string;
}

export function parseArgs(argv: readonly string[]): void {
  if (argv.length > 0) throw new UserError(`This script takes no arguments (got ${argv.join(' ')}).`);
}

const lumens = (n: number): string => (n / 1e7).toFixed(3);

async function main(): Promise<void> {
  parseArgs(process.argv.slice(2));
  const network = loadNetwork();
  const chain = new DirectChain({ name: 'testnet', passphrase: Networks.TESTNET, rpcUrl: network.rpcUrl, rpcUrls: network.rpcUrls, friendbotUrl: '' });
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest?.practice || !manifest.practiceControls) throw new UserError('The deployment record has no practice accounts.');
  const probe = manifest.practice.probeWallet?.id;
  if (probe === undefined) throw new UserError('No probe wallet is recorded; run scripts/setup-probe-wallet.ts first.');
  const config = buildAppConfig(manifest, { commit: 'measure flows', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const xlm = Asset.native().contractId(network.passphrase);
  const rent = await readRentStatus(chain.server);
  const rows: Row[] = [];
  const simulate = async (flow: string, stack: string, ceilingOf: Flow | number, contract: string, fn: string, args: ReturnType<typeof addr>[], source = READER_ADDRESS, bid = PROBE_INCLUSION_BID): Promise<void> => {
    const ceiling = typeof ceilingOf === 'number' ? ceilingOf : capFor({ flow: ceilingOf }, undefined, rent.scale);
    try {
      const sim = await chain.simulateDirect(Operation.invokeContractFunction({ contract, function: fn, args }), source);
      rows.push({ flow, stack, fee: Number(sim.minResourceFee) + bid, ceiling });
    } catch (error) {
      const text = error instanceof Error ? error.message : String((error as { message?: unknown }).message ?? error);
      rows.push({ flow, stack, ceiling, note: `does not simulate: ${text.replace(/\s+/g, ' ').slice(0, 110)}` });
    }
  };

  step('Wallet flows, for the probe wallet (nothing is sent)');
  for (const stack of stacks) {
    const name = stack.id === 'stack1' ? 'Stack 1' : 'Stack 2';
    const symbol = stack.id === 'stack1' ? 'XLM' : 'PUSDC';
    const asset = stack.assets[symbol] as string;
    for (const [level, label] of [[0, 'Standard'], [1, 'Cautious']] as const) {
      await simulate(`supply and arm, ${label}`, name, 'arming', stack.helper as string, 'supply_and_arm', [addr(probe), addr(stack.pool as string), addr(asset), i128(stack.id === 'stack1' ? UNIT : 10n * UNIT), addr(stack.policy as string), u32(level)]);
    }
    let dearest: Row | undefined;
    for (const reserve of stack.reserves) {
      const before = rows.length;
      await simulate(`observation of one reserve`, name, 'observation', stack.observer as string, 'observe', [addr(stack.pool as string), addr(reserve.asset)]);
      const row = rows.splice(before)[0] as Row;
      if (dearest === undefined || (row.fee ?? 0) > (dearest.fee ?? 0)) dearest = row;
    }
    if (dearest !== undefined) rows.push({ ...dearest, flow: `observation (dearest of ${stack.reserves.length} reserves)` });
  }
  const one = stacks.find((s) => s.id === 'stack1') as StackConfig;
  await simulate('payment from the wallet', 'both', 'basic', xlm, 'transfer', [addr(probe), addr(one.helper as string), i128(UNIT)]);

  step('The practice routes of the service (their cap is 2,000,000 stroops, `PRACTICE_LIMITS.maxFee`)');
  const market = one.practiceMarket as string;
  const { jumper, dispenser, cover2 } = manifest.practiceControls;
  const trader = manifest.practice.trader;
  const cap = PRACTICE_LIMITS.maxFee;
  await simulate('jump (sell 6 QUSD)', 'Stack 1', cap, market, 'swap', [addr(jumper), bool(true), i128(PRACTICE_LIMITS.jumpQusd)], jumper, 0);
  // the restore sells practice tokens back; the trader holds some, the jumper does not while the price is where it should be: the same call, as the trader
  await simulate('restore (sell PRAC back, as the trader)', 'Stack 1', cap, market, 'swap', [addr(trader), bool(false), i128(100_000n)], trader, 0);
  await simulate('drip lumens', 'Stack 1', cap, xlm, 'transfer', [addr(dispenser), addr(probe), i128(PRACTICE_LIMITS.drip.xlm)], dispenser, 0);
  const pusdc = (stacks.find((s) => s.id === 'stack2') as StackConfig).assets['PUSDC'] as string;
  await simulate('drip practice USDC', 'Stack 2', cap, pusdc, 'transfer', [addr(dispenser), addr(probe), i128(PRACTICE_LIMITS.drip.pusdc)], dispenser, 0);
  const two = stacks.find((s) => s.id === 'stack2') as StackConfig;
  const target = cover2 !== undefined ? coverTargetOf(two, cover2) : undefined;
  if (target !== undefined && cover2 !== undefined) {
    const facts = await readCoverFacts(chain, target, { pulls: false });
    for (const action of ['pull', 'replace'] as const) {
      if (action === 'replace' && facts.queued === 0n) {
        rows.push({ flow: 'cover replace (dequeue)', stack: 'Stack 2', ceiling: cap, note: 'nothing is queued, so there is nothing to put back; the call is the same shape as the pull' });
        continue;
      }
      const call = coverCall(action, target, facts);
      await simulate(`cover ${action}`, 'Stack 2', cap, call.contract, call.fn, call.args as never, cover2, 0);
    }
  }

  step('Flows that need a state the pool is not in');
  rows.push({ flow: 'withdraw, disarm', stack: 'both', ceiling: FEE_CEILING.basic, note: 'need an armed wallet with a position: measured in the live proof' });
  rows.push({ flow: 'exit now, stranger exit', stack: 'both', ceiling: FEE_CEILING.exit, note: 'refused in a quiet pool (verdict not 0): the last real measurements were taken on the live deployment and scaled for the storage price' });

  const lines = [`storage price ${rent.perKb} stroops per kilobyte, ${rent.percentOfTarget.toFixed(1)} percent of the network's target (ceilings scaled by ${rent.scale.toFixed(2)})`, ''];
  lines.push('flow | stack | simulated fee (lumens) | ceiling (lumens) | fee as a share of the ceiling');
  for (const row of rows) {
    const share = row.fee !== undefined && row.ceiling ? `${Math.round((100 * row.fee) / row.ceiling)} percent` : '';
    lines.push(`${row.flow} | ${row.stack} | ${row.fee === undefined ? '-' : lumens(row.fee)} | ${row.ceiling === undefined ? '-' : lumens(row.ceiling)} | ${share}${row.note ? ` ${row.note}` : ''}`);
  }
  for (const line of lines) {
    say(line);
    if (process.env.LOG) appendFileSync(process.env.LOG, `${line}\n`);
  }
}

if (import.meta.main) run(main);
