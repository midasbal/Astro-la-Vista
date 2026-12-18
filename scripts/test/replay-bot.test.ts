import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOT_WAIT_LEDGERS, chooseExit, classifySender, describeSighting, exitTiming, parseReplayArgs, replayMeta, waitForBotExit } from '../lib/replay-bot.ts';
import type { ExitSighting, WaitIo } from '../lib/replay-bot.ts';

const hash = (n: number): string => n.toString(16).padStart(64, '0');
const exit = (ledger: number, n: number, extra: Partial<ExitSighting> = {}): ExitSighting => ({ ledger, rule: 1, reason: 3, txHash: hash(n), ...extra });

/** A made-up chain: the ledger moves one step each time it is asked; the exits appear at the ledger given. */
function fakeIo(start: number, appear: { at: number; sighting: ExitSighting } | undefined): WaitIo & { sleeps: number[] } {
  let ledger = start;
  const sleeps: number[] = [];
  return {
    sleeps,
    latestLedger: async () => ledger++,
    readExits: async () => (appear !== undefined && ledger >= appear.at ? [appear.sighting] : []),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
}

test('the oldest unclaimed exit of the rule after the start is chosen', () => {
  const found = [exit(90, 1), exit(110, 2), exit(105, 3), exit(120, 4, { rule: 2 })];
  assert.equal(chooseExit(found, { sinceLedger: 100, rule: 1, taken: new Set() })?.txHash, hash(3));
  assert.equal(chooseExit(found, { sinceLedger: 100, rule: 1, taken: new Set([hash(3)]) })?.txHash, hash(2));
  assert.equal(chooseExit(found, { sinceLedger: 111, rule: 1, taken: new Set() }), undefined);
  assert.equal(chooseExit(found, { sinceLedger: 100, rule: 2, taken: new Set() })?.txHash, hash(4));
  assert.equal(chooseExit([], { sinceLedger: 1, rule: 1, taken: new Set() }), undefined);
});

test('an exit that appears within the wait is found, with the wait counted in ledgers from the start', async () => {
  const io = fakeIo(200, { at: 203, sighting: exit(202, 7) });
  const result = await waitForBotExit(io, { sinceLedger: 199, rule: 1, startLedger: 200, timeoutLedgers: BOT_WAIT_LEDGERS, taken: new Set(), pollMs: 1 });
  assert.equal(result.kind, 'found');
  if (result.kind === 'found') {
    assert.equal(result.sighting.txHash, hash(7));
    assert.ok(result.waitedLedgers >= 2 && result.waitedLedgers <= 4, `waited ${result.waitedLedgers}`);
  }
});

test('an exit that was already there when the wait starts is found at once', async () => {
  const io = fakeIo(300, { at: 0, sighting: exit(298, 9) });
  const result = await waitForBotExit(io, { sinceLedger: 290, rule: 1, startLedger: 300, timeoutLedgers: BOT_WAIT_LEDGERS, taken: new Set(), pollMs: 1 });
  assert.equal(result.kind, 'found');
  assert.deepEqual(io.sleeps, []);
});

test('with no exit the wait times out after the stated ledgers, looks once more, and says the bot did not', async () => {
  const io = fakeIo(400, undefined);
  const result = await waitForBotExit(io, { sinceLedger: 399, rule: 1, startLedger: 400, timeoutLedgers: 8, taken: new Set(), pollMs: 5 });
  assert.equal(result.kind, 'timeout');
  if (result.kind === 'timeout') assert.ok(result.waitedLedgers >= 8, `waited ${result.waitedLedgers}`);
  // the last sleep is the pause before the final look (twice the poll)
  assert.equal(io.sleeps[io.sleeps.length - 1], 10);
});

test('an exit that is listed only at the last look still counts as the bot is', async () => {
  let ledger = 500;
  let reads = 0;
  const io: WaitIo = {
    latestLedger: async () => ledger++,
    readExits: async () => {
      reads += 1;
      // empty on every read until the pause before the final look has passed
      return ledger > 520 ? [exit(509, 11)] : [];
    },
    sleep: async () => {
      ledger = 521;
    },
  };
  const result = await waitForBotExit(io, { sinceLedger: 500, rule: 1, startLedger: 500, timeoutLedgers: 8, taken: new Set(), pollMs: 1 });
  assert.equal(result.kind, 'found');
  assert.ok(reads >= 2);
});

test('a node that never moves on is stopped by the poll limit', async () => {
  const io: WaitIo = { latestLedger: async () => 100, readExits: async () => [], sleep: async () => {} };
  const result = await waitForBotExit(io, { sinceLedger: 100, rule: 1, startLedger: 100, timeoutLedgers: 8, taken: new Set(), pollMs: 1, maxPolls: 5 });
  assert.equal(result.kind, 'timeout');
});

test('the sender is the bot, the script, someone else, or unknown', () => {
  const known = { bots: new Set(['GBOT']), script: new Set(['GSCRIPT']) };
  assert.equal(classifySender('GBOT', known), 'bot');
  assert.equal(classifySender('GSCRIPT', known), 'script');
  assert.equal(classifySender('GOTHER', known), 'other');
  assert.equal(classifySender(undefined, known), 'unknown');
});

test('the timing is signed: an exit before the script first read the alarm is negative', () => {
  assert.deepEqual(exitTiming(192, { alarmSeenLedger: 190, triggerLedger: 187 }), { deltaFromRead: 2, deltaFromTrigger: 5 });
  assert.deepEqual(exitTiming(189, { alarmSeenLedger: 190, triggerLedger: 187 }), { deltaFromRead: -1, deltaFromTrigger: 2 });
  const line = describeSighting('w', 'bot', exit(189, 5), { deltaFromRead: -1, deltaFromTrigger: 2 });
  assert.match(line, /1 ledgers before the script's own first read/);
  assert.match(line, /service's bot/);
});

test('the arguments: --run N and --no-bot only, the bot is the default', () => {
  assert.deepEqual(parseReplayArgs(['--run', '6']), { run: 6, mode: 'bot' });
  assert.deepEqual(parseReplayArgs(['--no-bot', '--run', '12']), { run: 12, mode: 'script' });
  assert.throws(() => parseReplayArgs([]), /Usage/);
  assert.throws(() => parseReplayArgs(['--run']), /Usage/);
  assert.throws(() => parseReplayArgs(['--run', '0']), /Usage/);
  assert.throws(() => parseReplayArgs(['--run', '6', '--force']), /Unknown argument/);
});

test('the record meta names the mode, the revision (12 characters) and unknown when there is none', () => {
  assert.deepEqual(replayMeta('bot', '0dc8c67aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ['GA', 'GB']), { mode: 'bot', revision: '0dc8c67aaaaa', botWaitLedgers: BOT_WAIT_LEDGERS, botSources: 2 });
  assert.equal(replayMeta('script', undefined, []).revision, 'unknown');
});
