import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReplayRefusal, STEP_LABELS, STEP_ORDER, buildPublicReplay, isPublicReplay, refuseUnsafeStrings, stepLabel } from '../src/replay-record.ts';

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
  // an id the label table does not know: the recorded label is the fallback, and it is checked
  (record['steps'] as Record<string, unknown>[]).push({ id: 'side-note', label: `A note ${seed}`, ledger: 203, at: '2026-12-19T10:10:20.000Z', txs: [], data: {} });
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

const publicLabelOf = (out: ReturnType<typeof buildPublicReplay>, id: string): string | undefined => out.steps.find((step) => step.id === id)?.label;

test('the label table is used for known step ids, and the recorded label only for unknown ones', () => {
  const record = privateRecord();
  (record['steps'] as Record<string, unknown>[]).push({ id: 'side-note', label: 'A plain note from a later script', ledger: 203, at: '2026-12-19T10:10:20.000Z', txs: [], data: {} });
  const out = buildPublicReplay(record, '2026-12-19T12:00:00.000Z');
  assert.equal(publicLabelOf(out, 'start'), STEP_LABELS['start']);
  assert.equal(publicLabelOf(out, 'side-note'), 'A plain note from a later script');
  assert.equal(stepLabel('accepted'), STEP_LABELS['accepted']);
  assert.throws(() => stepLabel('no-such-step'), /No public label/);
});

test('a stale recorded label is replaced, and the borrow label names no fixed amount', () => {
  const record = privateRecord();
  (record['steps'] as Record<string, unknown>[])[2]!['label'] = 'The attacker borrows 168,000 PUSDC, as much as the pool allows';
  const out = buildPublicReplay(record, '2026-12-19T12:00:00.000Z');
  assert.equal(publicLabelOf(out, 'borrow'), 'The attacker borrows as much as the pool allows');
  assert.ok(!JSON.stringify(out.steps.map((step) => step.label)).includes('168,000'));
  for (const label of Object.values(STEP_LABELS)) assert.doesNotThrow(() => refuseUnsafeStrings({ label }), label);
});

test('every step the script can record has a label, in each mode', () => {
  for (const mode of ['bot', 'script'] as const) for (const id of STEP_ORDER[mode]) assert.ok(STEP_LABELS[id] !== undefined, `${mode} ${id}`);
});

test('a divergence is published with its own words and the step where it stopped', () => {
  const record = privateRecord();
  const steps = record['steps'] as Record<string, unknown>[];
  for (const id of ['observe-2', 'settle', 'final-u']) steps.push({ id, label: 'a recorded label that is not used', ledger: 300, at: '2026-12-19T10:20:00.000Z', txs: [], data: {} });
  (record['results'] as Record<string, unknown>)['divergence'] = { what: 'refilling the drained backstop so that alarm 7 can show', model: 'accepted', chain: 'refused (HostError: Error(Contract, #1005))' };
  const out = buildPublicReplay(record, '2026-12-19T12:00:00.000Z');
  assert.equal(out.divergence?.what, 'refilling the drained backstop so that alarm 7 can show');
  // the replay stopped after the last step recorded before the closing steps, in the step after it
  assert.equal(out.divergence?.at, STEP_LABELS['observe-2']);
  assert.equal(out.divergence?.step, 'refill');
  assert.equal(out.divergence?.stepLabel, STEP_LABELS['refill']);
  // the model and chain values are never copied
  assert.ok(!JSON.stringify(out).includes('HostError'));
  assert.ok(isPublicReplay(out));
});

test('a divergence text that looks unsafe is refused, and the message does not repeat it', () => {
  const record = privateRecord();
  const seed = `S${'A'.repeat(55)}`;
  (record['results'] as Record<string, unknown>)['divergence'] = { what: `refilling ${seed}`, model: '1', chain: '2' };
  assert.throws(
    () => buildPublicReplay(record, '2026-12-19T12:00:00.000Z'),
    (error: unknown) => error instanceof ReplayRefusal && !error.message.includes(seed) && /secret key/.test(error.message),
  );
  (record['results'] as Record<string, unknown>)['divergence'] = { what: 'written to /root/astro-state/x', model: '1', chain: '2' };
  assert.throws(() => buildPublicReplay(record, '2026-12-19T12:00:00.000Z'), /path/);
});

test('a divergence without text or with no closing steps still publishes a place', () => {
  const record = privateRecord();
  (record['results'] as Record<string, unknown>)['divergence'] = { model: '1', chain: '2' };
  const out = buildPublicReplay(record, '2026-12-19T12:00:00.000Z');
  assert.equal(out.divergence?.what, undefined);
  assert.equal(out.divergence?.at, STEP_LABELS['borrow']);
  assert.equal(out.divergence?.step, 'after-borrow');
});
