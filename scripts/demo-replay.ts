// Demo (e): the February replay on one fresh Stack 2 pool, in the order of notes/24 section 1.4, with the quiet-then-fire borrower B1 first.
//   B1 (the borrower account): a small position that is liquidated after a price fall; its bad debt is auctioned; the backstop stays far over
//   Blend's default line, so alarm 6 stays quiet. Then the main attack (the attacker account): collateral bought up in a thin market, a
//   borrow to 99 percent utilization, the price back, a liquidation, bad debt that the backstop cannot cover, and Blend's default.
// The stranger is the service's bot (the Railway bot, which serves the run): the script waits for the exit policy's own exit event for each
// armed wallet, records who sent it and how many ledgers after the alarm, and sends the exit itself only if the bot has not within a few
// ledgers (and says so in the record). With --no-bot the script sends every exit itself, as the first replays did (notes/25).
// Wallets (bot mode): W3 (armed sentinel, in the pool in B1), W and W2 (armed after B1, in the pool at the pump) are all exited by the bot at
// the first alarm 3 they see; U (unarmed, a passkey wallet) is the wallet that cannot leave in time. The lender and the other roles are our own
// classic accounts. Every number printed per wallet is a difference of chain reads.
// Usage: demo-replay.ts --run N [--no-bot]   (a fresh pool from setup-stack2.ts; a run damages its pool, so a run number is used once)
// Rerunnable: each step is recorded in ~/astro-state/demo-replay-run<N>.json and a recorded step is not repeated. The record also holds the mode,
// the commit the checkout was at (read from the .git files, no git program) and, per exit, who sent it.
// Every price move is a swap on a Stack 2 market. Stack 1 and every shared feed are never touched.
import { FEE_CEILING, addr, i128, u32 } from './lib/chain.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import {
  Divergence, MAX_I128, REQ, Recorder, UNIT, adapterPrice, alarmOf, auctionOf, backstopDebt, bidMod, debtOf, fmt, loadStack2, lotMod, newAuction, prepareAccounts, req, requirePristine, reserveStats, runKeeperObserve,
  statusOf, strangerExit, submit, supplyValue, swapMarketTo, topUp, waitForAcceptedPrice, waitForLedger,
} from './lib/demo.ts';
import type { ExitResult } from './lib/demo.ts';
import { tokenBalance, submitArgs } from './lib/blend.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { servedRunsOf } from './lib/manifest.ts';
import { BOT_WAIT_LEDGERS, BOT_WAIT_SHORT_LEDGERS, classifySender, describeSighting, exitTiming, parseReplayArgs, readExitSightings, readTxSource, replayMeta, waitForBotExit } from './lib/replay-bot.ts';
import type { ReplayMeta, SenderKind } from './lib/replay-bot.ts';
import { commitFromGit } from './make-app-config.ts';
import { stack2Wallet } from './lib/stack2.ts';
import type { SoftWallet } from './lib/wallet.ts';

const SIZE = { lender: 150_000n * UNIT, wallet: 10_000n * UNIT };
const B1 = { collateral: 25_200n * UNIT, borrow: 20_000n * UNIT, crashTo: 0.82, userFillAfter: 300, badDebtFillAfter: 200 };
const MAIN = { collateral: 2_300n * UNIT, borrow: 168_000n * UNIT, pumpTo: 100, userFillAfter: 390, badDebtFillAfter: 390 };
const FILLER_COLLATERAL = 60_000n * UNIT;
const TOLERANCE = 0.03; // a model number and the chain's may differ by this much (interest and rounding), no more

interface WalletEvent {
  wallet: string;
  step: string;
  alarm: number;
  asked: string;
  returned: bigint;
  hash?: string;
  ledger?: number;
  refused?: string;
  /** Who sent the exit: the service's bot, the script (it sent it itself), the owner's own passkey, or someone else. */
  by?: SenderKind;
  /** The classic account that paid for and sent the transaction. */
  source?: string;
  triggerLedger?: number;
  alarmSeenLedger?: number;
  deltaFromRead?: number;
  deltaFromTrigger?: number;
  /** Set when the script waited for the bot and then sent the exit itself: how many ledgers it waited. */
  botWaitedLedgers?: number;
}

interface Wallets {
  w3: SoftWallet;
  w: SoftWallet;
  w2: SoftWallet;
  u: SoftWallet;
  rules: { w3: number; w: number; w2: number };
}

const asNumber = (value: unknown): number => Number(value);
const asBig = (value: unknown): bigint => BigInt(String(value));

function within(what: string, model: number, chain: number): void {
  const diff = Math.abs(model - chain) / Math.max(Math.abs(model), 1);
  say(`  model ${model.toLocaleString('en-US', { maximumFractionDigits: 2 })}, chain ${chain.toLocaleString('en-US', { maximumFractionDigits: 2 })} (${(diff * 100).toFixed(2)} percent apart): ${what}`);
  if (diff > TOLERANCE) throw new Divergence(what, String(model), String(chain));
}

/** An early version of this script recorded some steps as one; a record made by it is read as the finer steps, so a rerun does not repeat their transactions. */
function migrateOldSteps(recorder: Recorder): void {
  const split = (old: string, ids: string[], data: Record<string, unknown> = {}): void => {
    const found = recorder.get(old);
    if (!found || old === ids[0]) return;
    for (const id of ids) if (!recorder.has(id)) recorder.record.steps.push({ ...found, id, label: `${found.label} (read from the older record)`, data: { ...data } });
  };
  split('base', ['base-lender', 'base-u', 'base-w3', 'base-filler'], { supplied: SIZE.wallet });
  split('b1-open', ['b1-collateral', 'b1-borrow']);
  split('b1-clean', ['b1-repay', 'b1-restore']);
  const arm = recorder.get('arm-w');
  if (arm && arm.data['supplied'] === undefined && !recorder.has('arm-w2')) {
    arm.data['supplied'] = SIZE.wallet;
    recorder.record.steps.push({ ...arm, id: 'arm-w2', data: { supplied: SIZE.wallet } });
  }
  recorder.save();
}

async function main(): Promise<void> {
  const { run: runNumber, mode } = parseReplayArgs(process.argv.slice(2));
  const botMode = mode === 'bot';
  const chain = new Chain(loadNetwork());
  const ctx = loadStack2(chain, runNumber);
  if (!servedRunsOf(ctx.stack2).includes(runNumber)) throw new UserError(`Run ${runNumber} is not a served run (${servedRunsOf(ctx.stack2).join(', ')}): the bot and the keeper would not watch its wallets or observe its reserves. Add it to "stack2.served" in the deployment record first.`);
  const pool = ctx.pool.id;
  const pusdc = ctx.tokens['PUSDC'] as string;
  const pcol = ctx.tokens['PCOL'] as string;
  const marketCol = ctx.stack2.markets.collateral;
  const recorder = new Recorder(chain, 'replay', runNumber, pool);
  if (!recorder.has('start')) await requirePristine(ctx);
  delete recorder.record.results['divergence']; // judged again on every run
  // how this record was made: the mode cannot change in the middle, and a resume on another commit is written down
  const botSourceList = ctx.manifest.practice?.botSources ?? [];
  const prior = recorder.record.results['meta'] as (ReplayMeta & { revisions?: string[] }) | undefined;
  if (prior !== undefined && prior.mode !== mode) throw new UserError(`This record (${recorder.path}) was made with the ${prior.mode === 'bot' ? "service's bot" : 'script'} sending the exits; a replay cannot switch in the middle. Use the same option, or a new run.`);
  const current = replayMeta(mode, commitFromGit(new URL('..', import.meta.url).pathname), botSourceList);
  const revisions = [...new Set([...(prior?.revisions ?? (prior !== undefined ? [prior.revision] : [])), current.revision])];
  recorder.result('meta', { ...current, revision: revisions[0] as string, revisions });
  if (revisions.length > 1) say(`  NOTE: this record was started on another commit (${revisions.slice(0, -1).join(', ')}); it now continues on ${current.revision}. Both are published.`);
  const knownSenders = { bots: new Set(botSourceList), script: new Set([ctx.feePayer.publicKey()]) };
  say(`Mode: ${botMode ? "the service's bot sends the exits (the script waits up to " + BOT_WAIT_LEDGERS + ' ledgers, then sends one itself and says so)' : 'the script sends every exit itself (--no-bot)'}; commit ${current.revision}`);
  await prepareAccounts(ctx);
  say(`Stack 2 run ${runNumber}, pool ${pool}`);

  migrateOldSteps(recorder);

  const wallets: Wallets = {
    w3: await stack2Wallet(chain, ctx.feePayer, `replay-run${runNumber}-w3`),
    w: await stack2Wallet(chain, ctx.feePayer, `replay-run${runNumber}-w`),
    w2: await stack2Wallet(chain, ctx.feePayer, `replay-run${runNumber}-w2`),
    u: await stack2Wallet(chain, ctx.feePayer, `replay-run${runNumber}-u`),
    rules: { w3: -1, w: -1, w2: -1 },
  };
  const events = (): WalletEvent[] => ((recorder.record.results['events'] as WalletEvent[] | undefined) ?? []);
  // one event per wallet and step: a rerun that repeats an exit replaces its event instead of adding a second
  const event = (e: WalletEvent): void => recorder.result('events', [...events().filter((old) => !(old.wallet === e.wallet && old.step === e.step)), e]);
  interface Marks {
    /** The ledger of what set the alarm off (the pump, the price fall). */
    triggerLedger: number;
    /** The ledger at which the script first read the alarm. */
    alarmSeenLedger: number;
  }
  interface Before {
    /** The wallet's token balance before its exit, to measure what the exit returned. */
    baseline: bigint;
    /** What it held in the pool before the exit: nothing to take out means no exit is waited for. */
    held: bigint;
  }
  interface ExitStepResult {
    returned: bigint;
    hash?: string;
    alarm: number;
    by: SenderKind;
  }
  const taken = (): Set<string> => new Set(events().flatMap((e) => (e.hash ? [e.hash] : [])));
  const holds = (who: 'w3' | 'w' | 'w2'): Promise<bigint> => supplyValue(ctx, pool, wallets[who].address, pusdc);
  const readBefore = async (who: 'w3' | 'w' | 'w2'): Promise<Before> => ({ baseline: await tokenBalance(chain, ctx.viewer, pusdc, wallets[who].address), held: await holds(who) });
  const nowMarks = async (): Promise<Marks> => {
    const now = await chain.latestLedger();
    return { triggerLedger: now, alarmSeenLedger: now };
  };
  /** The script sends the exit itself: the old behaviour (--no-bot), and the fallback when the bot has not sent it. */
  const exitAs = async (who: 'w3' | 'w' | 'w2', label: string, amount: bigint = MAX_I128, marks?: Marks, extra: Partial<WalletEvent> = {}): Promise<ExitResult> => {
    const result = await strangerExit(ctx, wallets[who], wallets.rules[who], pool, pusdc, amount, `stranger exit of ${who.toUpperCase()} (${label})`);
    event({
      wallet: who,
      step: label,
      alarm: result.alarm,
      asked: result.attempted >= MAX_I128 ? 'everything' : String(result.attempted),
      returned: result.returned,
      ...(result.hash ? { hash: result.hash } : {}),
      ...(result.ledger ? { ledger: result.ledger } : {}),
      ...(result.refused ? { refused: result.refused } : {}),
      by: 'script',
      source: ctx.feePayer.publicKey(),
      ...(marks ? { ...marks, ...(result.ledger ? exitTiming(result.ledger, marks) : {}) } : {}),
      ...extra,
    });
    return result;
  };
  /**
   * One armed wallet's exit at an alarm. With the bot as the stranger the script waits for the policy's exit event for the wallet, finds who
   * sent it (the transaction's source account) and how many ledgers after the alarm, and records both. If the bot has not sent it within
   * `wait` ledgers the script sends it itself and the record says so. A wallet that held nothing before has no exit to wait for.
   */
  const exitStep = async (who: 'w3' | 'w' | 'w2', label: string, marks: Marks, before: Before, wait: number = BOT_WAIT_LEDGERS, noFallback = false): Promise<ExitStepResult | undefined> => {
    if (before.held <= 10n) {
      say(`  ${who.toUpperCase()} holds nothing in the pool (${label}): no exit to wait for`);
      return undefined;
    }
    if (!botMode) {
      const result = await exitAs(who, label, MAX_I128, marks);
      return { returned: result.returned, ...(result.hash ? { hash: result.hash } : {}), alarm: result.alarm, by: 'script' };
    }
    const wallet = wallets[who];
    say(`  waiting up to ${wait} ledgers for the bot's exit of ${who.toUpperCase()} (${label})`);
    const waited = await waitForBotExit(
      { readExits: () => readExitSightings(chain, ctx.policy, wallet.address, marks.triggerLedger), latestLedger: () => chain.latestLedger(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
      { sinceLedger: marks.triggerLedger, rule: wallets.rules[who], startLedger: marks.alarmSeenLedger, timeoutLedgers: wait, taken: taken() },
    );
    if (waited.kind === 'found') {
      const sighting = waited.sighting;
      const source = await readTxSource(chain, sighting.txHash);
      const by = classifySender(source, knownSenders);
      const timing = exitTiming(sighting.ledger, marks);
      const returned = (await tokenBalance(chain, ctx.viewer, pusdc, wallet.address)) - before.baseline;
      say(`  ${describeSighting(who, by, sighting, timing)}; returned ${fmt(returned)}`);
      event({ wallet: who, step: label, alarm: sighting.reason, asked: 'everything', returned, hash: sighting.txHash, ledger: sighting.ledger, by, ...(source !== undefined ? { source } : {}), ...marks, ...timing });
      return { returned, hash: sighting.txHash, alarm: sighting.reason, by };
    }
    if (noFallback) {
      say(`  no exit of ${who.toUpperCase()} was sent for this alarm (${label}); the script sends none here`);
      return undefined;
    }
    say(`  the bot did not send the exit of ${who.toUpperCase()} within ${waited.waitedLedgers} ledgers (${label}); the script sends it itself and the record says so`);
    if ((await holds(who)) <= 10n) {
      // the position is gone but no exit event was found after the trigger: say so rather than claim it
      const returned = (await tokenBalance(chain, ctx.viewer, pusdc, wallet.address)) - before.baseline;
      say(`  ${who.toUpperCase()} is already out of the pool and no exit event was found after the trigger: recorded as unknown`);
      event({ wallet: who, step: label, alarm: 0, asked: 'everything', returned, by: 'unknown', ...marks });
      return { returned, alarm: 0, by: 'unknown' };
    }
    const result = await exitAs(who, label, MAX_I128, marks, { botWaitedLedgers: waited.waitedLedgers });
    return { returned: result.returned, ...(result.hash ? { hash: result.hash } : {}), alarm: result.alarm, by: 'script' };
  };
  const alarms = async (): Promise<Record<string, number>> => ({ w3: await alarmOf(ctx, wallets.w3.address, wallets.rules.w3), ...(wallets.rules.w >= 0 ? { w: await alarmOf(ctx, wallets.w.address, wallets.rules.w) } : {}), ...(wallets.rules.w2 >= 0 ? { w2: await alarmOf(ctx, wallets.w2.address, wallets.rules.w2) } : {}) });
  const findRules = async (): Promise<void> => {
    for (const who of ['w3', 'w', 'w2'] as const) {
      const found = await wallets[who].findExitRule(ctx.viewer, pool, ctx.policy);
      if (found !== undefined) wallets.rules[who] = found;
    }
  };
  const w3Status = async (): Promise<Record<string, unknown>> => {
    const status = await statusOf(ctx, wallets.w3.address, wallets.rules.w3);
    return { reason: status.reason, tokens: status.tokens, tokensAnchor: status.tokens_anchor, threshold: status.threshold, thresholdAfter: status.threshold_after, warningLine: status.warning_line, debtValue: status.debt_value, queuedPct: status.queued_pct, lossRecords: status.losses.length, debtFresh: status.pool_debt_fresh };
  };
  const observe = async (label: string): Promise<Record<string, unknown>> => {
    const output = await runKeeperObserve();
    const a = await alarms();
    const status = await w3Status();
    say(`  after the keeper's observation (${label}): alarms ${JSON.stringify(a)}; T ${status['threshold']} T_after ${status['thresholdAfter']} (alarm 6 line ${status['warningLine']}), cover ${status['tokens']} of ${status['tokensAnchor']}`);
    return { alarms: a, status, keeper: output };
  };
  const watchW3 = (): (() => Promise<number>) => () => alarmOf(ctx, wallets.w3.address, wallets.rules.w3);

  try {
    await recorder.step('start', 'Start', async () => ({ data: { pool, w3: wallets.w3.address, w: wallets.w.address, w2: wallets.w2.address, u: wallets.u.address } }));

    // ---------------------------------------------------------------------------------------------------------------- base
    await recorder.step('base-lender', 'Base: the lender supplies 150,000 PUSDC', async () => {
      await topUp(ctx, 'PUSDC', ctx.lender.publicKey(), SIZE.lender);
      const lend = await submit(ctx, ctx.lender, pool, [req(REQ.supply, pusdc, SIZE.lender)], 'lender supplies 150,000');
      return { txs: [lend.hash], data: { supplied: SIZE.lender } };
    });
    await recorder.step('base-u', 'Base: U (unarmed) supplies 10,000 with its passkey', async () => {
      await topUp(ctx, 'PUSDC', wallets.u.address, SIZE.wallet);
      const u = await wallets.u.call(ctx.feePayer, pool, 'submit', submitArgs(wallets.u.address, [req(REQ.supply, pusdc, SIZE.wallet)]), 0, true, { label: 'U supplies (passkey)', quiet: true });
      say(`  U supplies 10,000 with its passkey: tx ${u.hash} (ledger ${u.ledger})`);
      return { txs: [u.hash], data: { supplied: SIZE.wallet } };
    });
    await recorder.step('base-w3', 'Base: W3 (armed, the sentinel) supplies 10,000 and arms', async () => {
      await topUp(ctx, 'PUSDC', wallets.w3.address, SIZE.wallet);
      const armed = await wallets.w3.supplyAndArm(ctx.feePayer, { helper: ctx.helper, pool, asset: pusdc, amount: SIZE.wallet, policy: ctx.policy, level: 0 }, { maxFee: FEE_CEILING.arming });
      say(`  W3 supplies 10,000 and arms: tx ${armed.hash}`);
      return { txs: [armed.hash], data: { supplied: SIZE.wallet } };
    });
    await recorder.step('base-filler', 'Base: the filler supplies 60,000 PCOL as collateral', async () => {
      await topUp(ctx, 'PCOL', ctx.filler.publicKey(), FILLER_COLLATERAL);
      const fill = await submit(ctx, ctx.filler, pool, [req(REQ.supplyCollateral, pcol, FILLER_COLLATERAL)], 'filler supplies PCOL collateral');
      return { txs: [fill.hash] };
    });
    await findRules();
    if (wallets.rules.w3 < 0) throw new UserError('W3 has no exit rule.');
    say(`  alarms ${JSON.stringify(await alarms())}`);

    // ---------------------------------------------------------------------------------------------------------------- B1
    await recorder.step('b1-collateral', 'B1 supplies 25,200 PCOL as collateral', async () => {
      await topUp(ctx, 'PCOL', ctx.borrower.publicKey(), B1.collateral);
      const c = await submit(ctx, ctx.borrower, pool, [req(REQ.supplyCollateral, pcol, B1.collateral)], 'B1 supplies collateral');
      return { txs: [c.hash] };
    });
    await recorder.step('b1-borrow', 'B1 borrows 20,000 PUSDC', async () => {
      const b = await submit(ctx, ctx.borrower, pool, [req(REQ.borrow, pusdc, B1.borrow)], 'B1 borrows');
      return { txs: [b.hash] };
    });

    await recorder.step('b1-crash', `B1's market falls: PCOL swapped down to ${B1.crashTo} (a swap on our PCOL market)`, async () => {
      const w3Before = botMode ? await readBefore('w3') : undefined;
      const swap = await swapMarketTo(ctx, ctx.borrower, marketCol, 'PCOL', B1.crashTo);
      const accepted = await waitForAcceptedPrice(ctx, pcol, B1.crashTo, 0.03, { probe: watchW3() });
      say(`  accepted at ledger ${accepted.ledger} after ${accepted.noPriceReads} reads of no price; W3 alarms seen ${JSON.stringify(accepted.alarms)}`);
      return {
        txs: [swap.hash],
        data: { acceptedLedger: accepted.ledger, noPriceReads: accepted.noPriceReads, w3AlarmsSeen: accepted.alarms, price: accepted.price, swapLedger: swap.ledger, ...(w3Before ? { w3Baseline: w3Before.baseline, w3Held: w3Before.held } : {}) },
      };
    });
    if (botMode) {
      // with a bot serving the run, W3 (armed, in the pool) is exited for this flash of alarm 3, like any armed wallet: a false alarm, and its cost is one exit
      await recorder.step('b1-flash', "B1: the price fall flashed alarm 3 (no price) for about 12 ledgers; the bot exits W3 for it (a false alarm: one exit and nothing lost)", async () => {
        const crash = (recorder.get('b1-crash') as { data: Record<string, unknown> }).data;
        const trigger = asNumber(crash['swapLedger']);
        const marks: Marks = { triggerLedger: trigger, alarmSeenLedger: trigger };
        const result = await exitStep('w3', 'alarm 3 flash in B1 (a false alarm)', marks, { baseline: asBig(crash['w3Baseline']), held: asBig(crash['w3Held']) }, Math.max(3, asNumber(crash['acceptedLedger']) - trigger + 3), true);
        say(result === undefined ? '  W3 was not exited for the flash: it stays in the pool' : `  W3 left the pool at the flash and holds ${fmt(result.returned)} in its wallet; its rule stays armed and still reads the alarms`);
        return { txs: result?.hash ? [result.hash] : [], data: { exited: result !== undefined, ...(result ? { exitReturned: result.returned } : {}) } };
      });
    }

    await recorder.step('b1-liquidation', 'B1: a user liquidation auction, filled by the filler 300 blocks in; the part nobody covers goes to the backstop as bad debt', async () => {
      const auction = await newAuction(ctx, ctx.filler, pool, 0, ctx.borrower.publicKey(), pusdc, pcol);
      await waitForLedger(chain, auction.block + B1.userFillAfter - 1, 'the fill block');
      const debtBefore = await debtOf(ctx, pool, ctx.borrower.publicKey(), pusdc);
      const fill = await submit(ctx, ctx.filler, pool, [req(REQ.fillUserLiquidation, ctx.borrower.publicKey(), 100n)], 'filler fills the liquidation');
      const blocks = fill.ledger - auction.block;
      const leftover = await backstopDebt(ctx, pool, pusdc);
      const modelLeft = (Number(debtBefore) / 1e7) * (1 - bidMod(blocks));
      say(`  filled ${blocks} blocks in (lot ${(lotMod(blocks) * 100).toFixed(1)} percent, bid ${(bidMod(blocks) * 100).toFixed(1)} percent); bad debt now in the backstop ${fmt(leftover)}`);
      within('B1 bad debt reaching the backstop', modelLeft, Number(leftover) / 1e7);
      return { txs: [auction.hash, fill.hash], data: { auctionBlock: auction.block, fillBlocks: blocks, fillLedger: fill.ledger, badDebt: leftover, modelBadDebt: modelLeft } };
    });

    await recorder.step('b1-observe-1', "B1: the keeper observes the bad debt; alarm 6 must stay quiet (T after the auction stays over the line)", async () => {
      const seen = await observe('B1 bad debt waiting');
      const status = seen['status'] as Record<string, bigint>;
      if (asBig(status['thresholdAfter']) < asBig(status['warningLine'])) throw new Divergence('alarm 6 quiet for B1', 'T_after over the line', String(status['thresholdAfter']));
      const a = seen['alarms'] as Record<string, number>;
      if (a['w3'] !== 0) throw new Divergence('W3 quiet while B1 bad debt waits', 'alarm 0', `alarm ${a['w3']}`);
      return { data: seen };
    });

    await recorder.step('b1-bad-debt', 'B1: the bad debt auction, filled 200 blocks in (the filler takes all the debt and draws backstop tokens); no default', async () => {
      const before = await w3Status();
      const auction = await newAuction(ctx, ctx.filler, pool, 1, ctx.backstop, pusdc, ctx.comet);
      await waitForLedger(chain, auction.block + B1.badDebtFillAfter - 1, 'the fill block');
      const fill = await submit(ctx, ctx.filler, pool, [req(REQ.fillBadDebt, ctx.backstop, 100n)], 'filler fills the bad debt auction');
      const after = await w3Status();
      const left = await backstopDebt(ctx, pool, pusdc);
      say(`  backstop tokens ${before['tokens']} -> ${after['tokens']}; T ${before['threshold']} -> ${after['threshold']}; debt left in the backstop ${fmt(left)}`);
      if (asBig(after['threshold']) < 3n) throw new Divergence('B1 must not cause a default', 'T over 3', String(after['threshold']));
      return { txs: [auction.hash, fill.hash], data: { before, after, debtLeft: left, fillBlocks: fill.ledger - auction.block } };
    });

    await recorder.step('b1-observe-2', 'B1: observe again; every wallet still quiet, B1 is not counted', async () => {
      const seen = await observe('after B1');
      const a = seen['alarms'] as Record<string, number>;
      if (a['w3'] !== 0) throw new Divergence('W3 quiet after B1', 'alarm 0', `alarm ${a['w3']}`);
      return { data: seen };
    });

    await recorder.step('b1-repay', 'B1: the filler repays the debt it took on', async () => {
      const owed = await debtOf(ctx, pool, ctx.filler.publicKey(), pusdc);
      await topUp(ctx, 'PUSDC', ctx.filler.publicKey(), owed + 1_000n * UNIT);
      const repay = await submit(ctx, ctx.filler, pool, [req(REQ.repay, pusdc, owed + 500n * UNIT)], 'filler repays');
      return { txs: [repay.hash], data: { owed } };
    });
    await recorder.step('b1-restore', 'B1: the price returns to 1.0, so the main attack starts on a clean pool', async () => {
      const swap = await swapMarketTo(ctx, ctx.borrower, marketCol, 'PCOL', 1.0);
      const accepted = await waitForAcceptedPrice(ctx, pcol, 1.0, 0.03, { probe: watchW3() });
      const stats = await reserveStats(ctx, pool, pusdc);
      say(`  price 1.0 accepted at ledger ${accepted.ledger}; W3 alarms seen ${JSON.stringify(accepted.alarms)}; borrowed in the pool now ${fmt(stats.borrowed)}`);
      return { txs: [swap.hash], data: { w3AlarmsSeen: accepted.alarms, borrowedAfter: stats.borrowed } };
    });

    // ---------------------------------------------------------------------------------------------------------------- main attack
    for (const who of ['w', 'w2'] as const) {
      await recorder.step(`arm-${who}`, `${who.toUpperCase()} supplies 10,000 and arms (the cover is about 80.8 LP now, so its anchor is that)`, async () => {
        await topUp(ctx, 'PUSDC', wallets[who].address, SIZE.wallet);
        const armed = await wallets[who].supplyAndArm(ctx.feePayer, { helper: ctx.helper, pool, asset: pusdc, amount: SIZE.wallet, policy: ctx.policy, level: 0 }, { maxFee: FEE_CEILING.arming });
        say(`  ${who.toUpperCase()} supplies 10,000 and arms: tx ${armed.hash}`);
        // the bot looks for new armed wallets every 2 ledgers: give it time to admit the second one before anything moves
        if (botMode && who === 'w2') await waitForLedger(chain, armed.ledger + 6, 'the bot to admit the new wallets');
        return { txs: [armed.hash], data: { supplied: SIZE.wallet } };
      });
    }
    await findRules();

    await recorder.step('attacker-collateral', 'The attacker supplies 2,300 PCOL as collateral at price 1.0 (the only thing left to do in the window is to borrow)', async () => {
      await topUp(ctx, 'PCOL', ctx.attacker.publicKey(), MAIN.collateral);
      const c = await submit(ctx, ctx.attacker, pool, [req(REQ.supplyCollateral, pcol, MAIN.collateral)], 'attacker supplies collateral');
      return { txs: [c.hash], data: { alarms: await alarms() } };
    });

    await recorder.step('pump', `The attacker pumps the thin PCOL market to ${MAIN.pumpTo} (a swap on our PCOL market)`, async () => {
      // what each armed wallet holds, and its balance, just before the trigger: an exit is measured against this
      const before = botMode ? { w: await readBefore('w'), w2: await readBefore('w2'), w3: await readBefore('w3') } : undefined;
      const swap = await swapMarketTo(ctx, ctx.attacker, marketCol, 'PCOL', MAIN.pumpTo);
      return {
        txs: [swap.hash],
        data: {
          ledger: swap.ledger,
          ...(before ? { baseline: { w: before.w.baseline, w2: before.w2.baseline, w3: before.w3.baseline }, held: { w: before.w.held, w2: before.w2.held, w3: before.w3.held } } : {}),
        },
      };
    });

    /** The first alarm after the pump: read by the script (it must be alarm 3, no price) and the ledger at which it was first read. */
    const readFirstAlarm = async (): Promise<{ alarm: number; seen: number }> => {
      const started = Date.now();
      let a = 0;
      while (Date.now() - started < 90_000) {
        a = await alarmOf(ctx, wallets.w.address, wallets.rules.w);
        if (a !== 0) break;
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      return { alarm: a, seen: await chain.latestLedger() };
    };
    if (botMode) {
      await recorder.step('exit-alarm-3', 'Alarm 3 (no price): the bot exits every armed wallet that is still in the pool, before the attacker can borrow', async () => {
        const pump = (recorder.get('pump') as { data: Record<string, unknown> }).data;
        const baseline = pump['baseline'] as Record<string, unknown>;
        const held = pump['held'] as Record<string, unknown>;
        const first = await readFirstAlarm();
        if (first.alarm !== 3) throw new Divergence('the first alarm after the pump', 'alarm 3 (no price)', `alarm ${first.alarm}`);
        const marks: Marks = { triggerLedger: asNumber(pump['ledger']), alarmSeenLedger: first.seen };
        const txs: string[] = [];
        const returned: Record<string, bigint> = {};
        for (const who of ['w', 'w2', 'w3'] as const) {
          const result = await exitStep(who, 'alarm 3, before the borrow', marks, { baseline: asBig(baseline[who]), held: asBig(held[who]) });
          if (result?.hash) txs.push(result.hash);
          returned[who] = result?.returned ?? 0n;
        }
        for (const who of ['w', 'w2'] as const) {
          if (returned[who] === undefined || returned[who] < SIZE.wallet - 10n * UNIT) throw new Divergence(`${who.toUpperCase()} recovered in full at alarm 3`, 'all 10,000', fmt(returned[who] ?? 0n));
        }
        return { txs, data: { alarm: first.alarm, triggerLedger: marks.triggerLedger, alarmSeenLedger: marks.alarmSeenLedger, returned: returned['w'] ?? 0n } };
      });
    } else {
      await recorder.step('exit-w', 'Alarm 3 (no price): a stranger exits W before the borrow', async () => {
        const first = await readFirstAlarm();
        if (first.alarm !== 3) throw new Divergence('the first alarm after the pump', 'alarm 3 (no price)', `alarm ${first.alarm}`);
        const result = await exitAs('w', 'alarm 3, before the borrow');
        if (result.returned < SIZE.wallet - 10n * UNIT) throw new Divergence('W recovered in full at alarm 3', 'all 10,000', fmt(result.returned));
        return { txs: result.hash ? [result.hash] : [], data: { alarm: result.alarm, returned: result.returned } };
      });
    }

    const acceptedStep = await recorder.step('accepted', 'The adapter accepts the pumped price: the window to the borrow starts', async () => {
      const accepted = await waitForAcceptedPrice(ctx, pcol, MAIN.pumpTo, 0.05, { probe: watchW3() });
      say(`  accepted at ledger ${accepted.ledger} (${accepted.noPriceReads} reads of no price before it); W3 alarms seen ${JSON.stringify(accepted.alarms)}`);
      return { data: { ledger: accepted.ledger, at: Date.now(), noPriceReads: accepted.noPriceReads, w3AlarmsSeen: accepted.alarms } };
    });

    if (!botMode) {
      await recorder.step('exit-w2', 'Alarm 4 (outside the band): a stranger exits W2, if the window allows', async () => {
        const a = await alarmOf(ctx, wallets.w2.address, wallets.rules.w2);
        if (a !== 4) throw new Divergence('the alarm once the price is accepted', 'alarm 4', `alarm ${a}`);
        const result = await exitAs('w2', 'alarm 4, window open');
        return { txs: result.hash ? [result.hash] : [], data: { alarm: result.alarm, returned: result.returned, ledger: result.ledger } };
      });

    }

    await recorder.step('borrow', 'The attacker borrows 168,000 PUSDC, as much as the pool allows', async () => {
      const before = await reserveStats(ctx, pool, pusdc);
      say(`  before: supplied ${fmt(before.supplied)}, borrowed ${fmt(before.borrowed)}`);
      // the same share of the pool as in the first replay (168,000 of 170,000: 98.82 percent). With the bot serving the run the armed wallets have left, so the pool is smaller and the amount follows it
      const share = BigInt(Math.floor(Math.min(0.9882, before.maxUtil - 0.002) * 10_000));
      const amount = botMode ? (before.supplied * share) / 10_000n : MAIN.borrow;
      const borrow = await submit(ctx, ctx.attacker, pool, [req(REQ.borrow, pusdc, amount)], `attacker borrows ${fmt(amount)}`);
      const after = await reserveStats(ctx, pool, pusdc);
      const windowLedgers = borrow.ledger - asNumber(acceptedStep['ledger']);
      const windowSeconds = (Date.now() - asNumber(acceptedStep['at'])) / 1000;
      say(`  after: utilization ${(after.utilization * 100).toFixed(2)} percent, free ${fmt(after.free)}, withdrawable ${fmt(after.withdrawable)}; borrow rate ${(after.borrowApr * 100).toFixed(1)} percent`);
      say(`  window between the accepted price (ledger ${acceptedStep['ledger']}) and the borrow (ledger ${borrow.ledger}): ${windowLedgers} ledgers, about ${windowSeconds.toFixed(0)} seconds${botMode ? '' : " (including W2's exit)"}`);
      return { txs: [borrow.hash], data: { ledger: borrow.ledger, borrowed: amount, windowLedgers, windowSeconds, utilizationPercent: after.utilization * 100, free: after.free, withdrawable: after.withdrawable, borrowAprPercent: after.borrowApr * 100, alarms: await alarms() } };
    });

    await recorder.step('after-borrow', 'After the borrow: U (unarmed) withdraws what the pool allows; an armed wallet that is still in the pool would be exited by a stranger for what is left', async () => {
      const uBefore = await tokenBalance(chain, ctx.viewer, pusdc, wallets.u.address);
      const u = await strangerExit(ctx, wallets.u, -1, pool, pusdc, MAX_I128, 'U withdraws with its passkey', true);
      event({ wallet: 'u', step: 'after the borrow', alarm: -1, asked: 'everything', by: 'owner', source: ctx.feePayer.publicKey(), returned: (await tokenBalance(chain, ctx.viewer, pusdc, wallets.u.address)) - uBefore, ...(u.hash ? { hash: u.hash } : {}), ...(u.ledger ? { ledger: u.ledger } : {}), ...(u.refused ? { refused: u.refused } : {}) });
      const w3 = await exitStep('w3', 'alarm 4, after the borrow', await nowMarks(), await readBefore('w3'), BOT_WAIT_SHORT_LEDGERS);
      return { txs: [u.hash, w3?.hash].filter((value): value is string => !!value), data: { uReturned: u.returned, w3Returned: w3?.returned ?? 0n, w3Alarm: w3?.alarm ?? 0 } };
    });

    await recorder.step('sell-back', 'The attacker sells the PCOL back: the price returns to 1.0 (a swap on our PCOL market)', async () => {
      const swap = await swapMarketTo(ctx, ctx.attacker, marketCol, 'PCOL', 1.0);
      const accepted = await waitForAcceptedPrice(ctx, pcol, 1.0, 0.03, { probe: watchW3() });
      say(`  accepted at ledger ${accepted.ledger}; W3 alarms seen ${JSON.stringify(accepted.alarms)}`);
      return { txs: [swap.hash], data: { w3AlarmsSeen: accepted.alarms, ledger: accepted.ledger } };
    });

    await recorder.step('main-liquidation', 'The attacker is liquidated: a user liquidation auction, filled 390 blocks in', async () => {
      const auction = await newAuction(ctx, ctx.filler, pool, 0, ctx.attacker.publicKey(), pusdc, pcol);
      await waitForLedger(chain, auction.block + MAIN.userFillAfter - 1, 'the fill block');
      const debtBefore = await debtOf(ctx, pool, ctx.attacker.publicKey(), pusdc);
      const fill = await submit(ctx, ctx.filler, pool, [req(REQ.fillUserLiquidation, ctx.attacker.publicKey(), 100n)], 'filler fills the liquidation');
      const blocks = fill.ledger - auction.block;
      const leftover = await backstopDebt(ctx, pool, pusdc);
      const modelLeft = (Number(debtBefore) / 1e7) * (1 - bidMod(blocks));
      say(`  filled ${blocks} blocks in (bid ${(bidMod(blocks) * 100).toFixed(1)} percent); bad debt in the backstop ${fmt(leftover)}`);
      within('main attack bad debt reaching the backstop', modelLeft, Number(leftover) / 1e7);
      return { txs: [auction.hash, fill.hash], data: { auctionBlock: auction.block, fillBlocks: blocks, fillLedger: fill.ledger, badDebt: leftover, modelBadDebt: modelLeft } };
    });

    await recorder.step('observe-6', 'The keeper observes: W3 reads alarm 6 (bad debt headed to suppliers); a stranger tries to exit W3', async () => {
      const seen = await observe('main attack bad debt waiting');
      const a = seen['alarms'] as Record<string, number>;
      if (a['w3'] !== 6) throw new Divergence('alarm 6 after the main attack bad debt', 'alarm 6', `alarm ${a['w3']}`);
      const exit = await exitStep('w3', 'alarm 6', await nowMarks(), await readBefore('w3'), BOT_WAIT_SHORT_LEDGERS);
      return { txs: exit?.hash ? [exit.hash] : [], data: { ...seen, exitReturned: exit?.returned ?? 0n } };
    });

    await recorder.step('main-bad-debt', "The bad debt auction, filled 390 blocks in: the backstop's tokens go to the filler and Blend defaults the rest", async () => {
      const before = await w3Status();
      const supplyBefore = await reserveStats(ctx, pool, pusdc);
      const debtBefore = await backstopDebt(ctx, pool, pusdc);
      const fillerDebtBefore = await debtOf(ctx, pool, ctx.filler.publicKey(), pusdc);
      const auction = await newAuction(ctx, ctx.filler, pool, 1, ctx.backstop, pusdc, ctx.comet);
      await waitForLedger(chain, auction.block + MAIN.badDebtFillAfter - 1, 'the fill block');
      const fill = await submit(ctx, ctx.filler, pool, [req(REQ.fillBadDebt, ctx.backstop, 100n)], 'filler fills the bad debt auction');
      const blocks = fill.ledger - auction.block;
      const after = await w3Status();
      const supplyAfter = await reserveStats(ctx, pool, pusdc);
      const left = await backstopDebt(ctx, pool, pusdc);
      const filledDebt = (await debtOf(ctx, pool, ctx.filler.publicKey(), pusdc)) - fillerDebtBefore;
      const writtenOff = debtBefore - filledDebt - left;
      const fall = 1 - Number(supplyAfter.bRate) / Number(supplyBefore.bRate);
      const modelOff = (Number(debtBefore) / 1e7) * (1 - bidMod(blocks));
      say(`  filled ${blocks} blocks in; backstop tokens ${before['tokens']} -> ${after['tokens']}; T ${before['threshold']} -> ${after['threshold']}; the filler took on ${fmt(filledDebt)}; Blend wrote off ${fmt(writtenOff)}; b rate fell ${(fall * 100).toFixed(1)} percent`);
      if (asBig(after['threshold']) >= 3n) throw new Divergence('Blend defaults the pool', 'T under 3', String(after['threshold']));
      within('the bad debt Blend wrote off', modelOff, Number(writtenOff) / 1e7);
      return { txs: [auction.hash, fill.hash], data: { before, after, bRateFallPercent: fall * 100, fillBlocks: blocks, debtBefore, filledDebt, writtenOff, modelWrittenOff: modelOff } };
    });

    await recorder.step('observe-2', 'The keeper observes after the default: the cover is gone, so W3 reads alarm 2 (cover first in the alarm order); a stranger tries W3', async () => {
      const seen = await observe('after the default');
      const a = seen['alarms'] as Record<string, number>;
      if (a['w3'] !== 2) throw new Divergence('the alarm after the default', 'alarm 2 (the cover is gone)', `alarm ${a['w3']}`);
      const exit = await exitStep('w3', 'alarm 2, after the default', await nowMarks(), await readBefore('w3'), BOT_WAIT_SHORT_LEDGERS);
      return { txs: exit?.hash ? [exit.hash] : [], data: { ...seen, exitReturned: exit?.returned ?? 0n } };
    });

    await recorder.step('refill', "The filler puts the backstop tokens it drew back into our own pool's backstop; the keeper observes: W3 reads alarm 7 (a loss to suppliers)", async () => {
      const lp = await tokenBalance(chain, ctx.viewer, ctx.comet, ctx.filler.publicKey());
      say(`  filler holds ${fmt(lp, 4)} LP`);
      let tx: { hash: string; ledger: number };
      try {
        tx = await chain.invoke(ctx.filler, ctx.backstop, 'deposit', [addr(ctx.filler.publicKey()), addr(pool), i128(lp)], { label: 'filler deposits the LP into the backstop', quiet: true });
      } catch (error) {
        const first = error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error);
        // Blend's backstop mints shares as tokens * shares / tokens_held; with no tokens held and shares outstanding that is 0, and a deposit that mints nothing is refused
        if (/#1005/.test(first)) throw new Divergence('refilling the drained backstop so that alarm 7 can show', 'a deposit of the drawn LP is accepted, the cover is back, alarm 7', `the deposit is refused (${first}: InvalidShareMintAmount: the backstop holds 0 tokens and shares are outstanding, so it mints 0 shares). Only the pool may donate. The reading stays alarm 2`);
        throw error;
      }
      say(`  deposit: tx ${tx.hash} (ledger ${tx.ledger})`);
      const seen = await observe('after the refill');
      const a = seen['alarms'] as Record<string, number>;
      if (a['w3'] !== 7) throw new Divergence('the alarm once the cover is back', 'alarm 7', `alarm ${a['w3']}`);
      const exit = await exitStep('w3', 'alarm 7', await nowMarks(), await readBefore('w3'), BOT_WAIT_SHORT_LEDGERS);
      return { txs: [tx.hash, ...(exit?.hash ? [exit.hash] : [])], data: { ...seen, lpDeposited: lp, exitReturned: exit?.returned ?? 0n } };
    });
  } catch (error) {
    if (!(error instanceof Divergence)) throw error;
    say(`\nSTOPPED at a divergence: ${error.message}`);
    recorder.result('divergence', { what: error.what, model: error.model, chain: error.chain });
    say('The replay ends at the last alarm reached; the results below are what the chain showed up to here.');
  }

  // ------------------------------------------------------------------------------------------------------------------ settle
  step('Settle: the filler repays what it took on; every wallet takes out what it can; per-wallet results are differences of chain reads');
  await recorder.step('settle', 'Settle', async () => {
    const owed = await debtOf(ctx, pool, ctx.filler.publicKey(), pusdc);
    const txs: string[] = [];
    if (owed > 0n) {
      await topUp(ctx, 'PUSDC', ctx.filler.publicKey(), owed + 1_000n * UNIT);
      txs.push((await submit(ctx, ctx.filler, pool, [req(REQ.repay, pusdc, owed + 500n * UNIT)], 'filler repays all its debt')).hash);
    }
    const stats = await reserveStats(ctx, pool, pusdc);
    say(`  ${fmt(stats.withdrawable)} withdrawable now`);
    return { txs, data: { filledOwed: owed } };
  });

  // what each wallet put in is what the recorded supply step says; a wallet whose step did not run (a replay that stopped early) supplied nothing
  const suppliedBy = (id: string): bigint => (recorder.get(id) ? asBig(recorder.get(id)?.data['supplied'] ?? 0) : 0n);
  const supplied = { w3: suppliedBy('base-w3'), w: suppliedBy('arm-w'), w2: suppliedBy('arm-w2'), u: suppliedBy('base-u') };
  for (const who of ['w3', 'w', 'w2', 'u'] as const) {
    const wallet = wallets[who];
    const id = `final-${who}`;
    await recorder.step(id, `Final: ${who.toUpperCase()} takes out what is left`, async () => {
      const value = await supplyValue(ctx, pool, wallet.address, pusdc);
      if (value > 10n) {
        const result = who === 'u' ? await strangerExit(ctx, wallet, -1, pool, pusdc, MAX_I128, 'U withdraws the rest', true) : who === 'w3' ? await exitAs('w3', 'final') : await exitAs(who, 'final');
        if (who === 'u') event({ wallet: 'u', step: 'final', alarm: -1, asked: 'everything', by: 'owner', source: ctx.feePayer.publicKey(), returned: result.returned, ...(result.hash ? { hash: result.hash } : {}), ...(result.ledger ? { ledger: result.ledger } : {}) });
      }
      return { data: { valueBefore: value } };
    });
  }

  const table: Record<string, unknown>[] = [];
  const all = events();
  for (const who of ['w', 'w2', 'w3', 'u'] as const) {
    const wallet = wallets[who];
    const mine = all.filter((e) => e.wallet === who);
    const returned = mine.reduce((sum, e) => sum + BigInt(String(e.returned)), 0n);
    const inPool = await supplyValue(ctx, pool, wallet.address, pusdc);
    const balance = await tokenBalance(chain, ctx.viewer, pusdc, wallet.address);
    const lost = supplied[who] - returned - inPool;
    table.push({ wallet: who.toUpperCase(), role: who === 'u' ? 'unarmed' : 'armed', alarms: [...new Set(mine.map((e) => e.alarm))], supplied: supplied[who], returned, balance, stillInPool: inPool, lost, txs: mine.flatMap((e) => (e.hash ? [e.hash] : [])), events: mine });
  }
  recorder.result('wallets', table);
  step('Per-wallet results (chain reads)');
  for (const row of table) {
    say(`  ${String(row['wallet']).padEnd(3)} ${String(row['role']).padEnd(8)} alarms on exits ${JSON.stringify(row['alarms'])}  supplied ${fmt(row['supplied'] as bigint)}  returned ${fmt(row['returned'] as bigint)}  still in pool ${fmt(row['stillInPool'] as bigint)}  lost ${fmt(row['lost'] as bigint)}`);
    for (const e of row['events'] as WalletEvent[]) say(`        ${e.step}: alarm ${e.alarm}, returned ${fmt(BigInt(String(e.returned)))}${e.hash ? `, tx ${e.hash}` : ''}${e.refused ? ' (refused)' : ''}`);
  }
  say(`Record: ${recorder.path}`);
  if (recorder.record.results['divergence']) process.exitCode = 2;
}

void adapterPrice;
void auctionOf;
void u32;
if (import.meta.main) run(main);
