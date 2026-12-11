// Retires one of our own check wallets on a Stack 2 run that is not served: the whole position is withdrawn to the wallet itself (the
// owner's path, signed by rule 0), then its exit rule is removed, so that no funded wallet is left armed on a pool nobody watches. Our own
// keys only (the wallet's software passkey and the fee payer, both in the secrets directory); the run's record of its check wallet is
// cleared afterwards. Every effect is confirmed from chain reads.
// Usage: node scripts/retire-wallet.ts --run N [--name PASSKEY_NAME] [--dry-run]
//   --name   the wallet's passkey file without "-passkey.json" (default stack2-smoke-run<N>, the name smoke-stack2.ts gives)
import { DEPLOYER_ADDRESS, UserError, fmt, positionOf, readContextFor } from '@astro/chain';
import type { StackConfig, TxSource } from '@astro/chain';
import { findExitRuleAmong } from '@astro/chain';
import { planWithdraw, prepareDisarm, prepareWithdraw } from '@astro/wallet';
import type { PoolEnv } from '@astro/wallet';
import type { SoftPasskey } from '@astro/wallet/soft';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { ensureKey, loadSecretJson } from './lib/keys.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest, writeManifest } from './lib/manifest.ts';
import { SoftWallet } from './lib/wallet.ts';
import { buildAppConfig } from './make-app-config.ts';

/** A position under this many stroops is dust, as for the bot and check-live. */
const DUST_STROOPS = 10_000n;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const option = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const dry = args.includes('--dry-run');
  const runNumber = Number(option('--run'));
  if (!Number.isInteger(runNumber) || runNumber < 1) throw new UserError('--run N is needed (the run whose check wallet is retired).');
  const name = option('--name') ?? `stack2-smoke-run${runNumber}`;
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest?.stack2) throw new UserError('Stack 2 is not set up.');
  const entry = manifest.stack2.pools.find((pool) => pool.run === runNumber);
  if (!entry?.checkWallet) throw new UserError(`Run ${runNumber} has no check wallet recorded.`);
  const config = buildAppConfig(manifest, { commit: 'retire', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const two = stacks.find((s) => s.id === 'stack2') as StackConfig;
  const known = two.runs?.find((r) => r.run === runNumber);
  if (known === undefined) throw new UserError(`Run ${runNumber} is not in the app config.`);
  const through: StackConfig = { ...two, run: runNumber, pool: known.pool, reserves: known.reserves };
  const policy = two.policy as string;

  const passkey = loadSecretJson<SoftPasskey>(network.secretsDir, `${name}-passkey.json`);
  if (passkey === undefined) throw new UserError(`There is no passkey file named ${name} in the secrets directory; nothing was done.`);
  const wallet = await SoftWallet.open(chain, entry.checkWallet.id, passkey);
  const payer = ensureKey(network.secretsDir, 'fee-payer').keypair as unknown as TxSource;
  const env: PoolEnv = { chain, payer, stack: through, stacks, viewer: DEPLOYER_ADDRESS };
  const ctx = readContextFor(chain, through, DEPLOYER_ADDRESS);
  say(`run ${runNumber}: pool ${known.pool}, wallet ${wallet.address}, served: ${known.served}`);

  const supplied = async (): Promise<Array<{ symbol: string; asset: string; value: bigint }>> => {
    const found = [];
    for (const [symbol, asset] of Object.entries(two.assets)) {
      if (!through.reserves.some((r) => r.asset === asset)) continue;
      const held = await positionOf(ctx, known.pool, wallet.address, asset);
      // the owner's withdrawal keeps a small margin, so a few stroops can stay: under the dust line (as for the bot) it is not a position
      if (held.value >= DUST_STROOPS) found.push({ symbol, asset, value: held.value });
    }
    return found;
  };

  step('Before');
  const before = await supplied();
  for (const item of before) say(`  supplied ${fmt(item.value, 4)} ${item.symbol}`);
  const rule = (await findExitRuleAmong(ctx, wallet.address, [known.pool], policy))?.rule;
  say(`  exit rule on this pool: ${rule ?? 'none'}`);
  if (dry) {
    say('Dry run: nothing was sent.');
    return;
  }

  step('Withdraw the whole position to the wallet (owner path, one signature each)');
  for (let round = 0; round < 5; round++) {
    const left = await supplied();
    if (left.length === 0) break;
    for (const item of left) {
      const plan = await planWithdraw(env, wallet.address, item.symbol);
      const out = await prepareWithdraw(env, wallet, item.symbol, plan.amount);
      const tx = await out.prepared.confirm();
      say(`  withdraw ${fmt(plan.amount, 4)} ${item.symbol}: tx ${tx.hash}, fee charged ${tx.feeCharged}`);
    }
  }
  const after = await supplied();
  if (after.length > 0) throw new UserError(`A position is still left (${after.map((i) => `${fmt(i.value, 4)} ${i.symbol}`).join(', ')}); the rule was not removed.`);

  step('Remove the exit rule (rule 0 is never touched)');
  if (rule === undefined) say('  no exit rule: nothing to remove');
  else {
    const off = await prepareDisarm(env, wallet);
    const tx = await off.prepared.confirm();
    say(`  disarm rule ${off.rule}: tx ${tx.hash}, fee charged ${tx.feeCharged}`);
  }
  const still = await findExitRuleAmong(ctx, wallet.address, [known.pool], policy);
  if (still !== undefined) throw new UserError(`The exit rule ${still.rule} is still there.`);

  step('Confirmed from the chain');
  const dust = await Promise.all(Object.values(two.assets).filter((a) => through.reserves.some((r) => r.asset === a)).map((a) => positionOf(ctx, known.pool, wallet.address, a)));
  say(`  supplied now: ${dust.map((d) => `${d.value} stroops`).join(' and ')} (dust only); exit rule: none`);
  const next = structuredClone(manifest);
  const record = next.stack2?.pools.find((pool) => pool.run === runNumber);
  if (record) delete record.checkWallet;
  say(`  the deployment record's check wallet of run ${runNumber} is ${writeManifest(next) ? 'cleared' : 'unchanged'}`);
}

if (import.meta.main) run(main);
