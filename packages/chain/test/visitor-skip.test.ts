// check-live's visitor path: arming is refused on purpose while an alarm is on (the exit policy's error 10). When something known explains an alarm the
// flow is skipped with the reason; with nothing to explain it, or for any other failure, it still fails.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SimulationError } from '../src/chain.ts';
import { POLICY_ALARM_ON, explainAlarm, judgeVisitorPath, refusedForAlarm } from '../src/flowcost.ts';
import type { FlowReading } from '../src/flowcost.ts';
import { POLICY_ERRORS } from '../src/reasons.ts';

const POLICY = `C${'P'.repeat(55)}`;
const OTHER = `C${'Q'.repeat(55)}`;
const rent = { perKb: 5_810, percentOfTarget: 60, scale: 1, stateBytes: 4e9, targetBytes: 7e9 };
const ok = (flow: string, where: string): FlowReading => ({ flow, where, ceiling: flow === 'supply and arm' ? 'arming' : 'observation', fee: 120_000 });
const refused = (where: string): FlowReading => ({ flow: 'supply and arm', where, ceiling: 'arming', error: 'HostError: Error(Contract, #10)', alarmRefused: true });

test('error 10 of the policy is AlarmOn: the contract, the table of reasons and this check say the same', () => {
  const types = readFileSync(new URL('../../../contracts/exit-policy/src/types.rs', import.meta.url), 'utf8');
  assert.match(types, /AlarmOn = 10,/);
  assert.equal(POLICY_ALARM_ON, 10);
  assert.equal(POLICY_ERRORS[10]?.name, 'AlarmOn');
});

test('only the policy\'s own error 10, raised first, is a refusal for an alarm', () => {
  assert.equal(refusedForAlarm(new SimulationError('HostError: Error(Contract, #10)', undefined, [{ contract: POLICY, code: 10 }]), POLICY), true);
  // the same number raised by another contract (Blend has its own error 10), or passed on by a contract above the policy
  assert.equal(refusedForAlarm(new SimulationError('HostError: Error(Contract, #10)', undefined, [{ contract: OTHER, code: 10 }, { contract: POLICY, code: 10 }]), POLICY), false);
  assert.equal(refusedForAlarm(new SimulationError('HostError: Error(Contract, #9)', undefined, [{ contract: POLICY, code: 9 }]), POLICY), false);
  assert.equal(refusedForAlarm(new SimulationError('boom'), POLICY), false);
  assert.equal(refusedForAlarm(new Error('network'), POLICY), false);
  assert.equal(refusedForAlarm(new SimulationError('x', undefined, [{ contract: POLICY, code: 10 }]), undefined), false);
});

test('a refusal for an alarm that something explains is skipped, with the reason, and is not a failure', () => {
  const check = judgeVisitorPath([refused('Stack 1'), ok('observation', 'Stack 1'), ok('supply and arm', 'Stack 2')], rent, { 'Stack 1': 'a visitor has moved the practice price' });
  assert.equal(check.ok, true);
  assert.equal(check.warn, true);
  assert.match(check.reason, /supply and arm on Stack 1 skipped: the policy refuses to arm while an alarm is on \(error 10\), and a visitor has moved the practice price/);
  // the other flows are still checked and still reported
  assert.match(check.reason, /observation on Stack 1: /);
  assert.match(check.reason, /supply and arm on Stack 2: /);
});

test('a refusal for an alarm that nothing explains is a failure, so a broken arming is never hidden as "an alarm"', () => {
  const check = judgeVisitorPath([refused('Stack 1'), ok('observation', 'Stack 1')], rent, {});
  assert.equal(check.ok, false);
  assert.match(check.reason, /supply and arm on Stack 1 does not simulate: HostError: Error\(Contract, #10\)/);
  // an explanation for the other stack does not excuse this one
  assert.equal(judgeVisitorPath([refused('Stack 1')], rent, { 'Stack 2': 'a visitor has pulled the second cover' }).ok, false);
});

test('any other failed simulation still fails, even while an alarm is explained', () => {
  const other: FlowReading = { flow: 'supply and arm', where: 'Stack 1', ceiling: 'arming', error: 'HostError: Error(Contract, #9)' };
  const check = judgeVisitorPath([other, ok('observation', 'Stack 1')], rent, { 'Stack 1': 'a visitor has moved the practice price' });
  assert.equal(check.ok, false);
  assert.match(check.reason, /does not simulate: HostError: Error\(Contract, #9\)/);
  const observation: FlowReading = { flow: 'observation', where: 'Stack 1', ceiling: 'observation', error: 'HostError: Error(Contract, #10)', alarmRefused: true };
  assert.equal(judgeVisitorPath([observation], rent, { 'Stack 1': 'a visitor has moved the practice price' }).ok, true, 'a flag set on a flow marks it skipped only with an explanation');
});

test('what explains an alarm: the moved practice price, the pulled cover, an alarm on our check wallet; nothing known explains none', () => {
  assert.equal(explainAlarm({ priceMoved: false, coverPulled: false, checkAlarm: 0 }), undefined);
  assert.equal(explainAlarm({ priceMoved: false, coverPulled: false, checkAlarm: undefined }), undefined);
  assert.match(explainAlarm({ priceMoved: true, coverPulled: false, checkAlarm: 0 }) ?? '', /a visitor has moved the practice price/);
  assert.match(explainAlarm({ priceMoved: false, coverPulled: true, checkAlarm: 0 }) ?? '', /pulled the second cover/);
  assert.match(explainAlarm({ priceMoved: false, coverPulled: false, checkAlarm: 3 }) ?? '', /alarm 3 is on for our own check wallet/);
});
