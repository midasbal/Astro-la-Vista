// Walks the whole product story on the practice stack with a brand new wallet, and prints every step:
//   supply and arm through the batch helper, a quiet alarm, a price jump, a stranger's partial exit, the cover
//   leaving, a stranger's full exit with the funds going to the owner, and the alarm going quiet again.
// Every transaction prints what it cost: instructions, entries touched, the simulated resource fee and the fee charged.
// Run scripts/setup-practice.ts first. Each run creates a new wallet, so it does not "change nothing";
// it restores the market and the operator's cover before it ends.
import { loadAccounts } from './lib/accounts.ts';
import { scValToNative } from '@stellar/stellar-sdk';
import type { Keypair, xdr } from '@stellar/stellar-sdk';
import { backstopShares, cover, positions, request, REQUEST, submitArgs, tokenBalance } from './lib/blend.ts';
import { Chain, FEE_CEILING, SimulationError, addr, bool, i128, u32 } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { UserError, run, say, step, waitFor } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { SoftWallet, newSoftPasskey } from './lib/wallet.ts';
import type { WalletTx } from './lib/wallet.ts';

const UNIT = 10_000_000n;
const I128_MAX = 2n ** 127n - 1n;
/** The relay's ceilings in stroops: arming flows, and exits and observations. */
const CEILING = { arming: FEE_CEILING.arming, exit: 5_000_000 };

const cost = (tx: WalletTx): string =>
  `${tx.resources.instructions} instructions, ${tx.resources.readEntries} entries read, ${tx.resources.writeEntries} written, resource fee ${tx.resourceFee}, fee charged ${tx.feeCharged}`;

async function main(): Promise<void> {
  const chain = new Chain(loadNetwork());
  const manifest = readManifest(undefined, chain.network.passphrase);
  const practice = manifest?.practice;
  const policy = manifest?.contracts.exitPolicy?.id;
  const market = manifest?.contracts.practiceMarket?.id;
  if (!practice?.pool || !policy || !market || !manifest?.blend) throw new UserError('The practice stack is not set up. Run scripts/setup-practice.ts first.');
  const accounts = await loadAccounts(chain);
  const { operator, trader, feePayer } = accounts;
  const viewer = operator.publicKey();
  const helper = manifest.contracts.batchHelper?.id;
  if (!helper) throw new UserError('The manifest has no batch helper. Run scripts/deploy-contracts.ts first.');
  // the account whose own cover sits behind the pool is the one that can pull it
  const providers: Keypair[] = [accounts.poolAdmin, operator];
  const coverAccount = providers.find((account) => account.publicKey() === practice.coverProvider);
  if (!coverAccount) throw new UserError('The manifest names no cover provider this script holds a key for. Run scripts/setup-practice.ts first.');
  const pool = practice.pool.id;
  const { XLM: xlm } = practice.assets as { XLM: string };
  const xlmIndex = practice.pool.reserves.find((reserve) => reserve.asset === xlm)?.index as number;
  const backstop = manifest.blend.backstop;
  const alarmOf = (account: string, rule: number): Promise<number> => chain.view<number>(viewer, policy, 'alarm', [addr(account), u32(rule)]);
  const supplyOf = async (account: string): Promise<bigint> => (await positions(chain, viewer, pool, account)).supply.get(xlmIndex) ?? 0n;
  const withdraw = (amount: bigint) => (wallet: string) => submitArgs(wallet, [request(REQUEST.withdraw, xlm, amount)]);

  step('A new wallet');
  const { wallet } = await SoftWallet.create(chain, feePayer, newSoftPasskey());
  // funded from our own fee payer (the practice XLM token), not by friendbot: the demo makes a new wallet on every run
  await chain.invoke(feePayer, xlm, 'transfer', [addr(feePayer.publicKey()), addr(wallet.address), i128(200n * UNIT)], { label: 'fund the wallet with 200 XLM from the fee payer' });
  say(`  ${wallet.address}`);

  step('Arming before supplying is refused (D3)');
  try {
    await wallet.armExitRule(feePayer, { pool, supplied: xlm, level: 0, policy });
    throw new UserError('Arming a wallet with no supply was accepted. It must be refused.');
  } catch (error) {
    if (!(error instanceof SimulationError) || !error.codes.includes(9)) throw error;
    say('  refused with NotSupplied (contract error 9), as intended');
  }

  step('Supply 100 XLM (request type 0) and arm Standard in one step through the batch helper, with one passkey signature');
  const armed = await wallet.supplyAndArm(feePayer, { helper, pool, asset: xlm, amount: 100n * UNIT, policy, level: 0 });
  const rule = (await wallet.findExitRule(viewer, pool, policy)) as number;
  say(`  tx ${armed.hash}: ${armed.passkeySignatures} passkey signature; ${cost(armed)} (ceiling for arming flows ${CEILING.arming})`);
  say(`  alarm ${await alarmOf(wallet.address, rule)} (expected 0); supply ${await supplyOf(wallet.address)} stroops`);

  step('A stranger cannot exit while the alarm is quiet');
  try {
    await wallet.call(trader, pool, 'submit', withdraw(I128_MAX)(wallet.address), rule, false, { label: 'stranger exit' });
    throw new UserError('A stranger exit succeeded while the alarm was quiet.');
  } catch (error) {
    // the network reports any failure inside the wallet's own check as Auth/InvalidAction, without the policy's error code
    if (!(error instanceof SimulationError) || !error.message.includes('Error(Auth, InvalidAction)')) throw error;
    say(`  refused by the wallet's rule while the alarm reads ${await alarmOf(wallet.address, rule)}, as intended`);
  }

  // what the run changes on shared practice state is put back even when a step fails, so a rerun starts from a clean market and an unqueued cover
  let displaced: bigint | undefined;
  let queuedNow: bigint | undefined;
  try {
    step('Price jump on the practice market');
    const swapped = await chain.invoke(trader, market, 'swap', [addr(trader.publicKey()), bool(true), i128(6n * UNIT)], { label: 'trader buys PRAC with 6 QUSD' });
    displaced = scValToNative(swapped.returnValue as xdr.ScVal) as bigint;
    const started = Date.now();
    // the adapter answers "no price" for one round after a jump beyond its limit (alarm 3), then the new price stands (the band alarm)
    const seen: number[] = [];
    const alarm = await waitFor('the band alarm to rise after the jump', 240, async () => {
      const value = await alarmOf(wallet.address, rule);
      if (value !== 0 && seen[seen.length - 1] !== value) {
        seen.push(value);
        say(`  alarm ${value} after ${Math.round((Date.now() - started) / 1000)} s`);
      }
      return value !== 0 && value !== 3 ? value : undefined;
    });
    say(`  alarms seen in order: ${seen.join(', ')} (jump swap tx ${swapped.hash})`);
    if (alarm === 3) throw new UserError('Only alarm 3 was seen.');

    step('A stranger exits half of the position (request type 1, below the position)');
    const before = await tokenBalance(chain, viewer, xlm, wallet.address);
    const position = await supplyOf(wallet.address);
    const partial = await wallet.call(trader, pool, 'submit', withdraw(position / 2n)(wallet.address), rule, false, { label: 'stranger partial exit' });
    const left = await supplyOf(wallet.address);
    const received = (await tokenBalance(chain, viewer, xlm, wallet.address)) - before;
    say(`  position ${position} -> ${left}; the wallet received ${received} stroops; tx ${partial.hash}`);
    say(`  alarm ${alarm}, ${partial.passkeySignatures} passkey signatures; ${cost(partial)} (ceiling for exits ${CEILING.exit})`);

    step('Restore the market and wait for the alarm to go quiet');
    // exactly what the jump bought, so the market lands where it was (the trader may hold other PRAC from setting the market up)
    const bought = scValToNative(swapped.returnValue as xdr.ScVal) as bigint;
    await chain.invoke(trader, market, 'swap', [addr(trader.publicKey()), bool(false), i128(bought)], { label: 'trader sells the PRAC back' });
    displaced = undefined;
    await waitFor('the alarm to go quiet', 240, async () => ((await alarmOf(wallet.address, rule)) === 0 ? true : undefined));
    say('  alarm 0');

    step("Pull cover: the pool admin, whose own cover backs the pool, queues 40% of its backstop shares");
    const provider = coverAccount.publicKey();
    const shares = await backstopShares(chain, viewer, backstop, pool, provider);
    const queued = (shares * 40n) / 100n;
    const queue = await chain.invoke(coverAccount, backstop, 'queue_withdrawal', [addr(provider), addr(pool), i128(queued)], { label: 'queue 40% of the cover' });
    queuedNow = queued;
    const state = await cover(chain, viewer, backstop, pool);
    say(`  queued share of the cover: ${Number(state.queuedPct) / 1e7} (tx ${queue.hash})`);
    say(`  alarm ${await alarmOf(wallet.address, rule)} (expected 2)`);

    step('A stranger exits the rest; the funds go to the owner');
    const owner = await tokenBalance(chain, viewer, xlm, wallet.address);
    const full = await wallet.call(trader, pool, 'submit', withdraw(I128_MAX)(wallet.address), rule, false, { label: 'stranger full exit' });
    const finalSupply = await supplyOf(wallet.address);
    say(`  position ${left} -> ${finalSupply}; the wallet received ${(await tokenBalance(chain, viewer, xlm, wallet.address)) - owner} stroops; tx ${full.hash}`);
    say(`  alarm 2; ${cost(full)} (ceiling for exits ${CEILING.exit})`);

    step('Dequeue: the alarm goes quiet again');
    await chain.invoke(coverAccount, backstop, 'dequeue_withdrawal', [addr(provider), addr(pool), i128(queued)], { label: 'dequeue' });
    queuedNow = undefined;
    say(`  alarm ${await alarmOf(wallet.address, rule)} (expected 0); queued share ${Number((await cover(chain, viewer, backstop, pool)).queuedPct) / 1e7}`);
  } finally {
    if (displaced !== undefined) {
      await chain.invoke(trader, market, 'swap', [addr(trader.publicKey()), bool(false), i128(displaced)], { label: 'clean up: trader sells the PRAC back' }).catch((error: unknown) => say(`  clean up failed (market): ${error instanceof Error ? error.message : String(error)}`));
    }
    if (queuedNow !== undefined) {
      await chain.invoke(coverAccount, backstop, 'dequeue_withdrawal', [addr(coverAccount.publicKey()), addr(pool), i128(queuedNow)], { label: 'clean up: dequeue' }).catch((error: unknown) => say(`  clean up failed (cover): ${error instanceof Error ? error.message : String(error)}`));
    }
  }
}

if (import.meta.main) run(main);
