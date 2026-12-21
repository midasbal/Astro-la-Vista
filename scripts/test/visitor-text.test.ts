// No page shows a visitor an internal command, a script name or an instruction for an operator. The text of the pages is in the page sources and
// in the wording modules of the packages; this reads them (without their comments) and fails on any such phrase.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url).pathname;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules' || name === 'generated' || name === '.next') return [];
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

const FORBIDDEN: [RegExp, string][] = [
  [/node scripts\//, 'a command of the repository'],
  [/fund-wallet|setup-[a-z0-9-]+\.ts|check-live|keeper\.ts|serve\.ts/, 'the name of an internal script'],
  [/\boperator\b/i, 'an instruction for an operator'],
  [/npm run /, 'a command of the repository'],
];

// the one public command on a page: the replay page's verification block tells a reader how to run the same check from a copy of the public repository
// (the recorded-rescue page of the docs says the same command, the public check, in its section on checking the record yourself)
const ALLOWED = new Set(['packages/chain/src/replay-check.ts', 'apps/web/src/docs/pages/alarms.ts', 'apps/web/src/docs/pages/dev-build.ts', 'apps/web/src/docs/pages/dev-rule.ts', 'apps/web/src/docs/pages/dev-run.ts', 'apps/web/src/docs/pages/dev-util.ts', 'apps/web/src/docs/dev-source.ts']);
// words for the services and for the 15 minute check, never shown on a page: the follower's log line when its trader needs a top-up, and check-live's reasons
const SERVICE_ONLY = new Set(['packages/chain/src/follower.ts', 'packages/chain/src/flowcost.ts']);

test('no page, and no wording module a page uses, shows an internal command, a script name or an operator instruction', () => {
  const sources = [...files(join(root, 'apps/web/src')), ...files(join(root, 'packages/wallet/src')), ...files(join(root, 'packages/chain/src'))];
  assert.ok(sources.length > 50);
  const found: string[] = [];
  for (const path of sources) {
    const name = relative(root, path);
    if (ALLOWED.has(name) || SERVICE_ONLY.has(name)) continue;
    const text = withoutComments(readFileSync(path, 'utf8'));
    for (const [pattern, what] of FORBIDDEN) if (pattern.test(text)) found.push(`${name}: ${what} (${pattern})`);
  }
  assert.deepEqual(found, []);
});

test('the Stack 2 funding sentence of the wallet page is gone, and funds are offered by the button that works', () => {
  const pool = readFileSync(join(root, 'apps/web/src/app/wallet/PoolPanel.tsx'), 'utf8');
  assert.ok(!/cannot be funded from this page/.test(pool));
  assert.match(pool, /Get practice funds/);
});
