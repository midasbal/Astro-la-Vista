import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeLogger } from '@astro/sender';
import type { ChildResult } from '@astro/sender';
import { KEEPER_CAPTURE, logKeeperPass } from '../serve.ts';
import { describeSummary, newTally, parseSummary, summaryLine } from '../lib/keeper-summary.ts';

const result = (over: Partial<ChildResult> = {}): ChildResult => ({ code: 0, signal: null, ms: 42_000, timedOut: false, lines: 120, ...over });
const logged = (r: ChildResult): Array<{ event: string; level: string; message: string }> => {
  const lines: string[] = [];
  logKeeperPass(makeLogger((line) => lines.push(line), () => new Date(0)), r);
  return lines.map((l) => JSON.parse(l) as { event: string; level: string; message: string });
};

test('the summary line has one fixed shape of numbers, and reads back to the same numbers', () => {
  const t = { ...newTally(), reserves: 14, fresh: 14, sent: 6, entries: 161, shortestDays: 44.04, extended: 3, feeStroops: 102_300, failures: 0 };
  const line = summaryLine(t);
  assert.equal(line, 'summary reserves=14/14 sent=6 entries=161 shortest_days=44.0 extended=3 fee_stroops=102300 failures=0');
  assert.deepEqual(parseSummary(line), { ...t, shortestDays: 44 });
  assert.match(describeSummary(parseSummary(line) as never), /^14 of 14 reserves fresh, 6 observed in this pass, 161 entries kept alive \(fewest days left 44\.0, 3 extended\), fee 0\.0102 lumens, 0 failures$/);
  // nonsense in the tally cannot break the shape
  assert.equal(summaryLine({ ...newTally(), shortestDays: Number.NaN, feeStroops: -5, sent: 1.9 }), 'summary reserves=0/0 sent=1 entries=0 shortest_days=0.0 extended=0 fee_stroops=0 failures=0');
  assert.match(describeSummary({ ...newTally(), failures: 1 }), /, 1 failure$/);
});

test('only a line of exactly that shape is read; anything with words in it is ignored', () => {
  assert.equal(parseSummary('summary reserves=14/14 sent=6 entries=161 shortest_days=44.0 extended=3 fee_stroops=102300 failures=0 and SABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWX'), undefined);
  assert.equal(parseSummary('summary reserves=14/14 note=hello'), undefined);
  assert.equal(parseSummary('summary reserves=14/14 sent=6 entries=161 shortest_days=44 extended=3 fee_stroops=102300 failures=0'), undefined, 'one decimal is part of the shape');
  assert.equal(parseSummary('prefix summary reserves=14/14 sent=6 entries=161 shortest_days=44.0 extended=3 fee_stroops=102300 failures=0'), undefined);
  assert.equal(parseSummary(''), undefined);
  assert.ok(KEEPER_CAPTURE.match.test('summary reserves=1/1'));
});

test('a good pass logs its ending and a sentence made of the numbers, and no output lines', () => {
  const events = logged(result({ matched: 'summary reserves=14/14 sent=14 entries=161 shortest_days=44.0 extended=0 fee_stroops=102300 failures=0', tail: ['ignored 1', 'ignored 2'] }));
  assert.deepEqual(events.map((e) => [e.level, e.message]), [
    ['info', 'keeper pass ended with exit code 0 (42 s)'],
    ['info', 'keeper summary: 14 of 14 reserves fresh, 14 observed in this pass, 161 entries kept alive (fewest days left 44.0, 0 extended), fee 0.0102 lumens, 0 failures'],
  ]);
});

test('a pass with no summary line says so; a line that does not fit the shape is not logged', () => {
  const none = logged(result({}));
  assert.equal(none[1]?.message, 'keeper summary: the pass printed no summary line');
  const forged = logged(result({ matched: 'summary reserves=14/14 sent=1 entries=1 shortest_days=1.0 extended=0 fee_stroops=1 failures=0 SABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWX' }));
  assert.ok(forged.every((e) => !/SABCDEF/.test(e.message)));
  assert.equal(forged[1]?.message, 'keeper summary: the pass printed no summary line');
});

test('after a failure or a timeout the last lines are logged as warnings, and a secret shaped text in them is replaced', () => {
  const secret = 'S' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.repeat(2).slice(0, 55);
  assert.equal(secret.length, 56);
  const failed = logged(result({ code: 1, tail: ['stack 2 could not be served: the network said no', `bad key ${secret} in a message`, 'x'.repeat(290)] }));
  assert.deepEqual(failed.map((e) => e.level), ['warn', 'warn', 'warn', 'warn']);
  assert.equal(failed[0]?.message, 'keeper pass ended with exit code 1 (42 s)');
  assert.equal(failed[1]?.message, 'keeper output: stack 2 could not be served: the network said no');
  assert.ok(!failed.some((e) => e.message.includes(secret)), 'the secret does not reach the log');
  assert.match(failed[2]?.message ?? '', /bad key \[removed\] in a message/);
  assert.ok((failed[3]?.message ?? '').length < 260, 'a long line is cut');
  const slow = logged(result({ timedOut: true, code: null, signal: 'SIGTERM', tail: ['still observing'] }));
  assert.deepEqual(slow.map((e) => [e.level, e.message]), [['warn', 'keeper pass stopped: too long (42 s)'], ['warn', 'keeper output: still observing']]);
});
