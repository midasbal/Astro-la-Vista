import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadNetwork } from '../lib/config.ts';
import { ensureKey, loadKey, loadSecretJson, saveSecretJson } from '../lib/keys.ts';
import { UserError } from '../lib/log.ts';
import { repoRoot } from '../lib/paths.ts';

const fresh = (): string => join(mkdtempSync(join(tmpdir(), 'secrets-')), 'keys');
const mode = (path: string): number => statSync(path).mode & 0o777;

test('a new key is created in a 700 directory with a 600 file and reads back the same', () => {
  const dir = fresh();
  const first = ensureKey(dir, 'operator');
  assert.equal(first.created, true);
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(join(dir, 'operator.key')), 0o600);
  const again = ensureKey(dir, 'operator');
  assert.equal(again.created, false);
  assert.equal(again.keypair.publicKey(), first.keypair.publicKey());
});

test('a key file that others can read is refused, naming the file and mode but not the key', () => {
  const dir = fresh();
  const { keypair } = ensureKey(dir, 'trader');
  chmodSync(join(dir, 'trader.key'), 0o644);
  assert.throws(
    () => loadKey(dir, 'trader'),
    (error: Error) => {
      assert.ok(error instanceof UserError);
      assert.match(error.message, /mode 644/);
      assert.ok(!error.message.includes(keypair.secret()));
      return true;
    },
  );
});

test('a corrupt key file gives an error that does not quote its content', () => {
  const dir = fresh();
  ensureKey(dir, 'fee-payer');
  writeFileSync(join(dir, 'fee-payer.key'), 'SNOTAREALKEYBUTSECRETTEXT\n', { mode: 0o600 });
  assert.throws(
    () => loadKey(dir, 'fee-payer'),
    (error: Error) => {
      assert.match(error.message, /does not hold a valid secret key/);
      assert.ok(!error.message.includes('SNOTAREAL'));
      return true;
    },
  );
});

test('a secret JSON record is written with mode 600, even over a file that was looser', () => {
  const dir = fresh();
  saveSecretJson(dir, 'record.json', { d: 'one' });
  chmodSync(join(dir, 'record.json'), 0o666);
  saveSecretJson(dir, 'record.json', { d: 'two' });
  assert.equal(mode(join(dir, 'record.json')), 0o600);
  assert.deepEqual(loadSecretJson(dir, 'record.json'), { d: 'two' });
  assert.equal(loadSecretJson(dir, 'missing.json'), undefined);
});

test('a loose or corrupt secret JSON record is refused without quoting it', () => {
  const dir = fresh();
  saveSecretJson(dir, 'record.json', { d: 'x' });
  writeFileSync(join(dir, 'record.json'), 'PRIVATESCALARTEXT is not json', { mode: 0o600 });
  assert.throws(
    () => loadSecretJson(dir, 'record.json'),
    (error: Error) => {
      assert.match(error.message, /is not valid JSON/);
      assert.ok(!error.message.includes('PRIVATE'));
      return true;
    },
  );
  chmodSync(join(dir, 'record.json'), 0o640);
  assert.throws(() => loadSecretJson(dir, 'record.json'), /mode 640/);
});

test('the secrets directory can be moved by the environment, but never into the repository', () => {
  const elsewhere = join(tmpdir(), 'elsewhere');
  assert.equal(loadNetwork({ SECRETS_DIR: elsewhere }).secretsDir, elsewhere);
  assert.throws(() => loadNetwork({ SECRETS_DIR: repoRoot }), UserError);
  assert.throws(() => loadNetwork({ SECRETS_DIR: join(repoRoot, 'keys') }), /inside the repository/);
  assert.throws(() => loadNetwork({ SECRETS_DIR: join(repoRoot, 'scripts', '..', 'keys') }), UserError);
  assert.doesNotThrow(() => loadNetwork({ SECRETS_DIR: `${repoRoot}-keys` }));
  assert.ok(loadNetwork({}).secretsDir.endsWith('astro-secrets'));
});
