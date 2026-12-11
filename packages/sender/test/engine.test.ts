import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, StrKey, contract } from '@stellar/stellar-sdk';
import { ExitTicket, SimulationError, UserError } from '@astro/chain';
import type { StackConfig, TxSource } from '@astro/chain';
import { ChainBackend } from '../src/backend.ts';
import { Budget } from '../src/budget.ts';
import { Engine, MAX_I128 } from '../src/engine.ts';
import type { Backend, PreparedSend } from '../src/engine.ts';
import { inflightOf, memoryJournal } from '../src/journal.ts';
import { makeLogger } from '../src/log.ts';
import { SourcePool } from '../src/sources.ts';
import { sourceOf } from '../src/keys.ts';
import type { WalletRef } from '../src/discover.ts';

const acct = (n: number): string => StrKey.encodeContract(Buffer.alloc(32, n));
const POOL = acct(100);
const ASSET = acct(101);
const ASSET2 = acct(102);
const POLICY = acct(103);
const W: WalletRef = { account: acct(1), rule: 1, seenAtLedger: 1 };
const UNIT = 10_000_000n;

interface Sent {
  asset: string;
  amount: bigint;
  source: string;
  ticket: boolean;
}

class Fake implements Backend {
  alarms: number[] = [3];
  value = 100n * UNIT;
  withdrawable = 1000n * UNIT;
  held = new Map<string, bigint>();
  refuse: (amount: bigint, n: number) => Error | undefined = () => undefined;
  prepareError: ((n: number, ticket: boolean) => Error | undefined) | undefined;
  verdictZero = false;
  fee = 500_000;
  sent: Sent[] = [];
  observed: string[] = [];
  statusOf: 'success' | 'failed' | 'unknown' = 'success';
  failOnChain = false;
  /** Thrown by the send right after the transaction was signed (and announced), as if the connection dropped or a retry failed. */
  afterSigned: Error | undefined;
  /** The node answers that it did not take the transaction. */
  unsent = false;
  private prepares = 0;
  ledger = 100;
  async latestLedger(): Promise<number> {
    return this.ledger;
  }
  async codeOf(): Promise<string> {
    return 'x';
  }
  async armedOf(): Promise<{ pool: string; guarded: string[] }> {
    return { pool: POOL, guarded: [ASSET, ASSET2] };
  }
  async alarmOf(): Promise<number> {
    return this.alarms.length > 1 ? (this.alarms.shift() as number) : (this.alarms[0] as number);
  }
  async positionOf(_pool: string, _wallet: string, asset: string): Promise<{ value: bigint; withdrawable: bigint }> {
    return { value: this.held.get(asset) ?? (asset === ASSET ? this.value : 0n), withdrawable: this.withdrawable };
  }
  async ticketFor(): Promise<ExitTicket | undefined> {
    return this.verdictZero ? ExitTicket.accept(0, POOL, 'submit', []) : undefined;
  }
  async prepareExit(source: TxSource, _w: WalletRef, _pool: string, asset: string, amount: bigint, options: { ledger: number; ticket?: ExitTicket }): Promise<PreparedSend> {
    const n = this.prepares++;
    const error = this.prepareError?.(n, options.ticket !== undefined);
    if (error) throw error;
    return {
      fee: this.fee,
      cap: 2_000_000,
      send: async (onSent) => {
        const refused = this.refuse(amount, n);
        if (refused) throw refused;
        const hash = `hash${this.sent.length + 1}`;
        this.sent.push({ asset, amount, source: source.publicKey(), ticket: options.ticket !== undefined });
        onSent(hash);
        if (this.unsent) {
          onSent(hash, 'unsent');
          throw new Error('send TRY_AGAIN_LATER');
        }
        if (this.afterSigned) throw this.afterSigned;
        if (this.failOnChain) throw new Error('Transaction failed on chain');
        this.held.set(asset, 0n);
        return { hash, ledger: options.ledger + 2, feeCharged: 18_000 };
      },
    };
  }
  async observe(_s: TxSource, _pool: string, asset: string): Promise<void> {
    this.observed.push(asset);
  }
  async txStatus(): Promise<'success' | 'failed' | 'unknown'> {
    return this.statusOf;
  }
}

function rig(options: { sources?: number; backend?: Fake; limits?: { hour: number; day: number; perWalletPerHour: number } } = {}) {
  const backend = options.backend ?? new Fake();
  const keys = Array.from({ length: options.sources ?? 2 }, () => sourceOf(Keypair.random()));
  const pool = new SourcePool(keys, 100);
  const journal = memoryJournal();
  const lines: string[] = [];
  const engine = new Engine({
    backend,
    sources: pool,
    budget: new Budget(options.limits ?? { hour: 50_000_000, day: 500_000_000, perWalletPerHour: 12 }),
    journal,
    logger: makeLogger((line) => lines.push(line), () => new Date(0)),
    stack: 'stack1',
    pause: async () => undefined,
  });
  const events = (): string[] => lines.map((line) => (JSON.parse(line) as { event: string }).event);
  return { backend, engine, pool, journal, lines, events };
}

test('an alarm 3 exits the whole position in one send, journals it, frees the source and reports the ledgers', async () => {
  const { backend, engine, pool, journal, events } = rig();
  const out = await engine.onAlarm(POLICY, W, 3, 100);
  assert.deepEqual(backend.sent.map((s) => [s.asset, s.amount]), [[ASSET, MAX_I128]]);
  assert.equal(out.hash, 'hash1');
  assert.equal((out.ledger ?? 0) - 100, 2);
  assert.deepEqual(journal.lines.map((l) => (JSON.parse(l) as { ev: string }).ev), ['sent', 'landed']);
  assert.equal(inflightOf(journal.lines.join('\n')).size, 0);
  assert.equal(pool.free, 2);
  assert.ok(events().includes('landed'));
});

test('a position above what the pool lets out is exited partly, largest amount first, and a refused amount gives way to a smaller one', async () => {
  const backend = new Fake();
  backend.value = 500n * UNIT;
  backend.withdrawable = 200n * UNIT;
  backend.refuse = (amount) => (amount > 100n * UNIT ? new SimulationError('HostError: Error(Contract, #1)') : undefined);
  const { engine } = rig({ backend });
  const out = await engine.onAlarm(POLICY, W, 4, 100);
  // asked for withdrawable less the margin, then 90 percent, then 50 percent of it; the last one fits
  assert.deepEqual(backend.sent.map((s) => s.amount), [100n * UNIT]);
  assert.equal(out.amount, 100n * UNIT);
});

test('the same wallet is never sent for twice at once, and a wallet with nothing left rests until it is due again', async () => {
  const { backend, engine } = rig();
  const [a, b] = await Promise.all([engine.onAlarm(POLICY, W, 3, 100), engine.onAlarm(POLICY, W, 3, 100)]);
  assert.deepEqual([a.skipped ?? 'sent', b.skipped ?? 'sent'].sort(), ['busy', 'sent']);
  assert.equal(backend.sent.length, 1);
  // the alarm is still on at the next ledger, but nothing is left: nothing is sent and the wallet is not read for twelve ledgers
  const again = await engine.onAlarm(POLICY, W, 3, 101);
  assert.equal(again.skipped, 'nothing to exit');
  assert.equal(backend.sent.length, 1);
  assert.deepEqual(engine.due([W], POLICY, 105), []);
  assert.deepEqual(engine.due([W], POLICY, 113), [W]);
});

test('with every source busy nothing is sent and nothing is lost: the next ledger tries again', async () => {
  const { backend, engine, pool } = rig({ sources: 1 });
  const held = pool.lease();
  const out = await engine.onAlarm(POLICY, W, 3, 100);
  assert.equal(out.skipped, 'no free source');
  assert.equal(backend.sent.length, 0);
  held?.release();
  assert.equal((await engine.onAlarm(POLICY, W, 3, 101)).hash, 'hash1');
});

test('two wallets in one ledger use two sources, and a third waits for a free one', async () => {
  const { backend, engine } = rig({ sources: 2 });
  const wallets = [1, 2, 3].map((n) => ({ account: acct(n), rule: 1, seenAtLedger: 1 }));
  const outs = await Promise.all(wallets.map((w) => engine.onAlarm(POLICY, w, 3, 100)));
  assert.equal(new Set(backend.sent.map((s) => s.source)).size, 2);
  assert.equal(outs.filter((o) => o.skipped === 'no free source').length, 1);
});

test('the budget stops a send before it happens and the hold is given back', async () => {
  const { backend, engine, events } = rig({ limits: { hour: 400_000, day: 400_000, perWalletPerHour: 12 } });
  const out = await engine.onAlarm(POLICY, W, 3, 100);
  assert.match(String(out.skipped), /budget: the hourly budget is used up/);
  assert.equal(backend.sent.length, 0);
  assert.ok(events().includes('budget'));
});

test('a per-wallet limit stops a wallet that is sent for too often, not the others', async () => {
  const { backend, engine } = rig({ limits: { hour: 500_000_000, day: 500_000_000, perWalletPerHour: 1 } });
  backend.value = 100n * UNIT;
  assert.ok((await engine.onAlarm(POLICY, W, 3, 100)).hash);
  backend.held.set(ASSET, 100n * UNIT);
  assert.match(String((await engine.onAlarm(POLICY, W, 3, 120)).skipped), /too often/);
  assert.ok((await engine.onAlarm(POLICY, { ...W, account: acct(2) }, 3, 120)).hash);
});

test('an exit dearer than the ordinary ceiling is sent only with a ticket from a verdict of 0', async () => {
  const dear = (_n: number, ticket: boolean) => (ticket ? undefined : new UserError('exit would cost at least 3100000 stroops, above the cap of 2000000. Nothing was sent.'));
  const none = new Fake();
  none.prepareError = dear;
  const a = rig({ backend: none });
  assert.equal((await a.engine.onAlarm(POLICY, W, 3, 100)).skipped, 'over the ceiling without a verdict of 0');
  assert.equal(none.sent.length, 0);
  const yes = new Fake();
  yes.prepareError = dear;
  yes.verdictZero = true;
  const b = rig({ backend: yes });
  assert.ok((await b.engine.onAlarm(POLICY, W, 3, 100)).hash);
  assert.deepEqual(yes.sent.map((s) => s.ticket), [true]);
});

test('alarm 6 observes every guarded reserve first and exits nothing when the alarm was only a stale record', async () => {
  const backend = new Fake();
  backend.alarms = [0];
  const { engine, events } = rig({ backend });
  const out = await engine.onAlarm(POLICY, W, 6, 100);
  assert.deepEqual(backend.observed, [ASSET, ASSET2]);
  assert.equal(out.skipped, 'cleared');
  assert.equal(backend.sent.length, 0);
  assert.ok(events().includes('cleared'));
});

test('alarm 6 that is still on after observing is exited, and observing is not repeated every ledger', async () => {
  const backend = new Fake();
  backend.alarms = [6];
  const { engine } = rig({ backend });
  assert.ok((await engine.onAlarm(POLICY, W, 6, 100)).hash);
  assert.equal(backend.observed.length, 2);
  backend.held.set(ASSET, 10n * UNIT);
  await engine.onAlarm(POLICY, { ...W, account: acct(2) }, 6, 105);
  assert.equal(backend.observed.length, 2, 'the same pool was observed five ledgers ago');
});

test('a network failure stops the attempt without trying a smaller amount, and the wallet is free for the next ledger', async () => {
  const backend = new Fake();
  backend.refuse = () => new Error('503 Service Unavailable');
  const { engine } = rig({ backend });
  const out = await engine.onAlarm(POLICY, W, 3, 100);
  assert.match(String(out.skipped), /stopped: 503/);
  assert.equal(engine.phaseOf(POLICY, W), 'idle');
});

test('a send that was accepted and failed on chain is closed in the journal and still counts against the budget', async () => {
  const backend = new Fake();
  backend.failOnChain = true;
  backend.statusOf = 'failed';
  const { engine, journal } = rig({ backend });
  const out = await engine.onAlarm(POLICY, W, 3, 100);
  assert.match(String(out.skipped), /failed on chain/);
  assert.deepEqual(journal.lines.map((l) => JSON.parse(l) as { ev: string; ok?: boolean }).map((l) => [l.ev, l.ok]), [['sent', undefined], ['landed', false]]);
  assert.equal(inflightOf(journal.lines.join('\n')).size, 0);
});

test('after a restart a wallet whose send is not known to have landed waits, then is free once the network knows the transaction', async () => {
  const { backend, engine } = rig();
  engine.recover(new Map([[`${POLICY}:${W.account}:1`, 'oldhash']]));
  assert.equal((await engine.onAlarm(POLICY, W, 3, 100)).skipped, 'busy');
  assert.equal(backend.sent.length, 0);
  await engine.settleRecovered();
  assert.ok((await engine.onAlarm(POLICY, W, 3, 101)).hash);
});

test('the other guarded assets are tried when the first holds nothing', async () => {
  const backend = new Fake();
  backend.held.set(ASSET, 0n);
  backend.held.set(ASSET2, 7n * UNIT);
  const { engine } = rig({ backend });
  await engine.onAlarm(POLICY, W, 3, 100);
  assert.deepEqual(backend.sent.map((s) => s.asset), [ASSET2]);
});

test('the real backend names only its own stacks pool and assets', async () => {
  const stack = { id: 'stack1', label: 'x', pool: POOL, backstop: acct(104), policy: POLICY, observer: acct(105), assets: { A: ASSET }, reserves: [{ asset: ASSET, index: 0 }] } as StackConfig;
  const backend = new ChainBackend({} as never, stack, [stack], {} as contract.Spec);
  await assert.rejects(backend.positionOf(acct(77), W.account, ASSET), /not a pool this stack serves/);
  await assert.rejects(backend.positionOf(POOL, W.account, acct(78)), /is not one of stack1/);
  await assert.rejects(backend.prepareExit(sourceOf(Keypair.random()), W, acct(77), ASSET, 1n, { ledger: 1 }), /not a pool this stack serves/);
  await assert.rejects(backend.observe(sourceOf(Keypair.random()), POOL, acct(78)), /is not one of stack1/);
});

test('a stack with served runs names every served run pool, and refuses the pool of a run that is not served', async () => {
  const run5 = acct(120);
  const run1 = acct(121);
  const stack = { id: 'stack2', label: 'x', run: 4, pool: POOL, backstop: acct(104), policy: POLICY, observer: acct(105), assets: { A: ASSET }, reserves: [{ asset: ASSET, index: 0 }], runs: [{ run: 4, pool: POOL, reserves: [{ asset: ASSET, index: 0 }], served: true }, { run: 5, pool: run5, reserves: [{ asset: ASSET, index: 0 }], served: true }, { run: 1, pool: run1, reserves: [{ asset: ASSET, index: 0 }], served: false }] } as unknown as StackConfig;
  const backend = new ChainBackend({} as never, stack, [stack], {} as contract.Spec);
  // the served pool passes the ownership check (and then fails on the empty chain object, which is not what is being asked here)
  const served = await backend.positionOf(run5, W.account, ASSET).catch((error: unknown) => String(error));
  assert.doesNotMatch(String(served), /not a pool this stack serves/);
  await assert.rejects(backend.positionOf(run1, W.account, ASSET), /not a pool this stack serves/);
  await assert.rejects(backend.observe(sourceOf(Keypair.random()), run1, ASSET), /not a pool this stack serves/);
});

test('an alarm that is not a whole number is refused without crashing, and a rejected handler cannot take the process down', async () => {
  const { engine, backend } = rig();
  for (const bad of [1.5, -1, Number.NaN, 2n as unknown as number]) assert.match(String((await engine.onAlarm(POLICY, W, bad, 100)).skipped), /not a whole number/);
  assert.equal(backend.sent.length, 0);
  // a backend that throws in the middle is reported as an outcome, and the engine keeps working
  backend.alarms = [3];
  backend.positionOf = async () => {
    throw new Error('rpc exploded');
  };
  assert.match(String((await engine.onAlarm(POLICY, W, 3, 101)).skipped), /rpc exploded/);
  await engine.settled();
});

test('observing is counted against the budget, happens once for a pool even when several wallets are in alarm 6, and a failure is not repeated at once', async () => {
  const backend = new Fake();
  backend.alarms = [6];
  const { engine } = rig({ backend, sources: 3 });
  const wallets = [1, 2, 3].map((n) => ({ account: acct(n), rule: 1, seenAtLedger: 1 }));
  await Promise.all(wallets.map((w) => engine.onAlarm(POLICY, w, 6, 100)));
  assert.equal(backend.observed.length, 2, 'two guarded assets, observed once for the pool');
  // a budget too small for an observation stops it
  const tight = new Fake();
  tight.alarms = [6];
  const b = rig({ backend: tight, limits: { hour: 900_000, day: 900_000, perWalletPerHour: 12 } });
  assert.match(String((await b.engine.onAlarm(POLICY, W, 6, 100)).skipped), /budget/);
  assert.equal(tight.observed.length, 0);
  // an observation that fails is not tried again within the gap
  const failing = new Fake();
  failing.alarms = [6];
  failing.observe = async () => {
    throw new Error('503 Service Unavailable');
  };
  const c = rig({ backend: failing });
  await c.engine.onAlarm(POLICY, W, 6, 100);
  let tried = 0;
  failing.observe = async () => void tried++;
  await c.engine.onAlarm(POLICY, { ...W, account: acct(2) }, 6, 105);
  assert.equal(tried, 0);
});

test('a position that cannot leave now (the pool is full) is looked at again at the next ledger, not twelve later', async () => {
  const backend = new Fake();
  backend.withdrawable = 0n;
  const { engine } = rig({ backend });
  assert.equal((await engine.onAlarm(POLICY, W, 3, 100)).skipped, 'nothing to exit');
  assert.deepEqual(engine.due([W], POLICY, 100), []);
  assert.deepEqual(engine.due([W], POLICY, 101), [W]);
});

test('a send whose result is not known yet keeps its wallet waiting, then closes it in the journal when the network knows', async () => {
  const backend = new Fake();
  backend.failOnChain = true;
  backend.statusOf = 'unknown';
  const { engine, journal } = rig({ backend });
  await engine.onAlarm(POLICY, W, 3, 100);
  assert.equal(engine.phaseOf(POLICY, W), 'settling');
  assert.equal(inflightOf(journal.lines.join('\n')).size, 1);
  assert.equal((await engine.onAlarm(POLICY, W, 3, 101)).skipped, 'busy');
  backend.statusOf = 'success';
  await engine.settled();
  assert.equal(engine.phaseOf(POLICY, W), 'idle');
  assert.equal(inflightOf(journal.lines.join('\n')).size, 0);
});

test('the list of outcomes does not grow without bound', async () => {
  const { engine } = rig();
  for (let i = 0; i < 260; i++) await engine.onAlarm(POLICY, { ...W, rule: 1 + i }, 3, 100 + i);
  assert.ok(engine.outcomes.length <= 200);
});

test('the journal knows of a send before the network answers, so a crash right after signing is found at the restart', async () => {
  const backend = new Fake();
  backend.afterSigned = new Error('the connection dropped');
  backend.statusOf = 'unknown';
  const { engine, journal } = rig({ backend });
  const out = await engine.onAlarm(POLICY, W, 3, 100);
  assert.equal(out.skipped, 'settling');
  assert.equal(backend.sent.length, 1);
  assert.deepEqual([...inflightOf(journal.lines.join('\n')).values()], ['hash1']);
  // the restart reads the same journal and holds the wallet back instead of sending again
  const next = rig({ backend: new Fake() });
  next.engine.recover(inflightOf(journal.lines.join('\n')));
  assert.equal((await next.engine.onAlarm(POLICY, W, 3, 101)).skipped, 'busy');
  assert.equal(next.backend.sent.length, 0);
});

test('a transaction the node did not take is closed at once, and the wallet is tried again at the next ledger', async () => {
  const backend = new Fake();
  backend.unsent = true;
  const { engine, journal } = rig({ backend });
  const out = await engine.onAlarm(POLICY, W, 3, 100);
  assert.match(String(out.skipped), /TRY_AGAIN_LATER/);
  assert.deepEqual(journal.lines.map((l) => JSON.parse(l) as { ev: string; ok?: boolean }).map((l) => [l.ev, l.ok]), [['sent', undefined], ['landed', false]]);
  assert.equal(inflightOf(journal.lines.join('\n')).size, 0);
  assert.equal(engine.phaseOf(POLICY, W), 'idle');
});

test('while a send is still in the air a refusal does not make the engine send the next amount for the same wallet', async () => {
  const backend = new Fake();
  backend.afterSigned = new SimulationError('HostError: Error(Contract, #1)');
  backend.statusOf = 'unknown';
  const { engine } = rig({ backend });
  const out = await engine.onAlarm(POLICY, W, 3, 100);
  assert.equal(out.skipped, 'settling');
  assert.equal(backend.sent.length, 1, 'exactly one transaction was built and sent');
  assert.equal(engine.phaseOf(POLICY, W), 'settling');
});

test('a send that stays unknown past its time bound is closed in the journal as not landed, so a restart does not wait for it again', async () => {
  const { backend, engine, journal } = rig();
  backend.statusOf = 'unknown';
  engine.recover(new Map([[`${POLICY}:${W.account}:1`, 'oldhash']]));
  await engine.settleRecovered(3_000);
  assert.equal(engine.phaseOf(POLICY, W), 'idle');
  assert.equal(inflightOf(`{"ev":"sent","key":"${POLICY}:${W.account}:1","hash":"oldhash"}\n${journal.lines.join('\n')}`).size, 0);
});
