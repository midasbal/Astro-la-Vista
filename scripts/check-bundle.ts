// After `next build`: looks through the production output for anything that must not ship.
//   1. an accepted localhost host (the development rule must be compiled out)
//   2. a second spelling of the canonical host in app code, or an rpId literal outside host.ts (sources)
//   3. a key-shaped string
// Usage: node scripts/check-bundle.ts [dir]    (default apps/web/.next)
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

const CANONICAL = 'astro-la-vista.vercel.app';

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

/** Problems in one built client or server file. */
export function bundleProblems(text: string): string[] {
  const problems: string[] = [];
  if (/\bS[A-Z2-7]{55}\b/.test(text)) problems.push('a stellar secret key shape');
  return problems;
}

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
  let hostRuleChunks = 0;
  for (const file of clientChunks) {
    const text = readFileSync(file, 'utf8');
    if (text.includes(CANONICAL)) hostRuleChunks++;
    for (const problem of hostRuleProblems(text)) problems.push(`${relative(repoRoot, file)}: ${problem}`);
  }
  if (hostRuleChunks === 0) problems.push('no client chunk contains the canonical host: the check cannot see the host rule');
  problems.push(...sourceProblems(repoRoot));
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(`check-bundle: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`check-bundle: clean (${files.length} built files, ${clientChunks.length} client chunks)`);
}

if (import.meta.main) main();
