import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backoffMs, isRetryable, mapLimit, tickOnce, watchAlarms } from '../src/watch.ts';
import type { WatchStats } from '../src/watch.ts';

const fresh = (): WatchStats => ({ ledger: 0, ticks: 0, reads: 0, retries: 0, errors: 0, lastTickMs: 0 });
const instant = async (): Promise<void> => undefined;

test('mapLimit never runs more than the limit at once and keeps the order of the results', async () => {
  let running = 0;
  let peak = 0;
  const out = await mapLimit(Array.from({ length: 40 }, (_, i) => i), 16, async (i) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 2));
    running -= 1;
    return i * 2;
  });
  assert.equal(peak, 16);
  assert.deepEqual(out, Array.from({ length: 40 }, (_, i) => i * 2));
});

test('the backoff grows, is capped at four seconds and is spread by the random number', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 9].map((n) => backoffMs(n, () => 1)), [250, 500, 1000, 2000, 4000, 4000]);
  assert.equal(backoffMs(0, () => 0), 125);
});

test('only a busy or unreachable node is worth trying again, never a contracts refusal', () => {
  assert.equal(isRetryable({ response: { status: 429 } }), true);
  assert.equal(isRetryable({ response: { status: 503 } }), true);
  assert.equal(isRetryable({ response: { status: 400 } }), false);
  assert.equal(isRetryable(new Error('fetch failed')), true);
  assert.equal(isRetryable(new Error('HostError: Error(Contract, #4)')), false);
  assert.equal(isRetryable(new Error('something else entirely')), false);
});

test('every due wallet is read at a new ledger and each non-zero alarm is handed over without holding the others up', async () => {
  const stats = fresh();
  const handed: Array<[string, number, number]> = [];
  let release!: () => void;
  const slow = new Promise<void>((resolve) => (release = resolve));
  await tickOnce(
    {
      ledger: async () => 10,
      due: () => ['a', 'b', 'c'],
      read: async (w: string) => (w === 'b' ? 3 : 0),
      onAlarm: async (w, alarm, ledger) => {
        handed.push([w, alarm, ledger]);
        await slow;
      },
      sleep: instant,
    },
    10,
    stats,
  );
  assert.deepEqual(handed, [['b', 3, 10]]);
  assert.deepEqual([stats.reads, stats.ticks, stats.ledger], [3, 1, 10]);
  release();
});

test('a failed read of a busy wallet is tried again with a pause, and only reported after the tries are used', async () => {
  const stats = fresh();
  const pauses: number[] = [];
  const errors: string[] = [];
  let attempts = 0;
  await tickOnce(
    {
      ledger: async () => 1,
      due: () => ['w', 'x'],
      read: async (w: string) => {
        if (w === 'w') {
          attempts += 1;
          if (attempts < 3) throw new Error('503 Service Unavailable');
          return 0;
        }
        throw new Error('503 Service Unavailable');
      },
      onAlarm: () => undefined,
      onError: (_w, error) => errors.push((error as Error).message),
      sleep: async (ms) => void pauses.push(ms),
      rand: () => 1,
    },
    1,
    stats,
  );
  assert.equal(attempts, 3);
  assert.deepEqual([...pauses].sort((a, b) => a - b), [250, 250, 500, 500]);
  assert.deepEqual(errors, ['503 Service Unavailable']);
  assert.deepEqual([stats.errors, stats.retries], [1, 4]);
});

test('a refusal is reported at once and does not stop the other wallets', async () => {
  const stats = fresh();
  const seen: string[] = [];
  const errors: unknown[] = [];
  await tickOnce({ ledger: async () => 1, due: () => ['a', 'b'], read: async (w: string) => { if (w === 'a') throw new Error('Error(Contract, #4)'); seen.push(w); return 0; }, onAlarm: () => undefined, onError: (_w, e) => errors.push(e), sleep: instant }, 1, stats);
  assert.deepEqual([seen, errors.length, stats.retries], [['b'], 1, 0]);
});

test('the loop runs a tick for each new ledger only, and stops when told', async () => {
  const controller = new AbortController();
  const ledgers = [5, 5, 6, 6, 6, 7];
  let at = 0;
  const reads: number[] = [];
  const stats = await watchAlarms({
    ledger: async () => {
      const value = ledgers[Math.min(at++, ledgers.length - 1)] as number;
      if (at > ledgers.length + 1) controller.abort();
      return value;
    },
    due: (ledger) => [ledger],
    read: async (w: number) => (reads.push(w), 0),
    onAlarm: () => undefined,
    sleep: instant,
    signal: controller.signal,
  });
  assert.deepEqual(reads, [5, 6, 7]);
  assert.equal(stats.ticks, 3);
});

test('withRetry tries again after a dropped connection, gives up after the tries, and never repeats a refusal', async () => {
  const { withRetry } = await import('../src/watch.ts');
  let calls = 0;
  const pauses: number[] = [];
  const value = await withRetry(async () => (++calls < 3 ? Promise.reject(new TypeError('fetch failed')) : 'ok'), { sleep: async (ms) => void pauses.push(ms), rand: () => 1 });
  assert.deepEqual([value, calls, pauses], ['ok', 3, [250, 500]]);
  let always = 0;
  await assert.rejects(withRetry(async () => Promise.reject(new Error(`503 ${++always}`)), { tries: 3, sleep: instant }), /503 3/);
  let refused = 0;
  await assert.rejects(withRetry(async () => Promise.reject(new Error(`Error(Contract, #4) ${++refused}`)), { sleep: instant }), /#4\) 1/);
});

test('isRetryable: the node\'s own JSON-RPC internal error object is retried; an invalid-params answer is not', () => {
  assert.equal(isRetryable({ code: -32603, message: 'could not query captive core: http request failed' }), true);
  assert.equal(isRetryable({ code: -32602, message: 'key count (201) exceeds maximum supported (200)' }), false);
});
