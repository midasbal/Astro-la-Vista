import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Networks } from '@stellar/stellar-sdk';
import type { Observed } from '../check-blend-deployment.ts';
import { findDifferences } from '../check-blend-deployment.ts';
import { KNOWN } from '../lib/config.ts';
import type { Manifest } from '../lib/manifest.ts';
import { expectedIds, findProblems } from '../verify-wasm.ts';

const hash = (n: number): string => n.toString(16).padStart(64, '0');
const deployed = (id: string, wasmHash: string) => ({ id, wasmHash, wasmBytes: 1, deployedAtLedger: 1, tools: { stellarCli: '', rustc: '', node: '', stellarSdk: '' }, constructorArgs: {} });

const manifest: Manifest = {
  network: 'testnet',
  passphrase: Networks.TESTNET,
  contracts: { exitPolicy: deployed('CPOLICY', hash(1)), practiceMarket: deployed('CMARKET', hash(2)), observer: deployed('COBSERVER', hash(3)), batchHelper: deployed('CHELPER', hash(4)) },
  blend: {
    factory: 'CFACTORY',
    backstop: 'CBACKSTOP',
    cometLp: 'CCOMET',
    wasmHashes: { factory: hash(10), backstop: hash(11), cometLp: hash(12), pool: hash(13), adapter: hash(14), reflectorFeed: hash(15) },
  },
  practice: {
    operator: 'GOP',
    poolAdmin: 'GADMIN',
    trader: 'GTRADER',
    feePayer: 'GFEE',
    assets: {},
    adapter: { id: 'CADAPTER', wasmHash: hash(14), sourceContract: 'CMAINNET' },
    pool: { id: 'CPOOL', wasmHash: hash(13), reserves: [{ asset: 'CA', index: 0, cFactor: 9_000_000, lFactor: 9_000_000 }] },
  },
};

const built = { exit_policy: hash(1), practice_market: hash(2), observer: hash(3), batch_helper: hash(4) };
const onChain = { exitPolicy: hash(1), practiceMarket: hash(2), observer: hash(3), batchHelper: hash(4) };

test('verify-wasm: matching hashes give no problems', () => {
  assert.deepEqual(findProblems(manifest, built, onChain, KNOWN.accountWasmHash), []);
});

test('verify-wasm: an altered manifest line is detected', () => {
  const altered = structuredClone(manifest);
  (altered.contracts.exitPolicy as { wasmHash: string }).wasmHash = hash(99);
  const problems = findProblems(altered, built, onChain, KNOWN.accountWasmHash);
  assert.equal(problems.length, 2);
  assert.match(problems[0]?.what ?? '', /exit_policy: built wasm/);
  assert.equal(problems[0]?.expected, hash(99));
});

test('verify-wasm: a rebuilt wasm that differs from the deployed one, and a swapped account fixture, are detected', () => {
  assert.equal(findProblems(manifest, { ...built, practice_market: hash(7) }, onChain, KNOWN.accountWasmHash).length, 1);
  assert.equal(findProblems(manifest, built, onChain, hash(8)).length, 1);
});

test('verify-wasm: a contract missing from the manifest, or running other code than recorded, is detected', () => {
  const without = structuredClone(manifest);
  delete without.contracts.batchHelper;
  assert.match(findProblems(without, built, onChain, KNOWN.accountWasmHash)[0]?.what ?? '', /batchHelper is not in the manifest/);
  const problems = findProblems(manifest, built, { ...onChain, observer: hash(77) }, KNOWN.accountWasmHash);
  assert.equal(problems.length, 1);
  assert.match(problems[0]?.what ?? '', /observer: deployed instance/);
});

test('verify-wasm: a contract at an address its constructor arguments do not give is detected', () => {
  const withOperator = structuredClone(manifest);
  (withOperator.practice as { operator: string }).operator = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
  const expected = expectedIds(withOperator, built);
  assert.deepEqual(Object.keys(expected).sort(), ['batchHelper', 'exitPolicy', 'observer']);
  // the test manifest holds made-up addresses: each is reported
  const problems = findProblems(withOperator, built, onChain, KNOWN.accountWasmHash, expected);
  assert.equal(problems.length, 3);
  assert.ok(problems.every((problem) => /manifest address against the address/.test(problem.what)));
  // with the addresses the pinned arguments give recorded, there is nothing to report
  const right = structuredClone(withOperator);
  for (const key of ['exitPolicy', 'observer', 'batchHelper'] as const) (right.contracts[key] as { id: string }).id = expected[key] as string;
  assert.deepEqual(findProblems(right, built, onChain, KNOWN.accountWasmHash, expected), []);
  // other code for the observer moves the observer's address and, through it, the policy's
  const other = expectedIds(right, { ...built, observer: hash(9) });
  assert.notEqual(other['observer'], expected['observer']);
  assert.notEqual(other['exitPolicy'], expected['exitPolicy']);
});

const observed = (): Observed => ({
  hashes: { factory: hash(10), backstop: hash(11), cometLp: hash(12), pool: hash(13), adapter: hash(14), reflectorFeed: hash(15) },
  mainnetAdapterHash: hash(14),
  poolOracle: 'CADAPTER',
  poolStatus: 2,
  isPool: true,
  reserves: [{ asset: 'CA', index: 0, cFactor: 9_000_000, lFactor: 9_000_000 }],
});

test('check-blend-deployment: no differences when everything matches', () => {
  assert.deepEqual(findDifferences(manifest, observed()), []);
});

test('check-blend-deployment: a changed Blend contract, a new mainnet adapter and a changed risk factor are each reported', () => {
  const now = observed();
  now.hashes['backstop'] = hash(50);
  now.mainnetAdapterHash = hash(51);
  now.reserves = [{ asset: 'CA', index: 0, cFactor: 9_500_000, lFactor: 9_000_000 }];
  const what = findDifferences(manifest, now).map((d) => d.what);
  assert.ok(what.includes('backstop wasm hash'));
  assert.ok(what.some((w) => w.startsWith('Blend price adapter bytecode')));
  assert.equal(what.filter((w) => w === 'reserve settings').length, 2);
});

test('check-blend-deployment: a pool that left the factory list or changed status is reported', () => {
  const now = observed();
  now.isPool = false;
  now.poolStatus = 4;
  const what = findDifferences(manifest, now).map((d) => d.what);
  assert.deepEqual(what.sort(), ['factory still lists our pool', 'pool status']);
});
