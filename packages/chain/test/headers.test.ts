import assert from 'node:assert/strict';
import { test } from 'node:test';

const DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
import { CONNECT_ALLOW_LIST, STATIC_HEADERS, buildCsp, cspProblems, isNonce, nonceOf } from '../src/headers.ts';

const NONCE = 'dGVzdC1ub25jZS0xMjM0NTY3OA==';

test('production policy: strict, no inline or eval, connect-src is exactly the allow list', () => {
  const csp = buildCsp({ nonce: NONCE, development: false });
  assert.ok(!/unsafe-/.test(csp));
  assert.ok(!/\*/.test(csp));
  assert.match(csp, /^default-src 'none'; /);
  assert.match(csp, /script-src 'self' 'nonce-dGVzdC1ub25jZS0xMjM0NTY3OA==' 'strict-dynamic'; /);
  const connect = /connect-src ([^;]*)/.exec(csp)![1]!.split(' ');
  assert.deepEqual(connect, ["'self'", ...CONNECT_ALLOW_LIST]);
  for (const need of ["object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'", 'upgrade-insecure-requests']) assert.ok(csp.includes(need), need);
  assert.deepEqual(cspProblems(csp), []);
});

test('development policy adds only eval and the dev websocket, and does not upgrade requests', () => {
  const csp = buildCsp({ nonce: NONCE, development: true });
  assert.ok(csp.includes("'unsafe-eval'") && csp.includes('ws://localhost:*'));
  assert.ok(!csp.includes('upgrade-insecure-requests') && !csp.includes("'unsafe-inline'"));
});

test('the allow list is the three testnet services and nothing else', () => {
  assert.deepEqual([...CONNECT_ALLOW_LIST], ['https://soroban-testnet.stellar.org', 'https://friendbot.stellar.org', 'https://horizon-testnet.stellar.org']);
});

test('a missing or short nonce is refused', () => {
  assert.throws(() => buildCsp({ nonce: '', development: false }));
  assert.throws(() => buildCsp({ nonce: 'short', development: false }));
  assert.equal(isNonce("abc'; script-src *"), false);
  assert.equal(isNonce(NONCE), true);
});

test('the checker finds a loosened policy', () => {
  const good = buildCsp({ nonce: NONCE, development: false });
  assert.equal(nonceOf(good), NONCE);
  assert.ok(cspProblems(good.replace("'strict-dynamic'", "'strict-dynamic' 'unsafe-inline'")).length > 0);
  assert.ok(cspProblems(good.replace('https://friendbot.stellar.org', 'https://friendbot.stellar.org https://x.example')).length > 0);
  assert.ok(cspProblems("default-src 'self'").length > 0);
});

test('static headers name the passkey permission for this origin only and carry no dash', () => {
  const map = new Map(STATIC_HEADERS.map((h) => [h.key, h.value]));
  assert.match(map.get('Permissions-Policy')!, /publickey-credentials-create=\(self\)/);
  assert.match(map.get('Permissions-Policy')!, /publickey-credentials-get=\(self\)/);
  assert.equal(map.get('Referrer-Policy'), 'no-referrer');
  assert.equal(map.get('X-Frame-Options'), 'DENY');
  for (const h of STATIC_HEADERS) assert.ok(!DASH.test(h.value));
});
