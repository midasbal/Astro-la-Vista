import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
import { ALARMS, POLICY_ERRORS, alarmText, verdictText } from '../src/reasons.ts';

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
