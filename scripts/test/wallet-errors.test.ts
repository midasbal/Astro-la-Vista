import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { POLICY_ERRORS, SimulationError, UserError } from '@astro/chain';
import { HELPER_WORDS, POLICY_WORDS, explain, looksRaw } from '../../apps/web/src/landing/wallet-errors.ts';

const src = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const enumOf = (text: string, start: RegExp): Array<[string, number]> => {
  const body = new RegExp(`${start.source}\\s*\\{([^}]*)\\}`).exec(text)?.[1] ?? '';
  return [...body.matchAll(/^\s*(\w+)\s*=\s*(\d+)/gm)].map((m) => [m[1] as string, Number(m[2])]);
};

test('every number of the exit policy\'s Error enum has a plain sentence with a next step, and the names agree with the contract', () => {
  const policy = enumOf(src('contracts/exit-policy/src/types.rs'), /pub enum Error/);
  assert.equal(policy.length, 10);
  for (const [name, code] of policy) {
    assert.ok(POLICY_WORDS[code], `no words for ${name} (#${code})`);
    assert.equal(POLICY_ERRORS[code]?.name, name, `the chain package names #${code} ${POLICY_ERRORS[code]?.name}`);
    assert.ok((POLICY_WORDS[code]?.next ?? '').length > 10);
    assert.doesNotMatch(POLICY_WORDS[code]?.text ?? '', /#\d|Error\(/);
  }
});

test('the batch helper\'s numbers have words too', () => {
  const helper = enumOf(src('contracts/batch-helper/src/lib.rs'), /pub enum Error/);
  assert.deepEqual(helper.map(([, c]) => c), [1, 2]);
  for (const [name, code] of helper) assert.ok(HELPER_WORDS[code], `no words for ${name}`);
});

test('the three the wallet meets most are said as they are in the contract: AlarmOn (10), NoAlarm (1) and NoPrice (6)', () => {
  const policy = 'CPOLICY';
  const sim = (code: number, contract = policy) => new SimulationError(`Error(Contract, #${code})`, undefined, [{ contract, code }]);
  const alarmOn = explain(sim(10), { policy });
  assert.match(alarmOn.text, /An alarm is on right now, so the wallet cannot be armed or re-armed until it is quiet/);
  assert.match(alarmOn.next, /about two minutes/);
  assert.match(explain(sim(1), { policy }).text, /every alarm is quiet/);
  const noPrice = explain(sim(6), { policy });
  assert.match(noPrice.text, /no usable price|not available right now/);
  assert.match(noPrice.next, /about two minutes/);
  // the contract's own sentence for #10 and #6 says the same thing
  assert.match(src('contracts/exit-policy/src/types.rs'), /AlarmOn = 10/);
  assert.match(src('contracts/exit-policy/src/types.rs'), /NoPrice = 6/);
  for (const e of [alarmOn, noPrice]) assert.ok(!looksRaw(`${e.text} ${e.next}`));
});

test('an error number of another contract is not read as the policy\'s, and nothing raw ever reaches a person', () => {
  const other = new SimulationError('Error(Contract, #10)', undefined, [{ contract: 'CPOOL', code: 10 }]);
  const e = explain(other, { policy: 'CPOLICY' });
  assert.match(e.text, /The pool did not accept this request/);
  assert.ok(!/#10|Error\(/.test(`${e.text} ${e.next}`));
  const unknown = explain(new SimulationError('HostError: Error(WasmVm, InvalidAction)\nEvent log', undefined, []), {});
  assert.ok(!/HostError|WasmVm/.test(`${unknown.text} ${unknown.next}`));
  assert.ok(!looksRaw(unknown.text));
  const raw = explain(new Error('HostError: Error(Contract, #3) at foo.rs:12'), {});
  assert.ok(!/HostError|#3/.test(raw.text));
  assert.equal(explain(new UserError('Type an amount as a plain number, such as 1 or 0.5 (at most 7 decimals).')).text.startsWith('Type an amount'), true);
  assert.ok(!looksRaw('The wallet holds 10 XLM.'));
  assert.ok(looksRaw('Error(Contract, #6)'));
});

test('a cancelled passkey prompt, a network failure and a browser refusal each say what to do', () => {
  const cancelled = explain(Object.assign(new Error('x'), { name: 'NotAllowedError' }));
  assert.match(cancelled.text, /cancelled/);
  assert.match(cancelled.next, /Press the button again/);
  assert.match(explain(new TypeError('Failed to fetch')).text, /could not reach the network/);
  assert.match(explain(Object.assign(new Error('x'), { name: 'NotSupportedError' })).next, /screen lock/);
});
