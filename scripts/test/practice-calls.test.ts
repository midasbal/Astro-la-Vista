import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { post } from '../../apps/web/src/app/wallet/practiceCalls.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const reply = (status: number, type: string, body: string) => {
  globalThis.fetch = (async () => new Response(body, { status, headers: { 'content-type': type } })) as typeof fetch;
};

test('the page turns the hosting firewall\'s own 403 page into one plain sentence', async () => {
  reply(403, 'text/html; charset=utf-8', '<!doctype html><html><body><h1>403 Forbidden</h1><p>Vercel Security Checkpoint</p></body></html>');
  const said = await post('/api/practice/pull');
  assert.equal(said.ok, false);
  assert.equal(said.what, "The site's protection turned this request away, most likely because of too many presses from your network. Wait a minute and try again. Nothing was sent.");
  assert.doesNotMatch(said.what, /[<>]|Vercel/);
});

test('a 429 and a page that is not ours are plain sentences too, and our own JSON answer comes through', async () => {
  reply(429, 'text/html', '<html>slow down</html>');
  assert.equal((await post('/api/practice/replace')).what, 'Too many presses from your network. Wait a minute and try again. Nothing was sent.');
  reply(200, 'text/html', '<html>login</html>');
  assert.match((await post('/api/practice/drip', { wallet: 'x' })).what, /^The site gave an answer this page could not read\./);
  reply(200, 'application/json', JSON.stringify({ ok: true, what: 'The cover was pulled.', hash: 'abc' }));
  assert.deepEqual(await post('/api/practice/pull'), { ok: true, what: 'The cover was pulled.', hash: 'abc' });
});

test('a network failure is a plain sentence, not an exception', async () => {
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  assert.deepEqual(await post('/api/practice/pull'), { ok: false, what: 'The site could not be reached. Nothing was changed. Try again.', limit: 'network' });
});
