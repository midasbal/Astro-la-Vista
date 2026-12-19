import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chain } from '../src/chain.ts';
import { ReadChain, judgeLedgers, ledgerFloor, noteLedger, readSnapshot, resetLedgerFloor } from '../src/readchain.ts';

const net = { name: 'testnet', passphrase: 'Test SDF Network ; September 2015', rpcUrl: 'http://127.0.0.1:1', friendbotUrl: '' };
const none = async (): Promise<void> => undefined;

test('reads at one ledger, and not older than one already seen, are one snapshot', () => {
  assert.deepEqual(judgeLedgers([], 5), { ledger: undefined, lowest: undefined, consistent: true });
  assert.deepEqual(judgeLedgers([10, 10, 10], 9), { ledger: 10, lowest: 10, consistent: true });
  assert.equal(judgeLedgers([10, 11, 10], 0).consistent, false, 'two ledgers: a transaction could have landed between the reads');
  assert.equal(judgeLedgers([10, 10], 11).consistent, false, 'older than a ledger already seen: a node that is behind');
  assert.equal(judgeLedgers([10, 10], 10).consistent, true);
});

test('a snapshot is read again until its reads agree, and the newest try is returned, said inconsistent, when they never do', async () => {
  resetLedgerFloor();
  const chain = new ReadChain(net, { pause: none });
  const answers = [[100, 101], [101, 101]];
  let attempt = 0;
  // each try reads twice through the recording view; the ledgers come from the table above
  const result = await readSnapshot(
    chain,
    async (c) => {
      const row = answers[Math.min(attempt, answers.length - 1)] as number[];
      attempt += 1;
      const rc = c as ReadChain;
      // the recording view wraps the parent's viewAt; make the parent answer with this try's ledgers
      let i = 0;
      Object.getPrototypeOf(rc).viewAt = async () => ({ value: 1, ledger: row[i++] as number });
      await Promise.all([rc.viewAt('S', 'C', 'f'), rc.viewAt('S', 'C', 'g')]);
      return attempt;
    },
    { pause: none },
  );
  assert.equal(result.value, 2, 'the second try agreed');
  assert.equal(result.consistent, true);
  assert.equal(result.ledger, 101);
  assert.equal(ledgerFloor(), 101);
});

test('a read older than a ledger this page has seen (a transaction that was just reported done) is read again; after the last try it is returned, said not consistent', async () => {
  resetLedgerFloor();
  noteLedger(500);
  const chain = new ReadChain(net, { pause: none });
  let tries = 0;
  const result = await readSnapshot(
    chain,
    async (c) => {
      tries += 1;
      const rc = c as ReadChain;
      Object.getPrototypeOf(rc).viewAt = async () => ({ value: 1, ledger: tries >= 3 ? 500 : 498 });
      await rc.viewAt('S', 'C', 'f');
      return tries;
    },
    { pause: none },
  );
  assert.equal(result.value, 3);
  assert.equal(result.consistent, true);
  resetLedgerFloor();
  noteLedger(900);
  const stale = await readSnapshot(
    chain,
    async (c) => {
      const rc = c as ReadChain;
      Object.getPrototypeOf(rc).viewAt = async () => ({ value: 1, ledger: 890 });
      await rc.viewAt('S', 'C', 'f');
      return 'x';
    },
    { pause: none, tries: 2 },
  );
  assert.equal(stale.consistent, false);
  assert.equal(stale.ledger, 890);
  resetLedgerFloor();
});

test('a plain chain is read once: it says no ledger, so nothing is asked of it', async () => {
  const plain = new Chain(net, { pause: none });
  const result = await readSnapshot(plain, async () => 7);
  assert.deepEqual(result, { value: 7, ledger: undefined, lowest: undefined, consistent: true });
});

test('a failing read is tried again, and its error is thrown only when no try produced anything', async () => {
  const chain = new ReadChain(net, { pause: none });
  let n = 0;
  const ok = await readSnapshot(chain, async () => {
    n += 1;
    if (n < 2) throw new Error('node down');
    return n;
  }, { pause: none });
  assert.equal(ok.value, 2);
  await assert.rejects(readSnapshot(chain, async () => { throw new Error('still down'); }, { pause: none, tries: 2 }), /still down/);
});
