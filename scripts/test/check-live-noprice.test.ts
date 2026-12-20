import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NO_PRICE_SETTLE_LEDGERS, explainNoPrice, noPriceRefused, splitNoPrice } from '../check-live.ts';

const arm = (where: string, error?: string) => ({ flow: 'supply and arm', where, ...(error === undefined ? { fee: 5_000_000 } : { error }) });
const NO_PRICE = 'simulation failed: HostError: Error(Contract, #6)';

test('error 6 (NoPrice) on a supply and arm is recognised, and nothing else is', () => {
  assert.equal(noPriceRefused(arm('Stack 1', NO_PRICE)), true);
  assert.equal(noPriceRefused(arm('Stack 1', 'HostError: Error(Contract, #10)')), false);
  assert.equal(noPriceRefused(arm('Stack 1')), false);
  assert.equal(noPriceRefused({ flow: 'payment', where: 'Stack 1', error: NO_PRICE }), false);
});

test('a practice move in progress, or put back within the settle window, explains a missing price; nothing else does', () => {
  assert.match(explainNoPrice({ moved: true, latest: 100 }) ?? '', /has moved the practice price/);
  assert.match(explainNoPrice({ moved: false, latest: 100, lastRestoreLedger: 100 - NO_PRICE_SETTLE_LEDGERS }) ?? '', /just put the practice price back/);
  assert.equal(explainNoPrice({ moved: false, latest: 100, lastRestoreLedger: 100 - NO_PRICE_SETTLE_LEDGERS - 1 }), undefined);
  assert.equal(explainNoPrice({ moved: false, latest: 100 }), undefined);
  assert.equal(explainNoPrice(undefined), undefined, 'a read that failed explains nothing');
});

test('an explained refusal is reported as a note and does not reach the judge; an unexplained one, or one on another stack, stays a failure', () => {
  const readings = [arm('Stack 1', NO_PRICE), arm('Stack 2', NO_PRICE), { flow: 'payment', where: 'Stack 1', fee: 1 }];
  const explained = splitNoPrice(readings, { moved: true, latest: 10 });
  assert.equal(explained.notes.length, 1);
  assert.match(explained.notes[0] ?? '', /supply and arm on Stack 1 skipped: .*error 6, NoPrice.*has moved the practice price/);
  assert.deepEqual(explained.kept.map((r) => `${r.flow} ${r.where}`), ['supply and arm Stack 2', 'payment Stack 1'], 'Stack 2 is not explained by a Stack 1 move');
  const unexplained = splitNoPrice(readings, { moved: false, latest: 10 });
  assert.equal(unexplained.notes.length, 0);
  assert.equal(unexplained.kept.length, 3);
});
