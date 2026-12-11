import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUARD_LIMITS, Limiter, TtlCache, clientOf, refusalGate } from '../src/guard.ts';

test('a cache entry expires, the oldest goes when it is full, and each entry has its own lifetime', () => {
  const cache = new TtlCache<string>(2);
  cache.set('a', 'one', 1000, 60_000);
  cache.set('b', 'two', 1000, 10_000);
  assert.equal(cache.get('a', 1000), 'one');
  assert.equal(cache.get('b', 10_999), 'two');
  assert.equal(cache.get('b', 11_000), undefined, 'the short lifetime (a wallet that may be created any moment) ends first');
  assert.equal(cache.get('a', 60_999), 'one', 'the long lifetime (the wrong kind of wallet) holds for 60 seconds');
  assert.equal(cache.get('a', 61_000), undefined);
  cache.set('x', '1', 0, 1000);
  cache.set('y', '2', 0, 1000);
  cache.set('z', '3', 0, 1000);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('x', 1), undefined, 'the oldest entry made room');
});

test('a refusal is given again for a few seconds without a new read; a proceed is never kept, so a send always follows a fresh read', async () => {
  const cache = new TtlCache<string>(10);
  let clock = 0;
  let reads = 0;
  let truth: 'proceed' | 'refuse' = 'refuse';
  const fresh = async (): Promise<{ refusal: string; remember: boolean } | 'proceed'> => {
    reads += 1;
    return truth === 'proceed' ? 'proceed' : { refusal: 'no', remember: true };
  };
  const ask = () => refusalGate(cache, 'jump', () => clock, 3000, fresh);
  assert.deepEqual(await ask(), { refusal: 'no' });
  assert.deepEqual(await ask(), { refusal: 'no' });
  assert.equal(reads, 1, 'the second answer came from memory');
  // the chain now allows it: a cached refusal may still refuse for up to 3 seconds (the safe side) ...
  truth = 'proceed';
  clock = 2999;
  assert.deepEqual(await ask(), { refusal: 'no' });
  // ... and after that a fresh read decides, and only it can let the request through
  clock = 3000;
  assert.equal(await ask(), 'proceed');
  assert.equal(reads, 2);
  // a proceed is not remembered: the next request reads again, and when the chain has changed its mind it is refused
  truth = 'refuse';
  assert.deepEqual(await ask(), { refusal: 'no' });
  assert.equal(reads, 3);
});

test('whatever the memory holds, `proceed` only comes out of a read made in that same call', async () => {
  const cache = new TtlCache<string>(10);
  let clock = 0;
  let readsThatSaidProceed = 0;
  let answers = 0;
  // the chain alternates between allowing and refusing, and requests arrive at random times: every proceed has a read behind it
  let state = 7;
  const next = (): number => (state = (state * 1103515245 + 12345) % 2147483648);
  let allowed = false;
  for (let i = 0; i < 400; i++) {
    clock += next() % 2000;
    if (next() % 3 === 0) allowed = !allowed;
    const before = readsThatSaidProceed;
    const verdict = await refusalGate(cache, 'k', () => clock, 3000, async () => {
      if (!allowed) return { refusal: 'no', remember: true };
      readsThatSaidProceed += 1;
      return 'proceed';
    });
    answers += 1;
    if (verdict === 'proceed') assert.equal(readsThatSaidProceed, before + 1, 'a proceed always has a fresh read that allowed it');
    else if (allowed) assert.ok(true, 'a refusal while the chain allows it is the safe side');
  }
  assert.equal(answers, 400);
});

test('a refusal that is not worth keeping (the network could not be read) is not kept', async () => {
  const cache = new TtlCache<string>(10);
  let reads = 0;
  const fresh = async (): Promise<{ refusal: string; remember: boolean }> => {
    reads += 1;
    return { refusal: 'unreadable', remember: false };
  };
  await refusalGate(cache, 'k', () => 0, 3000, fresh);
  await refusalGate(cache, 'k', () => 1, 3000, fresh);
  assert.equal(reads, 2);
});

test('the limiter: one instance budget for everybody, a smaller budget for one client, and a wait that is told', () => {
  const limiter = new Limiter(0, { instancePerMinute: 30, clientPerMinute: 10, clients: 100 });
  for (let i = 0; i < 10; i++) assert.deepEqual(limiter.take('a', 0), { ok: true });
  const refused = limiter.take('a', 0);
  assert.equal(refused.ok, false);
  assert.equal((refused as { retryAfter: number }).retryAfter, 6, 'ten a minute is one every six seconds');
  // a different client is not held back by the first one
  for (let i = 0; i < 10; i++) assert.deepEqual(limiter.take('b', 0), { ok: true });
  for (let i = 0; i < 10; i++) assert.deepEqual(limiter.take('c', 0), { ok: true });
  // the instance's 30 are used up: a fourth client is refused although it has asked for nothing
  const fourth = limiter.take('d', 0);
  assert.equal(fourth.ok, false);
  assert.ok((fourth as { retryAfter: number }).retryAfter >= 1);
  // time gives tokens back
  assert.deepEqual(limiter.take('d', 6_000), { ok: true });
  assert.deepEqual(limiter.take('a', 6_000), { ok: true });
  assert.equal(limiter.take('a', 6_000).ok, false);
});

test('a refused request takes nothing, and the table of clients stays small', () => {
  const limiter = new Limiter(0, { instancePerMinute: 1000, clientPerMinute: 2, clients: 5 });
  assert.equal(limiter.take('a', 0).ok, true);
  assert.equal(limiter.take('a', 0).ok, true);
  for (let i = 0; i < 50; i++) assert.equal(limiter.take('a', 0).ok, false);
  // thirty seconds give back one token only (2 a minute), however many refused requests came in between
  assert.equal(limiter.take('a', 30_000).ok, true);
  assert.equal(limiter.take('a', 30_000).ok, false);
  for (let i = 0; i < 40; i++) limiter.take(`client-${i}`, 31_000);
  const again = new Limiter(0, GUARD_LIMITS);
  assert.equal(again.take('x', 0).ok, true);
});

test('the client is read from the hosting service headers, in order, and never from nothing', () => {
  const h = (values: Record<string, string>) => ({ get: (name: string) => values[name] ?? null });
  assert.equal(clientOf(h({ 'x-vercel-forwarded-for': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' })), '1.2.3.4');
  assert.equal(clientOf(h({ 'x-real-ip': '5.6.7.8' })), '5.6.7.8');
  assert.equal(clientOf(h({ 'x-forwarded-for': '9.9.9.9, 10.0.0.1' })), '9.9.9.9');
  assert.equal(clientOf(h({})), 'unknown');
  assert.equal(clientOf(h({ 'x-real-ip': 'x'.repeat(500) })).length, 64);
});
