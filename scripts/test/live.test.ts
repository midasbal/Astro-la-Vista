// The landing's live strip, the network's heartbeat: its words, the pure logic that builds the row of ledgers (window from the newest ledger, new reads, jumps, failure and
// resume, looks and exits at their ledgers), the facts, how the page asks (only while on screen and shown, the node every 5 seconds, the board every 20, backing off),
// its stylesheet (fits from 320, tokens only, only opacity and transform move) and the check the live page is held to.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { BoardExit, BoardReport } from '@astro/chain';
import { CONNECT_ALLOW_LIST } from '@astro/chain/headers';
import {
  BEAT_WAITING,
  BOARD_MS,
  COUNT_NARROW,
  COUNT_WIDE,
  LEDGER_SECONDS,
  LIVE,
  MARGIN,
  MAX_LOOKS,
  RPC_MS,
  RPC_TIMEOUT_MS,
  WAITING,
  applyLedger,
  applyRead,
  beatCaption,
  boardLook,
  botFact,
  healthLook,
  lookOf,
  isGoodRead,
  ledgerText,
  ledgersAgo,
  newestExit,
  nextBoardDelay,
  nextDelay,
  parseLatest,
  partState,
  poolFacts,
  reframe,
  rowOf,
  spanText,
} from '../../apps/web/src/landing/live.ts';
import type { BeatState } from '../../apps/web/src/landing/live.ts';
import { liveProblems } from '../check-site.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../../apps/web/src/app/landing.css');
const feed = read('../../apps/web/src/components/LiveFeed.tsx');
const section = read('../../apps/web/src/components/Live.tsx');
const liveStart = css.lastIndexOf('/*', css.indexOf('The live strip: is the system running'));
const liveCss = css.slice(liveStart, css.indexOf('The FAQ: a count chip', liveStart));
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '');
function declarationsOf(source: string, selector: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim());
    if (selectors.includes(selector)) out.push((match[2] ?? '').replace(/\/\*[\s\S]*?\*\//g, ''));
  }
  return out;
}

const cond = (id: 'price' | 'cover' | 'debt' | 'diverged', alarm: number, state: 'quiet' | 'on' | 'unknown' | 'na' = 'quiet', tag: 'quiet' | 'ON' | 'does not apply' | 'could not be read' | 'not judged' = 'quiet') => ({ id, alarm, state, tag, text: id });
const report = (ledger: number, ago = 7, over: Partial<BoardReport> = {}): BoardReport & { ledger: number } => ({
  ledger,
  stacks: [
    { id: 'stack1', label: 'Stack 1', conditions: [cond('price', 3), cond('cover', 2), cond('debt', 6), cond('diverged', 5, 'na', 'does not apply')] },
    { id: 'stack2', label: 'Stack 2', conditions: [cond('price', 3), cond('cover', 2)] },
  ],
  bot: { state: 'ok', text: `Exit bot: it last looked ${ago} ledgers ago (it records a look about every 5 minutes; more than 120 ledgers would mean it is not running).` },
  problems: [],
  ...over,
});
const exit = (ledger: number, alarm = 3, stack: 'stack1' | 'stack2' = 'stack1', tx: string | null = 'ab'.repeat(32)): BoardExit => ({ stack, wallet: 'G', ledger, alarm, ...(tx !== null ? { tx } : {}), by: 'bot', text: 't' });
const step = (state: BeatState, ledger: number | undefined, count = COUNT_WIDE): BeatState => applyLedger(state, ledger, count);

test('the words hold no dash and (but the key line) no digit; the heading has one key word and one sentence', () => {
  for (const w of [LIVE.label, LIVE.headingParts.text, LIVE.intro, ...Object.values(LIVE.facts), LIVE.waiting, LIVE.noScript, LIVE.neverRead, LIVE.link.text, LIVE.now]) assert.ok(!/\d/.test(w), `a digit in: ${w}`);
  for (const w of [LIVE.label, LIVE.headingParts.text, LIVE.intro, ...Object.values(LIVE.facts), LIVE.waiting, LIVE.noScript, LIVE.neverRead, LIVE.link.text, ...Object.values(LIVE.key)]) assert.ok(!/[\u2013\u2014]/.test(w), `a dash in: ${w}`);
  assert.equal(LIVE.headingParts.before + LIVE.headingParts.mark + LIVE.headingParts.after, LIVE.headingParts.text);
  assert.equal(LIVE.headingParts.text, 'Is the bot watching?');
  assert.equal(LIVE.link.href, '/live');
  assert.ok(existsSync(new URL('../../apps/web/src/app/live/page.tsx', import.meta.url)), 'the link lands on the live page');
  assert.equal(LIVE.intro.split('. ').length, 1, 'one sentence');
  assert.match(LIVE.key.ledger, /Stellar test network, about 5 seconds/);
  assert.equal(LIVE.key.look, 'a recorded look at the pool. The bot makes one about every 5 minutes');
  assert.equal(`Sage: ${LIVE.key.look}.`, 'Sage: a recorded look at the pool. The bot makes one about every 5 minutes.');
});

test('the sage marker is a recorded look at the pool, not a bot check-in: the bot writes it about every 5 minutes (300 seconds), but the observer lets anyone write it, and the keeper and a visitor\'s arming do', () => {
  const liveness = read('../../packages/sender/src/liveness.ts');
  assert.match(liveness, /every few minutes it observes one reserve of the practice pool/);
  assert.match(liveness, /`observe` is\s*\/\/ open to anyone \(and the hourly keeper writes it too\)/);
  assert.match(read('../../packages/sender/src/config.ts'), /livenessSec: whole\(env\.BOT_LIVENESS_SEC, 'BOT_LIVENESS_SEC', 300, 30, 3600\)/);
  assert.match(read('../../packages/chain/src/health.ts'), /The bot's sign of life: when the observer last recorded the practice pool's XLM reserve/);
  // the contract: observe asks for no signature, so any account can write the record
  const observer = read('../../contracts/observer/src/lib.rs');
  const body = observer.slice(observer.indexOf('pub fn observe('), observer.indexOf('pub fn observe(') + 3000);
  assert.ok(!/require_auth/.test(body.slice(0, body.indexOf('\n    }\n'))), 'observe asks for no signature');
  // a visitor's arming writes it in its own transaction before the wallet's, paid by the fee source
  const pool = read('../../packages/wallet/src/pool.ts');
  assert.match(pool, /Has the observer record each reserve as its own transaction/);
  assert.match(pool, /const observed = options\.observe === false \? \[\] : await observeReserves\(env, plan\.guarded, progress\)/);
  assert.equal(LEDGER_SECONDS, 5);
  assert.equal(RPC_MS, 5000);
});

test('no place on the landing calls the marker a bot check-in or says the bot "is running" or "is fine" from it; the lines name what the record shows', () => {
  const sources = ['../../apps/web/src/landing/live.ts', '../../apps/web/src/components/LiveFeed.tsx', '../../apps/web/src/components/Live.tsx', '../../apps/web/src/app/live/LiveBoard.tsx', '../../apps/web/src/landing/live-board.ts'];
  for (const s of sources) {
    const code = read(s).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!/check-in|checkin/i.test(code), `${s} still says check-in`);
    // the health words keep "fine" for the other lines (keeper, market, deployer), in live-board.ts; the bot line goes through healthLook in the page
    if (!s.endsWith('live-board.ts')) assert.ok(!/It is running|is fine|\bfine\b/.test(code), `${s} still says the bot runs or is fine`);
    else assert.match(code, /ok: 'fine'/);
    if (s.endsWith('LiveBoard.tsx')) assert.match(code, /item\.name === 'bot' \? healthLook\(item\)/);
  }
  for (const w of [LIVE.intro, LIVE.facts.bot, LIVE.key.look]) assert.ok(!/check-in|proof of|is running/i.test(w));
  assert.match(LIVE.intro, /recorded looks at the pool and exits/);
  assert.equal(LIVE.facts.bot, 'The last recorded look');
  // the board and the health lines further down the page
  const ok = boardLook(report(1, 9).bot);
  assert.equal(ok.word, 'recent');
  assert.match(ok.text, /^Last recorded look at the practice pool: 9 ledgers ago\. .*a sign of life, not proof\.$/);
  assert.equal(boardLook({ state: 'bad', text: 'Exit bot: the bot\'s last observation of the practice reserve is 412 ledgers old (more than 120): the bot is not running.' }).text, 'Last recorded look at the practice pool: 412 ledgers ago, older than the bot leaves between looks. The bot may not be running.');
  assert.equal(boardLook({ state: 'bad', text: 'Exit bot: the observer has no record of the practice reserve: the bot has never observed it.' }).text, 'No look is recorded at the practice pool. The bot may not be running.');
  assert.deepEqual(boardLook({ state: 'unknown', text: 'Exit bot: could not be read, x.' }), { text: 'Exit bot: could not be read, x.', word: 'could not be read' });
  assert.deepEqual(healthLook({ status: 'ok', text: 'Exit bot: last seen 4 ledgers ago', ledgersAgo: 4 }), { text: 'Last recorded look at the practice pool: 4 ledgers ago. The bot makes one about every 5 minutes, and the keeper and visitors who arm can too, so it is a sign of life, not proof.', word: 'recent' });
  assert.equal(healthLook({ status: 'bad', text: 'Exit bot: never seen' }).text, 'No look is recorded at the practice pool. The bot may not be running.');
  assert.equal(healthLook({ status: 'bad', text: 'x', ledgersAgo: 300 }).word, 'no recent look');
  assert.deepEqual(healthLook({ status: 'unknown', text: 'unknown: x' }), { text: 'unknown: x', word: 'could not be read' });
});

test('the node answers the newest ledger as a whole positive number; anything else is no read', () => {
  assert.equal(parseLatest({ jsonrpc: '2.0', id: 1, result: { id: 'a', protocolVersion: 23, sequence: 6340012 } }), 6340012);
  for (const bad of [null, undefined, 'x', 5, {}, { result: null }, { result: {} }, { result: { sequence: '6340012' } }, { result: { sequence: 0 } }, { result: { sequence: -4 } }, { result: { sequence: 1.5 } }, { error: { code: -32601 } }]) assert.equal(parseLatest(bad), undefined);
});

test('the waits: 5 seconds after a good read, doubling after each failure up to half a minute; the board 20 seconds, up to a minute', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(nextDelay), [5000, 10000, 20000, 30000, 30000, 30000]);
  assert.deepEqual([0, 1, 2, 3, 9].map(nextBoardDelay), [20000, 40000, 60000, 60000, 60000]);
  assert.ok(RPC_TIMEOUT_MS < RPC_MS, 'an ask that is not answered is given up before the next is due, so asks never pile up');
  assert.equal(BOARD_MS, 20_000);
});

test('the first good read lays out the whole row at once: every ledger up to the newest, nothing beyond it, each exactly once', () => {
  const s = step(BEAT_WAITING, 1000);
  assert.equal(s.status, 'ok');
  assert.equal(s.newest, 1000);
  assert.equal(s.epoch, 1);
  const row = rowOf(s, COUNT_WIDE, [], undefined);
  assert.ok(row !== undefined);
  assert.equal(row.to, 1000);
  assert.equal(row.from, 1000 - COUNT_WIDE + 1);
  assert.equal(row.shift, MARGIN, 'the squares past the left edge are the margin');
  assert.deepEqual(row.squares.map((q) => q.ledger), Array.from({ length: COUNT_WIDE + MARGIN }, (_, k) => 1000 - COUNT_WIDE - MARGIN + 1 + k), 'consecutive ledgers, every one a ledger that exists');
  assert.ok(row.squares.every((q, k, a) => k === 0 || q.i === (a[k - 1] as { i: number }).i + 1));
  assert.equal(row.squares[row.squares.length - 1]?.newest, true);
  assert.equal(row.squares.filter((q) => q.newest).length, 1);
  assert.equal(rowOf(BEAT_WAITING, COUNT_WIDE, [], undefined), undefined, 'nothing is drawn before a read');
  // on a phone: fewer ledgers, the same meaning
  const phone = rowOf(step(BEAT_WAITING, 1000, COUNT_NARROW), COUNT_NARROW, [], undefined);
  assert.equal(phone?.squares.length, COUNT_NARROW + MARGIN);
  assert.equal(spanText(COUNT_WIDE), '10 minutes');
  assert.equal(spanText(COUNT_NARROW), '4 minutes');
});

test('a later read moves the row on by exactly the ledgers it brought, however many, and the squares that were there keep their place', () => {
  let s = step(BEAT_WAITING, 1000);
  const before = rowOf(s, COUNT_WIDE, [], undefined);
  s = step(s, 1001);
  const one = rowOf(s, COUNT_WIDE, [], undefined);
  assert.equal(one?.shift, MARGIN + 1);
  assert.equal(one?.squares.length, COUNT_WIDE + MARGIN, 'one in, one out of the margin');
  assert.equal(s.epoch, 1, 'the row slides, it is not laid out again');
  // a square that was there is the same square at the same place
  const same = before?.squares.find((q) => q.ledger === 990);
  assert.deepEqual(one?.squares.find((q) => q.ledger === 990)?.i, same?.i);
  s = step(s, 1010); // a jump of nine: they arrive together
  const jumped = rowOf(s, COUNT_WIDE, [], undefined);
  assert.equal(jumped?.shift, MARGIN + 10);
  assert.equal(jumped?.to, 1010);
  const ledgers = jumped?.squares.map((q) => q.ledger) ?? [];
  assert.ok(ledgers.includes(1005) && ledgers.includes(1009), 'every ledger of the jump is drawn: they all exist');
  assert.equal(s.epoch, 1);
  // the same number again, or an older one (a node a little behind), changes nothing
  assert.deepEqual(step(s, 1010), s);
  assert.deepEqual(step(s, 1004), s);
  // squares for the ledgers the page never "saw" are real: nothing is drawn past the newest
  assert.ok((jumped?.squares ?? []).every((q) => q.ledger <= 1010));
});

test('a jump past the whole row (the tab was away) lays it out afresh instead of sliding through hundreds of ledgers', () => {
  const s = step(step(BEAT_WAITING, 1000), 1000 + COUNT_WIDE + 50);
  assert.equal(s.epoch, 2);
  const row = rowOf(s, COUNT_WIDE, [], undefined);
  assert.equal(row?.shift, MARGIN);
  assert.equal(row?.to, 1000 + COUNT_WIDE + 50);
  // exactly the row's width forward is still a slide
  assert.equal(step(step(BEAT_WAITING, 1000), 1000 + COUNT_WIDE).epoch, 1);
});

test('a read that does not come back stops the row where it is and says so; the next good read goes on from the real newest ledger', () => {
  let s = step(step(BEAT_WAITING, 1000), 1003);
  const rowBefore = rowOf(s, COUNT_WIDE, [], undefined);
  s = step(s, undefined);
  s = step(s, undefined);
  assert.equal(s.status, 'failed');
  assert.equal(s.failures, 2);
  assert.equal(s.newest, 1003, 'no ledger is invented');
  assert.deepEqual(rowOf(s, COUNT_WIDE, [], undefined), rowBefore, 'the row has not moved');
  const c = beatCaption(s);
  assert.equal(c.stale, true);
  assert.equal(c.caption, 'The latest read did not come back. Last good ledger: 1003. Wait a minute; it reads again on its own.');
  // the chain went on meanwhile: the next good read brings it all at once, nothing in between made up
  s = step(s, 1015);
  assert.equal(s.status, 'ok');
  assert.equal(s.failures, 0);
  assert.equal(rowOf(s, COUNT_WIDE, [], undefined)?.to, 1015);
  assert.equal(beatCaption(s).stale, false);
  // never read at all
  const none = step(BEAT_WAITING, undefined);
  assert.equal(none.newest, undefined);
  assert.equal(beatCaption(none).caption, LIVE.neverRead);
  assert.equal(beatCaption(BEAT_WAITING).caption, LIVE.waiting);
  assert.equal(rowOf(none, COUNT_WIDE, [], undefined), undefined);
  // and it recovers from never reading
  assert.equal(step(none, 500).newest, 500);
});

test('a change of width lays the row out again with the number of ledgers that fit, from the same newest ledger', () => {
  const wide = step(BEAT_WAITING, 5000);
  const narrow = reframe(wide, COUNT_NARROW);
  assert.equal(narrow.epoch, 2);
  assert.equal(narrow.newest, 5000);
  assert.equal(rowOf(narrow, COUNT_NARROW, [], undefined)?.squares.length, COUNT_NARROW + MARGIN);
  assert.equal(reframe(BEAT_WAITING, 48), BEAT_WAITING);
});

test('squares fade with age by their place in the row, the first fill sweeps in from the oldest, a later square comes in at once', () => {
  let s = step(BEAT_WAITING, 2000);
  s = step(s, 2003);
  const row = rowOf(s, COUNT_WIDE, [], undefined);
  assert.ok(row !== undefined);
  const inRow = row.squares.filter((q) => q.ledger >= row.from);
  assert.equal(inRow[0]?.rank, 0);
  assert.equal(inRow[inRow.length - 1]?.rank, 1);
  for (let k = 1; k < inRow.length; k++) assert.ok((inRow[k] as { rank: number }).rank >= (inRow[k - 1] as { rank: number }).rank);
  // the first fill: squares up to the ledger of the first read sweep in by place; the ones that came after do not wait
  assert.equal(row.squares.find((q) => q.ledger === 2000)?.sweep, 2000 - row.from);
  assert.ok(row.squares.filter((q) => q.ledger <= 2000).every((q) => q.sweep >= 0));
  assert.ok(row.squares.filter((q) => q.ledger > 2000).every((q) => q.sweep === 0));
});

test('looks and exits are marked at their own ledgers, only when that ledger is on the row, an exit over a look on the same ledger', () => {
  const s = step(step(BEAT_WAITING, 3000), 3010);
  const row = rowOf(s, COUNT_WIDE, [2960, 3005, 1000, 3011], [exit(2950, 2), exit(3005, 3), exit(2000)]);
  assert.ok(row !== undefined);
  const kinds = new Map(row.squares.filter((q) => q.kind !== undefined).map((q) => [q.ledger, q.kind]));
  assert.equal(kinds.get(2960), 'look');
  assert.equal(kinds.get(2950), 'exit');
  assert.equal(kinds.get(3005), 'exit', 'an exit wins where a look falls on the same ledger');
  assert.ok(!kinds.has(1000) && !kinds.has(2000), 'a ledger off the row is not drawn');
  assert.ok(!kinds.has(3011), 'a look after the newest ledger read is not drawn: nothing is shown that this page has not read');
  assert.deepEqual(row.pins.map((p) => [p.ledger, p.kind, p.label]), [[2950, 'exit', 'exit, alarm 2'], [2960, 'look', 'look'], [3005, 'exit', 'exit, alarm 3']]);
  for (const p of row.pins) {
    assert.equal(p.i, row.squares.find((q) => q.ledger === p.ledger)?.i);
    assert.ok(Math.abs(p.x - (p.ledger - row.from) / (COUNT_WIDE - 1)) < 1e-12);
  }
  assert.equal(row.pins.find((p) => p.ledger === 3005)?.tx, 'ab'.repeat(32));
  assert.equal(rowOf(s, COUNT_WIDE, [], [exit(3000, 3, 'stack1', null)])?.pins[0]?.tx, undefined);
  // a mark slides with the row: after more ledgers it is the same place on its own ledger, further left
  const later = rowOf(step(s, 3030), COUNT_WIDE, [2960], undefined);
  const mark = (r: typeof row): number => (r.pins.find((p) => p.ledger === 2960)?.x ?? NaN);
  assert.ok(mark(later as typeof row) < mark(row));
  assert.equal(later?.pins.find((p) => p.ledger === 2960)?.i, row.pins.find((p) => p.ledger === 2960)?.i);
});

test('a look is read from the board\'s own sentence as an exact ledger, and only from a board that reads it as recent', () => {
  assert.equal(lookOf(report(9000, 14)), 8986);
  assert.equal(lookOf(report(9000, 0)), 9000);
  assert.equal(lookOf({ ...report(9000), bot: { state: 'bad', text: 'Exit bot: it last looked 412 ledgers ago, so it is not running.' } }), undefined);
  assert.equal(lookOf({ ...report(9000), bot: { state: 'unknown', text: 'x' } }), undefined);
  assert.equal(lookOf({ ...report(9000), bot: { state: 'ok', text: 'Exit bot: fine.' } }), undefined);
  assert.equal(lookOf(report(100, 500)), undefined, 'a look before the first ledger is no look');
});

test('every look the page has seen is kept, once, in order; an older cached board answer changes nothing; a failed one keeps the last good', () => {
  let s = applyRead(WAITING, report(9000, 14));
  s = applyRead(s, report(9020, 34)); // the same look again, seen later
  assert.deepEqual(s.looks, [8986]);
  s = applyRead(s, report(9100, 5));
  assert.deepEqual(s.looks, [8986, 9095]);
  const older = applyRead(s, report(9050, 3));
  assert.deepEqual(older.looks, s.looks);
  assert.equal(older.report?.ledger, 9100);
  const failed = applyRead(applyRead(s, 'failed'), { stacks: [], bot: { state: 'unknown', text: 'x' }, problems: [] });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failures, 2);
  assert.equal(failed.report?.ledger, 9100);
  assert.deepEqual(failed.looks, s.looks);
  assert.equal(applyRead(failed, report(9120, 7)).status, 'ok');
  let many = WAITING;
  for (let k = 0; k < MAX_LOOKS + 10; k++) many = applyRead(many, report(10000 + k * 100, 0));
  assert.equal(many.looks.length, MAX_LOOKS);
  assert.ok(isGoodRead(report(1)) && !isGoodRead({ ...report(1), ledger: undefined }) && !isGoodRead('failed') && !isGoodRead({ ...report(1), stacks: [] }));
});

test('the bot fact reads the board\'s own sentence, and that sentence is still the one the board writes', () => {
  assert.deepEqual(botFact(report(1).bot), { state: 'quiet', text: 'Recorded 7 ledgers ago, by whoever looked last: the bot, the keeper or a visitor.' });
  assert.equal(botFact({ state: 'ok', text: 'Exit bot: it last looked 1 ledger ago (x).' }).text, 'Recorded 1 ledger ago, by whoever looked last: the bot, the keeper or a visitor.');
  assert.deepEqual(botFact({ state: 'bad', text: "Exit bot: the bot's last observation of the practice reserve is 412 ledgers old (more than 120): the bot is not running." }), { state: 'alarm', text: 'The last look was 412 ledgers ago, longer than the bot leaves between looks. It may not be running.' });
  assert.equal(botFact({ state: 'bad', text: 'Exit bot: the observer has no record.' }).text, 'No look is recorded for a long while. The bot may not be running.');
  assert.equal(botFact({ state: 'unknown', text: 'Exit bot: could not be read, x.' }).state, 'unread');
  assert.equal(botFact({ state: 'ok', text: 'Exit bot: fine.' }).state, 'unread');
  const board = read('../../packages/chain/src/board.ts');
  assert.ok(board.includes('Exit bot: it last looked ${ledgersText(Math.max(0, latest - (ledger as number)))} ago'));
  assert.ok(board.includes('`Exit bot: ${verdict.reason}.`'));
  assert.match(read('../../packages/chain/src/format.ts'), /ledgersText = \(count: number\): string => `\$\{count\} \$\{count === 1 \? 'ledger' : 'ledgers'\}`/);
});

test('the pools: quiet, which alarms are on, which could not be read or are not judged; what does not apply is left out', () => {
  assert.deepEqual(poolFacts(report(1).stacks).map((p) => [p.name, p.state, p.text]), [['Stack 1', 'quiet', 'quiet'], ['Stack 2', 'quiet', 'quiet']]);
  const on = poolFacts([{ id: 'stack2', label: 'x', conditions: [cond('price', 3, 'on', 'ON'), cond('cover', 2), cond('debt', 6, 'unknown', 'not judged')] }]);
  assert.deepEqual([on[0]?.state, on[0]?.text], ['alarm', 'alarm 3 is on; alarm 6 not judged']);
  const unread = poolFacts([{ id: 'stack1', label: 'x', conditions: [cond('price', 3, 'unknown', 'could not be read'), cond('cover', 2)] }]);
  assert.deepEqual([unread[0]?.state, unread[0]?.text], ['unread', 'the rest quiet; alarm 3 could not be read']);
  assert.equal(poolFacts([{ id: 'stack1', label: 'x', conditions: [cond('price', 3, 'unknown', 'could not be read')] }])[0]?.text, 'alarm 3 could not be read');
  const none = poolFacts([{ id: 'stack1', label: 'x', conditions: [cond('diverged', 5, 'na', 'does not apply')] }]);
  assert.deepEqual([none[0]?.state, none[0]?.text], ['unread', 'Could not be read.']);
});

test('the newest exit is the one with the highest ledger, how many ledgers ago, with its transaction; no list is said, not guessed', () => {
  const r = report(9000, 7, { exits: { items: [exit(8000, 3, 'stack2'), exit(8990, 2, 'stack1'), exit(8500)], text: 'Exits in the last 2 days that this node still holds, newest first.' } });
  const n = newestExit(r);
  assert.equal(n.exit?.ledger, 8990);
  assert.equal(n.fact.text, 'Stack 1, under alarm 2, 10 ledgers ago.');
  assert.equal(newestExit({ ...report(9000), exits: { items: [], text: 'No exit in the last day.' } }).fact.text, 'No exit in the last day.');
  assert.match(newestExit(report(9000)).fact.text, /Could not be read/);
  assert.equal(ledgersAgo(1), '1 ledger ago');
  assert.equal(ledgersAgo(41022), '41,022 ledgers ago');
  assert.equal(ledgerText(6340031), '6,340,031');
  assert.equal(partState(0), 0);
  assert.equal(partState(1), 1);
});

test('the page asks only while the strip is on screen and the tab is shown, none before it is reached, the node every 5 seconds and the board every 20, backing off, one ask at a time', () => {
  // the two reads live in site/live-reads.ts, shared with the footer's live line; the strip asks through them and shares what it has read
  const code = `${feed}\n${read('../../apps/web/src/site/live-reads.ts')}`.replace(/\/\/.*$/gm, '');
  assert.match(feed, /const latest = readLatestLedger;/);
  assert.match(feed, /const body = await readBoard\(\);/);
  assert.match(code, /new IntersectionObserver\(\(entries\) => \{\s*for \(const entry of entries\) visible = entry\.isIntersecting;\s*update\(\);\s*\}\);/, 'no margin: nothing is asked before the section is in the window');
  assert.ok(!/rootMargin/.test(code));
  assert.match(code, /visible && !document\.hidden && alive/);
  assert.match(code, /visibilitychange/);
  assert.match(code, /if \(rpcBusy\) return/);
  assert.match(code, /if \(boardBusy\) return/);
  assert.match(code, /nextDelay\(rpcFailures\)/);
  assert.match(code, /nextBoardDelay\(boardFailures\)/);
  assert.ok(!/setInterval/.test(code), 'each wait is set after the answer, so a slow answer never piles up asks');
  assert.match(code, /method: 'getLatestLedger'/, 'the one method asked of the node');
  assert.deepEqual([...code.matchAll(/method: '(\w+)'/g)].map((m) => m[1]), ['POST', 'getLatestLedger']);
  assert.match(code, /for \(const url of appConfig\.network\.rpcs\)/, 'the public node(s) of the configuration, the next on a failure');
  assert.deepEqual([...code.matchAll(/fetch\(\s*([^,]+),/g)].map((m) => m[1]), ['url', "'/api/board'"], 'the node and the board, nothing else (in the strip and in the shared reads)');
  assert.match(code, /applyLedger\(s, ledger, countRef\.current\)/);
  assert.match(code, /applyRead\(s, body\)/);
  assert.match(code, /RPC_TIMEOUT_MS/);
  assert.match(code, /matchMedia\('\(min-width: 40rem\)'\)/, 'fewer ledgers on a phone');
  assert.ok(!/localStorage|sessionStorage|sendBeacon|XMLHttpRequest/.test(code));
  assert.ok(!/style=/.test(section));
  // the CSP already lets the page ask the node: nothing was added to it
  const config = JSON.parse(read('../../apps/web/src/generated/app-config.json')) as { network: { rpcs: string[] } };
  for (const url of config.network.rpcs) assert.ok(CONNECT_ALLOW_LIST.includes(new URL(url).origin), `${url} is in the connect list`);
  assert.deepEqual([...CONNECT_ALLOW_LIST], ['https://soroban-testnet.stellar.org', 'https://friendbot.stellar.org', 'https://horizon-testnet.stellar.org']);
});

test('the server\'s markup carries no style: the first style is written in the browser, once a ledger has been read', () => {
  const code = feed.replace(/\/\/.*$/gm, '');
  assert.match(code, /style=\{row === undefined \? undefined : vars\(\{ '--count': count \}\)\}/);
  assert.match(code, /style=\{row === undefined \? undefined : vars\(\{ '--shift': row\.shift \}\)\}/);
  // the squares and marks exist only when there is a row
  assert.match(code, /\{row\?\.squares\.map/);
  assert.match(code, /\{row\?\.pins\.map/);
  assert.equal([...code.matchAll(/style=\{/g)].length, 4, 'a row, a track, a square and a mark: no other element is styled');
});

test('the stylesheet: one column from 320, three from 48rem; the row clips and the digit box clips, nothing else; only opacity and transform move; no gradient, glow or colour literal', () => {
  const rules = stripComments(liveCss);
  assert.match(declarationsOf(rules, '.live-facts').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(rules, /@media \(min-width: 48rem\)\s*\{\s*\.live-facts\s*\{\s*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.ok(declarationsOf(rules, '.live-facts').some((d) => /max-width:\s*none/.test(d)), 'not narrowed by the page\'s measure');
  assert.ok(declarationsOf(rules, '.live-fact').some((d) => /min-width:\s*0/.test(d)));
  assert.ok(declarationsOf(rules, '.live-fact dd').some((d) => /overflow-wrap:\s*anywhere/.test(d)), 'long words break');
  assert.ok(declarationsOf(rules, '.live-panel').some((d) => /min-width:\s*0/.test(d)));
  const clipped = [...rules.matchAll(/([^{}]+)\{([^{}]*overflow:\s*(?:hidden|auto|scroll|clip)[^{}]*)\}/g)].map((m) => (m[1] ?? '').trim());
  assert.deepEqual(clipped, ['.live-digit', '.live-row']);
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop-filter|blur\(|will-change/.test(rules));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(rules), 'every colour is a token');
  for (const d of declarationsOf(rules, '.live-row')) assert.ok(!/(^|;)\s*width:/.test(d), 'the row is as wide as its panel');
  for (const m of rules.matchAll(/(?<!min-|max-|line-)(width|height):\s*(\d+(?:\.\d+)?)(px|rem)/g)) assert.ok(Number(m[2]) * (m[3] === 'rem' ? 16 : 1) <= 140, `a fixed ${m[1]} of ${m[2]}${m[3]}`);
  // the row's geometry is the container's: the pitch is its width over the count, the track moves by whole places, the squares keep theirs
  assert.match(declarationsOf(rules, '.live-track').join(' '), /--pitch:\s*calc\(100cqw \/ var\(--count\)\)/);
  assert.match(declarationsOf(rules, '.live-track').join(' '), /transform:\s*translateX\(calc\(var\(--shift\) \* var\(--pitch\) \* -1\)\)/);
  assert.match(declarationsOf(rules, '.live-row').join(' '), /container-type:\s*inline-size/);
  assert.match(declarationsOf(rules, '.live-sq').join(' '), /transform:\s*translateX\(calc\(var\(--i\) \* var\(--pitch\)\)\)/);
  // what moves: transforms and opacity only (a transition on background-color is a colour, not a layout)
  const frames = [...rules.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)];
  assert.deepEqual(frames.map((f) => f[1]), ['live-in', 'live-roll-in', 'live-roll-out']);
  for (const f of frames) for (const prop of new Set([...(f[2] ?? '').matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]))) assert.ok(['opacity', 'transform'].includes(prop as string), `${f[1]} animates ${prop}`);
  for (const m of rules.matchAll(/transition:\s*([^;]+);/g)) for (const part of (m[1] ?? '').replace(/\([^)]*\)/g, '(x)').split(',')) assert.match(part.trim(), /^(none|transform |opacity |background-color )/, `a transition of ${part.trim()}`);
  // reduced motion: no sliding, no rolling, no fading in: the row and the number change in place
  assert.match(rules, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.live-track,\s*\.live-sq,\s*\.live-pin,\s*\.live-digit-in,\s*\.live-digit-out\s*\{\s*transition:\s*none;\s*animation:\s*none;\s*\}\s*\.live-digit-out\s*\{\s*display:\s*none;/);
  // one gap above (the section) and, through the home content, below; no second gap under the last block
  assert.ok(declarationsOf(css, '.live').some((d) => /padding-top:\s*var\(--section-gap\)/.test(d)));
  assert.ok(!declarationsOf(css, '.live').some((d) => /padding-bottom|margin/.test(d)));
  assert.ok(!declarationsOf(css, '.live-actions').some((d) => /margin-bottom|padding-bottom/.test(d)));
  const page = read('../../apps/web/src/app/page.tsx');
  assert.ok(page.indexOf('<How />') < page.indexOf('<Live />') && page.indexOf('<Live />') < page.indexOf('<Faq />'));
  assert.ok(!page.includes('home-rest') && !page.includes('BoardPanel'), 'the old home panels are on /live, not here');
});

// ---- the check the live page is held to

const served =
  '<main><section class="live" id="live" aria-labelledby="live-title"><div class="live-inner"><p class="live-label">Live</p><div class="live-head"><h2 id="live-title">Is the bot <span class="mark" data-trust-mark=""><span class="mark-word">watching</span><span class="mark-stop">?</span></span></h2>' +
  `<p class="live-intro">${LIVE.intro.replace(/'/g, '&#x27;')}</p></div><div class="live-panel"><div class="live-top"><p class="live-wait">Not read yet.</p></div><div class="live-row" aria-hidden="true"><div class="live-track"></div></div>` +
  `<p class="live-ends" aria-hidden="true"><span>10 minutes ago</span><span>now</span></p><p class="live-key"><span class="live-key-item">${LIVE.key.ledger}</span> <span class="live-key-item"><i class="live-swatch" data-kind="look" aria-hidden="true"></i> Sage: <!-- -->${LIVE.key.look}<!-- -->.</span> <span class="live-key-item"><i class="live-swatch" data-kind="exit" aria-hidden="true"></i> Crimson: ${LIVE.key.exit}.</span></p>` +
  `<noscript><p class="live-noscript">${LIVE.noScript.replace(/'/g, '&#x27;')}</p></noscript></div>` +
  '<dl class="live-facts"><div class="live-fact" data-live-part=""><dt>The last recorded look</dt><dd><i class="live-state" data-state="unread" aria-hidden="true"></i><span>Not read yet.</span></dd></div>' +
  '<div class="live-fact" data-live-part=""><dt>The pools, now</dt><dd><ul class="live-list"><li><span>Not read yet.</span></li></ul></dd></div>' +
  '<div class="live-fact" data-live-part=""><dt>The newest exit</dt><dd><span>Not read yet.</span></dd></div></dl>' +
  '<p class="live-actions" data-live-part=""><a class="quiet-link" href="/live">Read the whole live board</a></p></div></section></main>';

test('the page check accepts the strip as the server sends it and names what is wrong otherwise', () => {
  assert.deepEqual(liveProblems(served), []);
  assert.match(liveProblems('<main></main>').join(), /no live strip/);
  assert.match(liveProblems(served.replace('aria-labelledby="live-title"', '')).join(), /not named by its heading/);
  assert.match(liveProblems(served.replace('>watching<', '>sleeping<')).join(), /live heading is/);
  assert.match(liveProblems(served.replace(' data-trust-mark=""', '')).join(), /exactly one word/);
  assert.match(liveProblems(served.replace(' aria-hidden="true"><div class="live-track">', '><div class="live-track">')).join(), /not hidden from a screen reader/);
  assert.match(liveProblems(served.replace('<div class="live-track"></div>', '<div class="live-track"><i class="live-sq"></i></div>')).join(), /server sent a square/);
  assert.match(liveProblems(served.replace('Crimson: an exit.', 'Red.')).join(), /key line lacks/);
  assert.match(liveProblems(served.replace('<dt>The pools, now</dt>', '<dt>Pools</dt>')).join(), /fact 2 is not labelled/);
  assert.match(liveProblems(served.replace('<span>Not read yet.</span></dd></div></dl>', '<span>6,340,031</span></dd></div></dl>')).join(), /fact 3 should say "Not read yet\."/);
  assert.match(liveProblems(served.replace(/<noscript>[\s\S]*<\/noscript>/, '')).join(), /without a script/);
  assert.match(liveProblems(served.replace('href="/live"', 'href="#x"')).join(), /one link/);
  assert.match(liveProblems(served.replace('</p></div></section>', '</p><a href="/check">x</a></div></section>')).join(), /one link/);
  assert.match(liveProblems(served.replace('<div class="live-row"', '<div style="--count:120" class="live-row"')).join(), /style attribute/);
  assert.match(liveProblems(served.replace('</dl>', '</dl><script>1</script>')).join(), /script tag/);
  assert.match(liveProblems(served.replace('<div class="live-fact" data-live-part=""><dt>The newest exit</dt><dd><span>Not read yet.</span></dd></div>', '')).join(), /2 facts, expected 3/);
});
