import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Chain } from '../src/chain.ts';
import { UserError } from '../src/errors.ts';
import { addressesOf, assetOf, readContextFor, requireOwn, selectStack, stacksNaming } from '../src/stack.ts';
import type { StackConfig } from '../src/stack.ts';

const c = (n: number): string => `C${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[n % 26]!.repeat(54)}${String(Math.floor(n / 26) + 2)}`;
const one: StackConfig = { id: 'stack1', label: 'one', pool: c(1), backstop: c(2), policy: c(3), observer: c(4), helper: c(9), assets: { QUSD: c(7), PRAC: c(5) }, reserves: [{ asset: c(5), index: 0 }] };
const two: StackConfig = { id: 'stack2', label: 'two', run: 4, pool: c(11), backstop: c(12), policy: c(13), observer: c(14), helper: c(9), assets: { QUSD: c(7), PUSDC: c(15) }, reserves: [{ asset: c(15), index: 0 }] };
const both = [one, two];

test('a stack is chosen by its id, and an unknown id is an error, never a default', () => {
  assert.equal(selectStack(both, 'stack2'), two);
  assert.throws(() => selectStack(both, 'stack3'), UserError);
  assert.throws(() => selectStack(both, ''), UserError);
});

test('an address of one stack is refused for the other; shared ones (helper, quote token) and unknown ones (wallets) pass', () => {
  assert.throws(() => requireOwn(both, one, two.pool!, 'The pool'), /belongs to stack2, not to stack1/);
  assert.throws(() => requireOwn(both, two, one.policy!, 'The policy'), /belongs to stack1, not to stack2/);
  assert.equal(requireOwn(both, one, one.pool!, 'The pool'), one.pool);
  assert.equal(requireOwn(both, one, c(9), 'The helper'), c(9));
  assert.equal(requireOwn(both, two, c(7), 'The quote token'), c(7));
  assert.equal(requireOwn(both, two, c(21), 'The wallet'), c(21));
  assert.deepEqual(stacksNaming(both, c(9)), ['stack1', 'stack2']);
});

test('read contexts carry the policy and backstop of their own stack only', () => {
  const chain = {} as Chain;
  const a = readContextFor(chain, one, 'GVIEWER');
  const b = readContextFor(chain, two, 'GVIEWER');
  assert.deepEqual([a.policy, a.backstop], [one.policy, one.backstop]);
  assert.deepEqual([b.policy, b.backstop], [two.policy, two.backstop]);
  assert.throws(() => readContextFor(chain, { ...one, policy: undefined }, 'G'), UserError);
});

test('assets resolve on their own stack only; the stacks share no pool, backstop, policy or observer', () => {
  assert.equal(assetOf(two, 'PUSDC'), c(15));
  assert.throws(() => assetOf(one, 'PUSDC'), UserError);
  const own = (s: StackConfig): string[] => [s.pool!, s.backstop, s.policy!, s.observer!];
  for (const address of own(one)) assert.ok(!addressesOf(two).includes(address));
  for (const address of own(two)) assert.ok(!addressesOf(one).includes(address));
});
