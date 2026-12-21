// The words of the /replay page, built from the published record (packages/chain/src/replay-record.ts). The page only lays this out: every
// number a visitor reads is formatted here, in one place, so that one test can read all of it. Pure: no I/O, no SDK, nothing is read from the chain.
// Rules kept everywhere: "1 ledger" and "2 ledgers"; no negative zero; a percentage has one decimal (a whole number from 100 up), or two when it says
// how far apart a model number and the chain's are; token amounts have two decimals in the steps and four in the tables.
import { ledgersText } from './format.ts';
import type { PublicExit, PublicReplay, PublicStep } from './replay-record.ts';

/** A piece of text, or a piece of text that is a link. */
export type Piece = string | { text: string; href: string };
export type Para = Piece[];

export const EXPLORER = 'https://stellar.expert/explorer/testnet';
export const REPO_COMMITS = 'https://github.com/midasbal/Astro-la-Vista/commit';
export const txHref = (hash: string): string => `${EXPLORER}/tx/${hash}`;
export const contractHref = (address: string): string => `${EXPLORER}/contract/${address}`;
export const accountHref = (address: string): string => `${EXPLORER}/account/${address}`;

const grouped = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const shortId = (value: string): string => `${value.slice(0, 6)}...${value.slice(-4)}`;
const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** Stroops as whole units, rounded to `digits` decimals (half away from zero), with thousands separators. Never "-0.00". */
export function unitsText(stroops: string | bigint, digits = 2): string {
  const value = BigInt(stroops);
  const abs = value < 0n ? -value : value;
  const scale = 10n ** BigInt(7 - digits);
  const rounded = (abs + scale / 2n) / scale;
  const factor = 10n ** BigInt(digits);
  const whole = grouped((rounded / factor).toString());
  const fraction = digits === 0 ? '' : `.${(rounded % factor).toString().padStart(digits, '0')}`;
  return `${value < 0n && rounded > 0n ? '-' : ''}${whole}${fraction}`;
}
/** A whole number of raw units (the observer's own scale), with separators. */
export const rawText = (value: string | number): string => grouped(BigInt(value).toString());
/** A float of whole units (the model's numbers), two decimals. */
export const floatUnitsText = (value: number): string => {
  const rounded = Math.round(Math.abs(value) * 100) / 100;
  const [whole, fraction] = rounded.toFixed(2).split('.') as [string, string];
  return `${value < 0 && rounded > 0 ? '-' : ''}${grouped(whole)}.${fraction}`;
};
/** A percentage: one decimal, a whole number from 100 up, never "-0.0". */
export const percentText = (value: number): string => {
  if (Math.abs(value) >= 100) return String(Math.round(value));
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? '0.0' : rounded.toFixed(1);
};
/** How far apart a model number and the chain's number are, in percent, two decimals. */
export const apartText = (model: number, chain: number): string => (model === 0 ? '0.00' : ((Math.abs(model - chain) / Math.abs(model)) * 100).toFixed(2));

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const clockText = (iso: string): string => `${iso.slice(11, 16)} UTC`;
export const dateText = (iso: string): string => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ''} ${iso.slice(0, 4)}`;
/** "about 2 hours", "about 45 minutes". */
export function durationText(fromIso: string, toIso: string): string {
  const minutes = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000));
  if (minutes < 90) return `about ${plural(Math.max(1, minutes), 'minute')}`;
  const hours = Math.round((minutes / 60) * 2) / 2;
  return `about ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

const WHO: Record<string, string> = { w3: 'W3', w: 'W', w2: 'W2', u: 'U' };
type Numbers = PublicStep['numbers'];
const num = (value: unknown): number => (typeof value === 'number' ? value : Number(value));
const stroops = (value: unknown): string => (typeof value === 'string' ? value : String(Math.round(Number(value))));
const isZero = (value: unknown): boolean => BigInt(stroops(value)) === 0n;
/** The model's float units and the chain's stroops, side by side. */
const sideBySide = (model: unknown, chain: unknown, what: string): string =>
  `the model said ${floatUnitsText(num(model))}; the chain ${what} ${unitsText(stroops(chain))} (${apartText(num(model), Number(BigInt(stroops(chain))) / 1e7)} percent apart)`;

interface Context {
  id: string;
  n: Numbers;
}
/** Where a step's own `ledger` number is the ledger of something in particular. */
const LEDGER_PHRASE: Record<string, string> = { pump: 'the price was moved at ledger', accepted: 'the price was accepted at ledger', borrow: 'the borrow landed at ledger', 'sell-back': 'the price was moved back at ledger' };

/**
 * THE one map from a published field name to the words for it, in the order a step shows them. A phrase returns undefined when it has nothing to
 * say (a field that another phrase already folded in, or a zero that needs no sentence). The test requires an entry for every field the publisher
 * can emit (`PUBLISHED_FIELDS`).
 */
export const FIELD_PHRASES: Readonly<Record<string, (value: unknown, c: Context) => string | undefined>> = {
  ledger: (v, c) => `${LEDGER_PHRASE[c.id] ?? 'at ledger'} ${num(v)}${c.n['noPriceReads'] !== undefined && c.n['acceptedLedger'] === undefined ? ` after ${plural(num(c.n['noPriceReads']), 'read')} with no price` : ''}`,
  acceptedLedger: (v, c) => `the price was accepted at ledger ${num(v)}${c.n['noPriceReads'] !== undefined ? ` after ${plural(num(c.n['noPriceReads']), 'read')} with no price` : ''}`,
  noPriceReads: () => undefined, // folded into the sentence of the accepted price
  w3AlarmsSeen: (v) => `W3 saw alarms ${(v as number[]).join(', ')}`,
  alarms: (v) => `alarms read: ${Object.entries(v as Record<string, number>).map(([who, a]) => `${WHO[who] ?? who} ${a}`).join(', ')}`,
  price: (v) => `price ${num(v).toFixed(2)}`,
  supplied: (v) => `supplied ${unitsText(stroops(v))}`,
  auctionBlock: (v) => `auction started at block ${num(v)}`,
  fillBlocks: (v) => `filled ${plural(num(v), 'block')} in`,
  fillLedger: (v) => `filled at ledger ${num(v)}`,
  badDebt: (v, c) => `bad debt: ${c.n['modelBadDebt'] !== undefined ? sideBySide(c.n['modelBadDebt'], v, 'recorded') : `the chain recorded ${unitsText(stroops(v))}`}`,
  modelBadDebt: (v, c) => (c.n['badDebt'] === undefined ? `bad debt: the model said ${floatUnitsText(num(v))}` : undefined),
  debtBefore: (v) => `debt before the auction ${unitsText(stroops(v))}`,
  filledDebt: (v) => `the filler took on ${unitsText(stroops(v))}`,
  writtenOff: (v, c) => `written off by Blend: ${c.n['modelWrittenOff'] !== undefined ? sideBySide(c.n['modelWrittenOff'], v, 'wrote off') : `the chain wrote off ${unitsText(stroops(v))}`}`,
  modelWrittenOff: (v, c) => (c.n['writtenOff'] === undefined ? `written off by Blend: the model said ${floatUnitsText(num(v))}` : undefined),
  debtLeft: (v) => (isZero(v) ? 'no debt left' : `debt left ${unitsText(stroops(v))}`),
  bRateFallPercent: (v) => `the share value fell ${percentText(num(v))} percent`,
  borrowed: (v) => `borrowed ${unitsText(stroops(v))}`,
  borrowedAfter: (v) => (isZero(v) ? 'nothing borrowed in the pool now' : `borrowed in the pool now ${unitsText(stroops(v))}`),
  windowLedgers: (v, c) => `the window from the accepted price to the borrow: ${ledgersText(num(v))}${c.n['windowSeconds'] !== undefined ? `, about ${plural(Math.round(num(c.n['windowSeconds'])), 'second')}` : ''}`,
  windowSeconds: (v, c) => (c.n['windowLedgers'] === undefined ? `the window to the borrow: about ${plural(Math.round(num(v)), 'second')}` : undefined),
  utilizationPercent: (v) => `utilization ${percentText(num(v))} percent`,
  free: (v) => `free cash in the pool ${unitsText(stroops(v))}`,
  withdrawable: (v) => `withdrawable now ${unitsText(stroops(v))}`,
  borrowAprPercent: (v) => `borrow rate ${percentText(num(v))} percent a year`,
  uReturned: (v) => `U got back ${unitsText(stroops(v))}`,
  owed: (v) => `the filler repays ${unitsText(stroops(v))}`,
  filledOwed: (v) => `the filler repays ${unitsText(stroops(v))}`,
  lpDeposited: (v) => `${unitsText(stroops(v))} LP deposited`,
  exitReturned: (v) => (isZero(v) ? 'no exit was needed (W3 held nothing in the pool)' : `the exit returned ${unitsText(stroops(v))}`),
  valueBefore: (v) => (isZero(v) ? 'nothing left in the pool' : `still in the pool before this step: ${unitsText(stroops(v))}`),
  before: () => undefined, // the backstop lines (below)
  after: () => undefined,
  status: () => undefined,
};

/** What each of the three backstop readings of a step is called. */
const BACKSTOP_NAME: Record<string, string> = { before: 'backstop before the fill', after: 'backstop after the fill', status: 'backstop' };
/** One short readable line from a backstop reading; every number stays available. */
function backstopLine(name: string, reading: Record<string, number | string>): string {
  const parts: string[] = [];
  const cover = reading['cover'];
  const anchor = reading['coverAnchor'];
  if (cover !== undefined) parts.push(`cover ${unitsText(stroops(cover), 1)} LP${anchor !== undefined ? ` of the ${unitsText(stroops(anchor), 0)} LP it started with` : ''}`);
  const strength = reading['threshold'];
  const after = reading['thresholdAfter'];
  if (strength !== undefined) parts.push(`T ${rawText(strength as string | number)}${after !== undefined ? `, ${rawText(after as string | number)} once pending auctions are counted` : ''}`);
  const line = reading['warningLine'];
  if (line !== undefined) parts.push(`alarm 6 line ${rawText(line as string | number)}`);
  return `${BACKSTOP_NAME[name] ?? name}: ${parts.join('; ')}`;
}

/** The facts of one step as short sentences, in the order of the map above, then the backstop lines. */
export function stepFacts(step: PublicStep): { facts: string[]; backstop: string[] } {
  const context: Context = { id: step.id, n: step.numbers };
  const facts: string[] = [];
  const backstop: string[] = [];
  for (const key of Object.keys(FIELD_PHRASES)) {
    const value = step.numbers[key];
    if (value === undefined) continue;
    if (key === 'before' || key === 'after' || key === 'status') {
      backstop.push(backstopLine(key, value as Record<string, number | string>));
      continue;
    }
    const text = (FIELD_PHRASES[key] as (v: unknown, c: Context) => string | undefined)(value, context);
    if (text !== undefined) facts.push(text);
  }
  // a field this file does not know yet is still shown in plain words, never as a raw name with a raw value
  for (const key of Object.keys(step.numbers)) if (!(key in FIELD_PHRASES)) facts.push(`${key.replace(/([A-Z])/g, ' $1').toLowerCase()} ${String(step.numbers[key])}`);
  return { facts, backstop };
}

/** The headings the steps are grouped under, following the story. */
export const GROUPS: ReadonlyArray<{ title: string; ids: readonly string[] }> = [
  { title: 'The setup', ids: ['start', 'base-lender', 'base-u', 'base-w3', 'base-filler'] },
  {
    title: 'The quiet borrower (B1) and the false alarm',
    ids: ['b1-collateral', 'b1-borrow', 'b1-crash', 'b1-flash', 'b1-liquidation', 'b1-observe-1', 'b1-bad-debt', 'b1-observe-2', 'b1-repay', 'b1-restore'],
  },
  { title: 'The attack', ids: ['arm-w', 'arm-w2', 'attacker-collateral', 'pump', 'exit-alarm-3', 'exit-w', 'accepted', 'exit-w2', 'borrow', 'after-borrow'] },
  { title: 'The aftermath', ids: ['sell-back', 'main-liquidation', 'observe-6', 'main-bad-debt', 'observe-2', 'refill'] },
  { title: 'The closing steps', ids: ['settle', 'final-w3', 'final-w', 'final-w2', 'final-u'] },
];

export interface StepView {
  label: string;
  where: string;
  facts: string[];
  backstop: string[];
  txs: { text: string; href: string }[];
}
export interface GroupView {
  title: string;
  /** The number of the first step of the group, so the numbering runs on through the whole story. */
  first: number;
  steps: StepView[];
}
export interface Table {
  head: string[];
  rows: Piece[][];
}
export interface ReplayView {
  about: string[];
  run: Para;
  divergence?: Para;
  exitsIntro: string;
  exits: Table;
  /** One sentence about an exit the table leaves out (see `CHECK_WALLET_EXIT`), when it applies to this record. */
  alsoExited?: Para;
  window?: string;
  wallets: Table;
  groups: GroupView[];
  limits: string[];
}

const SENDER: Record<PublicExit['by'], string> = {
  bot: "the service's bot (Railway)",
  script: 'the replay script itself (the bot had not sent it)',
  owner: "the wallet's owner",
  other: 'another account',
  unknown: 'not found (the position was already gone)',
};
/**
 * An exit that happened during run 6 and is not in its published record, because the record lists the wallets of the run only: the bot also exited our
 * own check wallet on run 5 of the same stack, at the ledger of the first false alarm (read on the chain, notes/55). The two runs read one price feed.
 */
export const CHECK_WALLET_EXIT = { run: 6, ledger: 6311538, tx: 'ecfc1846b2999eb352f847102149bf4365bfe088ebd92c8d29f73ed0542152b0' } as const;

const linkTx = (hash: string): Piece => ({ text: shortId(hash), href: txHref(hash) });

/** Lost, as a person reads it: never negative, and a small gain is said as a gain. */
export function lostText(lost: string): string {
  const value = BigInt(lost);
  if (value < 0n) return `none (it gained ${unitsText(-value, 7)} in interest)`;
  if (value === 0n) return '0.0000';
  if (value <= 10n) return `${unitsText(value, 7)} (rounding)`;
  return unitsText(value, 4);
}

/**
 * The exit alarms (2 to 7) that showed in the record, in number order: every nonzero alarm an exit was sent under, every alarm a step read for the wallets
 * (`alarms`, `w3AlarmsSeen`). Read from the record and nothing else, so the sentence about them cannot outlive a different recording.
 */
export function alarmsSeen(data: PublicReplay): number[] {
  const seen = new Set<number>();
  const add = (v: unknown): void => {
    if (typeof v === 'number' && Number.isInteger(v) && v >= 2 && v <= 7) seen.add(v);
  };
  for (const exit of data.exits) add(exit.alarm);
  for (const step of data.steps) {
    const read = step.numbers['alarms'];
    if (typeof read === 'object' && read !== null && !Array.isArray(read)) for (const v of Object.values(read)) add(v);
    const flashes = step.numbers['w3AlarmsSeen'];
    if (Array.isArray(flashes)) for (const v of flashes) add(v);
  }
  return [...seen].sort((a, b) => a - b);
}

const numberList = (numbers: readonly number[]): string => (numbers.length < 2 ? numbers.join('') : `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`);

/** What the record shows about which alarms came on, and why the others are missing: 5 needs a reference feed that this stack's rule has none of, and 7 is the alarm the stopped step was for. */
export function alarmsSeenText(data: PublicReplay): string {
  const seen = alarmsSeen(data);
  const missing = [2, 3, 4, 5, 6, 7].filter((n) => !seen.includes(n));
  const parts = [`In this recording the exit alarms that came on were ${numberList(seen)}.`];
  if (missing.length > 0) {
    const reasons: string[] = [];
    if (missing.includes(5)) reasons.push('alarm 5 compares the pool price with an independent feed, which the exit rule of this practice stack is deployed without, so it cannot show here');
    if (missing.includes(7)) reasons.push('alarm 7 is the one the refused deposit was meant to bring on');
    parts.push(` ${missing.length === 1 ? 'Alarm' : 'Alarms'} ${numberList(missing)} did not show${reasons.length > 0 ? `: ${reasons.join(', and ')}` : ''}.`);
  }
  return `${parts.join('')} `;
}

export function buildReplayView(data: PublicReplay): ReplayView {
  const lastStep = data.steps[data.steps.length - 1];
  const finish = lastStep?.time ?? data.finishedAt;
  const botExits = data.exits.filter((e) => e.by === 'bot').length;
  const strangerExits = data.exits.filter((e) => e.by !== 'owner').length;

  const revision: Piece = data.revision === 'unknown' ? 'unknown' : { text: data.revision, href: `${REPO_COMMITS}/${data.revision}` };
  const run: Para = [
    `Run ${data.run} on the test network, pool `,
    { text: shortId(data.pool), href: contractHref(data.pool) },
    `. ${data.mode === 'bot' ? "The service's bot sent the exits." : 'The replay script sent every exit itself.'} Code revision: `,
    revision,
    ...(data.laterRevisions ? [` (resumed on ${data.laterRevisions.join(', ')})`] : []),
    `. It ran on ${dateText(data.startedAt)}, from ${clockText(data.startedAt)} to ${clockText(finish)} (${durationText(data.startedAt, finish)}).`,
  ];

  let divergence: Para | undefined;
  if (data.divergence) {
    const d = data.divergence;
    const where = d.stepLabel ? `at the step "${d.stepLabel}"` : d.what ? `while it was ${d.what}` : 'part of the way through';
    divergence = [
      `This replay stopped where the model and the chain parted, ${where}. `,
      ...(d.step === 'refill'
        ? ['The model expected the deposit into the backstop to be accepted, so that alarm 7 would show. Blend refused it: a drained backstop holds no tokens while shares are still outstanding, so nothing can be deposited. ', alarmsSeenText(data)]
        : []),
      'The closing steps still ran after it: the filler repaid its debt and every wallet took out what it could.',
    ];
  }

  const exits: Table = {
    head: ['Wallet', 'When', 'Sent by', 'Paying account', 'Alarm', 'Ledger', 'After the trigger', 'After the script first read the alarm', 'Returned', 'Transaction'],
    rows: data.exits.map((e): Piece[] => [
      e.wallet.toUpperCase(),
      e.step,
      SENDER[e.by],
      e.source ? { text: shortId(e.source), href: accountHref(e.source) } : 'none',
      e.alarm >= 0 ? String(e.alarm) : 'none',
      e.ledger === undefined ? 'none' : String(e.ledger),
      e.deltaFromTrigger === undefined ? 'none' : ledgersText(e.deltaFromTrigger),
      e.deltaFromRead === undefined ? 'none' : ledgersText(e.deltaFromRead),
      unitsText(e.returned, 4),
      e.tx ? linkTx(e.tx) : 'none',
    ]),
  };

  const wallets: Table = {
    head: ['Wallet', 'Role', 'Address', 'Supplied', 'Returned', 'Still in the pool', 'Lost'],
    rows: data.wallets.map((w): Piece[] => [
      w.wallet.toUpperCase(),
      w.role,
      w.address ? { text: shortId(w.address), href: contractHref(w.address) } : 'none',
      unitsText(w.supplied, 4),
      unitsText(w.returned, 4),
      unitsText(w.stillInPool, 4),
      lostText(w.lost),
    ]),
  };

  const known = new Set(GROUPS.flatMap((g) => g.ids));
  const groups: GroupView[] = [];
  let count = 1;
  let previous: GroupView | undefined;
  const place = (title: string): GroupView => {
    const found = groups.find((g) => g.title === title);
    if (found) return found;
    const created: GroupView = { title, first: count, steps: [] };
    groups.push(created);
    return created;
  };
  for (const group of GROUPS) {
    const mine = data.steps.filter((s) => group.ids.includes(s.id));
    if (mine.length === 0) continue;
    const target = place(group.title);
    target.first = count;
    for (const step of mine) {
      target.steps.push(viewOf(step));
      count += 1;
    }
    previous = target;
  }
  for (const step of data.steps.filter((s) => !known.has(s.id))) {
    (previous ?? place('Other steps')).steps.push(viewOf(step));
    count += 1;
  }

  const sentence = data.window
    ? `From the ledger where the new price was accepted (${data.window.acceptedLedger}) to the attacker's borrow (${data.window.borrowLedger}) there ${data.window.ledgers === 1 ? 'was' : 'were'} ${ledgersText(data.window.ledgers)}, about ${plural(data.window.seconds, 'second')}. A wallet that is armed must be out before the borrow; a wallet that is not armed has no one to send its exit.`
    : undefined;

  const alsoExited: Para | undefined =
    data.run === CHECK_WALLET_EXIT.run && data.exits.some((e) => e.by === 'bot' && e.ledger === CHECK_WALLET_EXIT.ledger)
      ? [
          `The bot also exited our own check wallet on run 5 of this stack, at ledger ${CHECK_WALLET_EXIT.ledger}, the same ledger as the first exit in the table (transaction `,
          linkTx(CHECK_WALLET_EXIT.tx),
          '). It is not in the table because the table lists only the wallets of this run. Both runs read one price feed, so the first false alarm set alarm 3 on that wallet too, and the bot exited it as well.',
        ]
      : undefined;

  return {
    about: [
      'A staged rerun of the pattern behind the February lending-pool losses, on a practice pool of our own with our own tokens and our own small market, on the test network only. It shows the order of events and what the exit rule did in them. It does not show that depositors in any other pool would have been saved.',
      'Alarm 0 means no alarm. A ledger is about five seconds.',
    ],
    run,
    ...(divergence ? { divergence } : {}),
    exitsIntro: `${botExits === strangerExits ? `All ${strangerExits}` : `${botExits} of ${strangerExits}`} exits of armed wallets were sent by the bot that serves this site. The script only waited, and sent an exit itself only if the bot had not within a few ledgers.`,
    exits,
    ...(alsoExited ? { alsoExited } : {}),
    ...(sentence ? { window: sentence } : {}),
    wallets,
    groups,
    limits: [
      "The rule rescues a wallet only before a borrow takes the pool's free cash. After that, nobody can withdraw, armed or not.",
      'Alarms 2, 6 and 7 come late: the policy still allows the exit, but by then the pool may have no cash left to pay it.',
      'Alarm 7 cannot show after a full drain, and an auction can raise alarm 6 for a short time until the next observation.',
      'A pool is used once: a replay damages its pool, so each run uses a fresh pool.',
      'This replay ran on Stack 2, whose markets and tokens are ours and move only when we trade.',
      'This is a test-network practice setup, not a claim about any live pool.',
    ],
  };

  function viewOf(step: PublicStep): StepView {
    const { facts, backstop } = stepFacts(step);
    return { label: step.label, where: `ledger ${step.ledger}, ${clockText(step.time)}`, facts, backstop, txs: step.txs.map((t) => ({ text: shortId(t), href: txHref(t) })) };
  }
}

/** Every piece of text of a view, in reading order: what the page shows, for the tests to read. */
export function viewText(view: ReplayView): string[] {
  const out: string[] = [];
  const piece = (p: Piece): void => void out.push(typeof p === 'string' ? p : p.text);
  view.about.forEach((t) => out.push(t));
  view.run.forEach(piece);
  view.divergence?.forEach(piece);
  out.push(view.exitsIntro);
  for (const table of [view.exits, view.wallets]) {
    table.head.forEach((h) => out.push(h));
    table.rows.forEach((row) => row.forEach(piece));
    if (table === view.exits) view.alsoExited?.forEach(piece);
  }
  if (view.window) out.push(view.window);
  for (const group of view.groups) {
    out.push(group.title);
    for (const step of group.steps) {
      out.push(step.label, step.where, ...step.facts, ...step.backstop);
      step.txs.forEach((t) => out.push(t.text));
    }
  }
  view.limits.forEach((t) => out.push(t));
  return out;
}
