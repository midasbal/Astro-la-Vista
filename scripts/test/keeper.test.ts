import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Account, Address, Keypair, Networks, Operation, SorobanDataBuilder, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { Chain, SimulationError } from '../lib/chain.ts';
import type { Network } from '../lib/config.ts';
import { cursorLedger, loadState, mergeWallets, saveState, scanArmedEvents, stateDir, statePath } from '../lib/keeper-state.ts';
import type { KeeperState } from '../lib/keeper-state.ts';
import { UserError } from '../lib/log.ts';
import { repoRoot } from '../lib/paths.ts';
import { DEFAULT_MIN_GAP, observationDue, observePools, restoreArchived } from '../keeper.ts';
import { KEEPER_TIMING } from '@astro/chain';
import { newTally } from '../lib/keeper-summary.ts';
import { fundBackstop, percentApart, swapToPrice } from '../setup-practice.ts';
import { isOwnKey, option, ownCode, ownIds } from '../ttl-keeper.ts';
import { ensureKey, loadSecretJson, saveSecretJson } from '../lib/keys.ts';
import { emptyManifest, readManifest, writeManifest } from '../lib/manifest.ts';
import type { Manifest } from '../lib/manifest.ts';

const POLICY = 'CPOLICY';
const POOL = StrKey.encodeContract(Buffer.alloc(32, 7));
const dir = (): string => mkdtempSync(join(tmpdir(), 'keeper-'));

test('keeper state: lives outside the repository and outside the secrets directory', () => {
  assert.throws(() => stateDir({ KEEPER_STATE_DIR: join(repoRoot, 'state') }, '/somewhere/secrets'), UserError);
  assert.throws(() => stateDir({ KEEPER_STATE_DIR: repoRoot }, '/somewhere/secrets'), UserError);
  assert.throws(() => stateDir({ KEEPER_STATE_DIR: '/somewhere/secrets/state' }, '/somewhere/secrets'), UserError);
  assert.equal(stateDir({ KEEPER_STATE_DIR: '/somewhere/else/state' }, '/somewhere/secrets'), '/somewhere/else/state');
});

test('keeper state: saved with mode 600 in a mode 700 directory, atomically, and read back', () => {
  const where = join(dir(), 'astro-state');
  const state: KeeperState = { version: 1, policy: POLICY, fromLedger: 7, wallets: [{ account: 'CA', rule: 2, seenAtLedger: 5 }] };
  saveState(where, state);
  assert.equal(statSync(where).mode & 0o777, 0o700);
  assert.equal(statSync(statePath(where)).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(where), ['keeper-wallets.json']);
  assert.deepEqual(loadState(where, POLICY), state);
});

test('keeper state: a list for another policy is ignored, a missing one is none, and a changeable or corrupt one is refused', () => {
  const where = dir();
  assert.equal(loadState(where, POLICY), undefined);
  saveState(where, { version: 1, policy: POLICY, fromLedger: 1, wallets: [] });
  assert.equal(loadState(where, 'COTHER'), undefined);
  chmodSync(statePath(where), 0o666);
  assert.throws(() => loadState(where, POLICY), /others can change it/);
  chmodSync(statePath(where), 0o600);
  writeFileSync(statePath(where), '{ not json, hunter2');
  chmodSync(statePath(where), 0o600);
  assert.throws(
    () => loadState(where, POLICY),
    (error: Error) => error instanceof UserError && !error.message.includes('hunter2'),
  );
});

test('keeper state: merging keeps the older sighting, drops nothing and sorts', () => {
  const merged = mergeWallets(
    [{ account: 'CB', rule: 1, seenAtLedger: 10 }],
    [
      { account: 'CA', rule: 3, seenAtLedger: 4 },
      { account: 'CB', rule: 1, seenAtLedger: 99 },
      { account: 'CB', rule: 1, seenAtLedger: 3 },
    ],
  );
  assert.deepEqual(merged, [
    { account: 'CA', rule: 3, seenAtLedger: 4 },
    { account: 'CB', rule: 1, seenAtLedger: 3 },
  ]);
});

test('keeper state: a cursor stands at the ledger in its high bits', () => {
  assert.equal(cursorLedger(`${BigInt(6_180_705) << 32n}-4294967295`), 6_180_705);
  assert.equal(cursorLedger('not a cursor'), 0);
});

const armedEvent = (account: string, rule: number, ledger: number) => ({
  ledger,
  topic: [nativeToScVal('armed', { type: 'symbol' }), nativeToScVal(account, { type: 'string' }), nativeToScVal(rule, { type: 'u32' })],
});
const cursorAt = (ledger: number): string => `${(BigInt(ledger) << 32n).toString().padStart(19, '0')}-4294967295`;

/** An RPC that answers empty pages while it scans, as the real one does, and has the events on the last page. */
function pagedRpc(events: ReturnType<typeof armedEvent>[], latest: number, oldest: number, step: number) {
  const calls: unknown[] = [];
  return {
    calls,
    chain: {
      latestLedger: async () => latest,
      server: {
        getHealth: async () => ({ oldestLedger: oldest }),
        getEvents: async (request: { startLedger?: number; cursor?: string }) => {
          calls.push(request);
          const from = request.cursor ? cursorLedger(request.cursor) : (request.startLedger as number);
          const to = Math.min(from + step, latest);
          const here = events.filter((event) => event.ledger >= from && event.ledger < to);
          return { events: here, cursor: cursorAt(to), latestLedger: latest };
        },
      },
    },
  };
}

test('keeper events: empty pages while the RPC scans do not end the scan (a single short page used to)', async () => {
  const { chain, calls } = pagedRpc([armedEvent('CWALLET', 2, 6_180_705)], 6_180_728, 6_059_769, 10_000);
  const scan = await scanArmedEvents(chain as never, POLICY, 0);
  assert.deepEqual(scan.wallets, [{ account: 'CWALLET', rule: 2, seenAtLedger: 6_180_705 }]);
  assert.equal(scan.throughLedger, 6_180_728);
  assert.ok(calls.length > 10, 'it paged through the whole window');
});

test('keeper events: a scan starts after the ledger already covered, and not at the very edge of the window', async () => {
  const first = pagedRpc([], 1_000_000, 900_000, 10_000);
  await scanArmedEvents(first.chain as never, POLICY, 0);
  assert.ok(((first.calls[0] as { startLedger: number }).startLedger) > 900_000, 'inside the window');
  const later = pagedRpc([], 1_000_000, 900_000, 10_000);
  await scanArmedEvents(later.chain as never, POLICY, 995_000);
  assert.equal((later.calls[0] as { startLedger: number }).startLedger, 995_001);
  const nothing = pagedRpc([], 1_000_000, 900_000, 10_000);
  const none = await scanArmedEvents(nothing.chain as never, POLICY, 1_000_000);
  assert.deepEqual(none, { wallets: [], throughLedger: 1_000_000 });
  assert.equal(nothing.calls.length, 0);
});

test('keeper events: a cursor that stops moving ends the scan', async () => {
  let calls = 0;
  const chain = {
    latestLedger: async () => 2_000_000,
    server: {
      getHealth: async () => ({ oldestLedger: 1 }),
      getEvents: async () => {
        calls += 1;
        return { events: [], cursor: cursorAt(10), latestLedger: 2_000_000 };
      },
    },
  };
  const scan = await scanArmedEvents(chain as never, POLICY, 0);
  assert.equal(calls, 2);
  assert.equal(scan.throughLedger, 2_000_000);
});

test('keeper: a reserve is observed when never observed, old enough, or forced', () => {
  assert.equal(observationDue(undefined, 1000, 600, false), true);
  assert.equal(observationDue(500, 1000, 600, false), false);
  assert.equal(observationDue(400, 1000, 600, false), true);
  assert.equal(observationDue(999, 1000, 600, true), true);
});

const operation = Operation.invokeContractFunction({ contract: 'CA6XDZWWOX5RAMVU6NUHL3N2D4EEXUZPQDDWCSVNOEZH6XVGJ7MWOSPX', function: 'config', args: [] });

test('keeper restore: an archived entry is restored by a restore transaction before the read goes on', async () => {
  const sent: { operations: { type: string }[] }[] = [];
  const server = {
    getAccount: async (address: string) => new Account(address, '5'),
    simulateTransaction: async () => ({
      id: 'x',
      latestLedger: 1,
      events: [],
      transactionData: new SorobanDataBuilder(),
      minResourceFee: '100',
      restorePreamble: { minResourceFee: '1000', transactionData: new SorobanDataBuilder() },
    }),
    sendTransaction: async (tx: { operations: { type: string }[] }) => {
      sent.push(tx);
      return { status: 'PENDING', hash: 'restorehash' };
    },
    pollTransaction: async () => ({ status: 'SUCCESS' }),
  };
  const chain = new Chain({ passphrase: Networks.TESTNET, rpcUrl: 'https://rpc.invalid' } as Network);
  Object.defineProperty(chain, 'server', { value: server });
  const result = await chain.restoreIfNeeded(Keypair.random(), operation);
  assert.deepEqual(result, { restored: true, hash: 'restorehash' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.operations[0]?.type, 'restoreFootprint');
});

test('keeper restore: nothing archived sends nothing', async () => {
  let sent = 0;
  const server = {
    getAccount: async (address: string) => new Account(address, '5'),
    simulateTransaction: async () => ({ id: 'x', latestLedger: 1, events: [], transactionData: new SorobanDataBuilder(), minResourceFee: '100' }),
    sendTransaction: async () => {
      sent += 1;
      return { status: 'PENDING', hash: 'h' };
    },
  };
  const chain = new Chain({ passphrase: Networks.TESTNET, rpcUrl: 'https://rpc.invalid' } as Network);
  Object.defineProperty(chain, 'server', { value: server });
  assert.deepEqual(await chain.restoreIfNeeded(Keypair.random(), operation), { restored: false });
  assert.equal(sent, 0);
});

test('keeper restore: it restores for every read that needs it and skips a read that fails for another reason', async () => {
  const read = (fn: string) => ({ label: fn, op: Operation.invokeContractFunction({ contract: 'CA6XDZWWOX5RAMVU6NUHL3N2D4EEXUZPQDDWCSVNOEZH6XVGJ7MWOSPX', function: fn, args: [] }) });
  const reads = [read('config'), read('reading'), read('alarm'), read('reading2')];
  const labelOf = new Map(reads.map((item) => [item.op, item.label]));
  const asked: string[] = [];
  const chain = {
    restoreIfNeeded: async (_payer: Keypair, op: xdr.Operation) => {
      const label = labelOf.get(op) as string;
      asked.push(label);
      if (label.startsWith('reading')) return { restored: true, hash: `h-${asked.length}` };
      if (label === 'alarm') throw new SimulationError('Error(Contract, #4)');
      return { restored: false };
    },
  };
  const restored = await restoreArchived(chain as never, Keypair.random(), reads);
  assert.deepEqual(restored.map((item) => item.label), ['reading', 'reading2']);
  assert.deepEqual(asked, ['config', 'reading', 'alarm', 'reading2']);
});

test('setup: the swap that moves the market to a price is computed on the right side and lands within a hair of the target', () => {
  const ONE = 10_000_000n;
  const SCALE = 100_000_000_000_000n;
  // seeded one unit deep at about 1.0, target 2.4034
  const up = swapToPrice(ONE, ONE, (24_034n * SCALE) / 10_000n);
  assert.equal(up.sellQuote, true);
  const quoteAfter = ONE + up.amount;
  const tokenAfter = (ONE * ONE) / quoteAfter;
  const priceAfter = (quoteAfter * SCALE) / tokenAfter;
  assert.ok(percentApart(priceAfter, (24_034n * SCALE) / 10_000n) < 1n);
  // and the other way
  const down = swapToPrice(ONE, 4n * ONE, SCALE);
  assert.equal(down.sellQuote, false);
  assert.ok(down.amount > 0n);
  assert.equal(percentApart(110n, 100n), 10n);
  assert.equal(percentApart(90n, 100n), 10n);
});

test('setup: an account that already had its one faucet allocation is never sent to the faucet again', async () => {
  const account = Keypair.random();
  let faucetCalls = 0;
  const chain = {
    network: { faucetUrl: 'http://faucet.invalid', passphrase: Networks.TESTNET },
    server: {
      sendTransaction: async () => {
        faucetCalls += 1;
      },
    },
    view: async (_viewer: string, _contract: string, fn: string) => {
      if (fn === 'backstop_token') return 'CCOMET';
      if (fn === 'user_balance') return { shares: 0n };
      if (fn === 'balance') return 0n;
      if (fn === 'get_tokens') return [];
      throw new Error(`unexpected ${fn}`);
    },
  } as unknown as Chain;
  await assert.rejects(
    fundBackstop(chain, account, POOL, [account.publicKey()]),
    (error: Error) => error instanceof UserError && /already had its one faucet allocation/.test(error.message),
  );
  assert.equal(faucetCalls, 0);
});

test('setup: an account that already backs the pool is left alone and asks for nothing', async () => {
  const account = Keypair.random();
  const chain = {
    view: async (_viewer: string, _contract: string, fn: string) => (fn === 'backstop_token' ? 'CCOMET' : { shares: 5n }),
  } as unknown as Chain;
  assert.deepEqual(await fundBackstop(chain, account, POOL, []), { account: account.publicKey(), allocated: false });
});

/** A server whose simulations succeed and whose transactions end as the script says, one outcome per send. */
function scriptedServer(outcomes: string[]) {
  let sends = 0;
  return {
    get sends() {
      return sends;
    },
    getAccount: async (address: string) => new Account(address, '5'),
    simulateTransaction: async () => ({
      _parsed: true,
      id: 'x',
      latestLedger: 1,
      events: [],
      transactionData: new SorobanDataBuilder(),
      minResourceFee: '1000',
      result: { auth: [], retval: nativeToScVal(1, { type: 'u32' }) },
    }),
    sendTransaction: async () => {
      sends += 1;
      return { status: 'PENDING', hash: `h${sends}` };
    },
    pollTransaction: async () => ({ status: outcomes[sends - 1], ledger: 7, returnValue: undefined }),
  };
}

test('chain.send: a transaction that simulated cleanly and then failed on chain is simulated and sent again', async () => {
  const server = scriptedServer(['FAILED', 'SUCCESS']);
  const chain = new Chain({ passphrase: Networks.TESTNET, rpcUrl: 'https://rpc.invalid' } as Network);
  Object.defineProperty(chain, 'server', { value: server });
  const result = await chain.send(Keypair.random(), operation, { quiet: true });
  assert.equal(result.hash, 'h2');
  assert.equal(server.sends, 2);
});

test('chain.send: a transaction that keeps failing stops after three sends and says so', async () => {
  const server = scriptedServer(['FAILED', 'FAILED', 'FAILED', 'FAILED']);
  const chain = new Chain({ passphrase: Networks.TESTNET, rpcUrl: 'https://rpc.invalid' } as Network);
  Object.defineProperty(chain, 'server', { value: server });
  await assert.rejects(chain.send(Keypair.random(), operation, { label: 'thing', quiet: true }), /thing FAILED \(h3\)/);
  assert.equal(server.sends, 3);
});

test('chain.send: a fee above the ceiling is refused with what the transaction needs, and nothing is sent', async () => {
  const server = scriptedServer(['SUCCESS']);
  const chain = new Chain({ passphrase: Networks.TESTNET, rpcUrl: 'https://rpc.invalid' } as Network);
  Object.defineProperty(chain, 'server', { value: server });
  await assert.rejects(chain.send(Keypair.random(), operation, { label: 'arm', maxFee: 10, quiet: true }), /arm would cost \d+ stroops, above the cap of 10 \(resource fee 1000; 0 instructions/);
  assert.equal(server.sends, 0);
});

const OWN = StrKey.encodeContract(Buffer.alloc(32, 1));
const THEIRS = StrKey.encodeContract(Buffer.alloc(32, 2));
const dataKey = (contract: string): xdr.LedgerKey => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(contract).toScAddress(), key: xdr.ScVal.scvSymbol('K'), durability: xdr.ContractDataDurability.persistent }));
const codeOf = (hash: Buffer): xdr.LedgerKey => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));

function manifestOf(): Manifest {
  const manifest = emptyManifest(Networks.TESTNET);
  manifest.contracts.exitPolicy = { id: OWN, wasmHash: 'aa'.repeat(32), wasmBytes: 1, deployedAtLedger: 1, tools: {} as never, constructorArgs: {} } as never;
  return manifest;
}

test('keeper writes: only entries of our own contracts and our own code count as ours', () => {
  const manifest = manifestOf();
  const ids = ownIds(manifest, [{ account: THEIRS }]);
  const code = ownCode(manifest);
  assert.equal(isOwnKey(dataKey(OWN), ids, code), true);
  assert.equal(isOwnKey(dataKey(THEIRS), ids, code), true, 'a wallet the keeper serves is ours');
  assert.equal(isOwnKey(dataKey(StrKey.encodeContract(Buffer.alloc(32, 3))), ids, code), false, 'Blend, Reflector and strangers are not');
  assert.equal(isOwnKey(codeOf(Buffer.alloc(32, 0xaa)), ids, code), true);
  assert.equal(isOwnKey(codeOf(Buffer.alloc(32, 0xbb)), ids, code), false, 'shared code is not ours');
});

test('keeper restore: an archived entry that is not ours is reported and not restored', async () => {
  let sent = 0;
  const preamble = (keys: xdr.LedgerKey[]) => ({
    minResourceFee: '100',
    transactionData: new SorobanDataBuilder().setReadWrite(keys),
  });
  const server = {
    getAccount: async (address: string) => new Account(address, '5'),
    simulateTransaction: async () => ({ _parsed: true, id: 'x', latestLedger: 1, events: [], transactionData: new SorobanDataBuilder(), minResourceFee: '100', restorePreamble: preamble([dataKey(THEIRS)]), result: { auth: [], retval: nativeToScVal(1, { type: 'u32' }) } }),
    sendTransaction: async () => {
      sent += 1;
      return { status: 'PENDING', hash: 'h' };
    },
    pollTransaction: async () => ({ status: 'SUCCESS' }),
  };
  const chain = new Chain({ passphrase: Networks.TESTNET, rpcUrl: 'https://rpc.invalid' } as Network);
  Object.defineProperty(chain, 'server', { value: server });
  const result = await chain.restoreIfNeeded(Keypair.random(), operation, { allow: (key) => isOwnKey(key, new Set([OWN]), new Set()) });
  assert.deepEqual(result, { restored: false, skipped: 1 });
  assert.equal(sent, 0);
});

test('options: a missing or non-numeric value stops the run instead of becoming NaN', () => {
  assert.equal(option(['--min-gap', '5'], '--min-gap', 600), 5);
  assert.equal(option([], '--min-gap', 600), 600);
  assert.throws(() => option(['--min-gap'], '--min-gap', 600), UserError);
  assert.throws(() => option(['--min-gap', 'x'], '--min-gap', 600), UserError);
});

test('keeper events: a node that is behind does not make the scan claim ledgers it has not read', async () => {
  const chain = {
    latestLedger: async () => 2_000_000,
    server: { getHealth: async () => ({ oldestLedger: 1 }), getEvents: async () => ({ events: [], cursor: cursorAt(10), latestLedger: 1_990_000 }) },
  };
  assert.equal((await scanArmedEvents(chain as never, POLICY, 0)).throughLedger, 1_990_000);
});

test('setup: the faucet allocation is recorded before the deposits, so a failed deposit cannot lead to a second allocation', async () => {
  const account = Keypair.random();
  const recorded: string[] = [];
  const chain = {
    network: { faucetUrl: 'http://faucet.invalid', passphrase: Networks.TESTNET },
    server: { sendTransaction: async () => ({ status: 'PENDING', hash: 'h' }), pollTransaction: async () => ({ status: 'SUCCESS' }), getAccount: async (a: string) => new Account(a, '1') },
    view: async (_v: string, _c: string, fn: string) => (fn === 'backstop_token' ? 'CCOMET' : fn === 'user_balance' ? { shares: 0n } : fn === 'balance' ? 0n : fn === 'get_tokens' ? [] : undefined),
    invoke: async () => {
      throw new UserError('deposit failed');
    },
  } as unknown as Chain;
  // the faucet itself is not reachable in a test: the script must stop there, with nothing recorded
  await assert.rejects(fundBackstop(chain, account, POOL, [], (who) => recorded.push(who)));
  assert.ok(recorded.length <= 1);
});

test('keys: an existing key is never overwritten, and a passkey file is written through a temporary file', () => {
  const where = join(dir(), 'secrets');
  const first = ensureKey(where, 'fee-payer');
  assert.equal(first.created, true);
  const again = ensureKey(where, 'fee-payer');
  assert.equal(again.created, false);
  assert.equal(again.keypair.publicKey(), first.keypair.publicKey());
  saveSecretJson(where, 'x-passkey.json', { a: 1 });
  assert.deepEqual(loadSecretJson(where, 'x-passkey.json'), { a: 1 });
  assert.equal((statSync(join(where, 'x-passkey.json')).mode & 0o777).toString(8), '600');
  assert.deepEqual(readdirSync(where).filter((name) => name.endsWith('.tmp')), []);
});

test('manifest: one of another network is refused, and a write leaves no temporary file', () => {
  const where = dir();
  const file = join(where, 'm.json');
  assert.equal(writeManifest(emptyManifest(Networks.TESTNET), file), true);
  assert.deepEqual(readdirSync(where), ['m.json']);
  assert.equal(readManifest(file, Networks.TESTNET)?.passphrase, Networks.TESTNET);
  assert.throws(() => readManifest(file, Networks.PUBLIC), /different network/);
});

test('keeper: the skip window is the shared one, and one reserve that cannot be observed does not leave the rest of the pass undone', async () => {
  assert.equal(DEFAULT_MIN_GAP, KEEPER_TIMING.skipWindow);
  const sent: string[] = [];
  const chain = {
    latestLedger: async () => 10_000,
    view: async () => ({ ledger: 1 }),
    invoke: async (_payer: Keypair, _observer: string, _fn: string, args: xdr.ScVal[]) => {
      const asset = Address.fromScVal(args[1] as xdr.ScVal).toString();
      if (sent.length === 0) {
        sent.push('failed');
        throw { code: -32603, message: 'could not query captive core' };
      }
      sent.push(asset);
      return { hash: 'h', instructions: 1, feeCharged: '100' };
    },
  };
  const pool = Address.contract(Buffer.alloc(32, 1)).toString();
  const assets = [Address.contract(Buffer.alloc(32, 2)).toString(), Address.contract(Buffer.alloc(32, 3)).toString()];
  const tally = newTally();
  const lines: string[] = [];
  const original = console.log;
  console.log = (line?: unknown) => void lines.push(String(line));
  try {
    const observer = Address.contract(Buffer.alloc(32, 4)).toString();
    const count = await observePools(chain as never, { name: 'Stack X', observer, pools: [{ id: pool }] } as never, Keypair.random(), new Map([[pool, assets]]), { dry: false, force: false, minGap: DEFAULT_MIN_GAP, allowRestore: () => false, tally });
    assert.equal(count, 1, 'the second reserve was still observed');
  } finally {
    console.log = original;
    process.exitCode = 0;
  }
  assert.equal(tally.failures, 1);
  assert.ok(lines.some((l) => /could not be observed: RPC error -32603: could not query captive core/.test(l)));
  assert.ok(!lines.some((l) => /\[object/.test(l)));
});

test('follower: the step limits stay far under the adapter\'s max deviation recorded in the practice configuration', async () => {
  const { FOLLOWER_LIMITS } = await import('@astro/chain');
  const { PRACTICE } = await import('../lib/config.ts');
  assert.equal(FOLLOWER_LIMITS.adapterLimitPercent, PRACTICE.maxDeviation['PRAC'], 'the limit the follower is built under is the one the adapter was given for PRAC');
  assert.equal(FOLLOWER_LIMITS.adapterLimitPercent, Math.min(PRACTICE.maxDeviation['PRAC'] as number, PRACTICE.maxDeviation['XLM'] as number), 'PRAC is the stricter of the two assets priced from the market');
  assert.ok(FOLLOWER_LIMITS.hardStepPercent * 10 <= FOLLOWER_LIMITS.adapterLimitPercent);
  assert.equal(PRACTICE.marketRoundSeconds, 60);
  // the health window cannot be wider than what the market answers: `prices` refuses more than MAX_RECORDS records (so MAX_RECORDS + 1 rounds)
  const { readFileSync } = await import('node:fs');
  const rust = readFileSync(new URL('../../contracts/practice-market/src/lib.rs', import.meta.url), 'utf8');
  const max = Number(/const MAX_RECORDS: u32 = (\d+);/.exec(rust)?.[1]);
  assert.ok(Number.isFinite(max));
  assert.ok(FOLLOWER_LIMITS.failRounds <= max + 1 && 16 <= max + 1);
});
