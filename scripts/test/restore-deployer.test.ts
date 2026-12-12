import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import type { DeployerFacts } from '@astro/chain';
import { planRestore } from '../lib/deployer-restore.ts';
import { restoreDeployer } from '../restore-deployer.ts';

const good: DeployerFacts = { account: { balance: 10_000n * 10_000_000n, signers: 0, thresholds: [1, 0, 0, 0], flags: 0, signerKeys: [] } };
const other = Keypair.random();
const withExtra = (over: Partial<NonNullable<DeployerFacts['account']>>): DeployerFacts => ({ account: { ...(good.account as NonNullable<DeployerFacts['account']>), ...over } });

function run(facts: DeployerFacts, send: boolean) {
  const lines: string[] = [];
  const sent: xdr.Operation[] = [];
  let reads = 0;
  const done = restoreDeployer(
    {
      read: async () => (reads++ === 0 ? facts : good),
      send: async (op) => (sent.push(op), `hash${sent.length}`),
      say: (line) => lines.push(line),
    },
    send,
  );
  return { done, lines, sent };
}

test('restore: an account as it was made needs nothing; a missing one is a job for fund-deployer', async () => {
  const a = run(good, true);
  assert.equal(await a.done, 0);
  assert.match(a.lines.join('\n'), /already as it was made\. Nothing to change/);
  assert.deepEqual(a.sent, []);
  const gone = planRestore({});
  assert.equal(gone.ok, false);
  assert.match(gone.ok ? '' : gone.reason, /fund-deployer/);
});

test('restore: every kind of change is planned in words, and a dry run sends nothing', async () => {
  const broken = withExtra({ signers: 1, thresholds: [2, 1, 1, 2], flags: 1, signerKeys: [{ kind: 'ed25519', bytes: other.rawPublicKey() }] });
  // master 2 and high threshold 2: the master key still passes, so this is the repairable case
  const plan = planRestore(broken);
  assert.equal(plan.ok, true);
  const changes = plan.ok ? plan.plan.changes : [];
  assert.deepEqual(changes, ['master key weight 2 to 1', 'thresholds 1/1/2 to 0/0/0', 'clear account flags 1', `remove the signer ${other.publicKey()}`]);
  const dry = run(broken, false);
  assert.equal(await dry.done, 0);
  assert.deepEqual(dry.sent, [], 'a dry run sends nothing');
  const text = dry.lines.join('\n');
  assert.match(text, /Would change:/);
  assert.match(text, /master key weight 2 to 1/);
  assert.match(text, /Dry run: nothing was sent/);
});

test('restore: with --send the signer is removed first and the settings last, then the account is judged again', async () => {
  const broken = withExtra({ signers: 1, thresholds: [1, 1, 1, 1], signerKeys: [{ kind: 'ed25519', bytes: other.rawPublicKey() }] });
  const real = run(broken, true);
  assert.equal(await real.done, 2);
  assert.equal(real.sent.length, 2);
  assert.match(real.lines.join('\n'), /Afterwards: OK the public deployer account is as it was made/);
});

test('restore: when the key can no longer sign, or a flag cannot be cleared, it says new deployer and sends nothing', async () => {
  for (const facts of [withExtra({ thresholds: [0, 0, 0, 0] }), withExtra({ thresholds: [1, 0, 0, 2] }), withExtra({ flags: 4 })]) {
    const result = run(facts, true);
    assert.equal(await result.done, 0);
    assert.deepEqual(result.sent, []);
    assert.match(result.lines.join('\n'), /case 4/);
  }
  const unreadable = planRestore(withExtra({ thresholds: [] }));
  assert.equal(unreadable.ok, false);
});
