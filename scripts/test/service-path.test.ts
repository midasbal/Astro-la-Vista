// The bot, the keeper and the rest of what the Railway service runs keep the readers they had when the replay was recorded. The website has its own,
// faster readers under other names (`positionOfFast`, `findExitRuleAmongFast`, `findExitRuleFast`, `readWalletFast`, and the pool readers built on them).
// These tests fail if the service ever imports or can reach one of those, or anything else made for the website, and they list the few functions of
// the shared files (readers.ts and pool.ts) that the service does reach, so that growing that list is a decision someone makes with the test open.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT, servicePath, seedFiles, withoutComments } from './service-path.ts';

const WEBSITE_ONLY = [
  // the faster readers
  'positionOfFast', 'findExitRuleAmongFast', 'findExitRuleFast', 'readWalletFast',
  // snapshot reads and the ledger floor (packages/chain/src/readchain.ts)
  'ReadChain', 'readSnapshot', 'noteLedger', 'ledgerFloor', 'resetLedgerFloor', 'judgeLedgers',
  // pool and status readers and the flows added for the pages (packages/wallet/src/pool.ts, messages.ts, stranger-ask.ts)
  'readPoolStatus', 'readPoolState', 'loadPoolState', 'suppliedPositions', 'supplyMoreOffer', 'planSupply', 'prepareSupply', 'readRule', 'prepareRearm',
  'practiceNext', 'resultStillTrue', 'askKey', 'answerIsCurrent',
  // the check of a visitor's path (packages/chain/src/flowcost.ts), used by check-live only
  'probeFlows', 'judgeVisitorPath', 'explainAlarm', 'refusedForAlarm', 'POLICY_ALARM_ON',
];

test('no file of the bot, the keeper or the service names a faster reader or anything made for the website', () => {
  const found: string[] = [];
  for (const file of seedFiles()) {
    const words = new Set(withoutComments(readFileSync(join(ROOT, file), 'utf8')).match(/[A-Za-z_$][\w$]*/g) ?? []);
    for (const name of WEBSITE_ONLY) if (words.has(name)) found.push(`${file} uses ${name}`);
    for (const word of words) if (/^[a-z][A-Za-z]*Fast$/.test(word)) found.push(`${file} uses ${word}`);
  }
  assert.deepEqual(found, []);
});

test('the service cannot reach any of them through what it does use (packages/chain and packages/wallet, followed by name)', () => {
  const path = servicePath();
  assert.ok(path.seeds.includes('packages/sender/src/backend.ts') && path.seeds.includes('scripts/serve.ts') && path.seeds.includes('scripts/keeper.ts') && path.seeds.includes('scripts/ttl-keeper.ts'));
  const mentioned = WEBSITE_ONLY.filter((name) => path.names.has(name));
  assert.deepEqual(mentioned, [], 'no reached declaration mentions a website-only name');
  const declared = path.reached.filter((r) => WEBSITE_ONLY.includes(r.name) || /Fast$/.test(r.name));
  assert.deepEqual(declared, []);
});

test('of the files that both the website and the service use, the service reaches only these functions, all of which are as they were before the website work', () => {
  const path = servicePath();
  const reachedIn = (file: string): string[] => path.reached.filter((r) => r.file === file).map((r) => r.name).sort();
  assert.deepEqual(reachedIn('packages/chain/src/readers.ts'), ['ArmedView', 'ReadContext', 'ReserveRaw', 'ReserveStats', 'Scoped', 'Viewer', 'acceptedExit', 'alarmOf', 'armedOf', 'borrowRate', 'inScope', 'positionOf', 'reserveStats', 'verdictOf'].sort());
  assert.deepEqual(reachedIn('packages/wallet/src/pool.ts'), ['Observed', 'Parts', 'PoolEnv', 'PoolRead', 'observeReserves', 'partsOf', 'policyRefusal', 'prepared', 'symbolOf'].sort());
  for (const file of ['packages/wallet/src/messages.ts', 'packages/wallet/src/stranger-ask.ts', 'packages/chain/src/index.ts']) assert.deepEqual(reachedIn(file), [], `${file} is not used by the service`);
  // flowcost.ts and readchain.ts: the service reaches a declaration of these files only by a name that another file uses too (a local variable called lumens, floor or sleep)
  assert.deepEqual(reachedIn('packages/chain/src/flowcost.ts').filter((n) => n !== 'lumens'), []);
  assert.deepEqual(reachedIn('packages/chain/src/readchain.ts').filter((n) => n !== 'floor' && n !== 'sleep'), []);
});

test('the service imports nothing from the website application', () => {
  for (const file of seedFiles()) {
    const code = withoutComments(readFileSync(join(ROOT, file), 'utf8'));
    assert.ok(!/from\s+'[^']*apps\/web\/src\/(?!generated)/.test(code), `${file} imports from the website`);
  }
});
