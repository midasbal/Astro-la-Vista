import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Address, Asset, Keypair, Operation, xdr } from '@stellar/stellar-sdk';
import { ExitTicket, FEE_CEILING, capFor, ceilingFor, restoreOnly, standardRestore } from '../src/chain.ts';
import { KNOWN, testnetNetwork } from '../src/network.ts';
import { Chain } from '../src/chain.ts';
import { FailedOnChain, UserError } from '../src/errors.ts';
import { countingSource, fakeChain } from './fake.ts';

const op = (): xdr.Operation => Operation.invokeContractFunction({ contract: 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU', function: 'f', args: [] });

test('a fake chain sends once and signs once', async () => {
  const { chain, calls } = fakeChain({});
  const tx = await chain.send(countingSource(calls), op(), { label: 'x' });
  assert.equal(tx.hash, 'h1');
  assert.deepEqual([calls.simulations, calls.sends, calls.signs], [1, 1, 1]);
});

test('a bad sequence number retries: simulated, signed and sent again after a pause', async () => {
  const { chain, calls } = fakeChain({ sends: ['badseq', 'try-again', 'ok'] });
  const tx = await chain.send(countingSource(calls), op());
  assert.equal(tx.hash, 'h3');
  assert.deepEqual([calls.simulations, calls.sends, calls.signs, calls.pauses.length], [3, 3, 3, 2]);
});

test('a failure on chain after a clean simulation is simulated again by default', async () => {
  const { chain, calls } = fakeChain({ polls: ['FAILED', 'SUCCESS'] });
  const tx = await chain.send(countingSource(calls), op());
  assert.equal(tx.hash, 'h2');
  assert.deepEqual([calls.simulations, calls.sends], [2, 2]);
});

test('with retryOnChainFailure off, the failure is thrown so the caller can sign again', async () => {
  const { chain, calls } = fakeChain({ polls: ['FAILED'] });
  await assert.rejects(chain.send(countingSource(calls), op(), { retryOnChainFailure: false }), (error) => error instanceof FailedOnChain && error.hash === 'h1');
  assert.deepEqual([calls.simulations, calls.sends], [1, 1]);
});

test('a fee above the flow ceiling stops before anything is signed or sent', async () => {
  const { chain, calls } = fakeChain({ minResourceFee: '3000000' });
  await assert.rejects(chain.send(countingSource(calls), op(), { flow: 'observation', label: 'observe' }), (error) => error instanceof UserError && /above the cap of 2000000/.test(error.message));
  assert.deepEqual([calls.signs, calls.sends], [0, 0]);
});

const HELPER_CALL = (): xdr.Operation => op();
const TICKET = (verdict = 0, fn = 'f', args: xdr.ScVal[] = []): ExitTicket => ExitTicket.accept(verdict, 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU', fn, args);

test('a caller cannot raise a ceiling with maxFee; only a ticket for this very call raises the exit ceiling', async () => {
  for (const [flow, ticket, fee, passes] of [
    ['observation', undefined, '3000000', false],
    ['arming', undefined, '13000000', false],
    ['arming', undefined, '5000000', true],
    ['exit', undefined, '3000000', false],
    ['exit', TICKET(), '3000000', true],
    ['exit', TICKET(), '210000000', false],
    // a ticket for another function or other arguments buys nothing
    ['exit', TICKET(0, 'other'), '3000000', false],
    ['exit', TICKET(0, 'f', [xdr.ScVal.scvU32(1)]), '3000000', false],
    // a ticket only matters for an exit
    ['arming', TICKET(), '13000000', false],
  ] as const) {
    const { chain, calls } = fakeChain({ minResourceFee: fee });
    const run = chain.send(countingSource(calls), HELPER_CALL(), { flow, ...(ticket ? { ticket } : {}), maxFee: 1_000_000_000 });
    if (passes) await run;
    else await assert.rejects(run, UserError);
    assert.equal(calls.signs, passes ? 1 : 0, `${flow} ${String(ticket?.key)} ${fee}`);
  }
});

test('a ticket can only be made from a verdict of 0', () => {
  for (const verdict of [1, 2, 10, -1, NaN]) assert.throws(() => TICKET(verdict), UserError);
});

test('a cap that is not a usable number, or a flow that is not known, is refused and never means "no ceiling"', async () => {
  for (const maxFee of [NaN, -1, Infinity]) {
    assert.throws(() => capFor({ flow: 'observation', maxFee }), UserError);
    assert.throws(() => capFor({ maxFee }), UserError);
  }
  assert.throws(() => ceilingFor('nonsense' as never), UserError);
  assert.throws(() => capFor({ flow: undefined as never, maxFee: NaN }), UserError);
  const { chain, calls } = fakeChain({ minResourceFee: '90000000' });
  await assert.rejects(chain.send(countingSource(calls), op(), { flow: 'observation', maxFee: NaN }), UserError);
  await assert.rejects(chain.send(countingSource(calls), op(), { flow: 'bogus' as never }), UserError);
  assert.deepEqual([calls.signs, calls.sends], [0, 0]);
  assert.equal(capFor({ flow: 'observation', maxFee: 500 }), 500);
  assert.equal(capFor({}), 50_000_000);
});

test('ceilings are the recorded ones', () => {
  assert.deepEqual({ ...FEE_CEILING }, { arming: 12_000_000, observation: 2_000_000, exit: 2_000_000, basic: 2_000_000, exitAfterVerdict: 200_000_000 });
  assert.equal(ceilingFor('arming'), 12_000_000);
  assert.equal(ceilingFor('observation'), 2_000_000);
  assert.equal(ceilingFor('exit'), 2_000_000);
  assert.equal(ceilingFor('exit', 0), 200_000_000);
  assert.equal(ceilingFor('exit', 10), 2_000_000);
  assert.equal(ceilingFor('exit', undefined), 2_000_000);
  assert.equal(ceilingFor('arming', 0), 12_000_000);
});

const key = (id: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }));

const OURS = Keypair.random().publicKey() && 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU';
const THEIRS = 'CBGSFY6NR5TSCQJH5EGVMCFTHLZBCAO7YPIW426WSD46V3TESPA3U6DI';

test('restoreOnly allows our entries and refuses everything else, including entry kinds it does not know', () => {
  const allow = restoreOnly([OURS], ['aa'.repeat(32)]);
  assert.equal(allow(key(OURS)), true);
  assert.equal(allow(key(THEIRS)), false);
  assert.equal(allow(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from('aa'.repeat(32), 'hex') }))), true);
  assert.equal(allow(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from('bb'.repeat(32), 'hex') }))), false);
});

test('an archived entry that is not ours is not restored: the call stops with nothing sent', async () => {
  const { chain, calls } = fakeChain({ restoreKeys: [key(THEIRS)] });
  await assert.rejects(chain.send(countingSource(calls), op(), { allowRestore: restoreOnly([OURS]), label: 'call' }), (error) => error instanceof UserError && /not ours/.test(error.message));
  assert.deepEqual([calls.signs, calls.sends], [0, 0]);
});

test('an archived entry of ours is restored first, then the call goes through', async () => {
  const { chain, calls } = fakeChain({ restoreKeys: [key(OURS)] });
  const tx = await chain.send(countingSource(calls), op(), { allowRestore: restoreOnly([OURS]) });
  // one restore transaction and then the call itself
  assert.deepEqual([calls.sends, calls.signs], [2, 2]);
  assert.equal(tx.hash, 'h2');
});

test('a read works for an address that has no account yet', async () => {
  const { chain } = fakeChain({ noAccount: true });
  const sim = await chain.simulate(Keypair.random().publicKey(), op());
  assert.ok('transactionData' in sim);
});

test('a flow with a ceiling restores nothing unless the caller names what is ours', async () => {
  const { chain, calls } = fakeChain({ restoreKeys: [key(OURS)] });
  await assert.rejects(chain.send(countingSource(calls), op(), { flow: 'observation' }), (error) => error instanceof UserError && /not ours/.test(error.message));
  assert.deepEqual([calls.signs, calls.sends], [0, 0]);
  const again = fakeChain({ restoreKeys: [key(OURS)] });
  await again.chain.send(countingSource(again.calls), op(), { flow: 'arming', allowRestore: restoreOnly([OURS]) });
  assert.equal(again.calls.sends, 2);
});

test('the restore itself is capped like the call: a dear restore stops before it is signed', async () => {
  const { chain, calls } = fakeChain({ restoreKeys: [key(OURS)], restoreFee: '40000000' });
  await assert.rejects(chain.send(countingSource(calls), op(), { flow: 'observation', allowRestore: restoreOnly([OURS]) }), (error) => error instanceof UserError && /Restoring would cost/.test(error.message));
  assert.deepEqual([calls.signs, calls.sends], [0, 0]);
});

test('a source can refuse an operation before anything is signed', async () => {
  const { chain, calls } = fakeChain({});
  const source = { ...countingSource(calls), approve: () => { throw new UserError('not for this source'); } };
  await assert.rejects(chain.send(source, op(), { flow: 'basic' }), /not for this source/);
  assert.deepEqual([calls.signs, calls.sends], [0, 0]);
});

test('the basic flow has its own ceiling and the standard restore list names the shared account code', () => {
  assert.equal(ceilingFor('basic'), 2_000_000);
  assert.equal(capFor({ flow: 'basic', maxFee: 99_000_000 }), 2_000_000);
  const allow = standardRestore([OURS]);
  const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(KNOWN.accountWasmHash, 'hex') }));
  const other = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 7) }));
  assert.equal(allow(code), true);
  assert.equal(allow(other), false);
  assert.equal(allow(key(OURS)), true);
  assert.equal(allow(key(THEIRS)), false);
});

test('a source that restricts what it signs is refused for classic operations and for any operation that is not a contract call', async () => {
  const { chain, calls } = fakeChain({});
  const restricted = { ...countingSource(calls), approve: () => undefined };
  await assert.rejects(chain.sendClassic(restricted, [Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' })], 'pay'), /only signs contract calls/);
  await assert.rejects(chain.send(restricted, Operation.extendFootprintTtl({ extendTo: 100 }), { flow: 'basic' }), /only signs contract calls/);
  assert.equal(calls.signs, 0);
});

test('only a missing account reads as "no account"; any other error from the server is not mistaken for one', async () => {
  const mk = (error: Error) => new Chain(testnetNetwork(), { server: { getAccountEntry: async () => { throw error; } } as never });
  assert.equal(await mk(new Error('Account not found: GABC')).xlmBalance('GABC'), undefined);
  await assert.rejects(mk(new Error('network down')).xlmBalance('GABC'), /network down/);
});

test('friendbot is not asked again for an account that already exists, and a failed request is retried', async () => {
  let fetches = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async () => { fetches += 1; throw new TypeError('offline'); }) as typeof fetch;
  try {
    const exists = new Chain(testnetNetwork(), { server: { getAccountEntry: async () => ({ balance: '100000000' }) } as never, pause: async () => undefined });
    await exists.friendbot('GABC');
    assert.equal(fetches, 1);
    fetches = 0;
    const missing = new Chain(testnetNetwork(), { server: { getAccountEntry: async () => { throw new Error('Account not found'); } } as never, pause: async () => undefined });
    await assert.rejects(missing.friendbot('GABC'), /funding service said no/);
    assert.equal(fetches, 4);
  } finally {
    globalThis.fetch = real;
  }
});

test('read is one simulation with no account lookup, and matches view on the same answer', async () => {
  const { chain, calls } = fakeChain({});
  let lookups = 0;
  const server = chain.server as unknown as { getAccount: (a: string) => Promise<unknown> };
  const original = server.getAccount;
  server.getAccount = async (address: string) => {
    lookups += 1;
    return original(address);
  };
  const viaRead = await chain.read('CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU', 'alarm');
  assert.deepEqual([calls.simulations, lookups], [1, 0]);
  const viaView = await chain.view('GDHAIQG7NOPEWMNFGE3JG3WISL5LI5LBUOQHMJV3FDVLFUKJ5QSEMN27', 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU', 'alarm');
  assert.deepEqual(viaRead, viaView);
  assert.deepEqual([calls.simulations, lookups], [2, 1]);
});

test('onSent is told the hash once the network has accepted the transaction, before it is waited for', async () => {
  const { chain, calls } = fakeChain({});
  const seen: Array<[string, number]> = [];
  await chain.send(countingSource(calls), op(), { onSent: (hash) => seen.push([hash, calls.polls]) });
  assert.deepEqual(seen, [['h1', 0]]);
});

test('onSigned is told each transaction before it is submitted, and onUnsent when the node did not take it', async () => {
  const { chain, calls } = fakeChain({ sends: ['try-again', 'badseq', 'ok'] });
  const order: string[] = [];
  await chain.send(countingSource(calls), op(), {
    onSigned: (hash) => order.push(`signed ${hash.length} hex digits, sends so far ${calls.sends}`),
    onUnsent: () => order.push('unsent'),
    onSent: () => order.push('sent'),
  });
  assert.deepEqual(order, ['signed 64 hex digits, sends so far 0', 'unsent', 'signed 64 hex digits, sends so far 1', 'unsent', 'signed 64 hex digits, sends so far 2', 'sent']);
});
