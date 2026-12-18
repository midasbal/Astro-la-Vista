import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PublicReplay } from '@astro/chain/replay';
import { repoRoot } from '../lib/paths.ts';
import { main } from '../verify-replay.ts';

const replay = JSON.parse(readFileSync(join(repoRoot, 'apps', 'web', 'src', 'replay', 'published.json'), 'utf8')) as PublicReplay;

/** A fake Horizon built from the record itself, with an optional change per transaction. */
const horizon = (change: (hash: string, tx: Record<string, unknown>) => Record<string, unknown> = (_h, tx) => tx): typeof fetch =>
  (async (url: string) => {
    const hash = String(url).split('/').pop() as string;
    const exit = replay.exits.find((e) => e.tx === hash);
    if (exit === undefined) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(change(hash, { successful: true, ledger: exit.ledger, source_account: exit.source })), { status: 200 });
  }) as unknown as typeof fetch;

async function run(args: string[], fetchFn: typeof fetch): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...parts: unknown[]) => void lines.push(parts.join(' '));
  try {
    return { code: await main(args, fetchFn), out: lines.join('\n') };
  } finally {
    console.log = log;
  }
}

test('it takes no arguments and refuses any', async () => {
  await assert.rejects(main(['--tx', 'abc'], horizon()), /takes no arguments/);
  await assert.rejects(main(['x'], horizon()), /takes no arguments/);
});

test('the committed record checks out, one OK per exit', async () => {
  const { code, out } = await run([], horizon());
  assert.equal(code, 0);
  assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, replay.exits.filter((e) => e.tx !== undefined).length);
  assert.match(out, /All \d+ transactions check out\./);
});

test('the first mismatch is named and the exit code says so', async () => {
  const { code, out } = await run([], horizon((hash, tx) => (hash === replay.exits[1]?.tx ? { ...tx, ledger: (tx['ledger'] as number) + 1 } : tx)));
  assert.equal(code, 1);
  assert.match(out, /First difference: W /);
  assert.match(out, /but the table says/);
});

test('a Horizon that cannot be read is exit code 2, not a difference', async () => {
  const down = (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
  const { code, out } = await run([], down);
  assert.equal(code, 2);
  assert.ok(!out.includes('DIFFERS'));
  assert.match(out, /could not be checked/);
});
