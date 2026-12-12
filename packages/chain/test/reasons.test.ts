import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
import { ALARMS, ALARM_3_NOTE, ALARM_3_SHORT, ALARM_6_NOTE, POLICY_ERRORS, alarmText, exitCauseText, unservedRunText, verdictText } from '../src/reasons.ts';

const source = (file: string): string => readFileSync(new URL(`../../../contracts/exit-policy/src/${file}`, import.meta.url), 'utf8');

/** `Name = 12,` lines inside `pub enum <name> { ... }`. */
function enumValues(file: string, name: string): Map<number, string> {
  const text = source(file);
  const start = text.indexOf(`pub enum ${name} {`);
  assert.ok(start >= 0, `enum ${name} not found in ${file}`);
  const body = text.slice(start, text.indexOf('\n}', start));
  const out = new Map<number, string>();
  for (const match of body.matchAll(/^\s+([A-Za-z]+) = (\d+),/gm)) out.set(Number(match[2]), match[1]!);
  return out;
}

test('alarm table matches the contract enum, and 1 is the one number that is not an alarm', () => {
  const rust = enumValues('alarm.rs', 'Reason');
  for (const [number, name] of rust) {
    if (number === 1) continue;
    assert.equal(ALARMS[number]?.name, name, `alarm ${number}`);
  }
  for (const key of Object.keys(ALARMS)) assert.ok(rust.has(Number(key)), `alarm ${key} is not in the contract`);
  assert.equal(ALARMS[1], undefined);
  assert.ok(rust.size >= 7);
});

test('policy error table matches the contract enum number for number', () => {
  const rust = enumValues('types.rs', 'Error');
  for (const [number, name] of rust) assert.equal(POLICY_ERRORS[number]?.name, name, `error ${number}`);
  for (const key of Object.keys(POLICY_ERRORS)) assert.ok(rust.has(Number(key)), `error ${key} is not in the contract`);
});

test('every text is a plain sentence with no dash, and verdict 0 always carries the caveat', () => {
  for (const reason of [...Object.values(ALARMS), ...Object.values(POLICY_ERRORS)]) {
    assert.match(reason.text, /^[A-Z].*\.$/);
    assert.ok(!DASH.test(reason.text));
  }
  assert.match(verdictText(0), /not a promise that the transaction will succeed/);
  assert.match(verdictText(10), /alarm is already on/);
  assert.match(verdictText(99), /Unknown/);
  assert.match(alarmText(99), /Unknown/);
  assert.match(alarmText(6), /suppliers/);
});

test('the cause of an exit is named from the alarm the policy recorded, and the honesty texts say what they must', () => {
  assert.equal(exitCauseText(123, 3), 'Exited at ledger 123 under alarm 3: the price feed gave no price.');
  for (const alarm of [2, 4, 5, 6, 7]) assert.match(exitCauseText(9, alarm), new RegExp(`^Exited at ledger 9 under alarm ${alarm}: .+\\.$`));
  assert.equal(exitCauseText(9, 12), 'Exited at ledger 9 under alarm 12.');
  assert.match(exitCauseText(9, 0), /did not record an alarm number/);
  for (const text of [ALARM_3_NOTE, ALARM_3_SHORT]) {
    assert.match(text, /large|big/);
    assert.match(text, /without a price for a round/);
    assert.match(text, /alarm 3/);
    assert.match(text, /deliberate/);
    assert.match(text, /only (ever )?moves? (your )?funds back/);
  }
  assert.match(ALARM_6_NOTE, /leftover record after an auction/);
  assert.match(ALARM_6_NOTE, /reads the alarm again before it moves anyone/);
  const unserved = unservedRunText(3);
  assert.match(unserved, /armed on run 3 of Stack 2/);
  assert.match(unserved, /does not watch that pool, so we will not send the exit for you/);
  assert.match(unserved, /anyone can still send the exit/);
  assert.match(unserved, /only lets them move your funds back into your own wallet/);
  for (const text of [unserved, ALARM_3_NOTE, ALARM_3_SHORT, ALARM_6_NOTE]) assert.doesNotMatch(text, /[\u2013\u2014]/);
});
