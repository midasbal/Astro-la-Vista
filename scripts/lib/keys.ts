import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { UserError } from './log.ts';

/** Names of the key files in the secrets directory, outside the repository. */
export type KeyName = 'operator' | 'pool-admin' | 'trader' | 'fee-payer' | 'lender' | 'borrower' | 'attacker' | 'filler';

const file = (dir: string, name: KeyName): string => join(dir, `${name}.key`);

/** Refuses to read a secret file that anyone but its owner can open. Names the file and its mode, never its content. */
function readPrivate(path: string): string {
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o077) !== 0) throw new UserError(`${path} has mode ${mode.toString(8)}; others can read it. Run: chmod 600 ${path}`);
  return readFileSync(path, 'utf8');
}

/** Reads a key. Only the public part is ever printed by callers. */
export function loadKey(dir: string, name: KeyName): Keypair {
  const path = file(dir, name);
  if (!existsSync(path)) throw new UserError(`No ${name} key at ${path}.`);
  try {
    return Keypair.fromSecret(readPrivate(path).trim());
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(`${path} does not hold a valid secret key.`);
  }
}

/** Reads a key, creating it (mode 600, in a mode 700 directory) when it does not exist yet. */
export function ensureKey(dir: string, name: KeyName): { keypair: Keypair; created: boolean } {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = file(dir, name);
  if (existsSync(path)) return { keypair: loadKey(dir, name), created: false };
  const keypair = Keypair.random();
  try {
    // "wx": two first runs at once cannot both write, and an existing key is never overwritten
    writeFileSync(path, `${keypair.secret()}\n`, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { keypair: loadKey(dir, name), created: false };
    throw error;
  }
  return { keypair, created: true };
}

/** Stores a JSON record next to the keys (for example a software passkey). Mode 600. */
export function saveSecretJson(dir: string, name: string, value: unknown): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  // a temporary file then a rename, so a crash cannot leave a truncated key behind
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 1), { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

export function loadSecretJson<T>(dir: string, name: string): T | undefined {
  const path = join(dir, name);
  if (!existsSync(path)) return undefined;
  const text = readPrivate(path);
  try {
    return JSON.parse(text) as T;
  } catch {
    // the parser's own message quotes the start of the text, which here is secret
    throw new UserError(`${path} is not valid JSON.`);
  }
}
