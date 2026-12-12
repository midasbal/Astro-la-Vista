import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '@astro/sender';
import { HELP, acquireLock, checkDirs, dropPrivileges, keeperEnv } from '../serve.ts';
import type { Privileges } from '../serve.ts';

const scratch = (): string => mkdtempSync(join(tmpdir(), 'serve-'));

test('the directories must be outside the repository, apart from the keys, and writable', () => {
  const dir = scratch();
  const ok = loadConfig({ BOT_STATE_DIR: join(dir, 'state') });
  checkDirs(ok);
  assert.equal(statSync(ok.secretsDir).mode & 0o777, 0o700);
  assert.throws(() => checkDirs(loadConfig({ BOT_STATE_DIR: './state' })), /inside the repository/);
  assert.throws(() => checkDirs(loadConfig({ BOT_STATE_DIR: join(dir, 'a'), BOT_SECRETS_DIR: './keys' })), /BOT_SECRETS_DIR points inside the repository/);
  assert.throws(() => checkDirs(loadConfig({ BOT_STATE_DIR: join(dir, 'b'), KEEPER_STATE_DIR: './k' })), /KEEPER_STATE_DIR points inside the repository/);
  assert.throws(() => checkDirs(loadConfig({ BOT_STATE_DIR: join(dir, 'c', 'state'), BOT_SECRETS_DIR: join(dir, 'c') })), /must not be inside the secrets directory/);
});

test('the keeper child gets its directories and the network, and no other setting', () => {
  const config = loadConfig({ BOT_STATE_DIR: '/data/state', BOT_SECRETS_DIR: '/data/keys', STELLAR_RPC_URLS: 'https://rpc.example,https://rpc2.example' });
  const env = keeperEnv(config, { PATH: '/bin', HOME: '/h', BOT_HOUR_XLM: '5', SOME_SECRET: 'x', RAILWAY_TOKEN: 'y' });
  assert.deepEqual(env, { HOME: '/data/state/keeper', SECRETS_DIR: '/data/keys', KEEPER_STATE_DIR: '/data/state/keeper', STELLAR_RPC_URLS: 'https://rpc.example,https://rpc2.example', FRIENDBOT_URL: 'https://friendbot.stellar.org', PATH: '/bin' });
});

test('the keeper child gets the second cover key when the service has it, and still no other secret', () => {
  const config = loadConfig({ BOT_STATE_DIR: '/data/state', BOT_SECRETS_DIR: '/data/keys' });
  assert.equal(keeperEnv(config, { PATH: '/bin', COVER2_SECRET: 'SX', RAILWAY_TOKEN: 'y' })['COVER2_SECRET'], 'SX');
  assert.equal(keeperEnv(config, { PATH: '/bin', RAILWAY_TOKEN: 'y' })['COVER2_SECRET'], undefined);
  assert.equal(keeperEnv(config, { PATH: '/bin', COVER2_SECRET: 'SX', RAILWAY_TOKEN: 'y' })['RAILWAY_TOKEN'], undefined);
});

test('--help prints the usage and exits 0; an unknown option exits 1 with one line; --check makes the keys and prints only public keys', () => {
  const dir = scratch();
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [fileURLToPath(new URL('../serve.ts', import.meta.url)), ...args], { encoding: 'utf8', cwd: fileURLToPath(new URL('../..', import.meta.url)), env: { PATH: process.env.PATH ?? '', ...env } });
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.equal(help.stdout, HELP);
  const bad = run(['--nope']);
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout.trim().split('\n').length, 1);
  assert.match(bad.stdout, /could not start: Unknown option/);
  const check = run(['--check'], { BOT_STATE_DIR: join(dir, 'state'), BOT_SOURCES: '2' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  const keysDir = join(dir, 'state', 'keys');
  assert.deepEqual(readdirSync(keysDir).sort(), ['bot-source-1.key', 'bot-source-2.key', 'fee-payer.key']);
  for (const name of readdirSync(keysDir)) {
    assert.equal(statSync(join(keysDir, name)).mode & 0o777, 0o600);
    const secret = readFileSync(join(keysDir, name), 'utf8').trim();
    assert.ok(!check.stdout.includes(secret) && !check.stderr.includes(secret), `${name} must not be printed`);
  }
  assert.equal((check.stdout.match(/"source":"G[A-Z2-7]{55}"/g) ?? []).length, 3);
});

test('started as root with BOT_RUN_UID, the data is handed to that user and the process becomes it, in that order; otherwise nothing changes', () => {
  const calls: string[] = [];
  const tree: Record<string, string[]> = { '/data/state': ['a', 'sub'], '/data/state/sub': ['b'], '/data/keys': ['k'] };
  const os = (start: number): Privileges => {
    let uid = start;
    return {
    getuid: () => uid,
    setuid: (id) => {
      calls.push(`setuid ${id}`);
      uid = id;
    },
    setgid: (id) => calls.push(`setgid ${id}`),
    setgroups: (ids) => calls.push(`setgroups ${ids.length}`),
    lchown: (path, u, g) => calls.push(`chown ${path} ${u}:${g}`),
    list: (dir) => tree[dir] ?? [],
    isDir: (path) => path in tree,
    };
  };
  assert.equal(dropPrivileges(['/data/state', '/data/keys'], { BOT_RUN_UID: '1000' }, os(0)), 1000);
  assert.deepEqual(calls, ['chown /data/state 1000:1000', 'chown /data/state/a 1000:1000', 'chown /data/state/sub 1000:1000', 'chown /data/state/sub/b 1000:1000', 'chown /data/keys 1000:1000', 'chown /data/keys/k 1000:1000', 'setgroups 0', 'setgid 1000', 'setuid 1000']);
  calls.length = 0;
  assert.equal(dropPrivileges(['/data/state'], { BOT_RUN_UID: '1000' }, os(1000)), 1000);
  assert.equal(dropPrivileges(['/data/state'], {}, os(0)), 0);
  assert.deepEqual(calls, []);
  assert.throws(() => dropPrivileges(['/data/state'], { BOT_RUN_UID: '0' }, os(0)), /ordinary user/);
  const stuck: Privileges = { ...os(0), setuid: () => undefined };
  assert.throws(() => dropPrivileges(['/data/state'], { BOT_RUN_UID: '1000' }, stuck), /refusing to run/);
  assert.throws(() => dropPrivileges(['/data/state'], { BOT_RUN_UID: 'node' }, os(0)), /ordinary user/);
});

test('a second service on the same state directory is refused, a dead one is taken over, and the lock is given up cleanly', () => {
  const dir = scratch();
  const path = join(dir, 'bot.lock');
  const give = acquireLock(path, 111, () => false);
  assert.equal(readFileSync(path, 'utf8').trim(), '111');
  assert.throws(() => acquireLock(path, 222, (pid) => pid === 111), /Another service \(process 111\)/);
  const takeOver = acquireLock(path, 333, () => false);
  assert.equal(readFileSync(path, 'utf8').trim(), '333');
  give();
  assert.equal(readFileSync(path, 'utf8').trim(), '333', 'one that no longer holds the lock does not remove it');
  takeOver();
  assert.throws(() => readFileSync(path, 'utf8'));
  // a container that restarts with the same process id finds its own old lock and takes it
  writeFileSync(path, '1\n');
  acquireLock(path, 1, () => true)();
});
