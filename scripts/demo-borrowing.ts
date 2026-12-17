// Demos (a) and (b) on one Stack 2 pool: real borrowing up to near the pool's utilization limit, and then a partial exit under a drained
// reserve on alarm 2 (the backstop's cover queued): Blend refuses the full exit, the exit of what can really be withdrawn succeeds with
// the funds going to the owner, the rest follows after a partial repay, and the queue is taken back.
// Usage: demo-borrowing.ts --run N   (N is a pool made by setup-stack2.ts that nothing else has touched; a run number is used once)
// Rerunnable: every step is recorded in ~/astro-state/demo-borrowing-run<N>.json and a recorded step is not repeated.
// Only Stack 2's own accounts and contracts are written to; the markets are not moved at all.
import { FEE_CEILING, addr, i128, sym, u32, vec } from './lib/chain.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { Recorder, prepareAccounts, requirePristine, REQ, MAX_I128, UNIT, alarmOf, describeReserve, fmt, loadStack2, req, reserveStats, strangerExit, submit, supplyValue, topUp } from './lib/demo.ts';
import { backstopShares, request, REQUEST, submitArgs, tokenBalance } from './lib/blend.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { parseRun } from './setup-stack2.ts';
import { stack2Wallet } from './lib/stack2.ts';

const LENDER_SUPPLY = 100_000n * UNIT;
const WALLET_SUPPLY = 10_000n * UNIT;
const COLLATERAL = 140_000n * UNIT;
const BORROW = 108_800n * UNIT;
const REPAY = 30_000n * UNIT;

async function main(): Promise<void> {
  const runNumber = parseRun(process.argv.slice(2));
  const chain = new Chain(loadNetwork());
  const ctx = loadStack2(chain, runNumber);
  const pool = ctx.pool.id;
  const pusdc = ctx.tokens['PUSDC'] as string;
  const pcol = ctx.tokens['PCOL'] as string;
  const recorder = new Recorder(chain, 'borrowing', runNumber, pool);
  // a record made by the first version of this script (one step for both supplies) is read as the two steps
  const oldSupply = recorder.get('supply');
  if (oldSupply && !recorder.has('supply-lender')) {
    recorder.record.steps.push({ ...oldSupply, id: 'supply-lender' }, { ...oldSupply, id: 'supply-wb', data: { supplied: WALLET_SUPPLY } });
    recorder.save();
  }
  if (!recorder.has('start')) await requirePristine(ctx);
  say(`Stack 2 run ${runNumber}, pool ${pool}`);
  const wallet = await stack2Wallet(chain, ctx.feePayer, `borrowing-run${runNumber}-wb`);

  await prepareAccounts(ctx); // idempotent, and needed on every run (a rerun after a failure included)
  await recorder.step('start', 'Start', async () => {
    return { data: { pool, wallet: wallet.address } };
  });

  await recorder.step('supply-lender', 'The lender supplies 100,000 PUSDC', async () => {
    await topUp(ctx, 'PUSDC', ctx.lender.publicKey(), LENDER_SUPPLY);
    const lend = await submit(ctx, ctx.lender, pool, [req(REQ.supply, pusdc, LENDER_SUPPLY)], 'lender supplies');
    return { txs: [lend.hash] };
  });
  await recorder.step('supply-wb', 'Wallet Wb supplies 10,000 PUSDC and arms its exit rule (one signature)', async () => {
    await topUp(ctx, 'PUSDC', wallet.address, WALLET_SUPPLY);
    const armed = await wallet.supplyAndArm(ctx.feePayer, { helper: ctx.helper, pool, asset: pusdc, amount: WALLET_SUPPLY, policy: ctx.policy, level: 0 }, { maxFee: FEE_CEILING.arming });
    say(`  supply and arm: tx ${armed.hash}, ${armed.passkeySignatures} passkey signature, fee ${armed.feeCharged}`);
    return { txs: [armed.hash], data: { supplied: WALLET_SUPPLY } };
  });
  const rule = await wallet.findExitRule(ctx.viewer, pool, ctx.policy);
  if (rule === undefined) throw new UserError('Wb has no exit rule on this pool.');

  await recorder.step('collateral', 'The borrower supplies 140,000 PCOL as collateral', async () => {
    await topUp(ctx, 'PCOL', ctx.borrower.publicKey(), COLLATERAL);
    const tx = await submit(ctx, ctx.borrower, pool, [req(REQ.supplyCollateral, pcol, COLLATERAL)], 'borrower supplies collateral');
    return { txs: [tx.hash] };
  });

  await recorder.step('borrow', '(a) The borrower borrows 108,800 PUSDC, close to the 99 percent limit', async () => {
    const before = await reserveStats(ctx, pool, pusdc);
    say(`  before: ${describeReserve(before)}`);
    const tx = await submit(ctx, ctx.borrower, pool, [req(REQ.borrow, pusdc, BORROW)], 'borrower borrows');
    const after = await reserveStats(ctx, pool, pusdc);
    say(`  after:  ${describeReserve(after)}`);
    // one more borrow would cross the limit: Blend must refuse it
    let refused: string | undefined;
    try {
      await ctx.chain.invoke(ctx.borrower, pool, 'submit', submitArgs(ctx.borrower.publicKey(), [req(REQ.borrow, pusdc, 5_000n * UNIT)]), { label: 'borrow past the limit', quiet: true });
    } catch (error) {
      const first = error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error);
      refused = first;
      if (!/Error\(Contract, #1207\)/.test(first)) throw error; // only Blend's utilization refusal counts
    }
    if (refused === undefined) throw new UserError('A borrow past the utilization limit was accepted.');
    say(`  a further borrow of 5,000 is refused: ${refused}`);
    return { txs: [tx.hash], data: { before: describeReserve(before), after: describeReserve(after), utilizationPercent: after.utilization * 100, free: after.free, withdrawable: after.withdrawable, borrowAprPercent: after.borrowApr * 100, refusedFurtherBorrow: refused } };
  });

  await recorder.step('rates', '(a) Rates a minute later (interest accrues on the borrow)', async () => {
    await new Promise((resolve) => setTimeout(resolve, 60_000));
    const stats = await reserveStats(ctx, pool, pusdc);
    say(`  ${describeReserve(stats)}`);
    return { data: { line: describeReserve(stats), dRate: stats.dRate, bRate: stats.bRate } };
  });

  // 40 percent of the shares held when the queue was made: once queued, the shares left are fewer, so a rerun reads the recorded amount
  const recordedQueue = recorder.get('queue')?.data['queuedShares'];
  const queued = recordedQueue !== undefined ? BigInt(String(recordedQueue)) : ((await backstopShares(chain, ctx.viewer, ctx.backstop, pool, ctx.operator.publicKey())) * 40n) / 100n;
  await recorder.step('queue', '(b) The operator, whose cover backs this pool, queues 40 percent of its backstop shares: the cover is leaving', async () => {
    const before = await alarmOf(ctx, wallet.address, rule);
    if (before !== 0) throw new UserError(`Wb reads alarm ${before} before the queue, expected 0.`);
    const tx = await chain.invoke(ctx.operator, ctx.backstop, 'queue_withdrawal', [addr(ctx.operator.publicKey()), addr(pool), i128(queued)], { label: 'queue 40 percent of the cover', quiet: true });
    const after = await alarmOf(ctx, wallet.address, rule);
    say(`  queued ${queued} shares: tx ${tx.hash}; alarm ${before} -> ${after}`);
    if (after !== 2) throw new UserError(`Wb reads alarm ${after} after the queue, expected 2.`);
    return { txs: [tx.hash], data: { queuedShares: queued, alarmBefore: before, alarmAfter: after } };
  });

  await recorder.step('exit-partial', '(b) A stranger exits Wb: the full withdrawal is refused by Blend, what can really be withdrawn succeeds, funds to the owner', async () => {
    const verdict = await chain.view<number>(ctx.viewer, ctx.policy, 'exit_verdict', [addr(wallet.address), u32(rule), addr(pool), sym('submit'), vec([addr(wallet.address), addr(wallet.address), addr(wallet.address), vec([request(REQUEST.withdraw, pusdc, MAX_I128)])])]);
    say(`  exit_verdict ${verdict} (0 allows the exit)`);
    const stats = await reserveStats(ctx, pool, pusdc);
    say(`  ${describeReserve(stats)}`);
    const owned = await supplyValue(ctx, pool, wallet.address, pusdc);
    const result = await strangerExit(ctx, wallet, rule, pool, pusdc, MAX_I128, 'stranger exit (partial)');
    if (result.hash === undefined) throw new UserError('No partial exit succeeded.');
    if (result.returned >= owned) throw new UserError('The first exit returned the whole position although the reserve was drained.');
    const left = await supplyValue(ctx, pool, wallet.address, pusdc);
    say(`  position before ${fmt(owned)}, returned ${fmt(result.returned)}, still in the pool ${fmt(left)}; the funds are in Wb's own balance`);
    return { txs: [result.hash], data: { verdict, positionBefore: owned, returned: result.returned, positionAfter: left, alarm: result.alarm } };
  });

  await recorder.step('repay', '(b) The borrower repays 30,000, which frees liquidity', async () => {
    const tx = await submit(ctx, ctx.borrower, pool, [req(REQ.repay, pusdc, REPAY)], 'borrower repays 30,000');
    const stats = await reserveStats(ctx, pool, pusdc);
    say(`  ${describeReserve(stats)}`);
    return { txs: [tx.hash], data: { line: describeReserve(stats) } };
  });

  await recorder.step('exit-rest', '(b) A stranger exits the rest of Wb; the funds go to the owner', async () => {
    const result = await strangerExit(ctx, wallet, rule, pool, pusdc, MAX_I128, 'stranger exit (the rest)');
    if (result.hash === undefined) throw new UserError('The second exit did not succeed.');
    const left = await supplyValue(ctx, pool, wallet.address, pusdc);
    say(`  returned ${fmt(result.returned)}, still in the pool ${fmt(left)}`);
    return { txs: [result.hash], data: { returned: result.returned, positionAfter: left, alarm: result.alarm } };
  });

  await recorder.step('dequeue', '(b) The operator takes the queue back', async () => {
    const tx = await chain.invoke(ctx.operator, ctx.backstop, 'dequeue_withdrawal', [addr(ctx.operator.publicKey()), addr(pool), i128(queued)], { label: 'dequeue', quiet: true });
    const alarm = await alarmOf(ctx, wallet.address, rule);
    say(`  dequeued: tx ${tx.hash}; alarm ${alarm}`);
    if (alarm !== 0) throw new UserError(`Wb reads alarm ${alarm} after the dequeue, expected 0.`);
    return { txs: [tx.hash], data: { alarm } };
  });

  step('Result');
  const partial = recorder.get('exit-partial')?.data ?? {};
  const rest = recorder.get('exit-rest')?.data ?? {};
  const total = BigInt(String(partial['returned'] ?? 0)) + BigInt(String(rest['returned'] ?? 0));
  const balance = await tokenBalance(chain, ctx.viewer, pusdc, wallet.address);
  const alarms = [partial['alarm'], rest['alarm']];
  recorder.result('wb', { supplied: WALLET_SUPPLY, returned: total, walletBalance: balance, alarmsOnExits: alarms });
  say(`Wb supplied ${fmt(WALLET_SUPPLY)}, got ${fmt(total)} back in two exits on alarms ${JSON.stringify(alarms)}, wallet balance ${fmt(balance)}.`);
  say(`Record: ${recorder.path}`);
}

if (import.meta.main) run(main);
