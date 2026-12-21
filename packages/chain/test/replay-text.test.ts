import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PUBLISHED_FIELDS, isPublicReplay } from '../src/replay-record.ts';
import type { PublicReplay } from '../src/replay-record.ts';
import { CHECK_WALLET_EXIT, alarmsSeen, alarmsSeenText, FIELD_PHRASES, GROUPS, apartText, buildReplayView, clockText, dateText, durationText, floatUnitsText, lostText, percentText, stepFacts, txHref, unitsText, viewText } from '../src/replay-text.ts';

const published = JSON.parse(readFileSync(new URL('../../../apps/web/src/replay/published.json', import.meta.url), 'utf8')) as unknown;
const data = published as PublicReplay;

test('the published record the page shows is a published replay', () => {
  assert.ok(isPublicReplay(published));
});

test('every field the publisher can emit has a phrase in the one map', () => {
  for (const field of PUBLISHED_FIELDS) assert.ok(field in FIELD_PHRASES, `no phrase for ${field}`);
});

test('the formatters: units, percentages, negative zero, plurals, times', () => {
  assert.equal(unitsText('1580800278542'), '158,080.03');
  assert.equal(unitsText('99999999999', 4), '10,000.0000');
  assert.equal(unitsText('-149', 7), '-0.0000149');
  assert.equal(unitsText('-1', 4), '0.0000', 'a loss too small to show is not a negative zero');
  assert.equal(floatUnitsText(142684.0396487), '142,684.04');
  assert.equal(percentText(89.34867462721049), '89.3');
  assert.equal(percentText(164.21943899839172), '164');
  assert.equal(percentText(98.7999999999445), '98.8');
  assert.equal(percentText(-0.04), '0.0');
  assert.equal(apartText(142684.0396487, 142682.3617828), '0.00');
  assert.equal(dateText('2026-12-18T08:07:22.537Z'), '18 December 2026');
  assert.equal(clockText('2026-12-18T08:07:22.537Z'), '08:07 UTC');
  assert.equal(durationText('2026-12-18T08:07:22.537Z', '2026-12-18T10:08:46.000Z'), 'about 2 hours');
  assert.equal(durationText('2026-12-18T08:00:00Z', '2026-12-18T08:30:00Z'), 'about 30 minutes');
  assert.equal(lostText('-149'), 'none (it gained 0.0000149 in interest)');
  assert.equal(lostText('0'), '0.0000');
  assert.equal(lostText('1'), '0.0000001 (rounding)');
  assert.equal(lostText('86459543469'), '8,645.9543');
});

test('the window sentence says "1 ledger" for one and "2 ledgers" for two', () => {
  const one = buildReplayView({ ...data, window: { acceptedLedger: 10, borrowLedger: 11, ledgers: 1, seconds: 5 } });
  assert.match(one.window ?? '', /there was 1 ledger, about 5 seconds/);
  const two = buildReplayView({ ...data, window: { acceptedLedger: 10, borrowLedger: 12, ledgers: 2, seconds: 10 } });
  assert.match(two.window ?? '', /there were 2 ledgers, about 10 seconds/);
});

test('every field at once reads as words: no raw name, no key and value', () => {
  const step = {
    id: 'borrow',
    label: 'x',
    ledger: 1,
    time: '2026-12-18T08:07:22.000Z',
    txs: [],
    numbers: {
      ledger: 5, acceptedLedger: 6, noPriceReads: 1, fillBlocks: 1, fillLedger: 7, auctionBlock: 8, badDebt: '100000000', modelBadDebt: 10, writtenOff: '100000000', modelWrittenOff: 10, filledDebt: '1', debtLeft: '0', debtBefore: '5',
      bRateFallPercent: 12.345, supplied: '10', uReturned: '10', windowLedgers: 1, windowSeconds: 4.7, utilizationPercent: 98.123456, free: '1', withdrawable: '1', borrowAprPercent: 12.3456, borrowed: '1', borrowedAfter: '0', owed: '1', filledOwed: '1',
      valueBefore: '0', price: 0.8200001, lpDeposited: '1', exitReturned: '0', w3AlarmsSeen: [0, 3, 0], alarms: { w3: 4, w: 4 },
      before: { cover: '807999816', coverAnchor: '1000000000', threshold: '68872004465', thresholdAfter: '17736819274', warningLine: '30000000000' },
      after: { cover: '0' }, status: { warningLine: '30000000000' },
    },
  } as PublicReplay['steps'][number];
  const { facts, backstop } = stepFacts(step);
  const text = [...facts, ...backstop].join(' | ');
  for (const field of PUBLISHED_FIELDS) {
    // a camelCase name is never shown; a plain word (price, free, owed) is only wrong as a label of a value ("free: 5")
    if (/[A-Z]/.test(field) || /\d/.test(field)) assert.ok(!text.includes(field), `raw name ${field} in: ${text}`);
    else assert.ok(!new RegExp(`(^|\\| |; )${field}\\s*[:=]`).test(text), `raw name ${field} in: ${text}`);
  }
  assert.match(text, /1 read with no price/);
  assert.match(backstop[0] as string, /cover 80\.8 LP of the 100 LP it started with; T 68,872,004,465, 17,736,819,274 once pending auctions are counted; alarm 6 line 30,000,000,000/);
  assert.match(text, /the share value fell 12\.3 percent/);
  assert.match(text, /borrow rate 12\.3 percent a year/);
});

test('the page text over the published record: no "1 ledgers", no negative zero, no raw field name, every percentage rounded', () => {
  const view = buildReplayView(data);
  const lines = viewText(view);
  const text = lines.join('\n');
  assert.ok(!/\b1 ledgers\b/.test(text), '1 ledgers');
  assert.ok(!/-0(\.0+)?\b/.test(text.replace(/\d-0/g, '')), 'a negative zero');
  const factText = view.groups.flatMap((g) => g.steps.flatMap((s) => [...s.facts, ...s.backstop])).join('\n');
  for (const field of PUBLISHED_FIELDS) {
    if (/[A-Z]/.test(field) || /\d/.test(field)) assert.ok(!text.includes(field), `raw name ${field}`);
    else assert.ok(!new RegExp(`(^|\\n|; )${field}\\s*[:=]`).test(factText), `raw name ${field}`);
  }
  // every percentage has at most two decimals (two only where a model number is set beside the chain's), and the rest one at most
  for (const match of text.matchAll(/(-?\d+(?:\.\d+)?) percent/g)) assert.ok(/^-?\d+(\.\d{1,2})?$/.test(match[1] as string), match[0]);
  for (const match of text.matchAll(/(-?\d+(?:\.\d+)?) percent (?!apart)/g)) assert.ok(/^-?\d+(\.\d)?$/.test(match[1] as string), match[0]);
  // the old wrong texts are gone
  assert.ok(!text.includes('follows the real price'));
  assert.ok(!text.includes('inside that window'));
  assert.ok(!text.includes('W3 reads alarm 7'));
  assert.match(text, /whose markets and tokens are ours and move only when we trade/);
  assert.match(text, /must be out before the borrow/);
  // the facts the evidence holds are all still shown
  assert.match(text, /the model said 142,684\.04; the chain wrote off 142,682\.36 \(0\.00 percent apart\)/);
  assert.match(text, /none \(it gained 0\.0000149 in interest\)/);
  assert.match(text, /the price was accepted at ledger 6311549 after 40 reads with no price/);
  assert.match(text, /W3 saw alarms 0, 3, 0/);
  assert.match(text, /utilization 98\.8 percent/);
  assert.match(text, /borrow rate 164 percent a year/);
  assert.match(text, /the share value fell 89\.3 percent/);
  assert.match(text, /1 ledger, about 5 seconds/);
  assert.match(text, /\(about 2 hours\)/);
  assert.match(text, /18 December 2026, from 08:07 UTC to 10:08 UTC/);
});

test('the steps are grouped in the story order, every step once, and the numbering runs on', () => {
  const view = buildReplayView(data);
  assert.deepEqual(view.groups.map((g) => g.title), GROUPS.map((g) => g.title));
  const shown = view.groups.flatMap((g) => g.steps.map((s) => s.label));
  assert.equal(shown.length, data.steps.length);
  let expected = 1;
  for (const group of view.groups) {
    assert.equal(group.first, expected);
    expected += group.steps.length;
  }
});

test('the links: the revision to its commit, the pool and wallets to the explorer, every transaction to its page', () => {
  const view = buildReplayView(data);
  const links = view.run.filter((p): p is { text: string; href: string } => typeof p !== 'string');
  assert.ok(links.some((l) => l.href === `https://github.com/midasbal/Astro-la-Vista/commit/${data.revision}`));
  assert.ok(links.some((l) => l.href === `https://stellar.expert/explorer/testnet/contract/${data.pool}`));
  const walletLinks = view.wallets.rows.map((r) => r[2]).filter((p) => typeof p !== 'string');
  assert.equal(walletLinks.length, data.wallets.length);
  for (const group of view.groups) for (const step of group.steps) for (const tx of step.txs) assert.match(tx.href, /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/);
});

test('the divergence reads naturally with the refill step label', () => {
  const view = buildReplayView(data);
  const text = (view.divergence ?? []).map((p) => (typeof p === 'string' ? p : p.text)).join('');
  assert.match(text, /parted, at the step "The filler tries to put the backstop tokens it drew back into our pool's backstop, so that the keeper could observe alarm 7"\./);
  assert.match(text, /Blend refused it/);
  assert.match(text, /The closing steps still ran after it/);
});

test('the exit of our own check wallet is explained on the page, only for the record it belongs to', () => {
  const view = buildReplayView(data);
  const text = (view.alsoExited ?? []).map((p) => (typeof p === 'string' ? p : p.text)).join('');
  assert.match(text, /^The bot also exited our own check wallet on run 5 of this stack, at ledger 6311538, the same ledger as the first exit in the table \(transaction ecfc18\.\.\.52b0\)/);
  assert.match(text, /It is not in the table because the table lists only the wallets of this run\. Both runs read one price feed, so the first false alarm set alarm 3 on that wallet too, and the bot exited it as well\.$/);
  const link = (view.alsoExited ?? []).find((p) => typeof p !== 'string');
  assert.equal(typeof link === 'object' && link.href, txHref(CHECK_WALLET_EXIT.tx));
  assert.ok(viewText(view).some((line) => line.includes('also exited our own check wallet') || line.startsWith('The bot also exited')));
  // the ledger it names is the ledger of an exit in the record, so the sentence cannot outlive a different record
  assert.ok(data.exits.some((e) => e.by === 'bot' && e.ledger === CHECK_WALLET_EXIT.ledger));
  assert.equal(buildReplayView({ ...data, run: 7 }).alsoExited, undefined);
  assert.equal(buildReplayView({ ...data, exits: data.exits.filter((e) => e.ledger !== CHECK_WALLET_EXIT.ledger) }).alsoExited, undefined);
  assert.ok(!/[\u2013\u2014]/.test(text));
});

test('the limits say the late alarms still allow the exit, and never that alarms 6 and 7 are only detection', () => {
  const view = buildReplayView(data);
  assert.ok(view.limits.includes('Alarms 2, 6 and 7 come late: the policy still allows the exit, but by then the pool may have no cash left to pay it.'));
  assert.ok(!viewText(view).some((line) => /detection only|no rule can recover/.test(line)));
  // the page's own fallback (used when the record has no view) says the same
  const page = readFileSync(new URL('../../../apps/web/src/app/rescue/page.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes('Alarms 2, 6 and 7 come late: the policy still allows the exit, but by then the pool may have no cash left to pay it.'));
  assert.ok(!/detection only/.test(page));
});

test('the divergence says which alarms the record shows, read from the record, and no longer claims alarms 2 to 6 all showed', () => {
  assert.deepEqual(alarmsSeen(data), [2, 3, 4, 6]);
  const text = (buildReplayView(data).divergence ?? []).map((p) => (typeof p === 'string' ? p : p.text)).join('');
  assert.match(text, /In this recording the exit alarms that came on were 2, 3, 4 and 6\. Alarms 5 and 7 did not show: alarm 5 compares the pool price with an independent feed, which the exit rule of this practice stack is deployed without/);
  assert.match(text, /alarm 7 is the one the refused deposit was meant to bring on/);
  assert.ok(!/Alarms 2 to 6 all showed/.test(text));
  assert.ok(!/[\u2013\u2014]/.test(text));
});

test('the sentence follows the record: a recording with alarm 5 in it does not say 5 is missing', () => {
  const withFive: PublicReplay = { ...data, exits: [...data.exits, { ...(data.exits[0] as PublicReplay['exits'][number]), alarm: 5 }] };
  assert.deepEqual(alarmsSeen(withFive), [2, 3, 4, 5, 6]);
  const text = alarmsSeenText(withFive);
  assert.match(text, /were 2, 3, 4, 5 and 6\. Alarm 7 did not show/);
  assert.ok(!/alarm 5 compares/.test(text));
});
