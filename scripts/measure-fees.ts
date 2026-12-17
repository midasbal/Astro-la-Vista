// Measures what the flows cost on testnet against the practice pool (8 reserves), by simulation and by real
// transactions: arming with 1 and with 4 guarded reserves, supply and arm through the helper, re-arm through the helper,
// and the read cost of an exit. Wallets are kept in the secrets directory under their names, so a second run finds them
// armed and measures only what is still new. Output is a table of the numbers the relay's fee ceilings are set from.
// Usage: node scripts/measure-fees.ts
import { Operation } from '@stellar/stellar-sdk';
import { REQUEST, positions, request, submitArgs } from './lib/blend.ts';
import { Chain, FEE_CEILING, addr, resourcesOf, sym, u32, vec } from './lib/chain.ts';
import type { Resources } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { describe, helperFlow } from './helper-flow.ts';
import { run, say, step } from './lib/log.ts';
import { loadPractice, namedWallet, topUp } from './lib/practice.ts';
import type { Practice } from './lib/practice.ts';

const UNIT = 10_000_000n;
const I128_MAX = 2n ** 127n - 1n;
/** The ceilings under discussion, in stroops. */
const CEILING = { arming: FEE_CEILING.arming, exit: 5_000_000 };

interface Row {
  flow: string;
  how: string;
  guarded: number | '';
  priced: number | '';
  resources: Resources;
  resourceFee: number;
  total: number;
}

const rows: Row[] = [];
const BASE_FEE = 100;

function record(flow: string, how: string, guarded: number | '', priced: number | '', resources: Resources, resourceFee: number, charged?: number): void {
  rows.push({ flow, how, guarded, priced, resources, resourceFee, total: charged ?? resourceFee + BASE_FEE });
}

/** Simulates a read as the fee payer and records what it would cost. */
async function simulated(chain: Chain, practice: Practice, flow: string, guarded: number | '', priced: number | '', contract: string, fn: string, args: Parameters<typeof Operation.invokeContractFunction>[0]['args']): Promise<void> {
  const sim = await chain.simulate(practice.accounts.feePayer.publicKey(), Operation.invokeContractFunction({ contract, function: fn, args }));
  record(flow, 'simulation', guarded, priced, resourcesOf(sim.transactionData.build()), Number(sim.minResourceFee));
}

async function directArm(chain: Chain, practice: Practice, name: string, supplies: string[]): Promise<void> {
  const { feePayer } = practice.accounts;
  const xlm = practice.assets['XLM'] as string;
  const { wallet } = await namedWallet(chain, practice, name);
  if ((await wallet.findExitRule(practice.viewer, practice.pool, practice.policy)) !== undefined) {
    say(`  ${name}: already armed, nothing new to measure`);
    return;
  }
  const requests = [];
  for (const symbol of supplies) {
    const asset = practice.assets[symbol] as string;
    if (symbol !== 'XLM') await topUp(chain, practice, symbol, wallet.address, 100n * UNIT);
    if (((await positions(chain, practice.viewer, practice.pool, wallet.address)).supply.get(practice.index.get(asset) as number) ?? 0n) === 0n) requests.push(request(REQUEST.supply, asset, 50n * UNIT));
  }
  if (requests.length > 0) await wallet.call(feePayer, practice.pool, 'submit', submitArgs(wallet.address, requests), 0, true, { label: `supply ${supplies.join(', ')} (type 0)` });
  const armed = await wallet.armExitRule(feePayer, { pool: practice.pool, supplied: xlm, level: 0, policy: practice.policy });
  const counts = await chain.view<{ guarded: unknown[]; watch: unknown[] }>(practice.viewer, practice.policy, 'armed', [addr(wallet.address), u32(armed.rule)]);
  say(`  ${describe(`${name} arm`, armed.tx)}; share rate guarded in ${counts.guarded.length} reserves`);
  record(`arm (direct)`, 'real transaction', counts.guarded.length, counts.watch.length, armed.tx.resources, armed.tx.resourceFee, armed.tx.feeCharged);
}

async function main(): Promise<void> {
  const chain = new Chain(loadNetwork());
  const practice = await loadPractice(chain);
  const xlm = practice.assets['XLM'] as string;

  step('Arm directly with 1 and with 4 guarded reserves');
  await directArm(chain, practice, 'measure-arm-1', ['XLM']);
  await directArm(chain, practice, 'measure-arm-4', ['XLM', 'PRAC', 'TBTC', 'TETH']);

  step('Supply and arm, then re-arm, through the helper with 1 and with 4 guarded reserves');
  for (const [name, extra] of [['measure-helper-1', []], ['measure-helper-4', ['PRAC', 'TBTC', 'TETH']]] as const) {
    const flow = await helperFlow(chain, practice, name, [...extra]);
    if (flow.supplyAndArm) {
      say(`  ${describe(`${name} supply and arm`, flow.supplyAndArm)}`);
      record('supply and arm (helper)', 'real transaction', flow.guarded, flow.priced, flow.supplyAndArm.resources, flow.supplyAndArm.resourceFee, flow.supplyAndArm.feeCharged);
    }
    say(`  ${describe(`${name} re-arm`, flow.rearm)}`);
    record('re-arm (helper)', 'real transaction', flow.guarded, flow.priced, flow.rearm.resources, flow.rearm.resourceFee, flow.rearm.feeCharged);
  }

  step('What an exit reads, by simulating the policy\'s verdict for a quiet pool (it reads everything before it refuses)');
  for (const name of ['measure-arm-1', 'measure-helper-4']) {
    const { wallet } = await namedWallet(chain, practice, name);
    const rule = (await wallet.findExitRule(practice.viewer, practice.pool, practice.policy)) as number;
    const counts = await chain.view<{ guarded: unknown[]; watch: unknown[] }>(practice.viewer, practice.policy, 'armed', [addr(wallet.address), u32(rule)]);
    const call = vec([addr(wallet.address), addr(wallet.address), addr(wallet.address), vec([request(REQUEST.withdraw, xlm, I128_MAX)])]);
    await simulated(chain, practice, 'exit verdict, quiet (all reads, then a refusal)', counts.guarded.length, counts.watch.length, practice.policy, 'exit_verdict', [addr(wallet.address), u32(rule), addr(practice.pool), sym('submit'), call]);
  }

  step('One observation, by simulation');
  await simulated(chain, practice, 'observe one reserve (no debt)', '', '', practice.observer, 'observe', [addr(practice.pool), addr(xlm)]).catch(() => undefined);

  step('Results');
  say('| Flow | How | Share rate guarded | Prices read | Instructions | Entries read | Entries written | Bytes written | Resource fee | Total fee |');
  say('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const row of rows) {
    say(`| ${row.flow} | ${row.how} | ${row.guarded} | ${row.priced} | ${row.resources.instructions} | ${row.resources.readEntries} | ${row.resources.writeEntries} | ${row.resources.writeBytes} | ${row.resourceFee} | ${row.total} |`);
  }
  const worstArming = Math.max(...rows.filter((r) => /arm/.test(r.flow)).map((r) => r.total));
  say(`\nLargest arming flow measured: ${worstArming} stroops (ceiling under discussion ${CEILING.arming}); exits and observations: ${CEILING.exit}.`);
}

if (import.meta.main) run(main);
