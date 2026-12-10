// Smoke check of Stack 2, nothing more: one software-passkey wallet is made, supplies PUSDC and arms the exit rule on the run's
// pool through the batch helper (one passkey signature), and the policy's verdict and status are read. No borrowing, no attack.
// Usage: smoke-stack2.ts [--run N] (default: the manifest's current run). Run the keeper first (a first transaction after a deploy
// otherwise pays the rent of entries that the keeper would have extended). Safe to run again: a wallet already armed is only read.
import { addr, i128, sym, u32, vec } from './lib/chain.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { ensureKey } from './lib/keys.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { readManifest, writeManifest } from './lib/manifest.ts';
import { positions, request, REQUEST, tokenBalance } from './lib/blend.ts';
import { stack2Wallet } from './lib/stack2.ts';
import { ensureFunded } from './lib/accounts.ts';

const UNIT = 10_000_000n;
const SUPPLY = 1_000n * UNIT;
/** The relay ceiling for an arming flow, in stroops (notes/23). */
const ARMING_CEILING = 12_000_000;
const I128_MAX = 2n ** 127n - 1n;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const chain = new Chain(loadNetwork());
  const manifest = readManifest(undefined, chain.network.passphrase);
  const stack2 = manifest?.stack2;
  const helper = manifest?.contracts.batchHelper?.id;
  if (!manifest || !stack2?.exitPolicy || !helper) throw new UserError('Stack 2 is not set up. Run scripts/setup-stack2.ts --run N first.');
  const at = args.indexOf('--run');
  const runNumber = at === -1 ? stack2.run : Number(args[at + 1]);
  // the keeper serves the manifest's current run only: a wallet armed on another run's pool would be dropped from its list
  if (runNumber !== stack2.run) throw new UserError(`Run ${runNumber} is not the current run (${stack2.run}). Make it the current run with setup-stack2.ts --run ${runNumber} first.`);
  const pool = stack2.pools.find((entry) => entry.run === runNumber);
  if (!pool) throw new UserError(`Stack 2 has no pool for run ${runNumber}.`);
  const policy = stack2.exitPolicy.id;
  const pusdc = stack2.tokens['PUSDC'] as string;
  const operator = ensureKey(chain.network.secretsDir, 'operator').keypair;
  const feePayer = ensureKey(chain.network.secretsDir, 'fee-payer').keypair;
  await ensureFunded(chain, feePayer, 'fee payer', 20);
  const viewer = feePayer.publicKey();

  step(`Wallet for the smoke check of run ${runNumber}`);
  const wallet = await stack2Wallet(chain, feePayer, `stack2-smoke-run${runNumber}`);
  say(`  wallet ${wallet.address}`);

  step('Supply PUSDC and arm through the batch helper (one signature)');
  const index = pool.reserves.find((reserve) => reserve.asset === pusdc)?.index;
  if (index === undefined) throw new UserError('PUSDC is not a reserve of the pool.');
  let rule = await wallet.findExitRule(viewer, pool.id, policy);
  if (rule === undefined) {
    if ((await tokenBalance(chain, viewer, pusdc, wallet.address)) < SUPPLY) {
      await chain.invoke(operator, pusdc, 'mint', [addr(wallet.address), i128(SUPPLY)], { label: 'mint 1,000 PUSDC to the wallet', quiet: true });
    }
    const tx = await wallet.supplyAndArm(feePayer, { helper, pool: pool.id, asset: pusdc, amount: SUPPLY, policy, level: 0 }, { maxFee: ARMING_CEILING });
    say(`  supply and arm: tx ${tx.hash}, ${tx.instructions} instructions, ${tx.passkeySignatures} passkey signature, fee charged ${tx.feeCharged} stroops (ceiling ${ARMING_CEILING})`);
    rule = await wallet.findExitRule(viewer, pool.id, policy);
  } else say(`  already armed, rule ${rule}`);
  if (rule === undefined) throw new UserError('The wallet has no exit rule on the Stack 2 pool after arming.');
  const supplied = (await positions(chain, viewer, pool.id, wallet.address)).supply.get(index) ?? 0n;
  say(`  supplied ${Number(supplied) / 1e7} (bToken units) on reserve ${index}, rule ${rule}`);

  step('Reads: alarm, exit verdict, status');
  const alarm = await chain.view<number>(viewer, policy, 'alarm', [addr(wallet.address), u32(rule)]);
  const call = vec([addr(wallet.address), addr(wallet.address), addr(wallet.address), vec([request(REQUEST.withdraw, pusdc, I128_MAX)])]);
  const verdict = await chain.view<number>(viewer, policy, 'exit_verdict', [addr(wallet.address), u32(rule), addr(pool.id), sym('submit'), call]);
  const status = await chain.view<{ reason: number; queued_pct: bigint; tokens: bigint; threshold: bigint; threshold_after: bigint; warning_line: bigint; debt_value: bigint; assets: { asset: string; price?: bigint; oracle_failed: boolean; reference?: string }[] }>(
    viewer,
    policy,
    'status',
    [addr(wallet.address), u32(rule)],
  );
  say(`  alarm ${alarm}; exit_verdict for a full withdraw ${verdict} (1 is the policy's NoAlarm: a quiet pool refuses a stranger's exit, 0 would allow it)`);
  say(`  status: reason ${status.reason}, queued ${status.queued_pct}, tokens ${status.tokens}, threshold ${status.threshold}, after bad debt ${status.threshold_after}, warning line ${status.warning_line}, debt value ${status.debt_value}`);
  for (const asset of status.assets) say(`  watch ${asset.asset}: price ${asset.price ?? 'none'}, oracle failed ${asset.oracle_failed}, reference ${asset.reference ?? 'none (Stack 2 has no reference feed)'}`);
  if (verdict !== 1) throw new UserError(`exit_verdict answered ${verdict}; a quiet pool must answer 1 (NoAlarm).`);
  if (alarm !== 0 || status.reason !== 0) throw new UserError(`The wallet reads alarm ${alarm}, status reason ${status.reason}; expected 0 (quiet).`);
  if (status.threshold <= status.warning_line) throw new UserError(`The backstop's threshold ${status.threshold} is not above the warning line ${status.warning_line}.`);

  const next = structuredClone(manifest);
  const entry = next.stack2?.pools.find((candidate) => candidate.run === runNumber);
  if (entry) entry.checkWallet = { id: wallet.address, armedRule: rule };
  const written = writeManifest(next);
  step('Result');
  say(`Smoke check passed. Manifest ${written ? 'updated' : 'unchanged'}.`);
}

if (import.meta.main) run(main);
