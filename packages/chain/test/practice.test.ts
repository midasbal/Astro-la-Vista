import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRACTICE_LIMITS, judgeDrip, judgeJump, judgeRestore, waitText } from '../src/practice.ts';
import type { DripFacts, MoveFacts } from '../src/practice.ts';

const L = PRACTICE_LIMITS;
const facts = (over: Partial<MoveFacts> = {}): MoveFacts => ({ latest: 10_000, moved: false, lastJumpLedger: undefined, lastRestoreLedger: undefined, jumpsToday: 0, ...over });
const drip = (over: Partial<DripFacts> = {}): DripFacts => ({ kind: 'xlm', balance: 0n, toWalletToday: 0, allToday: 0, ...over });

test('a jump is allowed only when the price is not moved, 24 ledgers after the last restore, and under the daily ceiling', () => {
  assert.deepEqual(judgeJump(facts()), { ok: true });
  const moved = judgeJump(facts({ moved: true, lastJumpLedger: 9_990 }));
  assert.equal(moved.ok, false);
  assert.equal((moved as { limit: string }).limit, 'already moved');
  assert.equal((moved as { freeInLedgers: number }).freeInLedgers, 20, 'a restore is possible 30 ledgers after the move, 10 have passed');
  const recent = judgeJump(facts({ lastRestoreLedger: 9_990 }));
  assert.equal((recent as { limit: string }).limit, 'after a restore');
  assert.equal((recent as { freeInLedgers: number }).freeInLedgers, L.jumpAfter - 10);
  assert.match((recent as { text: string }).text, /free in about \d+ seconds/);
  assert.deepEqual(judgeJump(facts({ lastRestoreLedger: 10_000 - L.jumpAfter })), { ok: true });
  assert.equal((judgeJump(facts({ jumpsToday: L.jumpsPerDay })) as { limit: string }).limit, 'daily ceiling');
  assert.deepEqual(judgeJump(facts({ jumpsToday: L.jumpsPerDay - 1 })), { ok: true });
});

test('a restore needs a moved price and waits 30 ledgers after the move; a move whose start is older than the node keeps is restorable', () => {
  assert.equal((judgeRestore(facts()) as { limit: string }).limit, 'not moved');
  const early = judgeRestore(facts({ moved: true, lastJumpLedger: 9_980 }));
  assert.equal((early as { limit: string }).limit, 'after a move');
  assert.equal((early as { freeInLedgers: number }).freeInLedgers, L.restoreAfter - 20);
  assert.deepEqual(judgeRestore(facts({ moved: true, lastJumpLedger: 10_000 - L.restoreAfter })), { ok: true });
  assert.deepEqual(judgeRestore(facts({ moved: true, lastJumpLedger: undefined })), { ok: true });
});

test('a drip needs a low balance, at most 2 a day per wallet, and room under the site-wide ceiling of its kind', () => {
  assert.deepEqual(judgeDrip(drip({ balance: L.drip.xlmBelow - 1n })), { ok: true });
  assert.equal((judgeDrip(drip({ balance: L.drip.xlmBelow })) as { limit: string }).limit, 'balance');
  assert.equal((judgeDrip(drip({ kind: 'pusdc', balance: L.drip.pusdcBelow })) as { limit: string }).limit, 'balance');
  assert.deepEqual(judgeDrip(drip({ kind: 'pusdc', balance: L.drip.pusdcBelow - 1n })), { ok: true });
  assert.equal((judgeDrip(drip({ toWalletToday: L.drip.perWalletPerDay })) as { limit: string }).limit, 'per wallet');
  assert.equal((judgeDrip(drip({ allToday: L.drip.xlmPerDay })) as { limit: string }).limit, 'daily ceiling');
  assert.deepEqual(judgeDrip(drip({ kind: 'pusdc', allToday: L.drip.xlmPerDay })), { ok: true }, 'the two kinds count apart');
  assert.equal((judgeDrip(drip({ kind: 'pusdc', allToday: L.drip.pusdcPerDay })) as { limit: string }).limit, 'daily ceiling');
});

test('waits are said in seconds and minutes', () => {
  assert.equal(waitText(3), 'about 15 seconds');
  assert.equal(waitText(30), 'about 3 minutes');
});

// The limits come from the chain's own events and balances: a fake chain that answers like the node shows the counts are read, not remembered.
import { Asset, Keypair, Networks, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { readDripFacts, readExits, readMoveFacts, readTransfers } from '../src/practice.ts';
import { addr } from '../src/scval.ts';
import type { Chain } from '../src/chain.ts';
import type { StackConfig } from '../src/stack.ts';

const contractId = (n: number): string => Keypair.fromRawEd25519Seed(Buffer.alloc(32, n)).publicKey();

function fakeChain(options: { latest: number; indexed?: number; name?: string; changed?: number; oldest?: number; events: { ledger: number; topics: xdr.ScVal[]; value: xdr.ScVal }[]; balances?: Record<string, bigint> }): Chain {
  const calls: string[] = [];
  return {
    network: { passphrase: Networks.TESTNET },
    latestLedger: async () => options.latest,
    read: async (contract: string, fn: string, args: xdr.ScVal[]) => {
      calls.push(fn);
      if (fn === 'name') return options.name ?? 'PRAC:unset';
      if (fn === 'balance') return options.balances?.[`${contract}:${(args[0] as xdr.ScVal).toXDR('base64')}`] ?? 0n;
      return null;
    },
    server: {
      getHealth: async () => ({ oldestLedger: options.oldest ?? 1 }),
      getLedgerEntries: async () => ({ entries: options.changed === undefined ? [] : [{ lastModifiedLedgerSeq: options.changed }] }),
      getEvents: async (request: { startLedger?: number }) => ({
        events: options.events.filter((e) => e.ledger >= (request.startLedger ?? 0)).map((e) => ({ ledger: e.ledger, topic: e.topics, value: e.value })),
        cursor: undefined,
        latestLedger: options.indexed ?? options.latest,
      }),
    },
  } as unknown as Chain;
}

const transfer = (ledger: number, from: string, to: string, amount: bigint) => ({
  ledger,
  topics: [xdr.ScVal.scvSymbol('transfer'), addr(from), addr(to), xdr.ScVal.scvString('native')],
  value: nativeToScVal(amount, { type: 'i128' }),
});

test('drip facts are counted from the dispenser\'s own transfer events in the last day, to the wallet and to everyone', async () => {
  const dispenser = Keypair.random().publicKey();
  const a = Keypair.random().publicKey();
  const b = Keypair.random().publicKey();
  const latest = 100_000;
  const chain = fakeChain({
    latest,
    events: [
      transfer(latest - 30_000, dispenser, a, 5n), // older than a day: not counted
      transfer(latest - 5_000, dispenser, a, 5n),
      transfer(latest - 4_000, dispenser, b, 5n),
      transfer(latest - 100, dispenser, a, 5n),
    ],
  });
  const facts = await readDripFacts(chain, 'xlm', 'CTOKEN', dispenser, a);
  assert.equal(facts.allToday, 3);
  assert.equal(facts.toWalletToday, 2);
  assert.equal(facts.balance, 0n);
  assert.equal(judgeDrip(facts).ok, false, 'two gifts to this wallet in a day is the limit');
  const other = await readDripFacts(chain, 'xlm', 'CTOKEN', dispenser, Keypair.random().publicKey());
  assert.equal(other.toWalletToday, 0);
});

test('an event window older than the node keeps is moved up to what it has, and an empty window is not an error', async () => {
  const chain = fakeChain({ latest: 200_000, oldest: 150_000, events: [transfer(160_000, Keypair.random().publicKey(), Keypair.random().publicKey(), 1n), transfer(120_000, Keypair.random().publicKey(), Keypair.random().publicKey(), 1n)] });
  const seen = await readTransfers(chain, 'CTOKEN', {}, 10);
  assert.deepEqual(seen.map((e) => e.ledger), [160_000], 'the event of ledger 120,000 is before what the node keeps');
  const same = fakeChain({ latest: 100, oldest: 90, events: [] });
  assert.deepEqual(await readTransfers(same, 'CTOKEN', {}, 50), []);
});

test('the move facts: the jumper holding the practice token is "moved", and the last change of its trustline is the ledger of the move (or of the restore)', async () => {
  const jumper = Keypair.random().publicKey();
  const issuer = Keypair.random().publicKey();
  const prac = new Asset('PRAC', issuer).contractId(Networks.TESTNET);
  const market = contractId(9);
  const stack = { id: 'stack1', label: '', backstop: '', practiceMarket: market, assets: { QUSD: 'CQ', PRAC: prac }, reserves: [] } as unknown as StackConfig;
  const latest = 50_000;
  const held = { [`${prac}:${addr(jumper).toXDR('base64')}`]: 123n };
  const moved = await readMoveFacts(fakeChain({ latest, changed: latest - 400, events: [transfer(latest - 900, jumper, market, 60n), transfer(latest - 400, jumper, market, 60n)], balances: held, name: `PRAC:${issuer}` }), stack, jumper);
  assert.equal(moved.moved, true);
  assert.equal(moved.displaced, 123n);
  assert.equal(moved.lastJumpLedger, latest - 400, 'from the trustline entry, not from the event list');
  assert.equal(moved.lastRestoreLedger, undefined);
  assert.equal(moved.jumpsToday, 2, 'the daily count is read from events');
  // right after a jump the event list may not show it yet; the trustline does, so a restore is still held back
  const lagging = await readMoveFacts(fakeChain({ latest, changed: latest - 1, events: [], balances: held, name: `PRAC:${issuer}` }), stack, jumper);
  assert.equal(judgeRestore(lagging).ok, false);
  const back = await readMoveFacts(fakeChain({ latest, changed: latest - 10, events: [], name: `PRAC:${issuer}` }), stack, jumper);
  assert.equal(back.moved, false);
  assert.equal(back.lastRestoreLedger, latest - 10);
  assert.equal(back.lastJumpLedger, undefined);
  assert.equal(judgeJump(back).ok, false, 'a restore 10 ledgers ago holds the next move back');
  // a token whose name does not lead to its own contract id is refused
  await assert.rejects(() => readMoveFacts(fakeChain({ latest, events: [], name: `PRAC:${Keypair.random().publicKey()}` }), stack, jumper), /not the asset it names/);
});

test('exits of a wallet are read from the policy\'s exit event, ledger and rule', async () => {
  const wallet = Keypair.random().publicKey();
  const chain = fakeChain({ latest: 1_000, events: [{ ledger: 900, topics: [xdr.ScVal.scvSymbol('exit'), addr(wallet), nativeToScVal(2, { type: 'u32' })], value: nativeToScVal({ reason: 3 }) }] });
  assert.deepEqual(await readExits(chain, 'CPOLICY', wallet, 800), [{ ledger: 900, rule: 2, reason: 3 }]);
});

test('the node looks through a limited run of ledgers per request: an empty page with a cursor short of the newest ledger is not the end', async () => {
  const dispenser = Keypair.random().publicKey();
  const a = Keypair.random().publicKey();
  const latest = 100_000;
  const cursorAt = (ledger: number): string => `${(BigInt(ledger) << 32n).toString().padStart(19, '0')}-0000000001`;
  const pages = [
    { events: [], cursor: cursorAt(90_000), latestLedger: latest },
    { events: [{ ledger: 95_000, topic: [xdr.ScVal.scvSymbol('transfer'), addr(dispenser), addr(a), xdr.ScVal.scvString('native')], value: nativeToScVal(5n, { type: 'i128' }) }], cursor: cursorAt(latest), latestLedger: latest },
  ];
  let calls = 0;
  const chain = { network: { passphrase: Networks.TESTNET }, latestLedger: async () => latest, read: async () => 0n, server: { getHealth: async () => ({ oldestLedger: 1 }), getEvents: async () => pages[calls++] } } as unknown as Chain;
  const facts = await readDripFacts(chain, 'xlm', 'CTOKEN', dispenser, a);
  assert.equal(calls, 2, 'the second page was asked for');
  assert.equal(facts.toWalletToday, 1);
});

test('the daily ceiling of price moves is 300, said in the refusal, and a count of ledgers is singular for one', () => {
  assert.equal(L.jumpsPerDay, 300);
  assert.match((judgeJump(facts({ jumpsToday: 300 })) as { text: string }).text, /limit of 300 price moves/);
  assert.deepEqual(judgeJump(facts({ jumpsToday: 299 })), { ok: true });
  assert.match((judgeJump(facts({ lastRestoreLedger: 9_999 })) as { text: string }).text, /was put back 1 ledger ago/);
  assert.match((judgeJump(facts({ lastRestoreLedger: 9_998 })) as { text: string }).text, /was put back 2 ledgers ago/);
  assert.match((judgeRestore(facts({ moved: true, lastJumpLedger: 9_999 })) as { text: string }).text, /was moved 1 ledger ago/);
});
