import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bundleProblems, hostRuleProblems } from '../check-bundle.ts';

test('the host rule detector flags a development rule built into a chunk and passes a production one', () => {
  const dev = 'function h(l){return"astro-la-vista.vercel.app"===l.hostname?"canonical":"localhost"===l.hostname?"development":"other"}';
  const prod = 'function h(l){return"astro-la-vista.vercel.app"===l.hostname?"canonical":"other"}';
  assert.equal(hostRuleProblems(dev).length, 1);
  assert.deepEqual(hostRuleProblems(prod), []);
  // the URL parser's own text far away from the rule is not the rule
  assert.deepEqual(hostRuleProblems(prod + 'x'.repeat(2000) + 'if("localhost"===s.host)'), []);
});

test('a secret key shape is flagged anywhere', () => {
  assert.equal(bundleProblems('var k="S' + 'A'.repeat(55) + '"').length, 1);
  assert.deepEqual(bundleProblems('var a=1'), []);
});
