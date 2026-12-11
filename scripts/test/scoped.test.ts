import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, Networks, StrKey } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import { Chain, codeKey, instanceKey } from '../lib/chain.ts';
import { emptyManifest } from '../lib/manifest.ts';
import type { Deployed } from '../lib/manifest.ts';
import { SCOPED_MAX_DAYS, SCOPED_MAX_ENTRIES, checkArgs, keepAlive, scopedDays } from '../ttl-keeper.ts';

const contractId = (byte: number): string => StrKey.encodeContract(Buffer.alloc(32, byte));
const hex = (byte: number): string => Buffer.alloc(32, byte).toString('hex');
const LEDGER = 1_000_000;
const DAY = 17_280;
const reflector = 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63';
const verifier = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F';
const accountWasm = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';

/** A chain whose entries have the days left that the test gives, and which records every key sent for extension. */
function fixture(days: Map<string, number | undefined>): { chain: Chain; sent: string[]; manifest: ReturnType<typeof emptyManifest> } {
  const manifest = emptyManifest(Networks.TESTNET);
  manifest.contracts.exitPolicy = { id: contractId(63), wasmHash: hex(0xaa), wasmBytes: 1, deployedAtLedger: 1, tools: {} as never, constructorArgs: {} } as Deployed;
  manifest.blend = { factory: contractId(60), backstop: contractId(61), cometLp: contractId(62), wasmHashes: {} };
  const live = new Map<string, number>();
  const sent: string[] = [];
  const idOf = (key: xdr.LedgerKey): string => key.toXDR('base64');
  const keys: Record<string, xdr.LedgerKey> = {
    'own instance': instanceKey(contractId(63)),
    'own code': codeKey(Buffer.from(hex(0xaa), 'hex')),
    'blend factory': instanceKey(contractId(60)),
    'blend backstop': instanceKey(contractId(61)),
    'blend lp': instanceKey(contractId(62)),
    'blend code': codeKey(Buffer.from(hex(0xbb), 'hex')),
    reflector: instanceKey(reflector),
    verifier: instanceKey(verifier),
    'account wasm': codeKey(Buffer.from(accountWasm, 'hex')),
  };
  for (const [name, key] of Object.entries(keys)) {
    const d = days.get(name);
    if (d !== undefined) live.set(idOf(key), LEDGER + Math.round(d * DAY));
  }
  const chain = {
    maxEntryTtl: async () => 3_000_000,
    latestLedger: async () => LEDGER,
    wasmHashOf: async (id: string) => (id === contractId(63) ? hex(0xaa) : hex(0xbb)),
    simulate: async () => {
      throw new Error('no simulation expected');
    },
    server: { getLedgerEntries: async (...ks: xdr.LedgerKey[]) => ({ entries: ks.filter((k) => live.has(idOf(k))).map((k) => ({ key: k, liveUntilLedgerSeq: live.get(idOf(k)) })) }) },
    send: async (_s: unknown, _o: unknown, options: { footprint?: xdr.LedgerKey[] }) => {
      for (const key of options.footprint ?? []) {
        sent.push(idOf(key));
        live.set(idOf(key), LEDGER + 87 * DAY);
      }
      return { hash: 'h' };
    },
  } as unknown as Chain;
  return { chain, sent, manifest };
}

const base = (over: Record<string, number | undefined> = {}): Map<string, number | undefined> =>
  new Map(Object.entries({ 'own instance': 80, 'own code': 80, 'blend factory': 100, 'blend backstop': 100, 'blend lp': 100, 'blend code': 29.1, reflector: 100, verifier: 100, 'account wasm': 100, ...over }));
const keyText = (key: xdr.LedgerKey): string => key.toXDR('base64');

test('scoped extension: only the entries of others under N days are sent, nothing of ours and nothing else of theirs', async () => {
  // our own entries are due too (10 days) and another entry of others is at 31 days: neither is touched
  const { chain, sent, manifest } = fixture(base({ 'own instance': 10, 'own code': 10, reflector: 31 }));
  const result = await keepAlive(chain, manifest, Keypair.random(), [], { minDays: 40, extendDays: 87, dry: false, scopedThirdParty: { underDays: 30, maxEntries: 5 } });
  assert.deepEqual(sent, [keyText(codeKey(Buffer.from(hex(0xbb), 'hex')))]);
  assert.equal(result.extended, 1);
  assert.equal(result.extendedItems?.length, 1);
  assert.equal(result.externalLow.length, 0, 'after the extension nothing of others is under the line');
});

test('scoped extension: a dry run sends nothing, and N is a strict bound', async () => {
  const dry = fixture(base());
  await keepAlive(dry.chain, dry.manifest, Keypair.random(), [], { minDays: 40, extendDays: 87, dry: true, scopedThirdParty: { underDays: 30, maxEntries: 5 } });
  assert.equal(dry.sent.length, 0);
  const none = fixture(base({ 'blend code': 30 }));
  const result = await keepAlive(none.chain, none.manifest, Keypair.random(), [], { minDays: 40, extendDays: 87, dry: false, scopedThirdParty: { underDays: 30, maxEntries: 5 } });
  assert.equal(none.sent.length, 0, 'exactly 30 days left is not under 30');
  assert.equal(result.extended, 0);
});

test('scoped extension: more matching entries than the limit stops the run before anything is sent', async () => {
  const wide = fixture(base({ 'blend factory': 20, 'blend backstop': 20, 'blend lp': 20, reflector: 20, verifier: 20, 'account wasm': 20 }));
  await assert.rejects(keepAlive(wide.chain, wide.manifest, Keypair.random(), [], { minDays: 40, extendDays: 87, dry: false, scopedThirdParty: { underDays: 30, maxEntries: SCOPED_MAX_ENTRIES } }), /more than the 5 this scoped run may extend/);
  assert.equal(wide.sent.length, 0);
});

test('scoped extension: it cannot be combined with the general switch, and its number is bounded', async () => {
  const f = fixture(base());
  await assert.rejects(keepAlive(f.chain, f.manifest, Keypair.random(), [], { minDays: 40, extendDays: 87, dry: false, includeThirdParty: true, scopedThirdParty: { underDays: 30, maxEntries: 5 } }), /different things/);
  assert.equal(scopedDays(['--third-party-under-days', '30']), 30);
  for (const bad of [['--third-party-under-days'], ['--third-party-under-days', '0'], ['--third-party-under-days', '3.5'], ['--third-party-under-days', String(SCOPED_MAX_DAYS + 1)], ['--third-party-under-days', '999']]) {
    assert.throws(() => scopedDays(bad), /whole number from 1 to 45/);
  }
});

test('scoped extension: its extension is bounded, and the equals form and the probe are refused', async () => {
  assert.throws(() => checkArgs(['--third-party-under-days=45']), /needs a space/);
  assert.throws(() => checkArgs(['--probe-max', '--third-party-under-days', '30']), /cannot be combined/);
  checkArgs(['--dry-run', '--third-party-under-days', '30']);
  const f = fixture(base());
  await assert.rejects(keepAlive(f.chain, f.manifest, Keypair.random(), [], { minDays: 40, extendDays: 400, dry: true, scopedThirdParty: { underDays: 30, maxEntries: 5 } }), /at most 90 days/);
  assert.equal(f.sent.length, 0);
});
