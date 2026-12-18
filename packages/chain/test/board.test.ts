import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';
import { ageText, armedWallets, divergenceFromStatus, exitsFrom, judgeBoardCover, judgeDebt, judgeDivergence, judgePrices, knownWallets, parseEvent, boardPriceText } from '../src/board.ts';
import type { ParsedEvent } from '../src/board.ts';
import type { StatusView } from '../src/readers.ts';

const NOW = 1_800_000_000;
const WALLET = `C${'A'.repeat(55)}`;
const POLICY = `C${'B'.repeat(55)}`;
const POLICY2 = `C${'D'.repeat(55)}`;

test('prices: every reserve priced is quiet, and the oldest age is said', () => {
  const verdict = judgePrices([{ symbol: 'XLM', price: 22_000_000n, timestamp: BigInt(NOW - 70) }, { symbol: 'PRAC', price: 1n, timestamp: BigInt(NOW - 310) }], NOW);
  assert.equal(verdict.state, 'quiet');
  assert.equal(verdict.alarm, 3);
  assert.match(verdict.text, /oldest is 5 minutes old/);
});

test('prices: no price is the condition behind alarm 3, a day old or a stamp ahead is too', () => {
  assert.equal(judgePrices([{ symbol: 'XLM' }], NOW).state, 'on');
  assert.match(judgePrices([{ symbol: 'XLM' }], NOW).text, /no price for XLM/);
  assert.equal(judgePrices([{ symbol: 'XLM', price: 1n, timestamp: BigInt(NOW - 86_401) }], NOW).state, 'on');
  assert.equal(judgePrices([{ symbol: 'XLM', price: 1n, timestamp: BigInt(NOW - 86_400) }], NOW).state, 'quiet');
  assert.equal(judgePrices([{ symbol: 'XLM', price: 1n, timestamp: BigInt(NOW + 61) }], NOW).state, 'on');
  assert.equal(judgePrices([{ symbol: 'XLM', price: 1n, timestamp: BigInt(NOW + 60) }], NOW).state, 'quiet');
});

test('prices: a reading that failed is unknown, never quiet, and a missing price still wins over it', () => {
  assert.equal(judgePrices([{ symbol: 'XLM', unreadable: true }], NOW).state, 'unknown');
  assert.equal(judgePrices([], NOW).state, 'unknown');
  assert.equal(judgePrices([{ symbol: 'XLM', unreadable: true }, { symbol: 'PRAC', price: 1n, timestamp: BigInt(NOW) }], NOW).state, 'unknown');
  assert.equal(judgePrices([{ symbol: 'XLM', unreadable: true }, { symbol: 'PRAC' }], NOW).state, 'on');
});

test('cover: quiet under the queue limit, on at it, unknown when it could not be read', () => {
  assert.equal(judgeBoardCover({ queuedPct: 0n }).state, 'quiet');
  assert.match(judgeBoardCover({ queuedPct: 0n }).text, /0.00 percent of the backstop cover is queued to leave \(alarm 2 at 30.00 percent\)/);
  assert.equal(judgeBoardCover({ queuedPct: 2_999_999n }).state, 'quiet');
  const on = judgeBoardCover({ queuedPct: 3_000_000n });
  assert.equal(on.state, 'on');
  assert.match(on.text, /halved since a wallet armed is shown on that wallet's page/);
  assert.equal(judgeBoardCover(undefined).state, 'unknown');
});

test('debt: a fresh record of nothing is quiet, of debt is on, an old or missing record is unknown', () => {
  const small = 40n;
  assert.equal(judgeDebt({ record: { ledger: 990, value: 0n, complete: true }, latest: 1_000, threshold: small }).state, 'quiet');
  assert.match(judgeDebt({ record: { ledger: 990, value: 0n, complete: true }, latest: 1_000, threshold: small }).text, /below alarm 6's warning line/);
  assert.match(judgeDebt({ record: { ledger: 990, value: 0n, complete: true }, latest: 1_000, threshold: 6_400_000_000_000n }).text, /above alarm 6's warning line/);
  assert.equal(judgeDebt({ record: { ledger: 990, value: 5n, complete: false }, latest: 1_000, threshold: small }).state, 'on');
  assert.match(judgeDebt({ record: { ledger: 990, value: 5n, complete: false }, latest: 1_000, threshold: small }).text, /lower bound/);
  assert.equal(judgeDebt({ record: { ledger: 1_000, value: 0n, complete: true }, latest: 1_000 + 2_520, threshold: small }).state, 'quiet');
  const old = judgeDebt({ record: { ledger: 1_000, value: 0n, complete: true }, latest: 1_000 + 2_521, threshold: small });
  assert.equal(old.state, 'unknown');
  assert.match(old.text, /2521 ledgers old/);
  assert.equal(judgeDebt({ record: null, latest: 1_000, threshold: small }).state, 'unknown');
  assert.equal(judgeDebt({ record: undefined, latest: 1_000, threshold: undefined }).state, 'unknown');
});

test('divergence: the pool price is set beside the feed with its percent, on only past the highest price the feed supports', () => {
  const input = { symbol: 'XLM', poolPrice: 22_401_799n, poolDecimals: 7, referencePrice: 223_302_691_890_538n, referenceDecimals: 14, room: 5_164_918n };
  const quiet = judgeDivergence(input);
  assert.equal(quiet.condition.state, 'quiet');
  assert.equal(quiet.reflector?.poolPrice, '2.2401');
  assert.equal(quiet.reflector?.feedPrice, '2.2330');
  assert.equal(quiet.reflector?.apart, '0.32 percent above');
  assert.match(quiet.condition.text, /11.7 percent above the feed at the Cautious level and 23.5 percent at Standard/);
  const on = judgeDivergence({ ...input, room: -1n });
  assert.equal(on.condition.state, 'on');
  const below = judgeDivergence({ ...input, poolPrice: 20_000_000n });
  assert.equal(below.reflector?.apart, '10.43 percent below');
});

test('divergence: a missing price or comparison is unknown, never quiet', () => {
  assert.equal(judgeDivergence(undefined).condition.state, 'unknown');
  const base = { symbol: 'XLM', poolPrice: 1n, poolDecimals: 7, referencePrice: 1n, referenceDecimals: 7, room: 1n };
  assert.equal(judgeDivergence({ ...base, referencePrice: null }).condition.state, 'unknown');
  assert.match(judgeDivergence({ ...base, referencePrice: null }).condition.text, /no fresh price for XLM/);
  assert.equal(judgeDivergence({ ...base, poolPrice: null }).condition.state, 'unknown');
  assert.equal(judgeDivergence({ ...base, room: null }).condition.state, 'unknown');
  assert.equal(judgeDivergence({ ...base, referenceDecimals: null }).condition.state, 'unknown');
});

test('divergence from a policy status: the asset a feed lists, or none', () => {
  const none = { assets: [{ asset: WALLET }, { asset: POLICY }] } as unknown as StatusView;
  assert.equal(divergenceFromStatus(none, () => 'X'), 'none');
  const listed = { assets: [{ asset: WALLET }, { asset: POLICY, price: 5n, reference: POLICY2, reference_price: 6n, reference_decimals_now: 7, room_reference: 2n }] } as unknown as StatusView;
  assert.deepEqual(divergenceFromStatus(listed, (a) => (a === POLICY ? 'XLM' : '?')), { symbol: 'XLM', poolPrice: 5n, poolDecimals: 7, referencePrice: 6n, referenceDecimals: 7, room: 2n });
});

const BOT = `G${'B'.repeat(55)}`;
const STRANGER = `G${'S'.repeat(55)}`;
const policies = new Map<string, 'stack1' | 'stack2'>([[POLICY, 'stack1'], [POLICY2, 'stack2']]);
const exit = (ledger: number, txHash: string | undefined, policy = POLICY, rule = 2, reason = 3): ParsedEvent => ({ kind: 'exit', policy, wallet: WALLET, rule, ledger, txHash, reason });

test('exits: newest first, sender named as the bot, another account, or unreadable', () => {
  const senders = new Map<string, string | undefined>([['a', BOT], ['b', STRANGER], ['c', undefined]]);
  const items = exitsFrom([exit(10, 'a'), exit(30, 'b'), exit(20, 'c', POLICY2), exit(40, undefined)], policies, senders, new Set([BOT]));
  assert.deepEqual(items.map((i) => [i.ledger, i.by, i.stack]), [[40, 'unknown', 'stack1'], [30, 'other', 'stack1'], [20, 'unknown', 'stack2'], [10, 'bot', 'stack1']]);
  assert.match(items[3]!.text, /^Exited at ledger 10 under alarm 3: the price feed gave no price\. Sent by the exit bot\.$/);
  assert.match(items[1]!.text, /not one of the bot's paying accounts/);
  assert.equal(items[3]!.tx, 'a');
  assert.equal(items[0]!.tx, undefined);
});

test('exits: events of the owner rule, of another contract, and arming events are not exits', () => {
  const arming: ParsedEvent = { ...exit(5, 'z'), kind: 'armed' };
  assert.equal(exitsFrom([exit(10, 'a', POLICY, 0), exit(11, 'b', WALLET), arming], policies, new Map(), new Set()).length, 0);
});

test('exits: at most eight, the newest', () => {
  const many = Array.from({ length: 12 }, (_, i) => exit(100 + i, `h${i}`));
  const items = exitsFrom(many, policies, new Map(), new Set());
  assert.equal(items.length, 8);
  assert.equal(items[0]!.ledger, 111);
  assert.equal(items[7]!.ledger, 104);
});

test('armed: counts different wallets on our policies only', () => {
  const armed = (wallet: string, policy = POLICY, rule = 1): ParsedEvent => ({ kind: 'armed', policy, wallet, rule, ledger: 1, txHash: undefined, reason: 0 });
  assert.equal(armedWallets([armed(WALLET), armed(WALLET), armed(POLICY2), armed(WALLET, POLICY2), armed(WALLET, WALLET), armed(POLICY, POLICY, 0), exit(1, 'x')], policies), 3);
  assert.equal(armedWallets([], policies), 0);
});

test('an event is read from its topics and data, and one of another shape is dropped', () => {
  const entry = new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('reason'), val: xdr.ScVal.scvU32(3) });
  const real = StrKey.encodeContract(Buffer.alloc(32, 1));
  const event = {
    topic: [xdr.ScVal.scvSymbol('exit'), new Address(real).toScVal(), xdr.ScVal.scvU32(2)],
    value: xdr.ScVal.scvMap([entry]),
    ledger: 77,
    txHash: 'ab'.repeat(32),
    contractId: { toString: () => POLICY },
  } as unknown as rpc.Api.EventResponse;
  assert.deepEqual(parseEvent(event), { kind: 'exit', policy: POLICY, wallet: real, rule: 2, ledger: 77, txHash: 'ab'.repeat(32), reason: 3 });
  assert.equal(parseEvent({ ...event, topic: [xdr.ScVal.scvSymbol('other')] } as unknown as rpc.Api.EventResponse), undefined);
  assert.equal(parseEvent({ ...event, topic: [] } as unknown as rpc.Api.EventResponse), undefined);
});

test('prices and ages read plainly', () => {
  assert.equal(boardPriceText(22_401_799n, 7), '2.2401');
  assert.equal(boardPriceText(10_000_000n, 7), '1.0000');
  assert.equal(boardPriceText(1n, 7), '0.0000');
  assert.equal(ageText(70), '70 seconds');
  assert.equal(ageText(310), '5 minutes');
  assert.equal(ageText(7_200), '2 hours');
  assert.equal(ageText(300_000), '3 days');
});

test('every condition carries a tag that matches its reason: quiet, ON, does not apply, could not be read, or not judged', () => {
  assert.equal(judgePrices([{ symbol: 'XLM', price: 1n, timestamp: BigInt(NOW) }], NOW).tag, 'quiet');
  assert.equal(judgePrices([{ symbol: 'XLM' }], NOW).tag, 'ON');
  assert.equal(judgeBoardCover({ queuedPct: 3_000_000n }).tag, 'ON');
  assert.equal(judgeDivergence({ symbol: 'XLM', poolPrice: 5n, poolDecimals: 7, referencePrice: 5n, referenceDecimals: 7, room: 1n }).condition.tag, 'quiet');
  assert.equal(judgeDivergence({ symbol: 'XLM', poolPrice: 5n, poolDecimals: 7, referencePrice: 5n, referenceDecimals: 7, room: -1n }).condition.tag, 'ON');
  // a reading that did not come back says it may work on a retry
  const unread = [judgePrices([{ symbol: 'XLM', unreadable: true }], NOW), judgePrices([], NOW), judgeBoardCover(undefined), judgeDebt({ record: undefined, latest: 1, threshold: undefined }), judgeDivergence(undefined).condition];
  for (const condition of unread) {
    assert.equal(condition.state, 'unknown');
    assert.equal(condition.tag, 'could not be read');
    assert.match(condition.text, /could not be read, .* It may read on the next refresh\.$/);
  }
  assert.equal(judgePrices([{ symbol: 'XLM', unreadable: true }], NOW).text, 'Prices: could not be read, the price of XLM did not come back. It may read on the next refresh.');
  // a record that is too old or missing is not judged, and says why
  const old = judgeDebt({ record: { ledger: 1, value: 0n, complete: true }, latest: 2_600, threshold: 40n });
  assert.equal(old.tag, 'not judged');
  assert.match(old.text, /^Bad debt: not judged, the last record is 2599 ledgers old \(the policy uses a record up to 2520 ledgers old\)\./);
  assert.equal(judgeDebt({ record: null, latest: 1, threshold: undefined }).tag, 'not judged');
  const noFeed = judgeDivergence({ symbol: 'XLM', poolPrice: 5n, poolDecimals: 7, referencePrice: null, referenceDecimals: 7, room: null }).condition;
  assert.equal(noFeed.tag, 'not judged');
  assert.match(noFeed.text, /not judged, the feed has no fresh price for XLM, so the policy does not compare/);
});

test('no visible text of a judge says "unknown" or "failed"', () => {
  const texts = [
    judgePrices([{ symbol: 'XLM', unreadable: true }], NOW).text, judgePrices([], NOW).text, judgeBoardCover(undefined).text, judgeDebt({ record: undefined, latest: 1, threshold: undefined }).text,
    judgeDebt({ record: null, latest: 1, threshold: undefined }).text, judgeDivergence(undefined).condition.text, judgeDivergence({ symbol: 'X', poolPrice: null, poolDecimals: 7, referencePrice: null, referenceDecimals: null, room: null }).condition.text,
  ];
  for (const text of texts) assert.ok(!/unknown|failed/i.test(text), text);
});

test('an exit says whose wallet it was when it is one of ours, and an unknown wallet gets no label', () => {
  const labels = new Map([[WALLET, 'our own check wallet on Stack 2, run 5']]);
  const [ours, others] = exitsFrom([exit(10, 'a'), { ...exit(5, 'b'), wallet: POLICY }], policies, new Map([['a', BOT]]), new Set([BOT]), labels);
  assert.equal(ours?.label, 'our own check wallet on Stack 2, run 5');
  assert.equal(ours?.wallet, WALLET);
  assert.match(ours?.text ?? '', /Sent by the exit bot\. This was our own check wallet on Stack 2, run 5\.$/);
  assert.equal(others?.label, undefined);
  assert.ok(!/This was/.test(others?.text ?? ''));
  assert.match(others?.text ?? '', /the sender did not come back from the network \(it may read on the next refresh\)\.$/i);
});

test('roles are read from the replay, the check wallets and the probe wallet, and from nothing else', () => {
  const replay = { run: 6, wallets: [{ wallet: 'W3', role: 'armed', alarms: [3], supplied: '1', returned: '1', stillInPool: '0', lost: '0', txs: [], address: POLICY }, { wallet: 'U', role: 'unarmed', alarms: [], supplied: '1', returned: '1', stillInPool: '0', lost: '0', txs: [] }] };
  const known = knownWallets({ replay, checkWallets: [{ stack: 'stack1', wallet: WALLET }, { stack: 'stack2', run: 5, wallet: POLICY2 }], probeWallet: BOT });
  assert.deepEqual(known, [
    { address: POLICY, label: "the replay's wallet W3 (run 6)" },
    { address: WALLET, label: 'our own check wallet on Stack 1' },
    { address: POLICY2, label: 'our own check wallet on Stack 2, run 5' },
    { address: BOT, label: 'our own probe wallet' },
  ]);
  assert.deepEqual(knownWallets({}), []);
});
