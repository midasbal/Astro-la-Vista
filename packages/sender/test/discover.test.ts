import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { admit, cursorLedger, loadList, mergeRefs, saveList, scanArmed, serveOrder } from '../src/discover.ts';
import type { AdmitBackend, WalletRef } from '../src/discover.ts';

const acct = (n: number): string => StrKey.encodeContract(Buffer.alloc(32, n));
const ref = (n: number, rule = 1, seen = n): WalletRef => ({ account: acct(n), rule, seenAtLedger: seen });
const POOL = acct(200);
const CODE = 'c5'.repeat(32);

test('merging keeps the older sighting and gives equal text for equal content', () => {
  const merged = mergeRefs([ref(2, 1, 50), ref(1, 1, 10)], [ref(2, 1, 20), ref(3, 1, 30), ref(2, 2, 40)]);
  assert.deepEqual(merged.map((r) => [r.account === acct(2) ? 2 : r.account === acct(1) ? 1 : 3, r.rule, r.seenAtLedger]).sort(), [[1, 1, 10], [2, 1, 20], [2, 2, 40], [3, 1, 30]]);
  assert.equal(JSON.stringify(mergeRefs([ref(1), ref(2)], [])), JSON.stringify(mergeRefs([ref(2), ref(1)], [])));
});

test('over the cap, a flood of new arms cannot push out a wallet that was already here', () => {
  const real = [ref(1, 1, 100), ref(2, 1, 110)];
  const flood = Array.from({ length: 300 }, (_, i) => ref(10 + (i % 150), 1 + Math.floor(i / 150), 10_000 + i));
  const { served, overflow } = serveOrder([...flood, ...real], { cap: 100, hasPosition: () => undefined });
  assert.equal(served.length, 100);
  assert.ok(real.every((wallet) => served.some((s) => s.account === wallet.account && s.rule === wallet.rule)));
  assert.equal(overflow, 202);
});

test('wallets with a position come before idle ones, a priority wallet before both, and the cap never exceeds the hard maximum', () => {
  const refs = [ref(1, 1, 1), ref(2, 1, 2), ref(3, 1, 3)];
  const idle = new Set([acct(1)]);
  const order = serveOrder(refs, { cap: 3, hasPosition: (r) => !idle.has(r.account), priority: new Set([acct(3)]) });
  assert.deepEqual(order.served.map((r) => r.account), [acct(3), acct(2), acct(1)]);
  assert.equal(serveOrder(Array.from({ length: 500 }, (_, i) => ref(1 + (i % 100), 1 + Math.floor(i / 100))), { cap: 10_000, hasPosition: () => true }).served.length, 400);
});

test('a wallet is dropped only on the policys own "not installed"; a failed read, another pool or another code keeps it', async () => {
  const base: AdmitBackend = { codeOf: async () => CODE, armedOf: async () => ({ pool: POOL, guarded: [acct(9)] }), alarmOf: async () => 0 };
  const options = { accountCode: CODE, pools: new Set([POOL]) };
  assert.deepEqual(await admit(base, ref(1), options), { ok: true, armed: { pool: POOL, guarded: [acct(9)] } });
  assert.deepEqual(await admit({ ...base, armedOf: async () => 'not-installed' }, ref(1), options), { ok: false, reason: 'no longer armed on this policy', drop: true, transient: false });
  for (const broken of [
    { ...base, armedOf: async () => { throw new Error('503 service unavailable'); } },
    { ...base, codeOf: async () => 'aa'.repeat(32) },
    { ...base, armedOf: async () => ({ pool: acct(77), guarded: [acct(9)] }) },
    { ...base, armedOf: async () => ({ pool: POOL, guarded: [] }) },
    { ...base, alarmOf: async () => { throw new Error('rpc down'); } },
  ] as AdmitBackend[]) {
    const result = await admit(broken, ref(1), options);
    assert.equal(result.ok, false);
    assert.equal((result as { drop: boolean }).drop, false);
  }
  // a failed read is worth another try; a refusal that waiting will not change is not
  const transient = async (backend: AdmitBackend): Promise<boolean> => (await admit(backend, ref(1), options) as { transient: boolean }).transient;
  assert.equal(await transient({ ...base, armedOf: async () => { throw new Error('503'); } }), true);
  assert.equal(await transient({ ...base, codeOf: async () => 'aa'.repeat(32) }), false);
  assert.equal(await transient({ ...base, armedOf: async () => ({ pool: acct(77), guarded: [acct(9)] }) }), false);
});

test('a stored list is read back, one written for another policy or damaged is ignored, and a bad entry is skipped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sender-'));
  const path = join(dir, 'w.json');
  saveList(path, { version: 1, policy: 'P1', fromLedger: 77, wallets: [ref(1)] });
  assert.equal(loadList(path, 'P1')?.fromLedger, 77);
  assert.equal(loadList(path, 'P2'), undefined);
  writeFileSync(path, '{ not json');
  assert.equal(loadList(path, 'P1'), undefined);
  writeFileSync(path, JSON.stringify({ policy: 'P1', fromLedger: 3, wallets: [ref(1), { account: 'GABC', rule: 1, seenAtLedger: 1 }, { account: acct(2), rule: 0, seenAtLedger: 1 }] }));
  assert.deepEqual(loadList(path, 'P1')?.wallets.map((w) => w.account), [acct(1)]);
});

test('the events scan reads every page, keeps only well formed armed events, and does not claim a ledger it did not reach', async () => {
  const event = (account: string, rule: number, ledger: number) => ({ ledger, topic: [xdr.ScVal.scvSymbol('armed'), nativeToScVal(account, { type: 'address' }), nativeToScVal(rule, { type: 'u32' })] });
  const pages = [
    { events: [event(acct(1), 1, 500), { ledger: 501, topic: [xdr.ScVal.scvSymbol('armed'), xdr.ScVal.scvSymbol('not_an_address'), nativeToScVal(1, { type: 'u32' })] }], cursor: `${(BigInt(510) << 32n).toString()}-1`, latestLedger: 1000 },
    { events: [event(acct(2), 3, 900)], cursor: `${(BigInt(1000) << 32n).toString()}-1`, latestLedger: 1000 },
  ];
  let call = 0;
  const source = {
    latestLedger: async () => 1000,
    server: { getHealth: async () => ({ oldestLedger: 100 }), getEvents: async () => pages[call++] },
  } as never;
  const scan = await scanArmed(source, 'P', 0);
  assert.deepEqual(scan.wallets.map((w) => [w.account, w.rule, w.seenAtLedger]), [[acct(1), 1, 500], [acct(2), 3, 900]]);
  assert.equal(scan.throughLedger, 1000);
  assert.equal(cursorLedger(`${(BigInt(1234) << 32n).toString()}-1`), 1234);
  let moved = 0;
  const endless = { latestLedger: async () => 100_000, server: { getHealth: async () => ({ oldestLedger: 100 }), getEvents: async () => ({ events: [], cursor: `${(BigInt(200 + moved++) << 32n).toString()}-1`, latestLedger: 100_000 }) } } as never;
  // pages that never get to the latest ledger within the page limit end the scan where its last page ended, never at the start again
  const partial = await scanArmed(endless, 'P', 50);
  assert.ok(partial.throughLedger > 50 && partial.throughLedger < 100_000, `resumes from ${partial.throughLedger}`);
});
