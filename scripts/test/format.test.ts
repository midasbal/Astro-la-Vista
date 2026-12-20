import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readyLine } from '../../apps/web/src/lib/format.ts';

test('the ready line under the buttons says what confirming does, the fee against its limit and how many passkey prompts', () => {
  const line = readyLine('Ready to supply 10 XLM and arm the Standard exit rule.', { fee: 6_076_638, cap: 12_000_000, prompts: 1 });
  assert.equal(line, 'Ready to supply 10 XLM and arm the Standard exit rule. Network fee: about 0.61 XLM, at most 1.2 XLM: the limit we set so a fee can never surprise you. Confirming shows 1 passkey prompt.');
  assert.match(readyLine('x', { fee: 1, cap: 2, prompts: 2 }), /Confirming shows 2 passkey prompts\.$/);
});
