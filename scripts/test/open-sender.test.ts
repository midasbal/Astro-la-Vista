import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UserError } from '@astro/chain';
import { parseArgs } from '../open-sender.ts';

const W = `C${'A'.repeat(55)}`;

test('the open sender reads its options, defaults to Stack 1 and to the events when no wallet is named', () => {
  assert.deepEqual(parseArgs([]), { stack: '1', wallets: [], fromEvents: true, sources: 1, dryRun: false, once: false });
  assert.deepEqual(parseArgs(['--stack', '2', '--wallet', W, '--wallet', `${W}:3`, '--dry-run', '--once']), { stack: '2', wallets: [W, `${W}:3`], fromEvents: false, sources: 1, dryRun: true, once: true });
  assert.equal(parseArgs(['--wallet', W, '--from-events']).fromEvents, true);
  assert.equal(parseArgs(['--key', 'k.key']).key, 'k.key');
});

test('anything unclear is refused before a network call', () => {
  for (const bad of [['--stack', '3'], ['--wallet', 'GABC'], ['--wallet', `${W}:0`], ['--wallet'], ['--key', '--once'], ['--send'], ['--wallet', `${W}:1:2`], ['--sources', '9'], ['--key', 'k', '--sources', '2']]) assert.throws(() => parseArgs(bad), UserError);
});

test('--sources sets how many paying accounts', () => {
  assert.equal(parseArgs(['--sources', '3']).sources, 3);
});
