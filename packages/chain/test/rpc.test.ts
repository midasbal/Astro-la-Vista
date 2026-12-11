import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { rpc } from '@stellar/stellar-sdk';
import { DEFAULT_RPC_URLS, failover, isTransportFailure, rpcUrlsFrom } from '../src/rpc.ts';

const down = (): never => {
  throw new TypeError('fetch failed');
};

/** A fake endpoint: `reads` counts calls; `fail` makes every call fail in transit. */
function fake(name: string, behave: { fail?: boolean; known?: Set<string>; answerError?: boolean } = {}) {
  const calls: string[] = [];
  const server = {
    calls,
    getLatestLedger: async () => {
      calls.push('getLatestLedger');
      if (behave.fail) down();
      if (behave.answerError) throw { code: -32602, message: 'invalid params' };
      return { sequence: name === 'one' ? 100 : 200 };
    },
    getTransaction: async (hash: string) => {
      calls.push(`getTransaction ${hash.slice(0, 4)}`);
      if (behave.fail) down();
      return behave.known?.has(hash) ? { status: 'SUCCESS', latestLedger: 7, latestLedgerCloseTime: '1' } : { status: 'NOT_FOUND', latestLedger: 7, latestLedgerCloseTime: '1' };
    },
    sendTransaction: async (tx: { hash: () => Buffer }) => {
      calls.push('sendTransaction');
      if (behave.fail) down();
      return { status: 'PENDING', hash: tx.hash().toString('hex') };
    },
  };
  return server;
}

const tx = (byte: number) => ({ hash: () => Buffer.alloc(32, byte) });
const quick = { pause: async () => undefined };

test('a read that cannot reach the first endpoint lands on the second, and the first is tried last for a while', async () => {
  const a = fake('one', { fail: true });
  const b = fake('two');
  let t = 0;
  const seen: string[] = [];
  const server = failover([a, b] as unknown as rpc.Server[], ['a', 'b'], { now: () => t, ...quick, onFailover: (from) => seen.push(from) });
  assert.equal((await server.getLatestLedger()).sequence, 200);
  assert.deepEqual(a.calls, ['getLatestLedger']);
  assert.deepEqual(seen, ['a']);
  // the next read goes to the endpoint that worked first; 30 seconds later the primary is tried again
  await server.getLatestLedger();
  assert.equal(a.calls.length, 1);
  t = 31_000;
  await server.getLatestLedger();
  assert.equal(a.calls.length, 2);
});

test('an answer that says no is not retried elsewhere, and when every endpoint is out of reach the failure is raised after two sweeps', async () => {
  const a = fake('one', { answerError: true });
  const b = fake('two');
  const server = failover([a, b] as unknown as rpc.Server[], ['a', 'b'], quick);
  await assert.rejects(() => server.getLatestLedger(), (error: unknown) => (error as { code?: number }).code === -32602);
  assert.equal(b.calls.length, 0, 'the second endpoint was not asked');
  const c = fake('one', { fail: true });
  const d = fake('two', { fail: true });
  await assert.rejects(() => failover([c, d] as unknown as rpc.Server[], ['c', 'd'], quick).getLatestLedger(), /fetch failed/);
  assert.equal(c.calls.length + d.calls.length, 4, 'two sweeps over two endpoints');
});

test('a transaction whose submission failed in transit is looked up by hash on every endpoint before the same transaction goes anywhere else', async () => {
  const hash = Buffer.alloc(32, 7).toString('hex');
  // the first endpoint dropped the call but the network had taken the transaction: it is reported as pending, and nothing is sent again
  const a = fake('one', { fail: true });
  const b = fake('two', { known: new Set([hash]) });
  const server = failover([a, b] as unknown as rpc.Server[], ['a', 'b'], quick);
  const sent = await server.sendTransaction(tx(7) as never);
  assert.equal(sent.status, 'PENDING');
  assert.equal(sent.hash, hash);
  assert.equal(b.calls.includes('sendTransaction'), false, 'not sent again');
  // nobody knows the hash: the same transaction is submitted to the next endpoint
  const c = fake('one', { fail: true });
  const d = fake('two');
  const again = await failover([c, d] as unknown as rpc.Server[], ['c', 'd'], quick).sendTransaction(tx(9) as never);
  assert.equal(again.hash, Buffer.alloc(32, 9).toString('hex'));
  assert.deepEqual(d.calls, [`getTransaction ${Buffer.alloc(32, 9).toString('hex').slice(0, 4)}`, 'sendTransaction']);
});

test('what counts as a transport failure, and how the list of endpoints is read from the environment', () => {
  assert.equal(isTransportFailure(new TypeError('fetch failed')), true);
  assert.equal(isTransportFailure(new Error('timeout of 20000ms exceeded')), true);
  assert.equal(isTransportFailure(Object.assign(new Error('Request failed with status code 503'), { response: { status: 503 } })), true);
  assert.equal(isTransportFailure(Object.assign(new Error('Request failed with status code 429'), { response: { status: 429 } })), true);
  assert.equal(isTransportFailure(Object.assign(new Error('Request failed with status code 400'), { response: { status: 400 } })), false);
  assert.equal(isTransportFailure({ code: -32600, message: 'bad' }), false);
  assert.equal(isTransportFailure(new Error('HostError: Error(Contract, #13)')), false);
  assert.deepEqual(rpcUrlsFrom({}), [...DEFAULT_RPC_URLS]);
  assert.deepEqual(rpcUrlsFrom({ STELLAR_RPC_URL: 'https://one.example/' }), ['https://one.example']);
  assert.deepEqual(rpcUrlsFrom({ STELLAR_RPC_URLS: ' https://a.example, https://b.example/ ,https://a.example', STELLAR_RPC_URL: 'https://ignored.example' }), ['https://a.example', 'https://b.example']);
  assert.throws(() => rpcUrlsFrom({ STELLAR_RPC_URLS: 'http://insecure.example' }), /https/);
  assert.throws(() => rpcUrlsFrom({ STELLAR_RPC_URLS: 'not a url' }), /not a URL/);
});
