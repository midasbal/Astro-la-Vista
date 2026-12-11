import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFlow, createStart } from '../src/createflow.ts';
import type { CreateEvent, CreateState } from '../src/createflow.ts';
import { settle } from '../src/settle.ts';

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
