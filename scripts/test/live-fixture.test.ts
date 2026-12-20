// The live board and the check page against text shaped like the real board's: a fixture made from the code that writes the board's sentences (board-fixture.ts), shown through the
// same plain-words step the pages use. It fails on a bare record key, a padded zero, and "both armed wallets" (the record has three armed wallets).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { PublicReplay } from '@astro/chain/replay';
import { exitCauseText } from '@astro/chain';
import { boardDeep, boardText } from '../../apps/web/src/lib/board-text.ts';
import { hasBareKey } from '../../apps/web/src/lib/wallet-names.ts';
import { exitRecord } from '../../apps/web/src/landing/live-board.ts';
import { framingText, revealCopy, windowFacts } from '../../apps/web/src/landing/facts.ts';
import { buildOutcome } from '../../apps/web/src/landing/replay-page.ts';
import { verdictLine } from '../../apps/web/src/landing/wallet-status.ts';
import { boardFixture, healthFixture } from './board-fixture.ts';

const record = JSON.parse(readFileSync(new URL('../../apps/web/src/replay/published.json', import.meta.url), 'utf8')) as PublicReplay;
const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** every string of a structure that is a sentence (identifiers and machine words are skipped, as the pages skip them) */
function sentences(value: unknown, key?: string, out: string[] = []): string[] {
  const skip = new Set(['href', 'tx', 'wallet', 'address', 'id', 'stack', 'by', 'state', 'tag', 'name', 'status', 'label']);
  if (typeof value === 'string') { if (key === undefined || !skip.has(key)) out.push(value); }
  else if (Array.isArray(value)) value.forEach((v) => sentences(v, key, out));
  else if (value !== null && typeof value === 'object') for (const [k, v] of Object.entries(value)) sentences(v, k, out);
  return out;
}
const PADDED = /\d\.\d*0(?![\d.])/;
const problems = (text: string): string[] => [
  ...(hasBareKey(text.replace(/\bW-2\b/g, '')) ? ['a bare key'] : []),
  ...(PADDED.test(text) ? ['a padded zero'] : []),
  ...(/both armed wallets/i.test(text) ? ['"both armed wallets"'] : []),
  ...(/the replay's wallet|our own (check|probe) wallet/.test(text) ? ['a board label in a sentence'] : []),
];

test('the fixture is shaped like the real board: it has the very forms that were found on the live page', () => {
  const raw = sentences(boardFixture()).join('\n');
  assert.match(raw, /Sent by the exit bot\. This was the replay's wallet W2 \(run 6\)\./);
  assert.match(raw, /0\.00 percent of the backstop cover is queued to leave \(alarm 2 at 30\.00 percent\)/);
  assert.match(raw, /30\.00 percent of the backstop cover is queued to leave/);
  assert.match(raw, /This was our own check wallet on Stack 2, run 5\./);
  assert.ok(boardFixture().exits?.items.length === 8);
  // so the checks below would fail if the plain-words step were missing
  assert.ok(problems(raw).length > 0);
});

test('the fixture follows the sentences the board writes: the forms copied from readBoard and readHealth are still there', () => {
  const board = read('packages/chain/src/board.ts');
  for (const form of ["`Exit bot: it last looked ${ledgersText(Math.max(0, latest - (ledger as number)))} ago (it records a look about every 5 minutes; more than ${HEALTH_LIMITS.livenessLedgers} ledgers would mean it is not running).`", "`Exits ${window} that this node still holds, newest first.`", "armed ${window} (counted from the arming events the node still holds; some may have disarmed or exited since).`"]) assert.ok(board.includes(form), form);
  const health = read('packages/chain/src/health.ts');
  for (const form of ['`Exit bot: last seen ${ledgersText(', '`Keeper: every reserve looked at within ${ledgersText(', 'Wallet creation: deployer account intact', 'Practice price: ${apart}% from the real price']) assert.ok(health.includes(form), form);
});

test('what /live shows from the board: no bare key, no padded zero, no "both armed wallets", every exit named plainly', () => {
  const shown = boardDeep(boardFixture());
  const health = boardDeep(healthFixture());
  const all = [...sentences(shown), ...sentences(health)];
  assert.deepEqual(all.flatMap((text) => problems(text).map((p) => `${p}: ${text.slice(0, 120)}`)), []);
  const items = shown.exits?.items ?? [];
  const records = items.map(exitRecord);
  assert.deepEqual(records.map((r) => r.who), [
    'Armed wallet B of the recorded rescue (run 6)', 'Armed wallet A of the recorded rescue (run 6)', 'Armed wallet C of the recorded rescue (run 6)',
    "Run 5's check wallet (Stack 2)", 'The check wallet of Stack 1', 'Our own probe wallet', 'A wallet', 'Unarmed wallet of the recorded rescue (run 6)',
  ]);
  assert.match(records[0]?.text ?? '', /Sent by the exit bot\. This was Armed wallet B of the recorded rescue \(run 6\)\.$/);
  assert.match(records[3]?.text ?? '', /This was Run 5's check wallet \(Stack 2\)\.$/);
  assert.equal(shown.stacks[1]?.conditions[1]?.text.startsWith('Backstop cover: 30 percent of the backstop cover is queued to leave (alarm 2 at 30 percent).'), true);
  assert.equal(shown.stacks[0]?.conditions[1]?.text, 'Backstop cover: 0 percent of the backstop cover is queued to leave (alarm 2 at 30 percent).');
  assert.equal(shown.stacks[1]?.reflector?.poolPrice, '0.17');
});

test('the identifiers of the board are never changed by the plain-words step', () => {
  const raw = boardFixture();
  const shown = boardDeep(raw);
  assert.deepEqual(shown.exits?.items.map((e) => [e.wallet, e.tx, e.stack, e.by, e.label]), raw.exits?.items.map((e) => [e.wallet, e.tx, e.stack, e.by, e.label]));
  assert.equal(boardText('Ledger 6339900, 41,022 ledgers ago, 158,080.03 PUSDC, 0.5% apart'), 'Ledger 6339900, 41,022 ledgers ago, 158,080.03 PUSDC, 0.5% apart');
});

test('the closing line of /live, the rescue page and the landing name the same wallets, from the same exits', () => {
  const framing = framingText(record) ?? '';
  assert.match(framing, /The bot had armed wallets A and B out \d+ ledgers? before the pool accepted that price\./);
  assert.ok(!/both armed wallets/.test(framing));
  const facts = windowFacts(record);
  assert.ok(facts !== undefined);
  assert.ok(revealCopy(facts).line.includes('The bot had armed wallets A and B out'));
  const outcome = buildOutcome(record);
  assert.ok(outcome?.verdict.startsWith('Armed wallets A and B were out before the borrow.'), outcome?.verdict);
  assert.equal(outcome?.framing, framing);
  assert.equal(record.wallets.filter((w) => w.role === 'armed').length, 3, 'the record has three armed wallets, which is why "both" is wrong');
  assert.ok(read('apps/web/src/app/live/page.tsx').includes('framingText(replay)'));
});

test('what /check shows from the wallet library and the chain: causes, verdicts and the newest exit read plainly', () => {
  const causes = [2, 3, 4, 5, 6, 7].map((alarm) => boardText(exitCauseText(6_312_126, alarm)));
  assert.deepEqual(causes.flatMap((t) => problems(t)), []);
  assert.deepEqual(causes.flatMap((t) => t.match(/\d{1,3}(?:,\d{3})+/g) ?? []), [], 'a ledger number that names a ledger is plain');
  const verdict = verdictLine({ code: 1, text: 'No alarm is on (the cover is 0.00 percent queued; limit 30.00 percent).' });
  assert.deepEqual(problems(verdict.text), []);
  assert.ok(verdict.text.includes('0 percent queued; limit 30 percent'));
  assert.ok(read('apps/web/src/lib/last-exit.ts').includes('boardText(exitCauseText('));
  const view = read('apps/web/src/app/check/[address]/StatusView.tsx');
  for (const piece of ['boardText(status.alarmText', 'boardText(level.text)', 'boardText(backstopSentence(']) assert.ok(view.includes(piece), piece);
});

test('every place that fetches the board or the health route puts it through the plain-words step', () => {
  const board = read('apps/web/src/app/live/LiveBoard.tsx');
  assert.match(board, /setValue\(boardDeep\(body\)\)/);
  // the landing strip and the footer read the board through one function
  assert.match(read('apps/web/src/site/live-reads.ts'), /boardDeep\(\(await response\.json\(\)\) as unknown\)/);
  for (const file of ['apps/web/src/components/LiveFeed.tsx', 'apps/web/src/components/FooterLive.tsx', 'apps/web/src/components/Live.tsx']) assert.ok(!/fetch\(['"`]\/api\/(board|health)/.test(read(file)), `${file} reads the board by itself`);
});
