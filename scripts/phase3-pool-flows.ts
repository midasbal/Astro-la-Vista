// The pool flows of the browser wallet run in Node through the very same library functions the page calls, with the software passkey in
// place of the browser's, the public deployer, and the browser's own fee source (the Throwaway, funded by friendbot):
//   Stack 1: create, fund, supply and arm (the guarded reserves observed first, as their own transactions), the alarm and the status,
//            re-arm, a partial owner withdrawal, and (after Stack 2) disarm.
//   Stack 2: fund-wallet.ts once (operator key, a child process), supply and arm there, both rules on one wallet.
//   Refusals as simulations only: arming while an alarm is on (Stack 2 run 3), arming without enough supply, a withdrawal above the limit.
// Every effect is asserted from chain reads. Testnet writes go to our own accounts, contracts and pools only.
//
// Usage: node scripts/phase3-pool-flows.ts
import { spawnSync } from 'node:child_process';
import { Asset } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, FEE_CEILING, UserError, deployerKeypair, fmt, positionOf, readContextFor, statusOf, u32 } from '@astro/chain';
import type { StackConfig, TxSource } from '@astro/chain';
import {
  deployWallet, fundWallet, heldAssets, planArming, planWithdraw, prepareArming, prepareDisarm, prepareRearm, prepareRemoval, prepareWithdraw, readPoolStatus, readRule, readRuleZero,
} from '@astro/wallet';
import type { PoolEnv, PoolRead, SmartWallet } from '@astro/wallet';
import { Throwaway } from '@astro/wallet/throwaway';
import { newSoftPasskey, softSigner } from '@astro/wallet/soft';
import { tokenBalance } from './lib/blend.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';

const UNIT = 10_000_000n;
const ARMING_CEILING = FEE_CEILING.arming;

function expect(condition: boolean, what: string): void {
  if (!condition) throw new UserError(`Check failed: ${what}`);
  say(`  ok: ${what}`);
}

async function refused(what: string, attempt: () => Promise<unknown>, pattern: RegExp): Promise<string> {
  try {
    await attempt();
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    expect(pattern.test(text), `${what}: refused in words ("${text.slice(0, 110)}${text.length > 110 ? '...' : ''}")`);
    return text;
  }
  throw new UserError(`Check failed: ${what} was not refused`);
}

async function main(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest) throw new UserError('There is no deployment manifest.');
  const config = buildAppConfig(manifest, { commit: 'node proof', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const one = stacks.find((s) => s.id === 'stack1') as StackConfig;
  const two = stacks.find((s) => s.id === 'stack2') as StackConfig;
  const xlm = Asset.native().contractId(network.passphrase);
  const deployer = deployerKeypair();
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };

  step("The browser's fee source: a Throwaway funded by friendbot (it may only pay fees and send the small funding transfer)");
  const payer: TxSource = await Throwaway.open(storage, chain, xlm);
  say(`  ${payer.publicKey()}`);
  const env = (stack: StackConfig): PoolEnv => ({ chain, payer, stack, stacks, viewer: DEPLOYER_ADDRESS });
  const read = (stack: StackConfig): PoolRead => ({ chain, stack, stacks, viewer: DEPLOYER_ADDRESS });

  step('Create and fund a wallet with a software passkey (the same functions the page calls)');
  const signer = softSigner(newSoftPasskey());
  const made = await deployWallet({ chain, payer, xlm }, deployer, signer);
  const wallet: SmartWallet = made.wallet;
  say(`  wallet ${wallet.address}, deploy tx ${made.hash}`);
  const funded = await fundWallet({ chain, payer, xlm }, wallet.address, 150n * UNIT);
  say(`  fund 150 lumens tx ${funded.hash}`);
  expect((await tokenBalance(chain, DEPLOYER_ADDRESS, xlm, wallet.address)) === 150n * UNIT, 'the wallet holds exactly 150 lumens');
  const xlmOf = (): Promise<bigint> => tokenBalance(chain, DEPLOYER_ADDRESS, xlm, wallet.address);

  step('Refusals on Stack 1 that need no transaction (reads only)');
  const held = await heldAssets(read(one), wallet.address);
  expect(held.some((a) => a.symbol === 'XLM' && a.balance === 150n * UNIT), 'the holdings list shows 150 XLM');
  await refused('arming without enough supply', () => planArming(read(one), wallet.address, { symbol: 'XLM', amount: 151n * UNIT, level: 0 }), /holds 150\.0000 XLM and cannot supply 151\.0000/);
  await refused('arming an asset the wallet does not hold', () => planArming(read(one), wallet.address, { symbol: 'TBTC', amount: UNIT, level: 0 }), /holds 0\.0000 TBTC/);
  await refused('a withdrawal when nothing is supplied', () => planWithdraw(read(one), wallet.address, 'XLM'), /nothing supplied/);

  step('Stack 1: supply 100 lumens and arm (Standard). The guarded reserves are observed first, each as its own transaction');
  const plan = await planArming(read(one), wallet.address, { symbol: 'XLM', amount: 100n * UNIT, level: 0 });
  say(`  guarded reserves: ${plan.guarded.length}; backstop ${fmt(plan.backstop.threshold)} against the warning line ${fmt(plan.backstop.warningLine)}${plan.warning ? ' (warning shown)' : ''}`);
  const armPrep = await prepareArming(env(one), wallet, { symbol: 'XLM', amount: 100n * UNIT, level: 0 }, { progress: (line) => say(`  ${line.slice(0, 120)}`) });
  for (const seen of armPrep.observed) say(`  observe ${seen.symbol}: tx ${seen.hash}, ledger ${seen.ledger}, fee charged ${seen.fee}`);
  expect(armPrep.observed.length === plan.guarded.length && armPrep.observed.length >= 1, 'one observation per guarded reserve, each its own transaction');
  expect(armPrep.prepared.prompts === 1 && armPrep.prepared.fee <= armPrep.prepared.cap && armPrep.prepared.cap === ARMING_CEILING, `one prompt; simulated fee ${armPrep.prepared.fee} stroops against the ${ARMING_CEILING} ceiling`);
  const armed = await armPrep.prepared.confirm();
  say(`  supply and arm: tx ${armed.hash}, ledger ${armed.ledger}, ${armed.instructions} instructions, fee charged ${armed.feeCharged}`);
  expect(armed.passkeySignatures === 1, 'exactly one passkey signature');
  expect(armPrep.observed.every((seen) => seen.ledger < armed.ledger), 'every observation was on chain before the arming transaction');
  expect((await xlmOf()) === 50n * UNIT, 'the wallet holds exactly 50 lumens after supplying 100');
  const found = await readRule(read(one), wallet.address);
  expect(found !== undefined && found.alarm === 0 && found.level === 0, `the rule found afterwards: rule ${found?.rule}, level ${found?.level}, alarm ${found?.alarm} (${found?.alarmText})`);
  const { value } = await positionOf(readContextFor(chain, one, DEPLOYER_ADDRESS), one.pool as string, wallet.address, one.assets['XLM'] as string);
  expect(value >= 100n * UNIT - 2n && value <= 100n * UNIT + 2n, `the position is 100 lumens (${Number(value) / 1e7})`);

  step('Status: read from the policy and the pool');
  const status = await readPoolStatus(read(one), wallet.address);
  const raw = await statusOf(readContextFor(chain, one, DEPLOYER_ADDRESS), wallet.address, found?.rule as number);
  expect(status.alarm === 0 && status.status?.threshold === raw.threshold && status.status.warning_line === raw.warning_line, "the status page's numbers are the policy's own status values");
  say(`  alarm ${status.alarm}: ${status.alarmText}`);
  say(`  position ${fmt(status.position?.value ?? 0n, 4)} XLM, can really be withdrawn now ${fmt(status.position?.canWithdraw ?? 0n, 4)}`);
  for (const line of status.watched) say(`  watched ${line.symbol}: anchor ${line.anchor}, price ${line.price}, quiet between ${line.lower} and ${line.upper}`);
  say(`  verdict ${status.verdict?.code}: ${status.verdict?.text}`);
  expect(status.watched.length >= 1 && status.verdict !== undefined && status.verdict.code === 1, 'a quiet pool: watched prices are listed and the verdict is 1 (no alarm, a stranger may not exit)');
  say(`  backstop reads ${fmt(status.status?.threshold ?? 0n)} against ${fmt(status.status?.warning_line ?? 0n)}`);

  step('Stack 1: re-arm with Cautious (one signature, the observations first)');
  const rearmPrep = await prepareRearm(env(one), wallet, 1, { progress: (line) => say(`  ${line.slice(0, 120)}`) });
  const rearmed = await rearmPrep.prepared.confirm();
  say(`  re-arm: tx ${rearmed.hash}, fee charged ${rearmed.feeCharged}, old rule ${rearmPrep.oldRule}`);
  expect(rearmed.passkeySignatures === 1 && rearmPrep.prepared.fee <= ARMING_CEILING, 'one passkey signature, fee under the arming ceiling');
  const second = await readRule(read(one), wallet.address);
  expect(second !== undefined && second.rule !== rearmPrep.oldRule && second.level === 1, `a new rule ${second?.rule} at level ${second?.level}, old rule ${rearmPrep.oldRule} gone`);
  const oldGone = await chain.view(DEPLOYER_ADDRESS, wallet.address, 'get_context_rule', [u32(rearmPrep.oldRule)]).then(() => false, () => true);
  expect(oldGone, 'the old rule is gone from the wallet');

  step('Stack 1: a partial owner withdrawal (10 lumens, one signature)');
  const overAsk = await planWithdraw(read(one), wallet.address, 'XLM');
  await refused('a withdrawal above what can be withdrawn', () => planWithdraw(read(one), wallet.address, 'XLM', overAsk.max + 1n), /At most .* XLM can be withdrawn now/);
  const walletBefore = await xlmOf();
  const out = await prepareWithdraw(env(one), wallet, 'XLM', 10n * UNIT);
  expect(out.plan.partial, 'asking for 10 of about 100 is a partial withdrawal, said plainly');
  const withdrawn = await out.prepared.confirm();
  say(`  withdraw: tx ${withdrawn.hash}, fee charged ${withdrawn.feeCharged}, prepared fee ${out.prepared.fee} of ${out.prepared.cap}`);
  expect(withdrawn.passkeySignatures === 1, 'exactly one passkey signature');
  expect((await xlmOf()) - walletBefore === 10n * UNIT, 'the wallet received exactly 10 lumens');
  const after = await positionOf(readContextFor(chain, one, DEPLOYER_ADDRESS), one.pool as string, wallet.address, one.assets['XLM'] as string);
  expect(after.value >= 90n * UNIT - 3n && after.value <= 90n * UNIT + 3n, `the position is now about 90 lumens (${Number(after.value) / 1e7})`);

  step('Stack 2: fund-wallet.ts once (operator key, a Node child process), then supply and arm there');
  const child = spawnSync(process.execPath, ['scripts/fund-wallet.ts', wallet.address, '--stack', '2', '--amount', '1000'], { encoding: 'utf8' });
  say(child.stdout.trim().split('\n').slice(-2).join('\n'));
  if (child.status !== 0) throw new UserError(`fund-wallet.ts failed: ${child.stderr.split('\n')[0]}`);
  const pusdc = two.assets['PUSDC'] as string;
  expect((await tokenBalance(chain, DEPLOYER_ADDRESS, pusdc, wallet.address)) === 1000n * UNIT, 'the wallet holds exactly 1,000 PUSDC');
  const arm2 = await prepareArming(env(two), wallet, { symbol: 'PUSDC', amount: 500n * UNIT, level: 0 }, { progress: (line) => say(`  ${line.slice(0, 120)}`) });
  const armed2 = await arm2.prepared.confirm();
  say(`  stack 2 supply and arm: tx ${armed2.hash}, fee charged ${armed2.feeCharged}, prepared fee ${arm2.prepared.fee}`);
  expect(armed2.passkeySignatures === 1 && arm2.prepared.fee <= ARMING_CEILING, 'one passkey signature, fee under the arming ceiling');
  const rule2 = await readRule(read(two), wallet.address);
  const rule1 = await readRule(read(one), wallet.address);
  expect(rule2 !== undefined && rule1 !== undefined && rule1.rule !== rule2.rule && rule2.alarm === 0, `one wallet holds an exit rule on each stack (rule ${rule1?.rule} on Stack 1, rule ${rule2?.rule} on Stack 2), both quiet`);
  const status2 = await readPoolStatus(read(two), wallet.address);
  say(`  stack 2 status: alarm ${status2.alarm}, position ${fmt(status2.position?.value ?? 0n, 4)} PUSDC, verdict ${status2.verdict?.code}`);
  expect(status2.stack === 'stack2' && status2.symbol === 'PUSDC' && status2.alarm === 0, 'the status page reads Stack 2 on its own pool and policy');

  step('Refusal fixture as a simulation only: arming on Stack 2 run 3 (a recorded loss, a backstop at 0). Nothing is observed or sent');
  const run3 = manifest.stack2?.pools.find((pool) => pool.run === 3);
  if (run3 === undefined) throw new UserError('Stack 2 has no run 3 recorded.');
  const fixture: StackConfig = { ...two, run: 3, pool: run3.id };
  const sims = [...stacks.filter((s) => s.id !== 'stack2'), fixture];
  const fixtureRead = { chain, stack: fixture, stacks: sims, viewer: DEPLOYER_ADDRESS };
  // a second wallet that holds nothing armed on run 3: the same wallet works too, run 3's pool has its own rule list (findExitRule looks for this pool)
  const plan3 = await planArming(fixtureRead, wallet.address, { symbol: 'PUSDC', amount: 100n * UNIT, level: 0 });
  say(`  backstop on run 3 reads ${fmt(plan3.backstop.threshold)} against ${fmt(plan3.backstop.warningLine)}`);
  expect(plan3.warning !== undefined && /small backstop/.test(plan3.warning), 'the backstop warning is shown for run 3');
  const sent = { count: 0 };
  const watched: TxSource = { publicKey: () => payer.publicKey(), sign: async () => { sent.count += 1; throw new Error('a transaction was about to be signed in a simulation-only step'); } } as TxSource;
  const reason = await refused('arming while an alarm is on', () => prepareArming({ ...fixtureRead, payer: watched }, wallet, { symbol: 'PUSDC', amount: 100n * UNIT, level: 0 }, { observe: false }), /refused|Nothing was signed/);
  say(`  the full refusal text: ${reason}`);
  expect(sent.count === 0, 'nothing was signed in the simulation-only step');

  step('Stack 1: disarm (rule 0 can never be removed from here), one signature');
  const ours = { publicKey: signer.publicKey, credentialId: signer.credentialId };
  expect((await readRuleZero(chain, DEPLOYER_ADDRESS, wallet.address, ours)).ok, "rule 0 holds exactly this passkey's signer");
  await refused('removing rule 0', () => prepareRemoval(env(one), wallet, 0), /Rule 0/);
  const off = await prepareDisarm(env(one), wallet);
  const disarmed = await off.prepared.confirm();
  say(`  disarm rule ${off.rule}: tx ${disarmed.hash}, fee charged ${disarmed.feeCharged}, prepared fee ${off.prepared.fee} of ${off.prepared.cap}`);
  expect(disarmed.passkeySignatures === 1, 'exactly one passkey signature');
  expect((await readRule(read(one), wallet.address)) === undefined, 'the exit rule of Stack 1 is gone');
  expect((await readRule(read(two), wallet.address)) !== undefined, 'the exit rule of Stack 2 is still there');
  expect((await readRuleZero(chain, DEPLOYER_ADDRESS, wallet.address, ours)).ok, 'rule 0 is untouched');
  say(`\nphase3-pool-flows: every effect was confirmed from chain reads.\nwallet ${wallet.address}`);
  say(`observe tx ${armPrep.observed.map((o) => o.hash).join(', ')}\narm ${armed.hash}; re-arm ${rearmed.hash}; withdraw ${withdrawn.hash}; stack 2 arm ${armed2.hash}; disarm ${disarmed.hash}`);
}

if (import.meta.main) run(main);
