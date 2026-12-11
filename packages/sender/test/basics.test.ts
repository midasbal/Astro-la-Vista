import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { urgencyOf } from '../src/alarms.ts';
import { Budget } from '../src/budget.ts';
import { fileJournal, inflightOf, memoryJournal } from '../src/journal.ts';
import { loadOrCreateKeys, sourceOf } from '../src/keys.ts';
import { makeLogger } from '../src/log.ts';
import { SourcePool } from '../src/sources.ts';

test('the decision table: 3 and 4 urgent, 6 observe first, 2 and 7 normal, 0 quiet, any other number normal', () => {
  assert.deepEqual([0, 2, 3, 4, 6, 7, 1, 5, 9].map(urgencyOf), ['quiet', 'normal', 'urgent', 'urgent', 'observe-first', 'normal', 'normal', 'normal', 'normal']);
  for (const bad of [-1, 1.5, Number.NaN]) assert.throws(() => urgencyOf(bad), RangeError);
});

test('the budget holds the hour, the day and the per-wallet count, and releases a hold that was cancelled', () => {
  let now = 1_000_000_000;
  const budget = new Budget({ hour: 100, day: 250, perWalletPerHour: 2 }, () => now);
  const a = budget.reserve('W1', 40);
  assert.equal(a.ok, true);
  const b = budget.reserve('W2', 40);
  assert.equal(b.ok, true);
  assert.deepEqual(budget.reserve('W3', 40), { ok: false, reason: 'the hourly budget is used up' });
  if (a.ok) budget.cancel(a.reservation);
  assert.equal(budget.reserve('W3', 40).ok, true);
  // one wallet, three sends within the hour
  const c = new Budget({ hour: 1000, day: 1000, perWalletPerHour: 2 }, () => now);
  for (let i = 0; i < 2; i++) {
    const r = c.reserve('W', 1);
    if (r.ok) c.commit(r.reservation, 1);
  }
  assert.match(String((c.reserve('W', 1) as { reason?: string }).reason), /too often/);
  assert.equal(c.reserve('Other', 1).ok, true);
  now += 3_600_001;
  assert.equal(c.reserve('W', 1).ok, true);
});

test('the day limit counts across hours, a commit replaces the estimate with the real charge, and bad numbers are refused', () => {
  let now = 5_000_000_000;
  const budget = new Budget({ hour: 100, day: 150, perWalletPerHour: 50 }, () => now);
  for (let hour = 0; hour < 2; hour++) {
    const r = budget.reserve(`W${hour}`, 80);
    assert.equal(r.ok, true);
    if (r.ok) budget.commit(r.reservation, 70);
    now += 3_600_001;
  }
  assert.deepEqual(budget.reserve('W9', 20), { ok: false, reason: 'the daily budget is used up' });
  assert.equal(budget.snapshot().day, 140);
  assert.deepEqual(budget.reserve('W9', Number.NaN), { ok: false, reason: 'the fee estimate is not a usable number' });
  assert.throws(() => new Budget({ hour: 0, day: 1, perWalletPerHour: 1 }), RangeError);
});

test('a source is leased to one send at a time, given back, and set aside under the floor', () => {
  const keys = [Keypair.random(), Keypair.random()].map(sourceOf);
  const pool = new SourcePool(keys, 100);
  const a = pool.lease();
  const b = pool.lease();
  assert.notEqual(a?.source.publicKey(), b?.source.publicKey());
  assert.equal(pool.lease(), undefined);
  a?.release();
  a?.release();
  assert.equal(pool.free, 1);
  const again = pool.lease();
  assert.equal(again?.source.publicKey(), a?.source.publicKey());
  pool.setBalance(keys[0]?.publicKey() as string, 99);
  assert.equal(pool.usable, 1);
  pool.setBalance(keys[0]?.publicKey() as string, 100);
  assert.equal(pool.usable, 2);
  assert.throws(() => new SourcePool([keys[0] as never, keys[0] as never]), /same account/);
});

test('the logger knows only its words and fields, and a secret key never reaches a line', () => {
  const lines: string[] = [];
  const logger = makeLogger((line) => lines.push(line), () => new Date(0));
  const secret = Keypair.random().secret();
  logger.log('error', { reason: `failed with ${secret} in the text`, wallet: 'CABC', hash: 'abcd', amount: 12n, secretKey: secret } as never);
  const line = JSON.parse(lines[0] as string) as Record<string, unknown>;
  assert.deepEqual(Object.keys(line).sort(), ['amount', 'event', 'hash', 'reason', 't', 'wallet']);
  assert.equal(line.amount, '12');
  assert.ok(!lines[0]?.includes(secret));
  assert.match(String(line.reason), /\[removed\]/);
  assert.throws(() => logger.log('made-up' as never), /Unknown log event/);
  logger.log('error', { reason: 'x'.repeat(1000) });
  assert.ok(JSON.parse(lines[1] as string).reason.length <= 200);
});

test('the journal shows what is still in the air after a restart, skips a damaged last line, and is mode 600', () => {
  const memory = memoryJournal();
  memory.append({ ev: 'sent', key: 'P:W:1', hash: 'h1' });
  memory.append({ ev: 'landed', key: 'P:W:1', hash: 'h1', ledger: 5, ok: true });
  memory.append({ ev: 'sent', key: 'P:X:1', hash: 'h2' });
  memory.append({ ev: 'sent', key: 'P:Y:1', hash: 'h3' });
  memory.append({ ev: 'landed', key: 'P:Y:1', hash: 'other', ledger: 6, ok: true });
  assert.deepEqual([...inflightOf(`${memory.lines.join('\n')}\n{"ev":"sent","key":"P:Z`).entries()], [['P:X:1', 'h2'], ['P:Y:1', 'h3']]);
  const dir = mkdtempSync(join(tmpdir(), 'sender-'));
  const path = join(dir, 'sub', 'journal.jsonl');
  fileJournal(path).append({ ev: 'sent', key: 'k', hash: 'h' });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.match(readFileSync(path, 'utf8'), /"ev":"sent"/);
});

test('source keys are made once with mode 600 and read back unchanged; a loose mode is refused', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'sender-')), 'keys');
  const first = loadOrCreateKeys(dir, 3);
  assert.equal(first.created, 3);
  const second = loadOrCreateKeys(dir, 3);
  assert.deepEqual(second.keypairs.map((k) => k.publicKey()), first.keypairs.map((k) => k.publicKey()));
  assert.equal(second.created, 0);
  assert.equal(statSync(join(dir, 'bot-source-1.key')).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  chmodSync(join(dir, 'bot-source-2.key'), 0o644);
  assert.throws(() => loadOrCreateKeys(dir, 3), /others can read it/);
  assert.throws(() => loadOrCreateKeys(dir, 0), /from 1 to 32/);
});
