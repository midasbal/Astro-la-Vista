// Walks the whole product story on the practice stack with a brand new wallet, and prints every step:
//   supply and arm, a quiet alarm, a price jump, a stranger's partial exit, the cover leaving, a
//   stranger's full exit with the funds going to the owner, and the alarm going quiet again.
// Run scripts/setup-practice.ts first. Each run creates a new wallet, so it does not "change nothing";
// it restores the market and the operator's cover before it ends.
import { loadAccounts } from './lib/accounts.ts';
import { backstopShares, cover, positions, request, REQUEST, submitArgs, tokenBalance } from './lib/blend.ts';
import { Chain, SimulationError, addr, bool, i128, u32 } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { UserError, run, say, step, waitFor } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { SoftWallet, newSoftPasskey } from './lib/wallet.ts';

const UNIT = 10_000_000n;
const I128_MAX = 2n ** 127n - 1n;

async function main(): Promise<void> {
  const chain = new Chain(loadNetwork());
  const manifest = readManifest();
  const practice = manifest?.practice;
  const policy = manifest?.contracts.exitPolicy?.id;
  const market = manifest?.contracts.practiceMarket?.id;
  if (!practice?.pool || !policy || !market || !manifest?.blend) throw new UserError('The practice stack is not set up. Run scripts/setup-practice.ts first.');
  const { operator, trader, feePayer } = await loadAccounts(chain);
  const viewer = operator.publicKey();
  const pool = practice.pool.id;
  const { XLM: xlm, PRAC: prac } = practice.assets as { XLM: string; PRAC: string };
  const xlmIndex = practice.pool.reserves.find((reserve) => reserve.asset === xlm)?.index as number;
  const backstop = manifest.blend.backstop;
  const alarmOf = (account: string, rule: number): Promise<number> => chain.view<number>(viewer, policy, 'alarm', [addr(account), u32(rule)]);
  const supplyOf = async (account: string): Promise<bigint> => (await positions(chain, viewer, pool, account)).supply.get(xlmIndex) ?? 0n;
  const withdraw = (amount: bigint) => (wallet: string) => submitArgs(wallet, [request(REQUEST.withdraw, xlm, amount)]);

  step('A new wallet');
  const { wallet } = await SoftWallet.create(chain, feePayer, newSoftPasskey());
  await chain.friendbot(wallet.address);
  say(`  ${wallet.address}`);

  step('Arming before supplying is refused (D3)');
  try {
    await wallet.armExitRule(feePayer, { pool, supplied: xlm, level: 0, policy });
    throw new UserError('Arming a wallet with no supply was accepted. It must be refused.');
  } catch (error) {
    if (!(error instanceof SimulationError) || !error.codes.includes(9)) throw error;
    say('  refused with NotSupplied (contract error 9), as intended');
  }

  step('Supply 100 XLM as a plain supply (request type 0), then arm Standard');
  await wallet.call(feePayer, pool, 'submit', submitArgs(wallet.address, [request(REQUEST.supply, xlm, 100n * UNIT)]), 0, true, { label: 'supply' });
  const armed = await wallet.armExitRule(feePayer, { pool, supplied: xlm, level: 0, policy });
  const rule = armed.rule;
  say(`  rule ${rule}; arming cost ${armed.tx.instructions} instructions (cap 400000000) and a resource fee of ${armed.tx.resourceFee} stroops (relay cap 5000000)`);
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

  step('Price jump on the practice market');
  const swapped = await chain.invoke(trader, market, 'swap', [addr(trader.publicKey()), bool(true), i128(6n * UNIT)], { label: 'trader buys PRAC with 6 QUSD' });
  const started = Date.now();
  const alarm = await waitFor('the alarm to rise after the jump', 150, async () => {
    const value = await alarmOf(wallet.address, rule);
    return value === 0 ? undefined : value;
  });
  say(`  alarm ${alarm} after ${Math.round((Date.now() - started) / 1000)} s (jump swap tx ${swapped.hash})`);

  step('A stranger exits half of the position (request type 1, below the position)');
  const before = await tokenBalance(chain, viewer, xlm, wallet.address);
  const position = await supplyOf(wallet.address);
  const partial = await wallet.call(trader, pool, 'submit', withdraw(position / 2n)(wallet.address), rule, false, { label: 'stranger partial exit' });
  const left = await supplyOf(wallet.address);
  const received = (await tokenBalance(chain, viewer, xlm, wallet.address)) - before;
  say(`  position ${position} -> ${left}; the wallet received ${received} stroops; tx ${partial.hash}`);

  step('Restore the market and wait for the alarm to go quiet');
  const pracBalance = await tokenBalance(chain, viewer, prac, trader.publicKey());
  await chain.invoke(trader, market, 'swap', [addr(trader.publicKey()), bool(false), i128(pracBalance)], { label: 'trader sells the PRAC back' });
  await waitFor('the alarm to go quiet', 240, async () => ((await alarmOf(wallet.address, rule)) === 0 ? true : undefined));
  say('  alarm 0');

  step('Pull cover: the operator queues 40% of its backstop shares');
  const shares = await backstopShares(chain, viewer, backstop, pool, viewer);
  const queued = (shares * 40n) / 100n;
  const queue = await chain.invoke(operator, backstop, 'queue_withdrawal', [addr(viewer), addr(pool), i128(queued)], { label: 'queue 40% of the cover' });
  const state = await cover(chain, viewer, backstop, pool);
  say(`  queued share of the cover: ${Number(state.queuedPct) / 1e7} (tx ${queue.hash})`);
  say(`  alarm ${await alarmOf(wallet.address, rule)} (expected 2)`);

  step('A stranger exits the rest; the funds go to the owner');
  const owner = await tokenBalance(chain, viewer, xlm, wallet.address);
  const full = await wallet.call(trader, pool, 'submit', withdraw(I128_MAX)(wallet.address), rule, false, { label: 'stranger full exit' });
  const finalSupply = await supplyOf(wallet.address);
  say(`  position ${left} -> ${finalSupply}; the wallet received ${(await tokenBalance(chain, viewer, xlm, wallet.address)) - owner} stroops; tx ${full.hash}`);

  step('Dequeue: the alarm goes quiet again');
  await chain.invoke(operator, backstop, 'dequeue_withdrawal', [addr(viewer), addr(pool), i128(queued)], { label: 'dequeue' });
  say(`  alarm ${await alarmOf(wallet.address, rule)} (expected 0); queued share ${Number((await cover(chain, viewer, backstop, pool)).queuedPct) / 1e7}`);
}

if (import.meta.main) run(main);
