import assert from 'node:assert/strict';
import { test } from 'node:test';
import { practiceAnswer } from '../src/reply.ts';

const VERCEL_403 = '<!doctype html><html><head><title>Vercel Security Checkpoint</title></head><body>Forbidden</body></html>';

test('a firewall 403 page (HTML) becomes one plain sentence, never a parse failure or raw HTML', () => {
  const said = practiceAnswer(403, 'text/html; charset=utf-8', VERCEL_403);
  assert.equal(said.ok, false);
  assert.match(said.what, /^The site's protection turned this request away, most likely because of too many presses from your network\. Wait a minute and try again\. Nothing was sent\.$/);
  assert.equal(said.limit, 'blocked');
  assert.doesNotMatch(said.what, /<|Vercel|Forbidden/);
});

test('a 429, even with an HTML body, says to wait a minute', () => {
  const said = practiceAnswer(429, 'text/html', VERCEL_403);
  assert.equal(said.what, 'Too many presses from your network. Wait a minute and try again. Nothing was sent.');
  assert.equal(said.limit, 'blocked');
});

test("our own JSON answer is passed on as it is, whatever its status (our 429 says which limit)", () => {
  const body = JSON.stringify({ ok: false, what: 'Too many presses. Wait a little.', limit: 'rate' });
  assert.deepEqual(practiceAnswer(429, 'application/json', body), { ok: false, what: 'Too many presses. Wait a little.', limit: 'rate' });
  const good = JSON.stringify({ ok: true, what: 'The cover was pulled.', hash: 'abc' });
  assert.deepEqual(practiceAnswer(200, 'application/json; charset=utf-8', good), { ok: true, what: 'The cover was pulled.', hash: 'abc' });
});

test('a JSON content type with a body that is not our answer, a gateway error and an empty page are all plain sentences', () => {
  for (const [status, type, text] of [[200, 'application/json', '{not json'], [200, 'application/json', '{"x":1}'], [200, 'text/html', '<html>'], [404, null, ''], [502, 'text/html', '<html>Bad gateway</html>'], [500, 'application/json', '']] as const) {
    const said = practiceAnswer(status, type, text);
    assert.equal(said.ok, false);
    assert.match(said.what, /^The site (did not answer properly just now \(it may be busy\)|gave an answer this page could not read)\./);
    assert.match(said.what, /Nothing was changed\./);
    assert.equal(said.limit, 'server');
  }
});
