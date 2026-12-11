// After `next build`: looks through the production output for anything that must not ship.
//   1. an accepted localhost host (the development rule must be compiled out)
//   2. a second spelling of the canonical host in app code, or an rpId literal outside host.ts (sources)
//   3. a key-shaped string
// A local check, run after a local `next build`. It is not part of the Vercel build: on Vercel an adapter moves the build output
// after `next build`, so the files are not where this script looks. The live site is checked by scripts/check-site.ts instead.
// Usage: node scripts/check-bundle.ts [dir]    (default apps/web/.next)
import { builtinModules } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { repoRoot } from './lib/paths.ts';

export function walk(dir: string, accept: (file: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) walk(path, accept, out);
    else if (accept(path)) out.push(path);
  }
  return out;
}

/** The one library file that may use Node modules: the software passkey, for scripts and tests. */
export const SOFT_SIGNER = 'packages/wallet/src/soft.ts';
export const CANONICAL = 'astro-la-vista.vercel.app';

/** Problems with the host rule in one client chunk: a localhost string within reach of the canonical host means the development rule shipped. */
export function hostRuleProblems(text: string, radius = 400): string[] {
  const problems: string[] = [];
  let at = text.indexOf(CANONICAL);
  while (at >= 0) {
    if (/localhost/.test(text.slice(Math.max(0, at - radius), at + CANONICAL.length + radius))) problems.push('localhost sits next to the canonical host: the development rule is in the bundle');
    at = text.indexOf(CANONICAL, at + 1);
  }
  return problems;
}

/**
 * The host rule over a set of client chunks, local or live: no localhost beside the canonical host, and the canonical host in at
 * least one chunk, so that a check which cannot see the rule fails instead of passing with nothing to look at.
 */
export function hostRuleVerdict(chunks: ReadonlyArray<{ name: string; text: string }>): { problems: string[]; withHost: number } {
  const problems: string[] = [];
  let withHost = 0;
  for (const chunk of chunks) {
    if (chunk.text.includes(CANONICAL)) withHost++;
    for (const problem of hostRuleProblems(chunk.text)) problems.push(`${chunk.name}: ${problem}`);
  }
  if (withHost === 0) problems.push(`no client chunk contains the canonical host: the check cannot see the host rule (${chunks.length} chunks looked at)`);
  return { problems, withHost };
}

/** A Stellar secret key is an S followed by 55 base32 characters. One in any built file (a client chunk above all) fails the check. */
export const SECRET_KEY_SHAPE = /(^|[^A-Z2-7])S[A-Z2-7]{55}($|[^A-Z2-7])/;

/** Problems in one built client or server file. */
export function bundleProblems(text: string): string[] {
  const problems: string[] = [];
  if (SECRET_KEY_SHAPE.test(text)) problems.push('a stellar secret key shape');
  // the software passkey (Node only) leaves these behind if it was bundled
  if (/example\.test|prime256v1|createPrivateKey/.test(text)) problems.push('the software passkey signer is in the bundle');
  return problems;
}

/**
 * What must not be in any code the browser runs: a use of Node's `Buffer` (the browser has none; reading `globalThis.Buffer` to detect it
 * is fine), an environment variable other than the build mode, and the names of our secret and state locations.
 */
export function clientProblems(text: string): string[] {
  const problems: string[] = [];
  if (/(^|[^.\w])Buffer\.(from|alloc|allocUnsafe|concat|isBuffer|byteLength)\b/.test(text)) problems.push('uses Buffer, which the browser does not have');
  for (const m of text.matchAll(/process\.env\.([A-Za-z0-9_]+)/g)) if (m[1] !== 'NODE_ENV') problems.push(`reads the environment variable ${m[1]}`);
  for (const name of ['astro-secrets', 'astro-state', 'SECRETS_DIR', 'JUMPER_SECRET', 'DISPENSER_SECRET', '-passkey.json', 'fee-payer.key', 'operator.key', 'pool-admin.key']) if (text.includes(name)) problems.push(`names a secret or state location (${name})`);
  if (/\/root\/[a-z]/.test(text)) problems.push('contains a path under /root');
  return problems;
}

/** Every module specifier a source file imports: static, side-effect, dynamic, `export ... from`, `import x = require()` and `require()`. */
export function importsOf(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"]([^'"]+)['"]/g)) found.push(m[1] as string);
  return found;
}

/** A Node built-in, with or without the node: prefix, including subpaths such as fs/promises. */
export function isNodeModule(specifier: string): boolean {
  if (specifier.startsWith('node:')) return true;
  const base = specifier.split('/')[0] as string;
  return builtinModules.includes(base) && !specifier.startsWith('.');
}

/** The bot library: it reads files and keys, so it must never be imported by the site or by another package. */
const NODE_ONLY = 'packages/sender/';

/** Sources outside the host file that spell the canonical host or pin a relying party id. */
export function sourceProblems(root: string): string[] {
  const problems: string[] = [];
  const host = CANONICAL;
  const files = [
    ...walk(join(root, 'apps', 'web', 'src'), (f) => /\.(ts|tsx)$/.test(f)),
    ...walk(join(root, 'packages'), (f) => /\/src\/.*\.(ts|tsx)$/.test(f)),
  ];
  for (const file of files) {
    const rel = relative(root, file);
    const text = readFileSync(file, 'utf8');
    if (rel !== 'packages/chain/src/host.ts' && text.includes(host)) problems.push(`${rel}: spells the canonical host`);
    if (rel !== 'packages/chain/src/host.ts' && /\brpId\s*:\s*['"`]/.test(text)) problems.push(`${rel}: pins an rpId literal`);
    if (rel !== SOFT_SIGNER) for (const specifier of importsOf(text)) {
      // the bot library runs on a server only; what keeps it out of the browser is that nothing but scripts imports it (checked below)
      if (specifier === '@astro/sender' && !rel.startsWith(NODE_ONLY)) problems.push(`${rel}: imports the bot library, which is for servers only`);
      else if (isNodeModule(specifier)) {
        if (!rel.startsWith(NODE_ONLY)) problems.push(`${rel}: imports a Node module (${specifier}); the file may reach the browser`);
      }
      else if (/(^|\/)soft(\.[cm]?[jt]s)?$|@astro\/wallet\/soft/.test(specifier) && !rel.endsWith('.test.ts')) problems.push(`${rel}: imports the software passkey signer`);
      else if (/(^|\/)scripts\/|^@astro\/scripts(\/|$)/.test(specifier) || (rel.startsWith('apps/') || rel.startsWith('packages/')) && /(^|\/)scripts\//.test(specifier)) problems.push(`${rel}: imports code from scripts/ (it uses Node modules and reads secrets)`);
    }
    if (rel !== SOFT_SIGNER && /\brequire\s*\(/.test(text)) problems.push(`${rel}: uses require()`);
    // a dynamic import of a template literal cannot be read, so it is a problem on its own
    if (/\bimport\s*\(\s*`/.test(text)) problems.push(`${rel}: imports a module named by a template literal`);
    if (rel !== 'packages/chain/src/host.ts' && /\brp\s*:\s*\{\s*id\s*:\s*['"`]/.test(text)) problems.push(`${rel}: pins an rp id literal`);
  }
  return problems;
}

function main(): void {
  const dir = process.argv[2] ?? join(repoRoot, 'apps', 'web', '.next');
  const files = walk(dir, (f) => /\.(js|html|json)$/.test(f) && /\/(static|server)\//.test(f));
  const problems: string[] = [];
  for (const file of files) for (const problem of bundleProblems(readFileSync(file, 'utf8'))) problems.push(`${relative(repoRoot, file)}: ${problem}`);
  // The SDK's URL parser has its own "localhost" text, so look only where the host rule lives: next to the canonical host.
  const clientChunks = files.filter((f) => f.includes('/static/chunks/'));
  for (const file of clientChunks) for (const problem of clientProblems(readFileSync(file, 'utf8'))) problems.push(`${relative(repoRoot, file)}: ${problem}`);
  problems.push(...hostRuleVerdict(clientChunks.map((file) => ({ name: relative(repoRoot, file), text: readFileSync(file, 'utf8') }))).problems);
  problems.push(...sourceProblems(repoRoot));
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(`check-bundle: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`check-bundle: clean (${files.length} built files, ${clientChunks.length} client chunks)`);
}

if (import.meta.main) main();
