import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { Budget } from '../src/budget.ts';
import { loadConfig } from '../src/config.ts';
import type { Backend } from '../src/engine.ts';
import { observeOnce, runLiveness, livenessAsset } from '../src/liveness.ts';
import { makeLogger } from '../src/log.ts';
import { abortableSleep, runChild, runEvery, runOnSchedule } from '../src/loops.ts';
import { sourceOf } from '../src/keys.ts';
import { SourcePool } from '../src/sources.ts';

const node = process.execPath;

test('a sleep ends early when told, and a repeating job never overlaps itself and survives a failure', async () => {
  const controller = new AbortController();
  const started = Date.now();
  setTimeout(() => controller.abort(), 20);
  await abortableSleep(5000, controller.signal);
  assert.ok(Date.now() - started < 1000);
  let running = 0;
  let peak = 0;
  let runs = 0;
  const errors: string[] = [];
  const stop = new AbortController();
  await runEvery(
    async () => {
      running += 1;
      peak = Math.max(peak, running);
      runs += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      if (runs === 2) throw new Error('boom');
      if (runs === 4) stop.abort();
    },
    { firstMs: 0, everyMs: 1, signal: stop.signal, onError: (error) => errors.push((error as Error).message) },
  );
  assert.deepEqual([peak, runs, errors], [1, 4, ['boom']]);
});

test('a child is counted and dropped, stopped when it takes too long, stopped when the signal aborts, and its words are never returned', async () => {
  const none = new AbortController();
  const ok = await runChild(node, ['-e', "console.log('a'); console.error('b'); process.exit(3)"], { timeoutMs: 5000, signal: none.signal });
  assert.deepEqual([ok.code, ok.lines, ok.timedOut], [3, 2, false]);
  assert.deepEqual(Object.keys(ok).sort(), ['code', 'lines', 'ms', 'signal', 'timedOut']);
  const slow = await runChild(node, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 100, signal: none.signal, graceMs: 200 });
  assert.equal(slow.timedOut, true);
  assert.ok(slow.signal === 'SIGTERM' || slow.signal === 'SIGKILL');
  // a child that ignores SIGTERM is killed after the grace time
  const stubborn = await runChild(node, ['-e', "process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000)"], { timeoutMs: 1500, signal: none.signal, graceMs: 300 });
  assert.equal(stubborn.signal, 'SIGKILL');
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 100);
  const aborted = await runChild(node, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 60_000, signal: abort.signal, graceMs: 200 });
  assert.equal(aborted.timedOut, false);
  assert.ok(aborted.signal !== null);
});

const POOL = 'CPOOL';
function fakeBackend(): Backend & { observed: string[]; fail: boolean } {
  const fake = {
    observed: [] as string[],
    fail: false,
    latestLedger: async () => 777,
    observe: async (_s: unknown, _p: string, asset: string) => {
      if (fake.fail) throw new Error('503 Service Unavailable');
      fake.observed.push(asset);
    },
  };
  return fake as never;
}
const rig = (limits = { hour: 1e9, day: 1e9, perWalletPerHour: 99 }) => {
  const lines: string[] = [];
  const backend = fakeBackend();
  const sources = new SourcePool([sourceOf(Keypair.random())], 1);
  const budget = new Budget(limits);
  const logger = makeLogger((line) => lines.push(line), () => new Date(0));
  return { backend, sources, budget, logger, lines, o: { backend, sources, budget, logger, stack: 'stack1', pool: POOL, asset: 'CASSET' } };
};

test('the proof of life observes one reserve, counts it in the budget, frees the paying account, and says nothing it should not', async () => {
  const r = rig();
  assert.equal(await observeOnce(r.o), true);
  assert.deepEqual(r.backend.observed, ['CASSET']);
  assert.equal(r.budget.snapshot().day, 1_000_000);
  assert.equal(r.sources.free, 1);
  assert.equal(JSON.parse(r.lines.at(-1) as string).event, 'liveness');
  // no free paying account: nothing is observed and the reason is logged
  const busy = r.sources.lease();
  assert.equal(await observeOnce(r.o), false);
  busy?.release();
  // a budget that cannot hold one more observation stops it
  const tight = rig({ hour: 900_000, day: 900_000, perWalletPerHour: 99 });
  assert.equal(await observeOnce(tight.o), false);
  assert.equal(tight.backend.observed.length, 0);
  // a failing node is logged, the paying account freed, and the attempt still counts (it may have been sent)
  const failing = rig();
  failing.backend.fail = true;
  assert.equal(await observeOnce(failing.o), false);
  assert.equal(failing.sources.free, 1);
  assert.match(failing.lines.at(-1) as string, /"event":"error"/);
});

test('the proof of life repeats on its period, tries again sooner after a failure, and stops when told', async () => {
  const r = rig();
  const stop = new AbortController();
  const naps: number[] = [];
  let calls = 0;
  r.backend.observe = async () => {
    calls += 1;
    if (calls === 1) throw new Error('503 Service Unavailable');
    if (calls === 3) stop.abort();
  };
  await runLiveness({ ...r.o, firstMs: 10, everyMs: 300_000, retryMs: 30_000, signal: stop.signal, sleep: async (ms) => void naps.push(ms) });
  assert.deepEqual(naps, [10, 30_000, 300_000, 300_000]);
  assert.equal(calls, 3);
  assert.equal(livenessAsset({ assets: { XLM: 'C1' } }), 'C1');
  assert.equal(livenessAsset({ assets: {} }), undefined);
});

test('the settings have the decided defaults and refuse nonsense', () => {
  const c = loadConfig({});
  assert.deepEqual([c.sources, c.maxWallets, c.limits.hour, c.limits.day, c.limits.perWalletPerHour, c.floorXlm, c.livenessSec, c.keeper.everySec], [16, 100, 200_000_000, 1_000_000_000, 12, 100, 300, 3600]);
  assert.equal(c.keeper.stateDir, './state/keeper');
  assert.throws(() => loadConfig({ BOT_SOURCES: '0' }), /BOT_SOURCES/);
  assert.throws(() => loadConfig({ BOT_MAX_WALLETS: '401' }), /BOT_MAX_WALLETS/);
  assert.throws(() => loadConfig({ BOT_LIVENESS_SEC: '5' }), /BOT_LIVENESS_SEC/);
  assert.equal(loadConfig({ BOT_STATE_DIR: '/data/state' }).secretsDir, '/data/state/keys');
});

test('a grandchild that keeps the pipes open does not keep the call waiting, and is stopped with its parent', async () => {
  const none = new AbortController();
  const script = "const { spawn } = require('node:child_process'); const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' }); console.log(c.pid); setTimeout(() => process.exit(0), 100)";
  const started = Date.now();
  const result = await runChild(node, ['-e', script], { timeoutMs: 20_000, signal: none.signal });
  assert.ok(Date.now() - started < 10_000, 'the call returned well before the grandchild would have ended');
  assert.equal(result.code, 0);
});

test('the proof of life is withheld while the alarm loop is stuck, and the budget does not count it against a per-wallet limit', async () => {
  const r = rig({ hour: 1e9, day: 1e9, perWalletPerHour: 2 });
  for (let i = 0; i < 4; i++) assert.equal(await observeOnce(r.o), true, `observation ${i + 1} is not stopped by the per-wallet limit`);
  assert.equal(await observeOnce({ ...r.o, healthy: () => false }), false);
  assert.equal(r.backend.observed.length, 4, 'nothing was sent while unhealthy');
  assert.match(r.lines.at(-1) as string, /liveness withheld/);
});

test('a child that is asked to be captured keeps only its last matching line and its last few lines, as plain text', async () => {
  const none = new AbortController();
  const script = [
    "process.stdout.write('first\\n');",
    "process.stdout.write('summary reserves=1/2 sent=0 entr');",
    "process.stdout.write('ies=3 shortest_days=4.0 extended=0 fee_stroops=5 failures=0\\n');",
    "process.stderr.write('\\u001b[31mred \\u0007 text\\u001b[0m\\n');",
    "process.stdout.write('x'.repeat(1000) + '\\n');",
    "process.stdout.write('last line without a newline');",
  ].join('');
  const result = await runChild(node, ['-e', script], { timeoutMs: 20_000, signal: none.signal, capture: { match: /^summary reserves=/, tail: 4 } });
  assert.equal(result.code, 0);
  assert.equal(result.matched, 'summary reserves=1/2 sent=0 entries=3 shortest_days=4.0 extended=0 fee_stroops=5 failures=0', 'a line that arrived in two pieces is one line');
  assert.equal(result.tail?.length, 4, 'the first lines fell off the tail');
  assert.ok(result.tail?.includes('last line without a newline'), 'the last line is kept even without a newline');
  assert.ok(result.tail?.some((line) => line.length === 300), 'a long line is cut');
  assert.ok(result.tail?.some((line) => /red {2,}text/.test(line)), 'control characters become spaces');
  assert.ok(result.tail?.every((line) => /^[\x20-\x7e]*$/.test(line)), 'no control characters survive');
  // without capture nothing of the child's words is returned
  const plain = await runChild(node, ['-e', "console.log('summary reserves=1/1')"], { timeoutMs: 5000, signal: none.signal });
  assert.equal('matched' in plain || 'tail' in plain, false);
});

test('runOnSchedule: the next run starts one period after the last START (a long run does not stretch it); a failed run is tried again after the retry pause', async () => {
  let clock = 0;
  const naps: number[] = [];
  const controller = new AbortController();
  const lengths = [100, 100, 50, 5_000];
  const outcomes: (void | { failed: boolean })[] = [undefined, { failed: true }, undefined, undefined];
  const starts: number[] = [];
  let run = 0;
  await runOnSchedule(
    async () => {
      starts.push(clock);
      const index = run++;
      clock += lengths[index] as number;
      if (index === 3) controller.abort();
      return outcomes[index];
    },
    {
      firstMs: 10,
      everyMs: 1_000,
      retryMs: 200,
      signal: controller.signal,
      now: () => clock,
      sleep: async (ms) => {
        naps.push(ms);
        clock += ms;
      },
    },
  );
  // first nap 10; run 1 starts at 10, ends 110, next nap 900 (start 1010); run 2 fails, ends 1110: retry in 200 (1310, sooner than 2010);
  // run 3 starts 1310 and goes well: next start is 2310 (a period after its START)
  assert.deepEqual(starts, [10, 1010, 1310, 2310]);
  assert.deepEqual(naps.slice(0, 4), [10, 900, 200, 1_000 - 50]);
});

test('runOnSchedule: a run that throws is reported, the loop goes on, and a run longer than the period is followed at once', async () => {
  let clock = 0;
  const controller = new AbortController();
  const errors: unknown[] = [];
  const naps: number[] = [];
  let run = 0;
  await runOnSchedule(
    async () => {
      run += 1;
      clock += run === 1 ? 5_000 : 10;
      if (run === 1) throw { code: -32603, message: 'busy' };
      controller.abort();
    },
    { firstMs: 0, everyMs: 1_000, retryMs: 600, signal: controller.signal, now: () => clock, sleep: async (ms) => void (naps.push(ms), (clock += ms)), onError: (error) => errors.push(error) },
  );
  assert.equal(run, 2);
  assert.equal(errors.length, 1);
  assert.equal(naps[1], 0, 'the run took longer than the period, so the failed-run retry (earlier than the period) is not later than "now"');
});
