import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isPublicReplay } from '../src/replay-record.ts';
import type { PublicReplay } from '../src/replay-record.ts';
import { HORIZON_TESTNET, VERIFY_TEXT, horizonFetcher, horizonTxUrl, replayFraming, replayReaction, summaryOf, verifyReplay } from '../src/replay-check.ts';

const raw: unknown = JSON.parse(readFileSync(fileURLToPath(new URL('../../../apps/web/src/replay/published.json', import.meta.url)), 'utf8'));
assert.ok(isPublicReplay(raw), 'the committed replay is a published replay');
const replay: PublicReplay = raw;
const botSources = [...new Set(replay.exits.filter((e) => e.by === 'bot' && e.source !== undefined).map((e) => e.source as string))];

/** A fake Horizon that says what the record says. */
const honest = async (hash: string): Promise<unknown> => {
  const exit = replay.exits.find((e) => e.tx === hash);
  if (exit === undefined) throw new Error('unknown');
  return { successful: true, ledger: exit.ledger, source_account: exit.source };
};

test('the committed replay checks out against a Horizon that agrees with it', async () => {
  const verdicts = await verifyReplay(replay, botSources, honest);
  assert.equal(verdicts.length, replay.exits.filter((e) => e.tx !== undefined).length);
  assert.ok(verdicts.length >= 3);
  assert.deepEqual(verdicts.map((v) => v.state), verdicts.map(() => 'ok'));
  assert.equal(summaryOf(verdicts), `All ${verdicts.length} transactions check out.`);
  const bot = verdicts.find((v) => v.wallet === 'W');
  assert.deepEqual(bot?.lines.map((l) => l.name), ['succeeded', 'ledger', 'sender', 'distance']);
  assert.match(bot?.lines[3]?.text ?? '', /9 ledgers after the trigger and 1 ledger after the script first read the alarm, as the table says/);
  // the owner's own withdrawals have no alarm distance and are not bot transactions
  const owner = verdicts.find((v) => v.wallet === 'U');
  assert.equal(owner?.lines[3]?.state, 'none');
  assert.match(owner?.lines[2]?.text ?? '', /owner's own withdrawal/);
});

test('a transaction in another ledger than the table says is a mismatch', async () => {
  const first = replay.exits.find((e) => e.tx !== undefined && e.by === 'bot')!;
  const verdicts = await verifyReplay(replay, botSources, async (hash) => {
    const found = (await honest(hash)) as { ledger: number };
    return hash === first.tx ? { ...found, successful: true, ledger: found.ledger + 1, source_account: first.source } : found;
  });
  const bad = verdicts.find((v) => v.tx === first.tx)!;
  assert.equal(bad.state, 'mismatch');
  assert.match(bad.lines.find((l) => l.name === 'ledger')!.text, /but the table says/);
  assert.equal(bad.lines.find((l) => l.name === 'distance')!.state, 'mismatch');
  assert.match(summaryOf(verdicts), /^1 of \d+ transactions differ from the record\.$/);
});

test('a failed transaction, a stranger as sender and a wrong bot account are each a mismatch', async () => {
  const bot = replay.exits.find((e) => e.by === 'bot')!;
  const of = (change: Record<string, unknown>) => verifyReplay(replay, botSources, async (hash) => ({ ...(await honest(hash) as object), ...(hash === bot.tx ? change : {}) }));
  assert.match((await of({ successful: false })).find((v) => v.tx === bot.tx)!.lines[0]!.text, /did not succeed/);
  const stranger = (await of({ source_account: `G${'S'.repeat(55)}` })).find((v) => v.tx === bot.tx)!;
  assert.equal(stranger.state, 'mismatch');
  assert.match(stranger.lines[2]!.text, /not one of the bot's paying accounts/);
  const other = botSources.find((s) => s !== bot.source);
  if (other !== undefined) assert.match((await of({ source_account: other })).find((v) => v.tx === bot.tx)!.lines[2]!.text, /not the one the table names/);
});

test('a bot exit from an account outside the list is a mismatch even when the record names that account', async () => {
  const verdicts = await verifyReplay(replay, [], honest);
  assert.ok(verdicts.filter((v) => v.state === 'mismatch').length >= 3);
});

test('a request that fails is "could not check", never "differs"', async () => {
  const down = await verifyReplay(replay, botSources, async () => {
    throw new Error('Horizon answered 503');
  });
  assert.ok(down.every((v) => v.state === 'unchecked'));
  assert.ok(down.every((v) => v.lines.every((l) => l.state === 'unchecked' && l.text.endsWith('could not check'))));
  assert.match(summaryOf(down), /could not be checked/);
  assert.ok(!JSON.stringify(down).toLowerCase().includes('failed'));
  const odd = await verifyReplay(replay, botSources, async () => ({ hello: 'world' }));
  assert.ok(odd.every((v) => v.state === 'unchecked'));
  const partial = await verifyReplay(replay, botSources, async (hash) => {
    if (hash === replay.exits[0]?.tx) throw new Error('timeout');
    return honest(hash);
  });
  assert.equal(partial[0]?.state, 'unchecked');
  assert.ok(partial.slice(1).every((v) => v.state === 'ok'));
  assert.match(summaryOf(partial), /^\d+ of \d+ transactions checked out; 1 could not be checked/);
});

test('a mismatch outranks a request that failed', async () => {
  const verdicts = await verifyReplay(replay, botSources, async (hash) => {
    if (hash === replay.exits[0]?.tx) throw new Error('timeout');
    const found = (await honest(hash)) as { ledger: number };
    return hash === replay.exits[1]?.tx ? { ...found, successful: true, ledger: found.ledger + 2, source_account: replay.exits[1]?.source } : found;
  });
  assert.match(summaryOf(verdicts), /differ from the record/);
});

test('the fetcher asks Horizon for one transaction by a well formed hash and for nothing else', async () => {
  const hash = 'ab'.repeat(32);
  assert.equal(horizonTxUrl(hash), `${HORIZON_TESTNET}/transactions/${hash}`);
  assert.equal(horizonTxUrl('../accounts'), undefined);
  assert.equal(horizonTxUrl(`${hash}?x=1`), undefined);
  const seen: { url: string; method: string | undefined }[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    seen.push({ url, method: init?.method });
    return new Response(JSON.stringify({ successful: true }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await horizonFetcher(fake)(hash), { successful: true });
  assert.deepEqual(seen, [{ url: `${HORIZON_TESTNET}/transactions/${hash}`, method: 'GET' }]);
  await assert.rejects(horizonFetcher(fake)('../accounts'));
  const missing = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  await assert.rejects(horizonFetcher(missing)(hash), /404/);
  assert.equal(seen.length, 1);
});

test('the framing sentence is made from the replay record, not written in', () => {
  const sentence = replayFraming(replay)!;
  assert.equal(sentence, 'In the recorded rescue, the attacker borrowed 1 ledger (about 5 seconds) after the pool accepted the manipulated price, too fast for anyone to withdraw by hand. The bot had both armed wallets out 11 ledgers before the pool accepted that price.');
  const other = replayFraming({ ...replay, window: { acceptedLedger: replay.window!.acceptedLedger + 4, borrowLedger: replay.window!.borrowLedger + 6, ledgers: 2, seconds: 10 } })!;
  assert.match(other, /borrowed 2 ledgers \(about 10 seconds\) after the pool accepted the manipulated price, too fast/);
  assert.doesNotMatch(replayFraming({ ...replay, window: { acceptedLedger: replay.window!.acceptedLedger, borrowLedger: replay.window!.acceptedLedger + 5, ledgers: 5, seconds: 25 } })!, /by hand/);
  assert.match(other, /out 15 ledgers before/);
  const { window: _window, ...without } = replay;
  assert.equal(replayFraming(without as PublicReplay), undefined);
  assert.equal(replayFraming({ ...replay, exits: replay.exits.filter((e) => e.by !== 'bot') }), undefined);
});

test('the reaction sentence is made from the bot exits of the record', () => {
  assert.equal(replayReaction(replay), "In the recorded rescue, the bot's exits landed 1 to 3 ledgers after the alarm could first be read, about 5 to 15 seconds.");
  assert.match(replayReaction({ ...replay, exits: replay.exits.filter((e) => e.wallet === 'w') })!, /landed 1 ledger after the alarm could first be read, about 5 seconds\.$/);
  assert.equal(replayReaction({ ...replay, exits: [] }), undefined);
});

test('the words of the check say what it checks, what it cannot, and where history is kept', () => {
  assert.match(VERIFY_TEXT.checks, /succeeded/);
  assert.match(VERIFY_TEXT.cannot, /our own computation/);
  assert.match(VERIFY_TEXT.retention, /December 25 to 26/);
  assert.match(VERIFY_TEXT.retention, /Horizon and stellar.expert keep them/);
  assert.match(VERIFY_TEXT.command, /node scripts\/verify-replay\.ts/);
  for (const text of Object.values(VERIFY_TEXT)) assert.ok(!/[\u2013\u2014]/.test(text));
});
