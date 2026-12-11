import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { requireOwn } from '@astro/chain';
import { readManifest } from '../lib/manifest.ts';
import { buildAppConfig, contractAssets } from '../make-app-config.ts';

const build = { commit: 'abc123', builtAt: '2026-12-11T00:00:00.000Z' };

test('the generated config has public fields only: no secret-shaped string anywhere', () => {
  const manifest = readManifest();
  assert.ok(manifest);
  const text = JSON.stringify(buildAppConfig(manifest, build));
  assert.ok(!/\bS[A-Z2-7]{55}\b/.test(text), 'stellar secret key shape');
  assert.ok(!/-----BEGIN/.test(text));
});

test('the config names the fields it carries and no account of ours that holds keys', () => {
  const manifest = readManifest();
  assert.ok(manifest);
  const config = buildAppConfig(manifest, build);
  assert.deepEqual(config.stacks.map((s) => s.id), ['stack1', 'stack2']);
  const text = JSON.stringify(config);
  // operator, pool admin, trader, fee payer and the Stack 2 accounts are server-side roles; none belongs in the page
  for (const address of [manifest.practice?.operator, manifest.practice?.poolAdmin, manifest.practice?.trader, manifest.practice?.feePayer, ...Object.values(manifest.stack2?.accounts ?? {})]) {
    assert.ok(address !== undefined && !text.includes(address), `a role account is in the config: ${address?.slice(0, 6)}`);
  }
  assert.equal(config.stacks[1]?.run, manifest.stack2?.run);
  assert.equal(config.stacks[0]?.pool, manifest.practice?.pool?.id);
  assert.equal(config.network.passphrase, manifest.passphrase);
});

test('the generator reads the manifest only: it never mentions the secrets directory or the environment file', () => {
  const source = readFileSync(new URL('../make-app-config.ts', import.meta.url), 'utf8');
  assert.ok(!/astro-secrets|SECRETS_DIR|keys\.ts|['"/]\.env['"]|loadSecret|readSecret/.test(source.replace(/^\/\/.*$/gm, '')));
});

test('asset lists must be symbols and contract addresses: a key, a role account or a stray value stops the build', () => {
  const contract = 'C' + 'A'.repeat(55);
  assert.deepEqual(contractAssets({ PUSDC: contract }), { PUSDC: contract });
  assert.throws(() => contractAssets({ X: 'G' + 'A'.repeat(55) }));
  assert.throws(() => contractAssets({ X: 'S' + 'A'.repeat(55) }));
  assert.throws(() => contractAssets({ 'bad symbol': contract }));
  assert.throws(() => contractAssets({ X: 'note' }));
});

test('the two stacks of the real config share no pool, backstop, policy or observer, and every address passes only for its own stack', () => {
  const manifest = readManifest();
  assert.ok(manifest);
  const config = buildAppConfig(manifest, build);
  const [one, two] = config.stacks;
  assert.ok(one && two);
  for (const field of ['pool', 'backstop', 'policy', 'observer'] as const) {
    assert.ok(one[field] !== undefined && two[field] !== undefined && one[field] !== two[field], field);
  }
  // the batch helper is one contract for both; the quote token QUSD is shared on purpose
  assert.equal(one.helper, two.helper);
  assert.equal(one.assets['QUSD'], two.assets['QUSD']);
  assert.throws(() => requireOwn(config.stacks, one, two.pool as string, 'The pool'), /belongs to stack2/);
  assert.throws(() => requireOwn(config.stacks, two, one.policy as string, 'The policy'), /belongs to stack1/);
  assert.equal(requireOwn(config.stacks, one, one.pool as string, 'The pool'), one.pool);
});

test('Stack 2 carries what it needs (adapter, markets, comet, the current run) and Stack 1 its own adapter; the two share none of them', () => {
  const manifest = readManifest();
  assert.ok(manifest);
  const [one, two] = buildAppConfig(manifest, build).stacks;
  assert.ok(one && two);
  assert.equal(two.run, manifest.stack2?.run);
  assert.equal(two.adapter, manifest.stack2?.adapter?.id);
  assert.equal(two.comet, manifest.stack2?.blend.comet);
  assert.deepEqual(two.markets, manifest.stack2?.markets);
  assert.equal(one.adapter, manifest.practice?.adapter?.id);
  assert.ok(one.adapter !== two.adapter && one.comet === undefined && one.markets === undefined);
  // every extra address belongs to its own stack only
  for (const address of [two.adapter, two.comet, two.markets?.collateral, two.markets?.stable]) {
    assert.ok(address !== undefined);
    assert.throws(() => requireOwn([one, two], one, address, 'The address'), /belongs to stack2/);
  }
});

test('a malformed address in any field of a stack stops the build, not only in the asset lists', () => {
  const manifest = readManifest();
  assert.ok(manifest);
  const bad = JSON.parse(JSON.stringify(manifest)) as typeof manifest;
  (bad.practice as { pool: { id: string } }).pool.id = 'not an address';
  assert.throws(() => buildAppConfig(bad, build), /not a contract address/);
});
