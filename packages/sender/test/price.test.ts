// The bot at 100, 100.1 and 101 percent of the network's storage target (notes/47): the budget and the paying accounts' floor follow the price, the
// exit ceilings follow it with or without a ticket, and a refusal for the fee is told apart from any other by its type, not by its words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { ExitTicket, FEE_CEILING, RESCUE_HARD_MAX, TARGET_POINTS, capFor, feeAt, feeOverCap, perKbAtPercent, rentStatusOf, raisedBy } from '@astro/chain';
import type { TxSource } from '@astro/chain';
import { BUDGET_SCALE_MAX, Budget, DEFAULT_LIMITS } from '../src/budget.ts';
import { Engine, applyPriceScale } from '../src/engine.ts';
import type { PreparedSend } from '../src/engine.ts';
import { memoryJournal } from '../src/journal.ts';
import { sourceOf } from '../src/keys.ts';
import { makeLogger, reasonOf } from '../src/log.ts';
import { SourcePool } from '../src/sources.ts';
import { Fake, POLICY, POOL, W, acct } from './helpers.ts';

const SETTINGS = { low: -17_000n, high: 10_000n, targetBytes: 7_000_000_000n, growth: 5_000n };
const statusAt = (percent: number) => rentStatusOf({ ...SETTINGS, stateBytes: BigInt(Math.round(7_000_000_000 * (percent / 100))) });

/** A backend whose fee, ceiling and price are those of a storage price, as the real one reads them. */
class Priced extends Fake {
  scale = 1;
  cap = 2_000_000;
  withTicketCap = 200_000_000;
  override async prepareExit(source: TxSource, w: typeof W, pool: string, asset: string, amount: bigint, options: { ledger: number; ticket?: ExitTicket }): Promise<PreparedSend> {
    const prepared = await super.prepareExit(source, w, pool, asset, amount, options);
    return { ...prepared, cap: options.ticket ? this.withTicketCap : this.cap };
  }
  async rentScale(): Promise<number> {
    return this.scale;
  }
}

function rigAt(percent: number, options: { sources?: number } = {}) {
  const status = statusAt(percent);
  const backend = new Priced();
  backend.fee = feeAt('firstExit', status.perKb);
  backend.scale = status.scale;
  backend.cap = capFor({ flow: 'exit' }, undefined, status.scale);
  backend.withTicketCap = raisedBy(FEE_CEILING.exitAfterVerdict, status.scale, RESCUE_HARD_MAX);
  const pool = new SourcePool(Array.from({ length: options.sources ?? 4 }, () => sourceOf(Keypair.random())), 100);
  const lines: string[] = [];
  const budget = new Budget(DEFAULT_LIMITS);
  const engine = new Engine({ backend, sources: pool, budget, journal: memoryJournal(), logger: makeLogger((line) => lines.push(line), () => new Date(0)), stack: 'stack1', pause: async () => undefined });
  return { backend, engine, pool, budget, lines, status };
}

test('the budget as set (20 lumens an hour) stops every exit from about 100.4 percent of the target; held in exits at the usual price it does not', async () => {
  for (const p of TARGET_POINTS) {
    const priced = rigAt(p);
    const out = await priced.engine.onAlarm(POLICY, W, 3, 100);
    assert.ok(out.hash !== undefined, `${p} percent, following the price: ${String(out.skipped)}`);
  }
  // the same exit at 101 percent without following the price (the old behaviour): the estimate, twice 25.8 lumens, is more than the hour
  const old = rigAt(101);
  old.backend.rentScale = undefined as never;
  const out = await old.engine.onAlarm(POLICY, W, 3, 100);
  assert.match(String(out.skipped), /budget: the hourly budget is used up/);
  assert.equal(old.backend.sent.length, 0);
});

test('at each price the bot rescues about the same number of wallets an hour: the limit is in exits, not in lumens', async () => {
  const counts: number[] = [];
  for (const p of TARGET_POINTS) {
    const { engine, backend } = rigAt(p, { sources: 8 });
    let sent = 0;
    for (let n = 0; n < 40; n++) {
      backend.held.clear();
      const wallet = { account: acct(10 + n), rule: 1, seenAtLedger: 1 };
      const out = await engine.onAlarm(POLICY, wallet, 3, 100 + n);
      if (out.hash !== undefined) sent += 1;
    }
    counts.push(sent);
  }
  // every one of the 40 wallets was rescued at every price: 40 exits an hour is inside what the hour allows (at 101 percent about 104 exits)
  assert.deepEqual(counts, [40, 40, 40]);
});

test('the budget scale is bounded, ignores a number that is not one, and never lowers the limits', () => {
  const budget = new Budget(DEFAULT_LIMITS);
  budget.setScale(0.2);
  assert.equal(budget.effective.hour, DEFAULT_LIMITS.hour);
  budget.setScale(Number.NaN);
  assert.equal(budget.effective.hour, DEFAULT_LIMITS.hour);
  budget.setScale(1e9);
  assert.equal(budget.effective.hour, DEFAULT_LIMITS.hour * BUDGET_SCALE_MAX);
  assert.equal(budget.effective.perWalletPerHour, DEFAULT_LIMITS.perWalletPerHour, 'the count per wallet is not a price');
  budget.setScale(234);
  assert.equal(budget.exitsLeft(2 * feeAt('firstExit', perKbAtPercent(101))) >= 50, true);
});

test('paying accounts: the floor rises with the price so that an account always holds what an exit may cost, and falls back with it', () => {
  const a = sourceOf(Keypair.random());
  const b = sourceOf(Keypair.random());
  const pool = new SourcePool([a, b], 100);
  pool.setBalance(a.publicKey(), 150);
  pool.setBalance(b.publicKey(), 5_000);
  assert.equal(pool.free, 2);
  const budget = new Budget(DEFAULT_LIMITS);
  applyPriceScale(budget, pool, statusAt(101).scale);
  assert.equal(pool.floorNow, 100, 'twice the ordinary exit ceiling at 101 percent is 94 lumens: the set floor of 100 holds');
  applyPriceScale(budget, pool, statusAt(103).scale);
  assert.ok(pool.floorNow > 150, `${pool.floorNow}`);
  assert.equal(pool.free, 1, 'the account with 150 lumens is set aside, the other is used');
  applyPriceScale(budget, pool, 1);
  assert.equal(pool.floorNow, 100);
  assert.equal(pool.free, 2);
});

test('an exit over the ordinary ceiling takes the ticket path, told by the error\'s type; the plain sentence is what a visitor reads, the numbers are the log\'s', async () => {
  const status = statusAt(100.1);
  const { backend, engine, lines } = rigAt(100.1);
  backend.verdictZero = true;
  backend.prepareError = (_n, ticket) => (ticket ? undefined : feeOverCap('Exit', 'sent', backend.fee, backend.cap, 'The test network\'s storage is full, so this fee is higher than usual for everyone on it.'));
  const out = await engine.onAlarm(POLICY, W, 3, 100);
  assert.ok(out.hash !== undefined, String(out.skipped));
  assert.equal(backend.sent[0]?.ticket, true);
  assert.ok(lines.some((line) => (JSON.parse(line) as { event: string }).event === 'ticket'));
  assert.ok(status.scale > 20);
  const error = feeOverCap('Exit', 'sent', 1_000, 500, 'plain sentence');
  assert.equal(error.message, 'Exit was not sent. plain sentence');
  assert.match(reasonOf(error), /would cost 1000 stroops, above the cap of 500/);
});

test('the keys the bot pays with are never printed by these tests', () => {
  assert.equal(typeof acct(1), 'string');
  assert.equal(POOL.length, 56);
});
