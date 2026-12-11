import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CANONICAL_HOST, hostModeWith, isCanonicalHost, rpIdFor, rpIdWith, type HostLocation } from '../src/host.ts';

const at = (url: string): HostLocation => {
  const parsed = new URL(url);
  return { protocol: parsed.protocol, hostname: parsed.hostname, port: parsed.port };
};

const REJECTED = [
  'http://astro-la-vista.vercel.app/',
  'https://astro-la-vista.vercel.app:8443/',
  'https://vercel.app/',
  'https://www.astro-la-vista.vercel.app/',
  'https://evil.astro-la-vista.vercel.app/',
  'https://astro-la-vista.vercel.app.evil.example/',
  'https://evilastro-la-vista.vercel.app/',
  'https://astro-la-vista-git-main-someone.vercel.app/',
  'https://astro-la-vista-abc123-someone.vercel.app/',
  'https://astro-la-vista.vercel.app@evil.example/',
  'https://127.0.0.1/',
  'https://[::1]/',
  'https://localhost/',
  'http://localhost:3000/',
];

test('the canonical host is accepted, with or without a path, and in any letter case of the written URL', () => {
  assert.ok(isCanonicalHost(at('https://astro-la-vista.vercel.app/')));
  assert.ok(isCanonicalHost(at('https://astro-la-vista.vercel.app/gate?x=1#y')));
  // a browser lowercases the hostname before the page sees it
  assert.ok(isCanonicalHost(at('https://ASTRO-LA-VISTA.VERCEL.APP/')));
});

test('everything else is refused as a canonical host (previews, ports, http, look-alikes, ip literals)', () => {
  for (const url of REJECTED) assert.equal(isCanonicalHost(at(url)), false, url);
});

test('a hostname that reaches the check in another letter case or with a trailing dot is refused', () => {
  // `location.hostname` is lowercase already, so these only arise if a caller passes a raw string; they must still fail
  const base = { protocol: 'https:', port: '' };
  assert.equal(isCanonicalHost({ ...base, hostname: 'Astro-La-Vista.vercel.app' }), false);
  assert.equal(isCanonicalHost({ ...base, hostname: 'astro-la-vista.vercel.app.' }), false);
  assert.equal(isCanonicalHost({ ...base, hostname: ' astro-la-vista.vercel.app' }), false);
  assert.equal(isCanonicalHost({ ...base, hostname: '' }), false);
});

test('a production build accepts nothing but the canonical host', () => {
  for (const url of REJECTED) assert.equal(rpIdWith(at(url), undefined), undefined, url);
  assert.equal(rpIdWith(at('https://astro-la-vista.vercel.app/'), undefined), CANONICAL_HOST);
});

test('a development build also accepts localhost, with any port, and only localhost', () => {
  assert.equal(hostModeWith(at('http://localhost:3000/'), 'localhost'), 'development');
  assert.equal(rpIdWith(at('http://localhost:3000/'), 'localhost'), 'localhost');
  assert.equal(rpIdWith(at('http://localhost.evil.example/'), 'localhost'), undefined);
  assert.equal(rpIdWith(at('http://127.0.0.1:3000/'), 'localhost'), undefined);
  assert.equal(rpIdWith(at('https://astro-la-vista-git-main-someone.vercel.app/'), 'localhost'), undefined);
  assert.equal(hostModeWith(at('https://astro-la-vista.vercel.app/'), 'localhost'), 'canonical');
});

test('this test run is not a development build, so the module itself refuses localhost', () => {
  assert.notEqual(process.env.NODE_ENV, 'development');
  assert.equal(rpIdFor(at('http://localhost:3000/')), undefined);
});
