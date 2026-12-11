import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { KNOWN } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { StackRun } from '../src/bot.ts';
import { Budget } from '../src/budget.ts';
import { Engine } from '../src/engine.ts';
import type { Backend } from '../src/engine.ts';
import { memoryJournal } from '../src/journal.ts';
import { makeLogger } from '../src/log.ts';
import { sourceOf } from '../src/keys.ts';
import { SourcePool } from '../src/sources.ts';

const acct = (n: number): string => StrKey.encodeContract(Buffer.from(n.toString(16).padStart(64, '0'), 'hex'));
const POOL = acct(900);
const ASSET = acct(901);
const POLICY = acct(902);
const stack = { id: 'stack1', label: 'x', pool: POOL, backstop: acct(903), policy: POLICY, observer: acct(904), assets: { A: ASSET }, reserves: [] } as unknown as StackConfig;

interface Fake extends Backend {
  codeCalls: number;
  code: (account: string) => string;
  armed: (account: string) => 'not-installed' | { pool: string; guarded: string[] } | Error;
  value: (account: string) => bigint;
}

function backend(): Fake {
  const fake = {
    codeCalls: 0,
    code: () => KNOWN.accountWasmHash,
    armed: () => ({ pool: POOL, guarded: [ASSET] }),
    value: () => 100_000_000n,
    async latestLedger() {
      return 1000;
    },
    async codeOf(account: string) {
      fake.codeCalls += 1;
      return fake.code(account);
    },
    async armedOf(ref: { account: string }) {
      const result = fake.armed(ref.account);
      if (result instanceof Error) throw result;
      return result;
    },
    async alarmOf() {
      return 0;
    },
    async positionOf(_pool: string, wallet: string) {
      return { value: fake.value(wallet), withdrawable: 1_000_000_000n };
    },
    async ticketFor() {
      return undefined;
    },
    async prepareExit() {
      throw new Error('not used');
    },
    async observe() {},
    async txStatus() {
      return 'unknown' as const;
    },
  } as Fake;
  return fake;
}

const armedEvent = (account: string, rule: number, ledger: number) => ({ ledger, topic: [xdr.ScVal.scvSymbol('armed'), nativeToScVal(account, { type: 'address' }), nativeToScVal(rule, { type: 'u32' })] });

function run(fake: Fake, events: Array<ReturnType<typeof armedEvent>>, cap = 100, stackConfig: StackConfig = stack) {
  const dir = mkdtempSync(join(tmpdir(), 'bot-'));
  const lines: string[] = [];
  const logger = makeLogger((line) => lines.push(line), () => new Date(0));
  const engine = new Engine({ backend: fake, sources: new SourcePool([sourceOf(Keypair.random())], 1), budget: new Budget({ hour: 1e9, day: 1e9, perWalletPerHour: 99 }), journal: memoryJournal(), logger, stack: 'stack1', pause: async () => undefined });
  const source = {
    latestLedger: async () => 1000,
    server: { getHealth: async () => ({ oldestLedger: 1 }), getEvents: async () => ({ events, cursor: `${(BigInt(1000) << 32n).toString()}-1`, latestLedger: 1000 }) },
  } as never;
  const listPath = join(dir, 'w.json');
  const stackRun = new StackRun({ stack: stackConfig, backend: fake, engine, listPath, events: source, cap });
  return { stackRun, logger, lines, listPath };
}

test('hundreds of junk wallets (wrong code) are checked once, never served, never written to the list, and do not hide a real one', async () => {
  const fake = backend();
  const junk = new Set<string>();
  const events = [] as Array<ReturnType<typeof armedEvent>>;
  for (let i = 1; i <= 700; i++) {
    events.push(armedEvent(acct(i), 1, 100 + i));
    junk.add(acct(i));
  }
  events.push(armedEvent(acct(5000), 1, 900));
  fake.code = (account) => (junk.has(account) ? 'aa'.repeat(32) : KNOWN.accountWasmHash);
  const { stackRun, logger, listPath } = run(fake, events);
  await stackRun.discover(logger, 1000);
  assert.deepEqual(stackRun.served.map((w) => w.account), [acct(5000)]);
  const calls = fake.codeCalls;
  await stackRun.discover(logger, 1010);
  assert.equal(fake.codeCalls - calls, 0, 'wallets already refused are not checked again until a full rescan');
  assert.ok(!readFileSync(listPath, 'utf8').includes(acct(1)));
});

test('a wallet whose reads keep failing is set aside after five tries and not kept for ever', async () => {
  const fake = backend();
  fake.armed = () => new Error('503 Service Unavailable');
  const { stackRun, logger } = run(fake, [armedEvent(acct(1), 1, 100)]);
  for (let i = 0; i < 5; i++) await stackRun.discover(logger, 1000 + i);
  const calls = fake.codeCalls;
  await stackRun.discover(logger, 1010);
  assert.equal(fake.codeCalls, calls, 'set aside: no more reads');
  assert.equal(stackRun.served.length, 0);
});

test('a disarmed wallet gives up its slot, and dust positions do not rank above a real one when the cap is small', async () => {
  const fake = backend();
  const events = [] as Array<ReturnType<typeof armedEvent>>;
  for (let i = 1; i <= 4; i++) events.push(armedEvent(acct(i), 1, 100 + i));
  events.push(armedEvent(acct(10), 1, 900));
  fake.value = (account) => (account === acct(10) ? 500_000_000n : 1n);
  const { stackRun, logger } = run(fake, events, 2);
  await stackRun.discover(logger, 1000);
  await stackRun.checkPositions(logger, 1000);
  assert.ok(stackRun.served.some((w) => w.account === acct(10)), 'the real wallet is served although it was seen last');
  assert.equal(stackRun.served.length, 2);
  fake.armed = (account) => (account === acct(10) ? 'not-installed' : { pool: POOL, guarded: [ASSET] });
  await stackRun.checkPositions(logger, 1012);
  assert.ok(!stackRun.served.some((w) => w.account === acct(10)), 'disarmed: dropped');
});

test('a wallet set aside because the node kept failing is never forgotten: it stays in the saved list and comes back at the next full rescan', async () => {
  const fake = backend();
  fake.armed = () => new Error('503 Service Unavailable');
  const { stackRun, logger, listPath, lines } = run(fake, [armedEvent(acct(7), 1, 100)]);
  for (let i = 0; i < 6; i++) await stackRun.discover(logger, 1000 + i);
  assert.ok(lines.some((l) => /set aside after 5 failed reads; kept in the saved list/.test(l)));
  const saved = JSON.parse(readFileSync(listPath, 'utf8')) as { wallets: Array<{ account: string }> };
  assert.deepEqual(saved.wallets.map((w) => w.account), [acct(7)]);
  // the node is back: a full rescan reads it again and admits it
  fake.armed = () => ({ pool: POOL, guarded: [ASSET] });
  await stackRun.discover(logger, 1100, true);
  assert.equal(stackRun.served.length, 1);
});

test('one summary line per alarm episode: who holds a position and who holds nothing, not one line per ledger', async () => {
  const fake = backend();
  fake.value = (account) => (account === acct(1) ? 100_000_000n : 0n);
  const events = [1, 2, 3, 4].map((n) => armedEvent(acct(n), 1, 100 + n));
  const { stackRun, logger, lines } = run(fake, events);
  await stackRun.discover(logger, 1000);
  await stackRun.checkPositions(logger, 1000);
  for (const ledger of [1001, 1002, 1003]) stackRun.noteAlarm(3, ledger, logger);
  stackRun.noteAlarm(0, 1004, logger);
  stackRun.noteAlarm(4, 1005, logger);
  stackRun.noteAlarm(3, 1100, logger);
  const episodes = lines.map((l) => JSON.parse(l) as { event: string; message: string; held?: number; empty?: number }).filter((l) => l.event === 'episode');
  assert.deepEqual(episodes.map((e) => e.message), [
    'alarm 3 on stack1 at ledger 1001: 1 wallet with a position, 3 with nothing to exit',
    'alarm 4 on stack1 at ledger 1005: 1 wallet with a position, 3 with nothing to exit',
    'alarm 3 on stack1 at ledger 1100: 1 wallet with a position, 3 with nothing to exit',
  ]);
  assert.deepEqual([episodes[0]?.held, episodes[0]?.empty], [1, 3]);
});

const RUN5 = acct(905);
const RUN6 = acct(906);
const RUN1 = acct(907);
const stack2 = {
  ...stack,
  id: 'stack2',
  run: 4,
  runs: [
    { run: 4, pool: POOL, reserves: [], served: true },
    { run: 5, pool: RUN5, reserves: [], served: true },
    { run: 6, pool: RUN6, reserves: [], served: true },
    { run: 1, pool: RUN1, reserves: [], served: false },
  ],
} as unknown as StackConfig;

const runFor = (fake: Fake, events: Array<ReturnType<typeof armedEvent>>) => run(fake, events, 100, stack2);

test('a wallet on any served run is admitted; a wallet on a run that is not served is set aside with one line per process, not one per look', async () => {
  const fake = backend();
  const poolOf = new Map([[acct(1), POOL], [acct(2), RUN5], [acct(3), RUN6], [acct(4), RUN1]]);
  fake.armed = (account) => ({ pool: poolOf.get(account) as string, guarded: [ASSET] });
  const events = [1, 2, 3, 4].map((n) => armedEvent(acct(n), 1, 100 + n));
  const { stackRun, logger, lines } = runFor(fake, events);
  await stackRun.discover(logger, 1000, true);
  assert.deepEqual(stackRun.served.map((w) => w.account).sort(), [acct(1), acct(2), acct(3)].sort(), 'runs 4, 5 and 6 are served, run 1 is not');
  await stackRun.discover(logger, 1010, true);
  await stackRun.discover(logger, 6000, true);
  const aside = lines.map((l) => JSON.parse(l) as { event: string; message: string; run?: number; level: string }).filter((l) => l.event === 'aside');
  assert.equal(aside.length, 1, 'one line however many rescans');
  assert.match(aside[0]?.message ?? '', /^wallet .* rule 1 set aside on stack2: on run 1, which this bot does not serve$/);
  assert.equal(aside[0]?.run, 1);
  assert.equal(aside[0]?.level, 'info');
});

test('the episode line names the run and counts only that run\'s wallets', async () => {
  const fake = backend();
  const poolOf = new Map([[acct(1), POOL], [acct(2), RUN5], [acct(3), RUN5]]);
  fake.armed = (account) => ({ pool: poolOf.get(account) as string, guarded: [ASSET] });
  fake.value = (account) => (account === acct(2) ? 100_000_000n : 0n);
  const events = [1, 2, 3].map((n) => armedEvent(acct(n), 1, 100 + n));
  const { stackRun, logger, lines } = runFor(fake, events);
  await stackRun.discover(logger, 1000, true);
  await stackRun.checkPositions(logger, 1000);
  const w = (n: number) => ({ account: acct(n), rule: 1, seenAtLedger: 0 });
  stackRun.noteAlarm(3, 1001, logger, w(2));
  stackRun.noteAlarm(3, 1002, logger, w(3));
  stackRun.noteAlarm(3, 1003, logger, w(1));
  const episodes = lines.map((l) => JSON.parse(l) as { event: string; message: string }).filter((l) => l.event === 'episode').map((l) => l.message);
  assert.deepEqual(episodes, [
    'alarm 3 on stack2 run 5 at ledger 1001: 1 wallet with a position, 1 with nothing to exit',
    'alarm 3 on stack2 run 4 at ledger 1003: 0 wallets with a position, 1 with nothing to exit',
  ]);
});

test('when an alarm is read, positions are looked at at once and then every 4 ledgers, so a wallet that supplied after the last check is read within seconds', async () => {
  const fake = backend();
  const supplied = new Set<string>();
  fake.value = (account) => (account === acct(1) || supplied.has(account) ? 100_000_000n : 0n);
  const looked: string[] = [];
  const original = fake.positionOf.bind(fake);
  fake.positionOf = async (pool: string, wallet: string, asset: string) => {
    looked.push(wallet);
    return original(pool, wallet, asset);
  };
  const events = [1, 2].map((n) => armedEvent(acct(n), 1, 100 + n));
  const { stackRun, logger } = run(fake, events);
  await stackRun.discover(logger, 1000);
  await stackRun.checkPositions(logger, 1000);
  // wallet 2 holds nothing, so it is not read; it supplies now, while an alarm is on
  const quietReads = stackRun.due(1001, logger).map((w) => w.account);
  assert.deepEqual(quietReads, [acct(1)], 'a wallet with nothing in the pool is not read');
  supplied.add(acct(2));
  looked.length = 0;
  stackRun.noteAlarm(3, 1002, logger, { account: acct(1), rule: 1, seenAtLedger: 0 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(looked.includes(acct(2)), 'the position check ran at the alarm, not 12 ledgers later');
  assert.deepEqual(stackRun.due(1003, logger).map((w) => w.account).sort(), [acct(1), acct(2)].sort(), 'and the new holder is read from the next ledger');
  // while the alarm lasts the check repeats every 4 ledgers, not every 12
  looked.length = 0;
  stackRun.noteAlarm(3, 1005, logger, { account: acct(1), rule: 1, seenAtLedger: 0 });
  stackRun.due(1005, logger);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(looked.length, 0, 'only 3 ledgers after the last check: not yet');
  stackRun.noteAlarm(3, 1006, logger, { account: acct(1), rule: 1, seenAtLedger: 0 });
  stackRun.due(1006, logger);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(looked.length > 0, '4 ledgers after the last check, during the alarm: checked again');
  // with no alarm the old rhythm of 12 ledgers holds
  looked.length = 0;
  stackRun.due(1100, logger);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const idleLooks = looked.length;
  looked.length = 0;
  stackRun.due(1104, logger);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(idleLooks > 0 && looked.length === 0, true, 'quiet again: back to every 12 ledgers (a check at 1100, none at 1104)');
});
