import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFlow, createStart } from '../src/createflow.ts';
import type { CreateEvent, CreateState } from '../src/createflow.ts';
import { readFirst, settle } from '../src/settle.ts';
import { messages, owns, resultLine } from '../src/messages.ts';
import type { Messages } from '../src/messages.ts';

const nowait = async () => undefined;

test('settle reads again until the change shows, gives up with the last value, and throws only when no read ever worked', async () => {
  let n = 0;
  const seen = await settle(async () => ++n, (v) => v >= 3, { pause: nowait });
  assert.deepEqual(seen, { value: 3, settled: true });
  n = 0;
  const never = await settle(async () => ++n, () => false, { tries: 3, pause: nowait });
  assert.deepEqual(never, { value: 3, settled: false });
  let failures = 0;
  const flaky = await settle(
    async () => {
      if (++failures < 3) throw new Error('rpc down');
      return 7;
    },
    (v) => v === 7,
    { pause: nowait },
  );
  assert.deepEqual(flaky, { value: 7, settled: true });
  await assert.rejects(settle(async () => { throw new Error('always'); }, () => true, { tries: 2, pause: nowait }), /always/);
});

test('creating: "not finished" exists only after a step failed once the passkey was made, never while the creation is going on', () => {
  type S = { id: number };
  const signer: S = { id: 1 };
  const run = (events: CreateEvent<S>[]): CreateState<S> => events.reduce<CreateState<S>>((state, event) => createFlow(state, event), createStart);
  // in progress, with the passkey already made: working, not stranded
  assert.equal(run([{ type: 'begin' }, { type: 'passkey', signer }]).step, 'working');
  // a successful creation never passes through stranded
  const steps: string[] = [];
  let state: CreateState<S> = createStart;
  const events: CreateEvent<S>[] = [{ type: 'begin' }, { type: 'passkey', signer }, { type: 'finished' }];
  for (const event of events) {
    state = createFlow(state, event);
    steps.push(state.step);
  }
  assert.deepEqual(steps, ['working', 'working', 'done']);
  // the passkey prompt failed or was cancelled: nothing is left behind
  assert.equal(run([{ type: 'begin' }, { type: 'failed', message: 'cancelled' }]).step, 'idle');
  // a later step failed: the passkey is kept and said so
  const stranded = run([{ type: 'begin' }, { type: 'passkey', signer }, { type: 'failed', message: 'friendbot' }]);
  assert.equal(stranded.step, 'stranded');
  assert.equal(stranded.step === 'stranded' ? stranded.signer : undefined, signer);
  // trying again keeps the passkey (no new prompt) and is working again, not stranded
  const again = createFlow(stranded, { type: 'retry' });
  assert.deepEqual(again, { step: 'working', signer });
  assert.equal(createFlow(again, { type: 'finished' }).step, 'done');
  // a second begin while working changes nothing
  assert.equal(createFlow({ step: 'working', signer }, { type: 'begin' }).step, 'working');
});

test('the first read of a new wallet is tried again by itself and shows no note once one read works; a note only when none did', async () => {
  let reads = 0;
  const wallet = await readFirst(
    async () => {
      if (++reads < 4) throw new Error('not visible yet');
      return 'read';
    },
    { pause: nowait },
  );
  assert.deepEqual([wallet, reads], ['read', 4]);
  let tries = 0;
  await assert.rejects(readFirst(async () => { tries += 1; throw new Error('still not'); }, { tries: 3, pause: nowait }), /still not/);
  assert.equal(tries, 3);
});

test('each action owns its own messages: starting another hides them, a disarm after an arm shows only the disarm, clearing hides all', () => {
  let state: Messages = {};
  const send = (event: Parameters<typeof messages>[1]) => (state = messages(state, event));
  send({ type: 'start', action: 'arm' });
  assert.deepEqual([owns(state, 'arm'), owns(state, 'disarm')], [true, false]);
  send({ type: 'done', action: 'arm', hash: 'aaaa' });
  assert.deepEqual(state.result, { action: 'arm', hash: 'aaaa' });
  // the disarm starts: the arming's lines and its Done are no longer anyone's to show
  send({ type: 'start', action: 'disarm' });
  assert.deepEqual([owns(state, 'arm'), owns(state, 'disarm'), state.result], [false, true, undefined]);
  send({ type: 'done', action: 'disarm', hash: 'bbbb' });
  assert.equal(owns(state, 'arm'), false);
  assert.match(resultLine(state.result?.action ?? 'arm'), /^Disarmed/);
  send({ type: 'clear' });
  assert.deepEqual(state, {});
});
