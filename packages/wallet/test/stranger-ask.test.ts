import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SimulationError } from '@astro/chain';
import { STRANGER_TEXT, acceptedAnswer, askAsStranger, refusedAnswer } from '../src/stranger-ask.ts';
import type { AskDeps } from '../src/stranger-ask.ts';

const deps = (over: Partial<AskDeps>): AskDeps => ({ verdict: async () => 0, simulate: async () => ({ fee: 123_456 }), refusalOf: () => undefined, ...over });

test('accepted: the policy says yes and the whole exit simulates, said with the fee and with nothing sent', async () => {
  const answer = await askAsStranger(deps({}));
  assert.equal(answer.kind, 'accepted');
  assert.equal(answer.text, acceptedAnswer(123_456).text);
  assert.match(answer.text, /^Accepted\. Sent from an address that belongs to no one, with no key and no signature/);
  assert.match(answer.text, /an alarm is on, and the exit can only move this wallet's funds back into the wallet itself/);
  assert.match(answer.text, /Nothing was sent\./);
  assert.match(answer.text, /about 0\.0123 lumens in fees, paid by the sender, not by the wallet/);
});

test('refused: a verdict that is not 0 is refused with the policy\'s reason, and the whole exit is not even simulated', async () => {
  let simulated = 0;
  const answer = await askAsStranger(deps({ verdict: async () => 1, simulate: async () => { simulated += 1; return { fee: 1 }; } }));
  assert.equal(answer.kind, 'refused');
  assert.match(answer.text, /^Refused\. The alarm is quiet, so nobody may exit the position yet\. Nothing was sent/);
  assert.match(answer.text, /Nothing was sent\. Anyone who tried now would get the same answer, the bot included\.$/);
  assert.equal(simulated, 0);
});

test('refused: the policy accepted a moment ago but refuses in the simulation, and the pool may refuse on its own', async () => {
  const policyError = new SimulationError('HostError: Error(Contract, #7)');
  const raced = await askAsStranger(deps({ simulate: async () => { throw policyError; }, refusalOf: () => 'The policy refused: no alarm is on.' }));
  assert.equal(raced.kind, 'refused');
  assert.match(raced.text, /^Refused\. The policy refused: no alarm is on\. Nothing was sent\./);
  const pool = await askAsStranger(deps({ simulate: async () => { throw new SimulationError('HostError: Error(Contract, #1205)'); } }));
  assert.equal(pool.kind, 'refused');
  assert.match(pool.text, /The policy accepts, but the network refused the whole transaction in its check: HostError: Error\(Contract, #1205\)/);
});

test('unknown: a network that cannot be asked is unknown, never accepted and never refused', async () => {
  const noVerdict = await askAsStranger(deps({ verdict: async () => { throw new Error('RPC error 503'); } }));
  assert.equal(noVerdict.kind, 'unknown');
  assert.match(noVerdict.text, /could not be asked: RPC error 503\. Nothing was sent\./);
  const noSimulation = await askAsStranger(deps({ simulate: async () => { throw new Error('timeout'); } }));
  assert.equal(noSimulation.kind, 'unknown');
  assert.match(noSimulation.text, /the whole transaction could not be simulated: timeout/);
});

test('the words carry no dash and the refusal always ends on the same plain sentence', () => {
  for (const text of [...Object.values(STRANGER_TEXT), acceptedAnswer(1).text, refusedAnswer('A reason').text]) assert.ok(!/[\u2013\u2014]/.test(text));
  assert.equal(refusedAnswer('A reason.').text, refusedAnswer('A reason').text);
});
