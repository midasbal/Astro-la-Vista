import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundleProblems, clientProblems, hostRuleProblems, sourceProblems } from '../check-bundle.ts';

test('the host rule detector flags a development rule built into a chunk and passes a production one', () => {
  const dev = 'function h(l){return"astro-la-vista.vercel.app"===l.hostname?"canonical":"localhost"===l.hostname?"development":"other"}';
  const prod = 'function h(l){return"astro-la-vista.vercel.app"===l.hostname?"canonical":"other"}';
  assert.equal(hostRuleProblems(dev).length, 1);
  assert.deepEqual(hostRuleProblems(prod), []);
  // the URL parser's own text far away from the rule is not the rule
  assert.deepEqual(hostRuleProblems(prod + 'x'.repeat(2000) + 'if("localhost"===s.host)'), []);
});

test('a secret key shape is flagged anywhere', () => {
  assert.equal(bundleProblems('var k="S' + 'A'.repeat(55) + '"').length, 1);
  assert.deepEqual(bundleProblems('var a=1'), []);
});

test('a secret key in a client chunk, in any spelling around it, and the names of the practice key variables, fail the check', () => {
  const key = 'S' + 'B'.repeat(55);
  for (const text of [`var k="${key}"`, `k=\`${key}\``, `{key:'${key}'}`, key, `x${key}y`]) assert.equal(bundleProblems(text).length, 1, text);
  assert.deepEqual(bundleProblems('var k="S' + 'B'.repeat(54) + '"'), [], 'too short is not a key');
  assert.deepEqual(bundleProblems('var k="S' + 'B'.repeat(57) + '"'), [], 'a longer run of base32 is not a key');
  assert.ok(clientProblems('const n="JUMPER_SECRET"').length > 0);
  assert.ok(clientProblems('const n="DISPENSER_SECRET"').length > 0);
  assert.ok(clientProblems('process.env.JUMPER_SECRET').length > 0);
});

test('the software passkey is flagged in a bundle', () => {
  assert.equal(bundleProblems('const RELYING_PARTY="example.test"').length, 1);
  assert.equal(bundleProblems('generateKeyPairSync("ec",{namedCurve:"prime256v1"})').length, 1);
});

test('source check: a Node import or the soft signer in browser-reachable code is a problem; the soft signer file itself and tests are not', () => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-src-'));
  const write = (rel: string, text: string): void => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  write('apps/web/src/ok.ts', "import { x } from '@astro/chain';\n");
  write('packages/wallet/src/soft.ts', "import { createHash } from 'node:crypto';\n");
  write('packages/wallet/test/t.test.ts', "import { softSigner } from '../src/soft.ts';\n");
  assert.deepEqual(sourceProblems(root), []);
  write('packages/chain/src/bad.ts', "import { readFileSync } from 'node:fs';\n");
  write('apps/web/src/bad2.tsx', "import { softSigner } from '@astro/wallet/soft';\n");
  write('packages/wallet/src/bad3.ts', "import { sign } from 'crypto';\n");
  const found = sourceProblems(root).join('\n');
  assert.match(found, /packages\/chain\/src\/bad.ts: imports a Node module/);
  assert.match(found, /apps\/web\/src\/bad2.tsx: imports the software passkey signer/);
  assert.match(found, /packages\/wallet\/src\/bad3.ts: imports a Node module/);
});

test('source check: every way of importing a Node module, the soft signer or scripts code is found', () => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-src2-'));
  const cases: Record<string, string> = {
    'packages/chain/src/a.ts': "import 'node:fs';\n",
    'packages/chain/src/b.ts': "const fs = require('fs');\n",
    'packages/chain/src/c.ts': "import os = require('os');\n",
    'packages/chain/src/d.ts': "import { readFile } from 'fs/promises';\n",
    'packages/chain/src/e.ts': "export { join } from 'path/posix';\n",
    'packages/chain/src/f.ts': "const m = await import('util');\n",
    'packages/wallet/src/g.ts': "import { x } from './soft';\n",
    'packages/wallet/src/h.ts': "import { x } from '../src/soft.js';\n",
    'apps/web/src/i.ts': "import { x } from '../../../scripts/lib/keys.ts';\n",
    'apps/web/src/j.ts': "import { x } from '@astro/scripts/lib/keys.ts';\n",
    'apps/web/src/k.ts': "import { events } from 'worker_threads';\n",
    'apps/web/src/l.ts': 'const m = await import(`./x/${name}.ts`);\n',
  };
  for (const [rel, text] of Object.entries(cases)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  const found = sourceProblems(root).join('\n');
  for (const rel of Object.keys(cases)) assert.ok(found.includes(`${rel}:`), `${rel} should be flagged`);
  // harmless lookalikes are not flagged
  const fine = mkdtempSync(join(tmpdir(), 'bundle-src3-'));
  mkdirSync(join(fine, 'packages/chain/src'), { recursive: true });
  mkdirSync(join(fine, 'apps/web/src'), { recursive: true });
  writeFileSync(join(fine, 'packages/chain/src/ok.ts'), "import { x } from './pathology.ts';\nimport { y } from '@stellar/stellar-sdk';\nimport { z } from './softer.ts';\n");
  assert.deepEqual(sourceProblems(fine), []);
});

test('client check: Buffer use, other environment variables and secret location names are flagged; feature detection and build mode are not', () => {
  assert.deepEqual(clientProblems('let c=globalThis.Buffer,d=new TextEncoder;if(process.env.NODE_ENV==="production"){}ArrayBuffer.isView(x)'), []);
  assert.equal(clientProblems('const b=Buffer.from(x)').length, 1);
  assert.equal(clientProblems('x=1;Buffer.alloc(32)').length, 1);
  assert.equal(clientProblems('const k=process.env.SECRET_KEY').length, 1);
  assert.equal(clientProblems('const p="/root/astro-secrets/fee-payer.key"').length >= 3, true);
  assert.equal(clientProblems('{node:d,offset:b}').length, 0);
});

test('the bot library may use Node modules, but nothing in the site or another package may import it', () => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-sender-'));
  const write = (rel: string, text: string): void => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  write('packages/sender/src/keys.ts', "import { readFileSync } from 'node:fs';\nimport { x } from '@astro/chain';\n");
  write('apps/web/src/ok.ts', "import { x } from '@astro/chain';\n");
  assert.deepEqual(sourceProblems(root), []);
  write('apps/web/src/bad.ts', "import { StackRun } from '@astro/sender';\n");
  write('packages/wallet/src/bad2.ts', "import { Engine } from '@astro/sender';\n");
  const found = sourceProblems(root).join('\n');
  assert.match(found, /apps\/web\/src\/bad.ts: imports the bot library/);
  assert.match(found, /packages\/wallet\/src\/bad2.ts: imports the bot library/);
});
