// Round 4.9 live proof of the practice price follower, on the public testnet, with our own accounts only: a fresh smart wallet of ours (a software passkey)
// is supplied with a small amount and armed on Stack 1 at the Cautious level, then the follower's own function (`makeFollower` from the bot service's package,
// with the trader's key from the secrets directory) is run for a few steps. After every step the wallet's alarm is read, and the price adapter's answer is
// polled throughout, so a round of "no price" would show. At the end the wallet is disarmed and its supply withdrawn.
//
// It takes no arguments. Environment: SECRETS_DIR (required, the directory with the keys), STEPS (steps to run, default 4, at most 8), LOG (a file to append the lines to).
// It trades only with the trader account, on our practice market, and sends nothing else apart from the wallet's own transactions. It prints addresses and hashes only.
import { appendFileSync } from 'node:fs';
import { Asset, Operation, scValToNative } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, UserError, addr, decideStep, i128, standardRestore, deployerKeypair, followerTargetOf, positionOf, priceText, readContextFor, readFollowerFacts, u32, vec, sym } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { deployWallet, fundWallet, observeReserves, planArming, prepareDisarm, prepareWithdraw, readRule } from '@astro/wallet';
import type { PoolEnv, PoolRead } from '@astro/wallet';
import { newSoftPasskey, softSigner } from '@astro/wallet/soft';
import type { SoftPasskey } from '@astro/wallet/soft';
import { makeFollower } from '@astro/sender';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { tokenBalance } from './lib/blend.ts';
import { ensureKey, loadSecretJson, saveSecretJson } from './lib/keys.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';

const UNIT = 10_000_000n;
const logFile = process.env.LOG;
const out = (line: string): void => {
  say(line);
  if (logFile) appendFileSync(logFile, `${line}\n`);
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  if (process.argv.length > 2) throw new UserError('This script takes no arguments; STEPS, SECRETS_DIR and LOG are environment variables (see the top of the file).');
  const steps = Math.min(8, Math.max(1, Number(process.env.STEPS ?? 4)));
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest?.practice || !manifest.practiceControls) throw new UserError('The deployment record has no practice accounts.');
  const config = buildAppConfig(manifest, { commit: 'follower proof', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const one = stacks.find((s) => s.id === 'stack1') as StackConfig;
  const target = followerTargetOf(one, { trader: manifest.practice.trader, jumper: manifest.practiceControls.jumper });
  if (target === undefined) throw new UserError('Stack 1 has no practice market or the trader is not recorded.');
  const trader = ensureKey(network.secretsDir, 'trader').keypair;
  if (trader.publicKey() !== target.trader) throw new UserError('The trader key in the secrets directory is not the account the deployment record names.');
  const payer = ensureKey(network.secretsDir, 'filler').keypair;
  const xlm = Asset.native().contractId(network.passphrase);
  const adapter = manifest.practice.adapter?.id as string;
  const xlmAsset = one.assets['XLM'] as string;
  const policy = one.policy as string;
  const pool = one.pool as string;

  step('Before: the market, the reference and what the follower would do');
  const before = await readFollowerFacts(chain, target);
  const decision = decideStep(before);
  out(`  market price ${priceText((before.quote * 100_000_000_000_000n) / before.token)}, reference ${priceText(before.reference?.price ?? 0n)}, moved by a visitor: ${before.moved}, decision: ${decision.act ? `step ${decision.plan.sellQuote ? 'up' : 'down'} by ${decision.plan.movePercent.toFixed(3)} percent` : decision.why}`);
  out(`  trader holds ${Number(before.traderPrac) / 1e7} PRAC and ${Number(before.traderQusd) / 1e7} QUSD`);
  if (before.moved) throw new UserError('A visitor has moved the practice price; the proof does not run now.');

  step('A fresh smart wallet of ours (software passkey), supplied with 20 lumens and armed on Stack 1 at the Cautious level');
  // a passkey kept from a stopped run is used again (the wallet is found at its address, not made twice); otherwise a new one is made and kept
  const kept = loadSecretJson<SoftPasskey>(network.secretsDir, 'follower-proof-passkey');
  const passkey = kept ?? newSoftPasskey();
  if (kept === undefined) saveSecretJson(network.secretsDir, 'follower-proof-passkey', passkey);
  const made = await deployWallet({ chain, payer, xlm }, deployerKeypair(), softSigner(passkey));
  const wallet = made.wallet;
  out(`  wallet ${wallet.address}${made.created ? `, deploy tx ${made.hash}` : ' (already there, from a stopped run)'}`);
  const held = await tokenBalance(chain, DEPLOYER_ADDRESS, xlm, wallet.address);
  if (held < 25n * UNIT) {
    const funded = await fundWallet({ chain, payer, xlm }, wallet.address, 30n * UNIT - held);
    out(`  funded to 30 lumens, tx ${funded.hash}`);
  } else out(`  holds ${Number(held) / 1e7} lumens already`);
  const env: PoolEnv = { chain, payer, stack: one, stacks, viewer: DEPLOYER_ADDRESS };
  const readEnv: PoolRead = { chain, stack: one, stacks, viewer: DEPLOYER_ADDRESS };
  // The site's own flow (`prepareArming`) refuses this call today: its simulated cost is about 13.4 million stroops against the 12 million arming ceiling
  // (notes/45, "a finding outside this round"). This proof is about the follower, so it makes the same observations and the same `supply_and_arm`
  // call with its own cap of 20 million, set here and nowhere else.
  const plan = await planArming(readEnv, wallet.address, { symbol: 'XLM', amount: 20n * UNIT, level: 1 });
  const observed = await observeReserves(env, plan.guarded);
  out(`  observed ${observed.length} reserves before arming`);
  const args = [addr(wallet.address), addr(pool), addr(plan.asset), i128(20n * UNIT), addr(policy), u32(1)];
  const call = await wallet.prepareCall(payer, one.helper as string, 'supply_and_arm', args, 0, true, { label: 'supply and arm', maxFee: 20_000_000, allowRestore: standardRestore([one.helper as string, policy, one.observer as string, wallet.address]) });
  out(`  simulated fee ${call.fee} stroops (the site's ceiling is 12,000,000)`);
  const armed = await call.confirm();
  const found = await readRule(readEnv, wallet.address);
  if (!found) throw new UserError('no exit rule after arming');
  out(`  rule ${found.rule}, level ${found.level} (1 is Cautious), armed in ledger ${armed.ledger}, tx ${armed.hash}`);

  const alarmNow = async (): Promise<number> => {
    const sim = await chain.simulateDirect(Operation.invokeContractFunction({ contract: policy, function: 'alarm', args: [addr(wallet.address), u32(found.rule)] }));
    if (!('result' in sim) || !sim.result) throw new UserError('alarm returned nothing');
    return Number(scValToNative(sim.result.retval));
  };
  const lines = async (): Promise<string> => {
    const status = (await chain.view<{ assets: { asset: string; anchor: bigint; price?: bigint | null; upper: bigint; lower: bigint }[] }>(DEPLOYER_ADDRESS, policy, 'status', [addr(wallet.address), u32(found.rule)])).assets.find((a) => a.asset === xlmAsset);
    return status === undefined ? 'no XLM line' : `policy price ${status.price === null || status.price === undefined ? 'none' : (Number(status.price) / 1e7).toFixed(4)}, anchor ${(Number(status.anchor) / 1e7).toFixed(4)}, quiet between ${(Number(status.lower) / 1e7).toFixed(4)} and ${(Number(status.upper) / 1e7).toFixed(4)}`;
  };
  const adapterAnswers = async (): Promise<{ prac: bigint | undefined; xlm: bigint | undefined }> => {
    const ask = async (asset: string): Promise<bigint | undefined> => {
      const answer = await chain.read<{ price: bigint } | null>(adapter, 'lastprice', [vec([sym('Stellar'), addr(asset)])]);
      return answer ? BigInt(answer.price) : undefined;
    };
    return { prac: await ask(target.prac), xlm: await ask(xlm) };
  };
  out(`  alarm ${await alarmNow()} (0 is quiet). ${await lines()}`);

  const said: string[] = [];
  const follower = makeFollower({ chain, key: trader, target, say: (reason, extra) => { said.push(reason); out(`  [follower] ${reason}${extra?.ledger !== undefined ? ` (ledger ${extra.ledger}, tx ${extra.hash ?? ''})` : ''}`); } });
  let noPrice = 0;
  let polls = 0;
  let alarms = 0;
  let nonZero = 0;
  let done = 0;
  let cleaned = false;
  const cleanUp = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    step('Clean up: disarm the wallet and withdraw its supply');
    try {
      const off = await prepareDisarm(env, wallet);
      out(`  disarm: tx ${(await off.prepared.confirm()).hash}`);
      const out2 = await prepareWithdraw(env, wallet, 'XLM');
      out(`  withdraw: tx ${(await out2.prepared.confirm()).hash}`);
      const left = (await positionOf(readContextFor(chain, one, DEPLOYER_ADDRESS), pool, wallet.address, xlmAsset)).value;
      out(`  position left in the pool: ${Number(left) / 1e7} lumens; rule ${(await readRule(readEnv, wallet.address)) === undefined ? 'gone' : 'still there'}`);
    } catch (error) {
      out(`  clean up failed: ${error instanceof Error ? error.message : String(error)} (the wallet's passkey is in the secrets directory as follower-proof-passkey)`);
    }
  };

  try {
    step(`The follower, ${steps} steps (one look every 12 seconds; the follower itself keeps two market rounds between steps)`);
    const deadline = Date.now() + 25 * 60_000;
    let lastLook = 0;
    while (done < steps && Date.now() < deadline) {
      const answers = await adapterAnswers();
      polls += 1;
      if (answers.prac === undefined || answers.xlm === undefined) {
        noPrice += 1;
        out(`  ADAPTER GAVE NO PRICE (PRAC ${String(answers.prac)}, XLM ${String(answers.xlm)})`);
      }
      const now = Date.now();
      if (now - lastLook >= 12_000) {
        lastLook = now;
        const result = await follower.tick();
        alarms += 1;
        const alarm = await alarmNow();
        if (alarm !== 0) nonZero += 1;
        if (result === 'stepped') {
          done += 1;
          const facts = await readFollowerFacts(chain, target);
          const answersAfter = await adapterAnswers();
          out(`  step ${done}: market price now ${priceText((facts.quote * 100_000_000_000_000n) / facts.token)}, reference ${priceText(facts.reference?.price ?? 0n)}; adapter PRAC ${answersAfter.prac === undefined ? 'none' : (Number(answersAfter.prac) / 1e7).toFixed(4)} XLM ${answersAfter.xlm === undefined ? 'none' : (Number(answersAfter.xlm) / 1e7).toFixed(4)}; wallet alarm ${alarm}; ${await lines()}`);
        } else if (result === 'failed') {
          throw new UserError(`the follower could not look or step: ${said[said.length - 1] ?? ''}`);
        } else if (alarm !== 0) {
          out(`  alarm ${alarm} while the follower is ${result}`);
        }
      }
      await sleep(6_000);
    }
    step('Result');
    const finalAlarm = await alarmNow();
    out(`  steps done ${done} of ${steps}; wallet alarm read ${alarms} times after the follower's looks, not zero ${nonZero} times; final alarm ${finalAlarm}`);
    out(`  adapter polled ${polls} times (every 6 seconds), rounds of no price: ${noPrice}`);
    const last = await readFollowerFacts(chain, target);
    out(`  market price ${priceText((last.quote * 100_000_000_000_000n) / last.token)}, reference ${priceText(last.reference?.price ?? 0n)}`);
    if (done < steps) throw new UserError(`only ${done} of ${steps} steps were made in 25 minutes`);
    if (nonZero > 0 || finalAlarm !== 0) throw new UserError('the wallet showed an alarm during the follower steps');
    if (noPrice > 0) throw new UserError('the adapter gave no price during the follower steps');
  } finally {
    await cleanUp();
  }
}

if (import.meta.main) run(main);
