import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArgs } from '../top-up-trader.ts';

test('top-up-trader: nothing is sent without --send, a flag the script does not define is an error, and the amounts are capped', () => {
  assert.deepEqual(parseArgs([]), { prac: 0n, qusd: 0n, send: false });
  assert.deepEqual(parseArgs(['--prac', '2', '--qusd', '500', '--send']), { prac: 20_000_000n, qusd: 5_000_000_000n, send: true });
  assert.throws(() => parseArgs(['--help']), /Unknown argument --help/);
  assert.throws(() => parseArgs(['--prac']), /needs a whole number/);
  assert.throws(() => parseArgs(['--prac', '1.5']), /needs a whole number/);
  assert.throws(() => parseArgs(['--prac', '101']), /at most 100/);
  assert.throws(() => parseArgs(['--qusd', '10001']), /at most 10000/);
});
