// Read-only check of the library's readers against the chain, on both stacks: for every armed check wallet it reads the alarm,
// the status, the armed record, the policy's verdict for a one stroop withdrawal and the wallet's state, and checks that the
// pre-arm backstop threshold equals the one the policy reports in `status`. Sends nothing.
//
// Usage: node scripts/check-readers.ts
import { alarmOf, armedOf, backstopCheck, describeVerdict, readContextFor, readWallet, request, REQ, statusOf, verdictOf } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { buildAppConfig } from './make-app-config.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { UserError, run, say } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';

async function checkOne(chain: Chain, viewer: string, stack: StackConfig, pool: string, wallet: string, rule: number, label: string): Promise<boolean> {
  const ctx = readContextFor(chain, stack, viewer);
  const armed = await armedOf(ctx, wallet, rule);
  const asset = armed.guarded[0] as string;
  const alarm = await alarmOf(ctx, wallet, rule);
  const status = await statusOf(ctx, wallet, rule);
  const check = await backstopCheck(ctx, pool);
  const verdict = await verdictOf(ctx, wallet, rule, pool, [request(REQ.withdraw, asset, 1n)]);
  const view = await readWallet(ctx, wallet, { pool, asset });
  const same = check.threshold === status.threshold;
  say(`${label}: alarm ${alarm} (status reason ${status.reason}), verdict ${verdict} (${describeVerdict(verdict)}), state ${view.state}, threshold ${check.threshold} ${same ? 'equals' : 'DIFFERS FROM'} status ${status.threshold}, above warning line ${check.aboveLine}`);
  return same && alarm === status.reason && view.rule === rule;
}

async function main(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest?.practice) throw new UserError('The manifest has no practice record.');
  const config = buildAppConfig(manifest, { commit: 'check', builtAt: new Date().toISOString() });
  const viewer = manifest.practice.feePayer;
  let ok = true;
  const stack1 = config.stacks.find((s) => s.id === 'stack1');
  const wallet1 = manifest.practice.checkWallet;
  if (stack1?.pool && wallet1) ok = (await checkOne(chain, viewer, stack1, stack1.pool, wallet1.id, wallet1.armedRule, 'stack1')) && ok;
  const stack2 = config.stacks.find((s) => s.id === 'stack2');
  for (const pool of manifest.stack2?.pools ?? []) {
    if (!stack2 || !pool.checkWallet) continue;
    ok = (await checkOne(chain, viewer, { ...stack2, pool: pool.id }, pool.id, pool.checkWallet.id, pool.checkWallet.armedRule, `stack2 run ${pool.run}`)) && ok;
  }
  if (!ok) throw new UserError('A reader disagrees with the policy.');
  say('check-readers: the readers agree with the policy on every check wallet.');
}

if (import.meta.main) run(main);
