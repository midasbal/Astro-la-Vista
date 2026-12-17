import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeError, readTwice, rpcCodeOf } from '../src/errors.ts';
import { isTransportFailure, retrying } from '../src/rpc.ts';
import type { rpc } from '@stellar/stellar-sdk';

test('describeError: a plain JSON-RPC error object says its code and message, never "[object Object]"', () => {
  const text = describeError({ code: -32603, message: 'could not query captive core: http request failed with non-200 status code (404)' });
  assert.equal(text, 'RPC error -32603: could not query captive core: http request failed with non-200 status code (404)');
  assert.doesNotMatch(describeError({}), /\[object/);
  assert.doesNotMatch(describeError({ nothing: 1 }), /\[object/);
  assert.doesNotMatch(describeError(null), /\[object/);
});

test('describeError: a thrown string, an Error, and a secret key shaped text', () => {
  assert.equal(describeError('boom'), 'boom');
  assert.equal(describeError(new Error('first line\nsecond line')), 'first line');
  assert.equal(describeError(''), 'an empty error');
  const key = `S${'A'.repeat(55)}`;
  assert.doesNotMatch(describeError({ code: 1, message: `bad ${key}` }), /SAAAA/);
  assert.ok(describeError('x'.repeat(1000)).length <= 300);
});

test('readTwice: reads again once after a pause; a second failure names what was being read and the node\'s words', async () => {
  let calls = 0;
  const paused: number[] = [];
  const sleep = async (ms: number): Promise<void> => void paused.push(ms);
  assert.equal(await readTwice(async () => (++calls === 1 ? Promise.reject({ code: -32603, message: 'busy' }) : 'ok'), { what: 'x', sleep }), 'ok');
  assert.equal(calls, 2);
  assert.equal(paused.length, 1);
  calls = 0;
  await assert.rejects(
    readTwice(async () => { calls += 1; throw { code: -32603, message: 'could not query captive core' }; }, { what: 'the lifetime of every entry', sleep }),
    (error: unknown) => error instanceof Error && /could not read the lifetime of every entry \(tried twice\): RPC error -32603: could not query captive core/.test(error.message),
  );
  assert.equal(calls, 2);
  // a thrown string
  await assert.rejects(readTwice(async () => Promise.reject('plain string'), { what: 'y', sleep }), /could not read y \(tried twice\): plain string/);
});

test('the node\'s own internal error (-32603) counts as a failure in transit; an answer about the request does not', () => {
  assert.equal(rpcCodeOf({ code: -32603, message: 'x' }), -32603);
  assert.equal(rpcCodeOf(new Error('x')), undefined);
  assert.equal(isTransportFailure({ code: -32603, message: 'could not query captive core' }), true);
  assert.equal(isTransportFailure({ code: -32602, message: 'key count (201) exceeds maximum supported (200)' }), false);
});

test('retrying: a read that failed in transit is read again (twice at most); an answer of "no" is not repeated; sends are left alone', async () => {
  const calls: string[] = [];
  let busy = 2;
  const server = {
    getLedgerEntries: async () => {
      calls.push('entries');
      if (busy-- > 0) throw { code: -32603, message: 'could not query captive core' };
      return 'entries';
    },
    getLatestLedger: async () => {
      calls.push('latest');
      throw { code: -32602, message: 'invalid params' };
    },
    sendTransaction: async () => {
      calls.push('send');
      throw new TypeError('fetch failed');
    },
  } as unknown as rpc.Server;
  const pauses: number[] = [];
  const wrapped = retrying(server, { pause: async (ms) => void pauses.push(ms) });
  assert.equal(await wrapped.getLedgerEntries(), 'entries' as never);
  assert.deepEqual(calls, ['entries', 'entries', 'entries']);
  assert.equal(pauses.length, 2);
  await assert.rejects(wrapped.getLatestLedger());
  assert.equal(calls.filter((c) => c === 'latest').length, 1);
  await assert.rejects(wrapped.sendTransaction({} as never));
  assert.equal(calls.filter((c) => c === 'send').length, 1);
});
