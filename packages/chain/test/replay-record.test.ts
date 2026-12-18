import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReplayRefusal, buildPublicReplay, isPublicReplay, refuseUnsafeStrings } from '../src/replay-record.ts';

const POOL = 'CAMOFXS5P5YVGG67NZKZ3HGBGAFRQLJ765WJSEWCOVLF2PAOYWYWXFCM';
const W = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const BOT = `G${'B'.repeat(55)}`;
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

function privateRecord(): Record<string, unknown> {
  return {
    name: 'replay',
    run: 6,
    pool: POOL,
    startedAt: '2026-12-19T10:00:00.000Z',
    steps: [
      { id: 'start', label: 'Start', ledger: 100, at: '2026-12-19T10:00:00.000Z', txs: [], data: { pool: POOL, w3: W, w: W, w2: W, u: W, keyFile: '/root/astro-secrets/x.key' } },
      { id: 'accepted', label: 'The adapter accepts the pumped price', ledger: 200, at: '2026-12-19T10:10:00.000Z', txs: [], data: { ledger: 200, at: 1766000000000, noPriceReads: 36, w3AlarmsSeen: [3, 4], notListed: 'dropped' } },
      { id: 'borrow', label: 'The attacker borrows', ledger: 202, at: '2026-12-19T10:10:10.000Z', txs: [A], data: { ledger: 202, windowLedgers: 2, windowSeconds: 10.4, withdrawable: '3030600000', alarms: { w3: 4, zz: 9 }, before: { tokens: '800000000', other: 'x' } } },
    ],
    results: {
      meta: { mode: 'bot', revision: '0dc8c67abcde' },
      events: [{ wallet: 'w', step: 'alarm 3, before the borrow', alarm: 3, asked: 'everything', returned: '100000000000', hash: B, ledger: 190, by: 'bot', source: BOT, triggerLedger: 186, alarmSeenLedger: 188, deltaFromRead: 2, deltaFromTrigger: 4 }],
      wallets: [{ wallet: 'W', role: 'armed', alarms: [3], supplied: '100000000000', returned: '100000000000', balance: '5', stillInPool: '0', lost: '0', txs: [B], events: [] }],
    },
  };
}

test('the public record keeps only the allow-listed fields', () => {
  const out = buildPublicReplay(privateRecord(), '2026-12-19T12:00:00.000Z');
  assert.equal(out.published, true);
  assert.equal(out.mode, 'bot');
  assert.equal(out.revision, '0dc8c67abcde');
  const start = out.steps.find((step) => step.id === 'start');
  assert.deepEqual(start?.numbers, {});
  const accepted = out.steps.find((step) => step.id === 'accepted');
  assert.deepEqual(accepted?.numbers, { ledger: 200, noPriceReads: 36, w3AlarmsSeen: [3, 4] });
  const borrow = out.steps.find((step) => step.id === 'borrow');
  assert.deepEqual(borrow?.numbers['alarms'], { w3: 4 });
  assert.deepEqual(borrow?.numbers['before'], { cover: '800000000' });
  assert.deepEqual(out.window, { acceptedLedger: 200, borrowLedger: 202, ledgers: 2, seconds: 10 });
  assert.equal(out.exits[0]?.by, 'bot');
  assert.equal(out.exits[0]?.source, BOT);
  assert.equal(out.wallets[0]?.address, W);
  // a field that is not named is never copied
  const text = JSON.stringify(out);
  assert.ok(!text.includes('keyFile'));
  assert.ok(!text.includes('astro-secrets'));
  assert.ok(!text.includes('balance'));
  assert.ok(isPublicReplay(out));
});

test('a seeded violation stops the publishing and the message never repeats the value', () => {
  const seed = `S${'A'.repeat(55)}`;
  const record = privateRecord();
  (record['steps'] as { label: string }[])[1]!.label = `The adapter accepts ${seed}`;
  assert.throws(
    () => buildPublicReplay(record, '2026-12-19T12:00:00.000Z'),
    (error: unknown) => error instanceof ReplayRefusal && !error.message.includes(seed) && /secret key/.test(error.message),
  );
});

test('a path, a secret word and a long opaque value are each refused', () => {
  for (const value of ['see /root/astro-state/demo-replay-run6.json', 'reads ~/astro-secrets/operator.key', 'the secret is here', 'the private key is here', `value ${'x'.repeat(40)}`, 'C:\\Users\\me\\key']) {
    assert.throws(() => refuseUnsafeStrings({ label: value }), ReplayRefusal, value);
  }
  // plain words, an address, a hash and a time pass
  assert.doesNotThrow(() => refuseUnsafeStrings({ a: 'W recovered in full at alarm 3 (no price)', b: POOL, c: A, d: '2026-12-19T10:00:00.000Z', e: 'unknown' }));
});

test('a hash or an address in the wrong place is refused where its shape is checked', () => {
  const record = privateRecord();
  (record['results'] as { events: Record<string, unknown>[] }).events[0]!['hash'] = 'not a hash';
  assert.throws(() => buildPublicReplay(record, '2026-12-19T12:00:00.000Z'), ReplayRefusal);
  const other = privateRecord();
  (other['results'] as { events: Record<string, unknown>[] }).events[0]!['source'] = `S${'B'.repeat(55)}`;
  assert.throws(() => buildPublicReplay(other, '2026-12-19T12:00:00.000Z'), ReplayRefusal);
});

test('a replay resumed on another commit publishes both', () => {
  const record = privateRecord();
  (record['results'] as Record<string, unknown>)['meta'] = { mode: 'bot', revision: '0dc8c67abcde', revisions: ['0dc8c67abcde', '1111111aaaaa'] };
  const out = buildPublicReplay(record, '2026-12-19T12:00:00.000Z');
  assert.equal(out.revision, '0dc8c67abcde');
  assert.deepEqual(out.laterRevisions, ['1111111aaaaa']);
});

test('a record from an older script (no mode) is not published', () => {
  const record = privateRecord();
  (record['results'] as Record<string, unknown>)['meta'] = {};
  assert.throws(() => buildPublicReplay(record, '2026-12-19T12:00:00.000Z'), /older script/);
});

test('the page guard rejects a file that is not a published replay', () => {
  assert.equal(isPublicReplay({ published: false }), false);
  assert.equal(isPublicReplay(null), false);
  assert.equal(isPublicReplay({ published: true, run: 6 }), false);
});

test('a divergence is published as a place, not as the values', () => {
  const record = privateRecord();
  (record['results'] as Record<string, unknown>)['divergence'] = { what: 'x', model: '1', chain: '2' };
  const out = buildPublicReplay(record, '2026-12-19T12:00:00.000Z');
  assert.deepEqual(out.divergence, { at: 'The attacker borrows' });
});
