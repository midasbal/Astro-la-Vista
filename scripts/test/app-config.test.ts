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
  // operator, pool admin, fee payer and the Stack 2 accounts are server-side roles; none belongs in the page
  for (const address of [manifest.practice?.operator, manifest.practice?.poolAdmin, manifest.practice?.feePayer, ...Object.values(manifest.stack2?.accounts ?? {})]) {
    assert.ok(address !== undefined && !text.includes(address), `a role account is in the config: ${address?.slice(0, 6)}`);
  }
  // the practice trader is in the practice controls like the jumper and the dispenser: it holds practice tokens only and has no power over any contract (notes/45),
  // and the bot service and the health line need its address to know whether the price follower is working
  assert.equal((config.practiceControls as { trader?: string } | undefined)?.trader, manifest.practice?.trader);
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

test('the commit id comes from the files of .git first, then Vercel, then Railway, then a plain statement, and no git program is run', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { commitFromGit, pickCommit } = await import('../make-app-config.ts');
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const C = 'c'.repeat(40);
  const make = (): string => mkdtempSync(join(tmpdir(), 'commit-'));
  // a loose ref
  const loose = make();
  mkdirSync(join(loose, '.git', 'refs', 'heads'), { recursive: true });
  writeFileSync(join(loose, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(loose, '.git', 'refs', 'heads', 'main'), `${A}\n`);
  assert.equal(commitFromGit(loose), A);
  assert.equal(pickCommit(loose, { VERCEL_GIT_COMMIT_SHA: B, RAILWAY_GIT_COMMIT_SHA: C }), A.slice(0, 12), 'the checkout wins');
  // a packed ref, and a detached head
  const packed = make();
  mkdirSync(join(packed, '.git'), { recursive: true });
  writeFileSync(join(packed, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(packed, '.git', 'packed-refs'), `# pack-refs\n${B} refs/heads/main\n${C} refs/heads/other\n`);
  assert.equal(commitFromGit(packed), B);
  const detached = make();
  mkdirSync(join(detached, '.git'), { recursive: true });
  writeFileSync(join(detached, '.git', 'HEAD'), `${C}\n`);
  assert.equal(commitFromGit(detached), C);
  // no .git: Vercel, then Railway, then the placeholder; a value that is not a hash is ignored
  const none = make();
  assert.equal(pickCommit(none, { VERCEL_GIT_COMMIT_SHA: B, RAILWAY_GIT_COMMIT_SHA: C }), B.slice(0, 12));
  assert.equal(pickCommit(none, { RAILWAY_GIT_COMMIT_SHA: C }), C.slice(0, 12));
  assert.equal(pickCommit(none, { VERCEL_GIT_COMMIT_SHA: '', RAILWAY_GIT_COMMIT_SHA: 'not a hash' }), 'local build (no commit id)');
  // a damaged .git is not a commit
  const broken = make();
  mkdirSync(join(broken, '.git'), { recursive: true });
  writeFileSync(join(broken, '.git', 'HEAD'), 'ref: refs/heads/gone\n');
  assert.equal(commitFromGit(broken), undefined);
});

test('the config carries the bot paying accounts and one armed check wallet per stack, as public keys and contract addresses only', () => {
  const manifest = readManifest();
  assert.ok(manifest);
  const config = buildAppConfig(manifest, build);
  assert.deepEqual(config.botSources, manifest.practice?.botSources);
  assert.ok((config.botSources ?? []).length > 0 && (config.botSources ?? []).every((key) => /^G[A-Z2-7]{55}$/.test(key)));
  const checks = config.checkWallets ?? [];
  assert.deepEqual(checks.map((c) => c.stack), ['stack1', 'stack2']);
  assert.equal(checks[0]?.wallet, manifest.practice?.checkWallet?.id);
  assert.equal(checks[0]?.rule, manifest.practice?.checkWallet?.armedRule);
  assert.ok(checks.every((c) => /^C[A-Z2-7]{55}$/.test(c.wallet) && c.rule > 0));
  // a deployment record without them says nothing about them
  const bare = buildAppConfig({ ...manifest, practice: { ...manifest.practice!, botSources: undefined, checkWallet: undefined }, stack2: { ...manifest.stack2!, pools: (manifest.stack2?.pools ?? []).map((p) => ({ ...p, checkWallet: undefined })) } }, build);
  assert.equal(bare.botSources, undefined);
  assert.equal(bare.checkWallets, undefined);
  // a bot account that is not a public key stops the build
  assert.throws(() => buildAppConfig({ ...manifest, practice: { ...manifest.practice!, botSources: ['not a key'] } }, build), /not a public account key/);
});
