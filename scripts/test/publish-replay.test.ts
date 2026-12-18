import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PUBLISHED_PATH, parsePublishArgs, publishFrom, summary, writePublished } from '../publish-replay.ts';

const POOL = 'CAMOFXS5P5YVGG67NZKZ3HGBGAFRQLJ765WJSEWCOVLF2PAOYWYWXFCM';
const hash = (n: number): string => n.toString(16).padStart(64, '0');
const bot = `G${'B'.repeat(55)}`;

function record(label = 'The attacker borrows'): Record<string, unknown> {
  return {
    name: 'replay',
    run: 6,
    pool: POOL,
    startedAt: '2026-12-19T10:00:00.000Z',
    steps: [{ id: 'side-note', label, ledger: 202, at: '2026-12-19T10:10:10.000Z', txs: [hash(1)], data: { ledger: 202 } }],
    results: {
      meta: { mode: 'bot', revision: '0dc8c67abcde', revisions: ['0dc8c67abcde'] },
      events: [{ wallet: 'w', step: 'alarm 3', alarm: 3, asked: 'everything', returned: '100000000000', hash: hash(2), by: 'bot', source: bot, ledger: 190 }],
      wallets: [],
    },
  };
}
const dir = (): string => mkdtempSync(join(tmpdir(), 'publish-test-'));

test('the arguments: --run N and --write only; without --write nothing is written', () => {
  assert.deepEqual(parsePublishArgs(['--run', '6']), { run: 6, write: false });
  assert.deepEqual(parsePublishArgs(['--write', '--run', '6']), { run: 6, write: true });
  assert.throws(() => parsePublishArgs([]), /Usage/);
  assert.throws(() => parsePublishArgs(['--run', 'x']), /Usage/);
  assert.throws(() => parsePublishArgs(['--run', '6', '--out', '/x']), /Unknown argument/);
});

test('a clean record is published, and the summary counts the bot and the script', () => {
  const where = dir();
  const file = join(where, 'demo-replay-run6.json');
  writeFileSync(file, JSON.stringify(record()));
  const published = publishFrom(file, '2026-12-19T12:00:00.000Z');
  assert.equal(published.run, 6);
  assert.match(summary(published).join('\n'), /1 sent by the bot, 0 by the script/);
  const out = join(where, 'sub', 'published.json');
  writePublished(out, published);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), published);
  assert.equal(statSync(out).mode & 0o777, 0o644);
});

test('a seeded key-shaped string stops the publishing and nothing is written', () => {
  const where = dir();
  const file = join(where, 'demo-replay-run6.json');
  const seed = `S${'A'.repeat(55)}`;
  writeFileSync(file, JSON.stringify(record(`The attacker borrows ${seed}`)));
  assert.throws(
    () => publishFrom(file, '2026-12-19T12:00:00.000Z'),
    (error: unknown) => error instanceof Error && !error.message.includes(seed) && /secret key/.test(error.message),
  );
});

test('a path-shaped string and a missing record are refused with plain messages', () => {
  const where = dir();
  const file = join(where, 'demo-replay-run6.json');
  writeFileSync(file, JSON.stringify(record('written to /root/astro-state/demo-replay-run6.json')));
  assert.throws(() => publishFrom(file, '2026-12-19T12:00:00.000Z'), /path/);
  assert.throws(() => publishFrom(join(where, 'nope.json'), '2026-12-19T12:00:00.000Z'), /no record/);
  writeFileSync(file, 'not json');
  assert.throws(() => publishFrom(file, '2026-12-19T12:00:00.000Z'), /not valid JSON/);
});

test('the public file lives in a committed folder of the web app, not in the ignored generated one', () => {
  assert.match(PUBLISHED_PATH, /apps\/web\/src\/replay\/published\.json$/);
  assert.ok(!PUBLISHED_PATH.includes('/generated/'));
});
