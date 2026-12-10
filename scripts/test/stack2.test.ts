import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Address, Asset, Keypair, Networks, StrKey, xdr } from '@stellar/stellar-sdk';
import { codeKey, instanceKey } from '../lib/chain.ts';
import { BLEND_WASM, STACK2 } from '../lib/config.ts';
import { contractIdFor, fixedSalt } from '../lib/deploy.ts';
import { loadState, saveState, statePath } from '../lib/keeper-state.ts';
import { emptyManifest } from '../lib/manifest.ts';
import type { Deployed, Manifest } from '../lib/manifest.ts';
import { backstopThreshold, factoryStorageProblems, stack2Ids } from '../lib/stack2.ts';
import { externalBelow, isOwnKey, keepAlive, ownCode, ownIds, stackViews } from '../ttl-keeper.ts';
import { expectedStack2Ids, findStack2Problems } from '../verify-wasm.ts';
import { parseComet, parseRun, poolName, poolSalt, refusesReactivation } from '../setup-stack2.ts';
import { Account, SorobanDataBuilder, nativeToScVal, Operation } from '@stellar/stellar-sdk';
import { Chain } from '../lib/chain.ts';
import type { Network } from '../lib/config.ts';
import { ownWallets } from '../ttl-keeper.ts';

const contractId = (byte: number): string => StrKey.encodeContract(Buffer.alloc(32, byte));
const OPERATOR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey();
const ADMIN = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
const hex = (byte: number): string => Buffer.alloc(32, byte).toString('hex');
const deployed = (id: string, wasmHash: string): Deployed => ({ id, wasmHash, wasmBytes: 1, deployedAtLedger: 1, tools: {} as never, constructorArgs: {} });

const tokens = {
  PBLND: new Asset('PBLND', OPERATOR).contractId(Networks.TESTNET),
  PUSDC: new Asset('PUSDC', OPERATOR).contractId(Networks.TESTNET),
  PCOL: new Asset('PCOL', OPERATOR).contractId(Networks.TESTNET),
  QUSD: contractId(13),
};
const built = { practice_market: hex(0x21), observer: hex(0x22), exit_policy: hex(0x23) };
const COMET = contractId(40);
const ADAPTER_HASH = hex(0x31);

/** A manifest in which Stack 2 is exactly what its code and arguments give, as setup-stack2 leaves it. */
function stack2Manifest(): Manifest {
  const manifest = emptyManifest(Networks.TESTNET);
  manifest.practice = { operator: OPERATOR, poolAdmin: ADMIN, trader: ADMIN, feePayer: ADMIN, assets: { QUSD: tokens.QUSD }, adapter: { id: contractId(50), wasmHash: ADAPTER_HASH, sourceContract: contractId(51) }, pool: { id: contractId(52), wasmHash: BLEND_WASM.pool, reserves: [] } };
  manifest.blend = { factory: contractId(60), backstop: contractId(61), cometLp: contractId(62), wasmHashes: {} };
  manifest.contracts.exitPolicy = deployed(contractId(63), built.exit_policy);
  manifest.contracts.observer = deployed(contractId(64), built.observer);
  manifest.stack2 = {
    run: 1,
    accounts: { lender: ADMIN, borrower: ADMIN, attacker: ADMIN, filler: ADMIN },
    tokens,
    blend: { cometFactory: '', comet: COMET, emitter: '', emitterInitialized: true, factory: '', backstop: '', wasmHashes: { ...BLEND_WASM } },
    markets: { collateral: '', stable: '' },
    adapter: { id: contractId(53), wasmHash: ADAPTER_HASH, sourceContract: contractId(51) },
    pools: [{ run: 1, id: contractId(70), wasmHash: BLEND_WASM.pool, reserves: [{ asset: tokens.PUSDC, index: 0, cFactor: 1, lFactor: 1 }, { asset: tokens.PCOL, index: 1, cFactor: 1, lFactor: 1 }] }],
  };
  const ids = expectedStack2Ids(manifest, built);
  assert.ok(ids);
  manifest.stack2.blend = { ...manifest.stack2.blend, cometFactory: ids.cometFactory, emitter: ids.emitter, factory: ids.factory, backstop: ids.backstop };
  manifest.stack2.markets = { collateral: ids.collateralMarket, stable: ids.stableMarket };
  manifest.stack2.adapter = { id: ids.adapter, wasmHash: ADAPTER_HASH, sourceContract: contractId(51) };
  manifest.stack2.observer = deployed(ids.observer, built.observer);
  manifest.stack2.exitPolicy = deployed(ids.policy, built.exit_policy);
  return manifest;
}

function observedFor(manifest: Manifest): Parameters<typeof findStack2Problems>[2] {
  const stack2 = manifest.stack2 as NonNullable<Manifest['stack2']>;
  return {
    hashes: {
      cometFactory: BLEND_WASM.cometFactory,
      comet: BLEND_WASM.comet,
      emitter: BLEND_WASM.emitter,
      factory: BLEND_WASM.factory,
      backstop: BLEND_WASM.backstop,
      marketCollateral: built.practice_market,
      marketStable: built.practice_market,
      adapter: ADAPTER_HASH,
      observer: built.observer,
      exitPolicy: built.exit_policy,
      'pool:1': BLEND_WASM.pool,
    },
    backstopToken: stack2.blend.comet,
    factoryProblems: [],
    pools: [{ run: 1, isPool: true, oracle: stack2.adapter?.id as string }],
    comet: { isOurs: true, tokens: [stack2.tokens['PBLND'] as string, stack2.tokens['PUSDC'] as string], controller: Address.contract(Buffer.alloc(32)).toString() },
  };
}

test('stack 2 size: the backstop threshold of the model, 2.0e11, sits above alarm 6 line and far above Blend Active line', () => {
  assert.equal(backstopThreshold(20_000_000_000_000n, 125_000_000_000n), 200_000_000_000n);
  assert.ok(200_000_000_000n > STACK2.warningLine);
  assert.equal(backstopThreshold(0n, 125_000_000_000n), 0n);
  // 17,000 PUSDC of bad debt leaves the model's 2.77e10 (under the line), 16,000 leaves 3.19e10 (over it): checked by the model, here only the formula's monotone shape
  assert.ok(backstopThreshold(10_000_000_000_000n, 125_000_000_000n) < backstopThreshold(20_000_000_000_000n, 125_000_000_000n));
});

test('stack 2 setup: the run number must be a whole number from 1, and the recovery comet an address', () => {
  assert.equal(parseRun(['--run', '3']), 3);
  for (const bad of [[], ['--run'], ['--run', '0'], ['--run', 'x'], ['--run', '1.5'], ['--run', '-2']]) assert.throws(() => parseRun(bad), /Usage/);
  assert.equal(parseComet([]), undefined);
  assert.equal(parseComet(['--comet', COMET]), COMET);
  assert.throws(() => parseComet(['--comet', 'nonsense']), /contract address/);
});

test('stack 2 pools: each run has its own name and salt, the same run and adapter always the same', () => {
  const adapter = contractId(50);
  assert.notEqual(poolName(1), poolName(2));
  assert.deepEqual(poolSalt(1, adapter), poolSalt(1, adapter));
  assert.notDeepEqual(poolSalt(1, adapter), poolSalt(2, adapter));
  assert.notDeepEqual(poolSalt(1, adapter), poolSalt(1, contractId(51)));
});

test('stack 2 addresses: follow from code and arguments, the factory from its label alone, and none equals a Stack 1 contract', () => {
  const input = { passphrase: Networks.TESTNET, operator: OPERATOR, poolAdmin: ADMIN, tokens, hashes: { market: built.practice_market, adapter: ADAPTER_HASH, observer: built.observer, policy: built.exit_policy }, comet: COMET };
  const ids = stack2Ids(input);
  assert.deepEqual(stack2Ids(input), ids);
  assert.equal(ids.factory, contractIdFor(Networks.TESTNET, OPERATOR, fixedSalt('stack2-factory')));
  // another comet changes the backstop (its argument) and so the observer and the policy, and leaves the factory, whose salt is the label alone
  const other = stack2Ids({ ...input, comet: contractId(41) });
  assert.equal(other.factory, ids.factory);
  for (const key of ['backstop', 'observer', 'policy'] as const) assert.notEqual(other[key], ids[key], key);
  assert.equal(new Set(Object.values(ids)).size, Object.values(ids).length, 'no two Stack 2 contracts share an address');
  assert.notEqual(ids.collateralMarket, ids.stableMarket);
});

test('stack 2 factory: its own storage must name this stack\'s backstop, BLND token and Blend\'s pool code', () => {
  const good = { PoolMeta: { backstop: contractId(61), blnd_id: contractId(10), pool_hash: Buffer.from(BLEND_WASM.pool, 'hex') } };
  assert.deepEqual(factoryStorageProblems(good, contractId(61), contractId(10)), []);
  assert.equal(factoryStorageProblems(good, contractId(62), contractId(10)).length, 1);
  assert.equal(factoryStorageProblems({ PoolMeta: { ...good.PoolMeta, pool_hash: Buffer.alloc(32, 9) } }, contractId(61), contractId(10)).length, 1);
  assert.equal(factoryStorageProblems(undefined, contractId(61), contractId(10)).length, 1);
});

test('verify-wasm: a Stack 2 as setup leaves it passes, and an altered copy fails on the right line', () => {
  const manifest = stack2Manifest();
  assert.deepEqual(findStack2Problems(manifest, built, observedFor(manifest)), []);

  const wrongHash = structuredClone(manifest);
  (wrongHash.stack2 as NonNullable<Manifest['stack2']>).blend.wasmHashes['backstop'] = '00'.repeat(32);
  assert.match(findStack2Problems(wrongHash, built, observedFor(wrongHash)).map((p) => p.what).join('\n'), /backstop: recorded hash against Blend's published hash/);

  const onChainDiffers = observedFor(manifest);
  onChainDiffers.hashes['pool:1'] = hex(0x99);
  assert.match(findStack2Problems(manifest, built, onChainDiffers).map((p) => p.what).join('\n'), /pool of run 1.*deployed code against Blend's published hash/);

  const sameAsStack1 = structuredClone(manifest);
  (sameAsStack1.stack2 as NonNullable<Manifest['stack2']>).exitPolicy = sameAsStack1.contracts.exitPolicy as Deployed;
  const text = findStack2Problems(sameAsStack1, built, observedFor(sameAsStack1)).map((p) => p.what).join('\n');
  assert.match(text, /exit policy: manifest address/);
  assert.match(text, /exit policy is the same contract as one of Stack 1/);

  const foreignPool = observedFor(manifest);
  foreignPool.pools = [{ run: 1, isPool: false, oracle: contractId(99) }];
  const poolText = findStack2Problems(manifest, built, foreignPool).map((p) => p.what).join('\n');
  assert.match(poolText, /our own factory made it/);
  assert.match(poolText, /its price feed is our adapter/);
});

test('keeper state: one list per stack, in its own file, and a list of one stack is never read for the other', () => {
  const where = mkdtempSync(join(tmpdir(), 'keeper-s2-'));
  assert.notEqual(statePath(where, 'stack1'), statePath(where, 'stack2'));
  assert.equal(statePath(where), statePath(where, 'stack1'), 'Stack 1 keeps its file name');
  saveState(where, { version: 1, policy: 'CPOL1', fromLedger: 5, wallets: [{ account: 'CA', rule: 1, seenAtLedger: 3 }] }, 'stack1');
  saveState(where, { version: 1, policy: 'CPOL2', fromLedger: 9, wallets: [{ account: 'CB', rule: 2, seenAtLedger: 4 }] }, 'stack2');
  assert.equal(loadState(where, 'CPOL1', 'stack1')?.wallets[0]?.account, 'CA');
  assert.equal(loadState(where, 'CPOL2', 'stack2')?.wallets[0]?.account, 'CB');
  assert.equal(loadState(where, 'CPOL2', 'stack1'), undefined);
  assert.equal(loadState(where, 'CPOL1', 'stack2'), undefined);
});

test('keeper stacks: Stack 2 is served on its current run\'s pool, and is absent when there is none', () => {
  const manifest = stack2Manifest();
  manifest.practice = { ...(manifest.practice as NonNullable<Manifest['practice']>), pool: { id: contractId(52), wasmHash: BLEND_WASM.pool, reserves: [{ asset: contractId(80), index: 0, cFactor: 1, lFactor: 1 }] } };
  const views = stackViews(manifest);
  assert.deepEqual(views.map((view) => view.name), ['stack 1', 'stack 2']);
  const second = views[1];
  assert.equal(second?.pool, contractId(70));
  assert.equal(second?.backstop, (manifest.stack2 as NonNullable<Manifest['stack2']>).blend.backstop);
  assert.deepEqual(second?.reserves, [tokens.PUSDC, tokens.PCOL]);
  const moved = structuredClone(manifest);
  (moved.stack2 as NonNullable<Manifest['stack2']>).run = 7;
  assert.deepEqual(stackViews(moved).map((view) => view.name), ['stack 1'], 'no pool for the current run, so nothing of Stack 2 is served');
});

test('keeper writes (revised): our own instances and code built from our source are ours; Blend\'s code, the adapter\'s and Blend testnet\'s instances are not', () => {
  const manifest = stack2Manifest();
  const stack2 = manifest.stack2 as NonNullable<Manifest['stack2']>;
  const ids = ownIds(manifest, []);
  const code = ownCode(manifest);
  for (const id of [stack2.blend.factory, stack2.blend.backstop, stack2.blend.comet, stack2.blend.emitter, stack2.blend.cometFactory, stack2.markets.collateral, stack2.adapter?.id, stack2.observer?.id, stack2.exitPolicy?.id, tokens.PBLND, tokens.PCOL, contractId(70)]) {
    assert.equal(isOwnKey(instanceKey(id as string), ids, code), true, `${id} is our own instance`);
  }
  assert.equal(isOwnKey(instanceKey((manifest.blend as NonNullable<Manifest['blend']>).factory), ids, code), false, 'Blend testnet\'s own factory instance is not ours');
  assert.equal(isOwnKey(instanceKey((manifest.blend as NonNullable<Manifest['blend']>).backstop), ids, code), false);
  for (const hash of Object.values(BLEND_WASM)) assert.equal(isOwnKey(codeKey(Buffer.from(hash, 'hex')), ids, code), false, `Blend's code ${hash.slice(0, 8)} may run Blend's own instances`);
  assert.equal(isOwnKey(codeKey(Buffer.from(ADAPTER_HASH, 'hex')), ids, code), false, 'the adapter code is Blend\'s');
  assert.equal(isOwnKey(codeKey(Buffer.from(built.exit_policy, 'hex')), ids, code), true, 'code built from our source is ours');
  assert.equal(isOwnKey(codeKey(Buffer.from(built.practice_market, 'hex')), ids, code), false, 'a hash the manifest does not record for a contract is not ours (the market is recorded under Stack 1)');
});

test('keeper (revised D3): entries of others with under 30 days left, or missing, are reported, and none is written', async () => {
  const ledger = 1_000_000;
  const DAY = 17_280;
  const policy = contractId(63);
  const blendFactory = contractId(60);
  const reflector = 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63';
  const manifest = emptyManifest(Networks.TESTNET);
  manifest.contracts.exitPolicy = deployed(policy, hex(0xaa));
  manifest.blend = { factory: blendFactory, backstop: contractId(61), cometLp: contractId(62), wasmHashes: {} };

  const live = new Map<string, number>();
  const idOf = (key: xdr.LedgerKey): string => key.toXDR('base64');
  const setDays = (key: xdr.LedgerKey, days: number | undefined): void => {
    if (days === undefined) live.delete(idOf(key));
    else live.set(idOf(key), ledger + Math.round(days * DAY));
  };
  const hashes: Record<string, string> = { [policy]: hex(0xaa) };
  const sentKeys: xdr.LedgerKey[][] = [];
  const stub = {
    maxEntryTtl: async () => 3_000_000,
    latestLedger: async () => ledger,
    wasmHashOf: async (id: string) => hashes[id] ?? hex(0xbb),
    simulate: async () => {
      throw new Error('no simulation expected');
    },
    server: {
      getLedgerEntries: async (...keys: xdr.LedgerKey[]) => ({ entries: keys.filter((key) => live.has(idOf(key))).map((key) => ({ key, liveUntilLedgerSeq: live.get(idOf(key)) })) }),
    },
    send: async (_source: unknown, _op: unknown, options: { footprint?: xdr.LedgerKey[] }) => {
      sentKeys.push(options.footprint ?? []);
      for (const key of options.footprint ?? []) live.set(idOf(key), ledger + 87 * DAY);
      return { hash: 'h' };
    },
  } as unknown as Chain;
  const payer = Keypair.random();
  const everything = [instanceKey(policy), codeKey(Buffer.from(hex(0xaa), 'hex')), instanceKey(blendFactory), instanceKey(contractId(61)), instanceKey(contractId(62)), codeKey(Buffer.from(hex(0xbb), 'hex')), instanceKey(reflector)];
  // the shared wallet code and the passkey verifier are also read; give them plenty of days
  const rest = [codeKey(Buffer.from('c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1', 'hex')), instanceKey('CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F')];
  const give = (ours: number, others: number, reflectorDays: number | undefined): void => {
    live.clear();
    for (const key of everything) setDays(key, others);
    for (const key of rest) setDays(key, others);
    setDays(instanceKey(policy), ours);
    setDays(codeKey(Buffer.from(hex(0xaa), 'hex')), ours);
    setDays(instanceKey(reflector), reflectorDays);
  };

  // our own entries are due (10 days), Reflector has 20 days: it is reported, and only our two entries are written
  give(10, 100, 20);
  const options = { minDays: 40, extendDays: 87, dry: false };
  const result = await keepAlive(stub, manifest, payer, [], options);
  assert.equal(result.extended, 2);
  assert.deepEqual(sentKeys.flat().map(idOf).sort(), [instanceKey(policy), codeKey(Buffer.from(hex(0xaa), 'hex'))].map(idOf).sort(), 'only our own instance and our own code are written');
  assert.equal(result.externalLow.length, 1);
  assert.match(result.externalLow[0]?.label ?? '', /Reflector testnet feed instance/);

  // an entry of others that is missing counts as low
  sentKeys.length = 0;
  give(100, 100, undefined);
  const missing = await keepAlive(stub, manifest, payer, [], options);
  assert.equal(missing.externalLow.length, 1);
  assert.equal(sentKeys.length, 0, 'nothing of ours is due, so nothing is written');

  // everything of others at 31 days or more: no report, and the run would not fail
  give(100, 31, 31);
  assert.equal((await keepAlive(stub, manifest, payer, [], options)).externalLow.length, 0);

  // a dry run reports the same and writes nothing
  give(10, 100, 5);
  sentKeys.length = 0;
  const dry = await keepAlive(stub, manifest, payer, [], { ...options, dry: true });
  assert.equal(dry.externalLow.length, 1);
  assert.equal(sentKeys.length, 0);
});

test('keeper (revised D3): the threshold is a strict less-than on days left', () => {
  const key = instanceKey(contractId(5));
  const ledger = 1_000_000;
  const DAY = 17_280;
  const reading = (days: number | undefined, external = true) => ({ label: 'x', key, external, liveUntil: days === undefined ? undefined : ledger + days * DAY });
  assert.equal(externalBelow([reading(29.9)], ledger, 30).length, 1);
  assert.equal(externalBelow([reading(30)], ledger, 30).length, 0);
  assert.equal(externalBelow([reading(undefined)], ledger, 30).length, 1);
  assert.equal(externalBelow([reading(1, false)], ledger, 30).length, 0, 'an entry of ours is never reported here');
});

test('setup (review 1): a pool an earlier run made is never reactivated once it left Active or setup', () => {
  assert.equal(refusesReactivation(0), false);
  assert.equal(refusesReactivation(6), false);
  for (const status of [1, 2, 3, 4, 5]) assert.equal(refusesReactivation(status), true, `status ${status}`);
});

test('keeper writes (review 2 and 3): the network\'s XLM contract and a stranger\'s wallet are not ours; a check wallet of the manifest is', () => {
  const manifest = stack2Manifest();
  const xlm = Asset.native().contractId(Networks.TESTNET);
  (manifest.practice as NonNullable<Manifest['practice']>).assets['XLM'] = xlm;
  const mine = contractId(81);
  const stranger = contractId(82);
  (manifest.stack2 as NonNullable<Manifest['stack2']>).pools[0]!.checkWallet = { id: mine, armedRule: 1 };
  const wallets = ownWallets(manifest, [{ account: mine, rule: 1 }, { account: stranger, rule: 1 }]);
  assert.deepEqual(wallets.map((wallet) => wallet.account), [mine]);
  const ids = ownIds(manifest, wallets);
  assert.equal(ids.has(xlm), false);
  assert.equal(ids.has(mine), true);
  assert.equal(ids.has(stranger), false);
  assert.equal(ids.has(tokens.QUSD), true, 'Stack 1 practice assets issued by the operator are still ours');
});

test('verify-wasm (review 5): a Stack 2 that is not practice only, or whose comet is not ours, fails', () => {
  const manifest = stack2Manifest();
  const real = structuredClone(manifest);
  (real.stack2 as NonNullable<Manifest['stack2']>).tokens['PBLND'] = contractId(99);
  assert.match(findStack2Problems(real, built, observedFor(real)).map((p) => p.what).join('\n'), /token PBLND: the contract of the asset PBLND issued by the operator/);
  const foreignComet = observedFor(manifest);
  foreignComet.comet = { isOurs: false, tokens: [contractId(1), contractId(2)], controller: ADMIN };
  const text = findStack2Problems(manifest, built, foreignComet).map((p) => p.what).join('\n');
  assert.match(text, /made by our own comet factory/);
  assert.match(text, /holds PBLND and PUSDC and nothing else/);
  assert.match(text, /controller revoked/);
  const noRun = structuredClone(manifest);
  (noRun.stack2 as NonNullable<Manifest['stack2']>).run = 9;
  assert.match(findStack2Problems(noRun, built, observedFor(noRun)).map((p) => p.what).join('\n'), /default run has no pool/);
});

test('chain.send (review 4): an archived entry that is not ours is not restored by a send that was given a filter', async () => {
  let sent = 0;
  const foreign = instanceKey(contractId(3));
  const server = {
    getAccount: async (address: string) => new Account(address, '5'),
    simulateTransaction: async () => ({ _parsed: true, id: 'x', latestLedger: 1, events: [], transactionData: new SorobanDataBuilder(), minResourceFee: '100', restorePreamble: { minResourceFee: '100', transactionData: new SorobanDataBuilder().setReadWrite([foreign]) }, result: { auth: [], retval: nativeToScVal(1, { type: 'u32' }) } }),
    sendTransaction: async () => {
      sent += 1;
      return { status: 'PENDING', hash: 'h' };
    },
    pollTransaction: async () => ({ status: 'SUCCESS' }),
  };
  const chain = new Chain({ passphrase: Networks.TESTNET, rpcUrl: 'https://rpc.invalid' } as Network);
  Object.defineProperty(chain, 'server', { value: server });
  const op = Operation.invokeContractFunction({ contract: contractId(4), function: 'observe', args: [] });
  await assert.rejects(chain.send(Keypair.random(), op, { allowRestore: (key) => isOwnKey(key, new Set([contractId(4)]), new Set()) }), /not ours/);
  assert.equal(sent, 0);
});
