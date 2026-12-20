// The status page (/check and /check/<address>): which stack is shown, the sentence that answers "is this wallet protected", what each state says and what to do next, the alarm rows,
// the plain words (no code, no dash, no claim that the bot runs), and the page's checks in check-site.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { PoolStatus } from '@astro/wallet';
import { ALARM_WORDS, EARLY, LATE, STATUS_PAGE, STATUS_WORDS, STAT_LABELS, STAT_WAIT, STATE_WORDS, alarmNote, alarmRows, answerOf, namedStack, pickStack, relevance, verdictLine } from '../../apps/web/src/landing/wallet-status.ts';
import { invalidStatusProblems, lookupPageProblems, statusPageProblems } from '../check-site.ts';

const read = (path: string): string => readFileSync(new URL(`../../apps/web/src/${path}`, import.meta.url), 'utf8');
const DUST = 10_000n;
const ADDRESS = `C${'A'.repeat(55)}`;
type Status = Pick<PoolStatus, 'wallet' | 'armed' | 'alarm' | 'unservedRun' | 'position' | 'stack'>;
const wallet = (exists = true) => ({ address: ADDRESS, exists, balance: 0n, supply: 0n, state: 'created' as const });
const armed = { rule: 1, level: 0, levelName: 'Standard', armedLedger: 5, guarded: ['x'], decimals: 7 };
const held = { value: 5_000_000n, withdrawable: 5_000_000n, canWithdraw: 5_000_000n, partial: false };
const s = (over: Partial<Status> = {}): Status => ({ stack: 'stack1', wallet: wallet(), ...over });

test('relevance and picking: armed beats supplied beats a bare wallet; Stack 1 wins a tie; a stack that could not be read is never picked', () => {
  assert.equal(relevance(s({ wallet: wallet(false) }), DUST), 0);
  assert.equal(relevance(s(), DUST), 1);
  assert.equal(relevance(s({ position: held }), DUST), 2);
  assert.equal(relevance(s({ position: { ...held, value: 9_999n } }), DUST), 1, 'dust is not a position');
  assert.equal(relevance(s({ armed, alarm: 0 }), DUST), 3);
  assert.equal(relevance(s({ unservedRun: 4 }), DUST), 3, 'armed on a run the bot does not serve counts as armed');
  const reads = (a: Status | undefined, b: Status | undefined) => [{ id: 'stack1' as const, ...(a !== undefined ? { status: a } : {}) }, { id: 'stack2' as const, ...(b !== undefined ? { status: b } : {}) }];
  assert.deepEqual(pickStack(reads(s(), s({ stack: 'stack2', armed, alarm: 0 })), DUST), { id: 'stack2', named: false, others: [] });
  assert.deepEqual(pickStack(reads(s({ armed, alarm: 0 }), s({ stack: 'stack2', position: held })), DUST), { id: 'stack1', named: false, others: ['stack2'] });
  assert.equal(pickStack(reads(s(), s({ stack: 'stack2' })), DUST).id, 'stack1', 'a tie goes to Stack 1');
  assert.equal(pickStack(reads(undefined, s({ stack: 'stack2' })), DUST).id, 'stack2');
  assert.deepEqual(pickStack(reads(undefined, undefined), DUST), { id: undefined, named: false, others: [] });
  assert.equal(pickStack(reads(s({ wallet: wallet(false) }), s({ stack: 'stack2', wallet: wallet(false) })), DUST).id, 'stack1');
});

test('a stack named in the link (?stack=) is kept, and the other one is offered when the wallet does more there', () => {
  const reads = [{ id: 'stack1' as const, status: s({ armed, alarm: 0 }) }, { id: 'stack2' as const, status: s({ stack: 'stack2' }) }];
  assert.deepEqual(pickStack(reads, DUST, 'stack2'), { id: 'stack2', named: true, others: ['stack1'] });
  assert.deepEqual(pickStack(reads, DUST, 'stack1'), { id: 'stack1', named: true, others: [] });
  // a named stack that could not be read falls back to the one that was
  assert.deepEqual(pickStack([{ id: 'stack1' as const, status: s() }, { id: 'stack2' as const }], DUST, 'stack2'), { id: 'stack1', named: false, others: [] });
  assert.equal(namedStack('stack2'), 'stack2');
  assert.equal(namedStack(['stack1', 'stack2']), 'stack1');
  assert.equal(namedStack('stack3'), undefined);
  assert.equal(namedStack(undefined), undefined);
  assert.match(read('app/check/[address]/page.tsx'), /namedStack\(stack\)/);
  assert.match(read('app/check/[address]/StatusClient.tsx'), /pickStack\(reads, EXIT_DUST, manual \?\? named\)/);
  assert.match(read('app/check/[address]/StatusClient.tsx'), /window\.history\.replaceState\(null, '', `\?stack=\$\{id\}`\)/, 'choosing a stack keeps the link meaning what it shows');
  // the landing's third check still links with a stack
  assert.match(read('landing/verify.ts'), /\/check\/\$\{wallet\.address\}\?stack=\$\{stack\}/);
});

test('every state says what it means and what to do next, in the tone it has', () => {
  const answer = (over: Partial<Status>, lastExit?: string) => answerOf({ status: s(over), dust: DUST, lastExit });
  const none = answer({ wallet: wallet(false) });
  assert.deepEqual([none.kind, none.tone], ['no-wallet', 'unread']);
  assert.match(none.next, /Check the address for a typo/);
  assert.match(none.next, /make one on the wallet page/);
  const bare = answer({});
  assert.deepEqual([bare.kind, bare.tone, bare.headline], ['not-armed', 'none', 'Not protected: this wallet has no exit rule.']);
  assert.match(bare.next, /nothing for a rule to protect yet/);
  assert.match(bare.next, /The owner arms it from the wallet page, with their passkey/);
  const money = answer({ position: held });
  assert.equal(money.headline, 'Not protected: this wallet has money in the pool and no exit rule.');
  assert.match(money.next, /Arming adds a rule that lets anyone send the supply back into the wallet, and only there/);
  const quiet = answer({ armed, alarm: 0, position: held });
  assert.deepEqual([quiet.kind, quiet.tone, quiet.headline], ['quiet', 'quiet', 'Protected: the exit rule is armed and no alarm is on.']);
  assert.match(quiet.next, /anyone can send this wallet's supply back into the wallet/);
  assert.match(quiet.caveat ?? '', /not that the pool is safe/);
  for (const n of EARLY) {
    const a = answer({ armed, alarm: n, position: held });
    assert.deepEqual([a.kind, a.tone, a.headline], ['alarm', 'alarm', `Alarm ${n} is on. Anyone can exit this wallet now.`]);
    assert.equal(a.caveat, undefined, `alarm ${n} is early: no late warning`);
  }
  for (const n of LATE) assert.equal(answer({ armed, alarm: n, position: held }).caveat, STATUS_WORDS.lateCaveat, `alarm ${n} is late: the exit may not be paid in full`);
  assert.equal(answer({ armed, alarm: 3 }).kind, 'alarm-empty');
  assert.equal(answer({ armed, alarm: 0 }).kind, 'empty');
  const exited = answer({ armed, alarm: 0 }, 'Exited at ledger 6312126 under alarm 3: the price feed gave no price.');
  assert.deepEqual([exited.kind, exited.tone], ['exited', 'back']);
  assert.match(exited.next, /^Exited at ledger 6312126 under alarm 3/);
  const unserved = answer({ unservedRun: 4 });
  assert.deepEqual([unserved.kind, unserved.tone], ['unserved', 'unread']);
  assert.match(unserved.next, /armed on run 4 of Stack 2\. Our exit bot does not watch that pool/);
  for (const a of [none, bare, money, quiet, exited, unserved, answer({ armed, alarm: 6, position: held })]) {
    const text = `${a.headline} ${a.next} ${a.caveat ?? ''}`;
    assert.ok(!/[\u2013\u2014]/.test(text), 'no dash');
    assert.ok(!/error \d|code \d|answer \d|0x/i.test(text), 'no code');
    assert.ok(!/is running|is fine|check-in/i.test(text), 'never says the bot runs');
    assert.ok(a.next.length > 40, 'every state says what to do or what it means');
  }
});

test('the alarm rows: quiet when armed and quiet, one on and the others "not reported" when an alarm is on, a legend when nothing is armed', () => {
  assert.deepEqual(alarmRows(EARLY, { armed, alarm: 0 }).map((r) => [r.n, r.tone, r.tag]), [[3, 'quiet', 'quiet'], [4, 'quiet', 'quiet'], [5, 'quiet', 'quiet']]);
  assert.deepEqual(alarmRows(LATE, { armed, alarm: 6 }).map((r) => [r.n, r.tone, r.tag]), [[2, 'none', 'not reported'], [6, 'alarm', 'ON'], [7, 'none', 'not reported']]);
  assert.ok(alarmRows([...EARLY, ...LATE], { armed: undefined, alarm: undefined }).every((r) => r.tone === 'none' && r.tag === ''));
  assert.ok(alarmRows([...EARLY, ...LATE], undefined).every((r) => r.text.length > 20));
  assert.deepEqual([...EARLY, ...LATE].sort(), [2, 3, 4, 5, 6, 7]);
  assert.match(ALARM_WORDS.early.text, /before anyone has borrowed/);
  assert.match(ALARM_WORDS.late.text, /after the cash is gone/);
  assert.match(ALARM_WORDS.armedOne, /one alarm at a time/);
  assert.match(alarmNote(3) ?? '', /deliberate/);
  assert.equal(alarmNote(4), undefined);
});

test("the policy's verdict is said as a sentence, never as a number", () => {
  assert.match(verdictLine({ code: 0, text: 'x' }).text, /would let an exit through now/);
  assert.match(verdictLine({ code: 1, text: 'The alarm is quiet, so nobody may exit the position yet.' }).text, /would refuse an exit now: The alarm is quiet/);
  assert.ok(!/\d/.test(verdictLine({ code: 1, text: 'The alarm is quiet.' }).text));
  assert.ok(!/answer \$\{|\(answer /.test(read('app/check/[address]/StatusView.tsx')));
});

test('the words of the lookup and the page: the label, the hint, the plain problems with their next step, no dash', () => {
  const w = STATUS_PAGE.lookup;
  assert.equal(w.label, 'Wallet address');
  assert.match(w.hint, /starts with C and is 56 characters long/);
  assert.match(w.invalid, /That is not a wallet address\. .*Check that you copied all of it/);
  assert.match(w.empty, /Paste an address first/);
  assert.match(STATUS_PAGE.readFailed, /Wait a minute, then press Refresh to try again/);
  assert.match(STATUS_PAGE.partFailed('Stack 2'), /Stack 2 could not be read just now.*press Refresh/);
  assert.equal(STATUS_PAGE.reading(['Stack 1', 'Stack 2']), 'Reading this wallet on Stack 1 and Stack 2 from the chain.');
  assert.equal(STATUS_PAGE.headingParts.before + STATUS_PAGE.headingParts.mark + STATUS_PAGE.headingParts.after, STATUS_PAGE.headingParts.text);
  assert.equal(STATUS_PAGE.statusHeadingParts.before + STATUS_PAGE.statusHeadingParts.mark + STATUS_PAGE.statusHeadingParts.after, STATUS_PAGE.statusHeadingParts.text);
  for (const text of [STATUS_PAGE.lead, STATUS_PAGE.statusLead, ...STATUS_PAGE.what.items, STATUS_PAGE.rule.lead, STATUS_PAGE.alarms.lead, STATUS_PAGE.money.lead, STATUS_PAGE.stranger.lead, STATUS_PAGE.practice.lead, ...Object.values(STATE_WORDS)]) assert.ok(!/[\u2013\u2014]/.test(text), `a dash in "${text}"`);
  assert.deepEqual(Object.keys(STATE_WORDS).sort(), ['alarm', 'armed', 'created', 'funded', 'no-wallet', 'supplied']);
  assert.deepEqual(STATUS_PAGE.closing.links.map((l) => l.href), ['/live', '/rescue', '/wallet']);
  const lookup = read('app/check/StatusLookup.tsx');
  assert.match(lookup, /window\.location\.assign\(`\/check\/\$\{address\}`\)/);
  assert.match(lookup, /const CONTRACT = \/\^C\[A-Z2-7\]\{55\}\$\//);
  assert.match(lookup, /<label className="ap-field-label" htmlFor="wallet-address">/);
  assert.match(lookup, /aria-invalid=\{problem !== ''\}/);
  assert.match(lookup, /<Notice tone="error" alert>/);
});

test('the status page keeps what the old one did: the last good reading stays under a failed read, the practice controls and the stranger check, the explorer link', () => {
  const client = read('app/check/[address]/StatusClient.tsx');
  const view = read('app/check/[address]/StatusView.tsx');
  assert.match(client, /the last good reading of a stack that now failed stays on screen/);
  assert.match(view, /The reading above is the last good one\./);
  assert.match(client, /<StrangerAsk address=\{address\} stack=\{status\.stack\} status=\{status\} \/>/);
  assert.match(client, /<PracticePanel/);
  assert.match(view, /explorerUrl\(address\)/);
  assert.match(view, /rel="noopener noreferrer"/);
  assert.match(client, /readLastExitWithTx\(poolRead\(makeChain\(\), chosen\), address, armedLedger\)/);
  assert.match(read('lib/last-exit.ts'), /txHash/);
  assert.match(view, /txUrl\(lastExit\.tx\)/, 'the last exit links to its transaction');
  assert.match(view, /This is wallet \{recorded\.name\} of the recorded rescue/);
  // a stack that could not be read says so; nothing says an error code
  assert.ok(!/messageOf/.test(client), 'no passkey error wording on a read page');
});

// ---- the page checks (check-site), on the page as the server sends it

const body = (main: string) => `<html><body><main id="main" class="ap-page">${main}</main></body></html>`;
const heading = (before: string, word: string, after: string) => `<header class="ap-open"><p class="ap-label">x</p><h1 class="ap-title">${before}<span class="mark" data-trust-mark=""><span class="mark-word">${word}</span></span>${after}</h1><p class="ap-lead">${STATUS_PAGE.lead}</p></header>`;

test('check-site: the lookup page is accepted as served and each missing piece is named', () => {
  const ok = body(
    `${heading('Check a ', 'wallet', '.')}<form class="ap-lookup"><label class="ap-field-label" for="wallet-address">Wallet address</label><input id="wallet-address" class="ap-input" name="address"/><button>${STATUS_PAGE.lookup.button}</button><p class="ap-hint">${STATUS_PAGE.lookup.hint} Try <a href="/check/${ADDRESS}?stack=stack2">x</a>.</p></form>` +
      `<ul>${STATUS_PAGE.what.items.map((i) => `<li>${i}</li>`).join('')}</ul>`,
  );
  assert.deepEqual(lookupPageProblems(ok), []);
  assert.match(lookupPageProblems(ok.replace('Wallet address</label>', 'Address</label>')).join(), /no label "Wallet address"/);
  assert.match(lookupPageProblems(ok.replace(/<a href="[^"]*">x<\/a>/, 'x')).join(), /example wallet/);
  assert.match(lookupPageProblems(ok.replace(STATUS_PAGE.what.items[1] ?? '', '')).join(), /missing from what you will see/);
  assert.match(lookupPageProblems(ok.replace('<input id="wallet-address"', '<input id="x" style="a"')).join(), /style attribute|no address field/);
});

test('check-site: the status page is accepted in its waiting state; a number before a read, a missing address or a wrong closing link is named', () => {
  const stat = (label: string, value: string) => `<div class="ap-stat" data-tone="unread"><dt>${label}</dt><dd><span class="ap-figure ap-figure-word">${value}</span></dd></div>`;
  const ok = body(
    `${heading('Wallet ', 'status', '.').replace(STATUS_PAGE.lead, STATUS_PAGE.statusLead)}<section class="ap-summary"><p class="ap-address"><code class="ap-addr-full">${ADDRESS}</code><a href="https://stellar.expert/explorer/testnet/contract/${ADDRESS}">Open in explorer</a></p>` +
      `<p class="ap-verdict ap-verdict-tight" data-tone="unread" aria-live="polite"><i class="ap-mark" data-tone="unread" aria-hidden="true"></i><span>Reading this wallet on Stack 1 and Stack 2 from the chain.</span></p><dl class="ap-stats">${Object.values(STAT_LABELS).map((l) => stat(l, STAT_WAIT)).join('')}</dl></section>` +
      `<section class="ap-closing"><nav>${STATUS_PAGE.closing.links.map((l) => `<a href="${l.href}">${l.text}</a>`).join('')}</nav></section>`,
  );
  assert.deepEqual(statusPageProblems(ok, ADDRESS), []);
  assert.match(statusPageProblems(ok.replace(`<code class="ap-addr-full">${ADDRESS}</code>`, ''), ADDRESS).join(), /whole address/);
  assert.match(statusPageProblems(ok.replace(STAT_WAIT, '12.00'), ADDRESS).join(), /no number before a read/);
  assert.match(statusPageProblems(ok.replace('href="/live"', 'href="/passkey-check"'), ADDRESS).join(), /closing links/);
  assert.match(statusPageProblems(ok.replace('Reading this wallet', 'Protected: this wallet'), ADDRESS).join(), /waiting state/);
});

test('check-site: a page for something that is not an address says so as an alert and shows the lookup again', () => {
  const ok = body(`${heading('Not a ', 'wallet', ' address.')}<div class="ap-notice" data-notice="error" role="alert"><p>${STATUS_PAGE.lookup.invalid}</p></div><p>${STATUS_PAGE.invalidNext}</p><input id="wallet-address"/>`);
  assert.deepEqual(invalidStatusProblems(ok), []);
  assert.match(invalidStatusProblems(ok.replace('role="alert"', '')).join(), /alert/);
  assert.match(invalidStatusProblems(ok.replace('<input id="wallet-address"/>', '')).join(), /lookup is not shown again/);
  assert.match(invalidStatusProblems(ok.replace(STATUS_PAGE.invalidNext, '')).join(), /what to do next/);
});
