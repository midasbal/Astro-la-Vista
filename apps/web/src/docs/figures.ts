// Every number the docs say, read from one of three places and never typed into a sentence: the committed rescue record, the shared configuration of the site (the packages'
// own constants), or the table of policy and measured facts below, which has its source named at each line and is pinned against that source by scripts/test/docs.test.ts.
import { COVER_LIMITS, FEE_CEILING, LEDGER_SECONDS, MEASURED_FEES, PRACTICE_LIMITS, feeAt } from '@astro/chain';
import type { PublicReplay } from '@astro/chain/replay';
import { alarmsSeen } from '@astro/chain/replay-text';
import { windowFacts } from '../landing/facts.ts';
import { amountText } from '../landing/story.ts';
import { walletName } from '../lib/wallet-names.ts';
import { LATE } from '../landing/wallet-status.ts';
import { EARLY_ALARMS } from '../landing/story.ts';

export { EARLY_ALARMS };
export const LATE_ALARMS: readonly number[] = LATE;

/** Stroops (seven decimals) as lumens with `digits` decimals, rounded as whole numbers so that 7,950,000 is "0.80" and not "0.79". */
export const xlm = (stroops: number, digits = 2): string => {
  const scale = 10 ** digits;
  return (Math.round((stroops / 1e7) * scale) / scale).toFixed(digits);
};
/** A fee as lumens: four decimals under 0.02, three under 0.2, two above (so that a small fee never shows as zero). A ceiling is always two decimals. */
export const xlmText = (stroops: number, ceiling = false): string => xlm(stroops, ceiling ? 2 : stroops < 200_000 ? 4 : stroops < 2_000_000 ? 3 : 2);

// ---- the exit rule's own numbers (contracts/exit-policy/src/alarm.rs). The test reads the Rust file and fails if one of these differs.
export const POLICY = {
  /** QUEUE_LIMIT: 30 percent of the backstop queued to leave (also COVER_LIMITS.queueLimit) */
  queueLimitPercent: Number(COVER_LIMITS.queueLimit) / 100_000,
  /** REFERENCE_MAX_AGE_SECS */
  referenceMaxAgeSecs: 900,
  /** POOL_PRICE_MAX_AGE_SECS */
  poolPriceMaxAgeSecs: 86_400,
  /** BAD_DEBT_MAX_AGE_LEDGERS */
  badDebtMaxAgeLedgers: 2_520,
  /** RECENT_LOSS_LEDGERS */
  recentLossLedgers: 17_280,
  /** DEBT_MATERIAL_BPS */
  debtMaterialBps: 1,
  /** FACTOR scale of the pool's risk factors; the example pool of the docs has both factors at 0.9 */
  exampleFactors: { collateral: 0.9, liability: 0.9 },
} as const;

/** The band of `band()` in alarm.rs, in basis points: down 1 - c x l, up 1 / (c x l) - 1, rounded as the rule rounds (down up, up down); the cautious width is half. */
export function bandBps(collateral: number, liability: number): { standard: { up: number; down: number }; cautious: { up: number; down: number } } {
  const product = Math.round(collateral * liability * 1e4) / 1e4;
  const down = 10_000 - Math.ceil(Math.round(product * 1e8) / 1e4);
  const up = Math.floor((10_000 * 1e4) / Math.round(product * 1e4)) - 10_000;
  return { standard: { up, down }, cautious: { up: Math.floor(up / 2), down: Math.floor(down / 2) } };
}
const pct = (bps: number): string => `${(bps / 100).toFixed(2)}%`;

export const KANI = { rule: 22, observer: 3, total: 25 } as const;

// ---- fees: measured on the test network on 17 December 2026 (packages/chain/test/costs.test.ts), against the ceilings of FEE_CEILING
export const MEASURED_ON = '17 December 2026';
export const STORAGE_PRICE_REFERENCE = 5_820;
export interface FeeRow {
  readonly id: string;
  readonly name: string;
  readonly how: string;
  readonly fee: number;
  readonly ceiling: number;
  readonly ceilingNote?: string;
}
export const feeRows = (): FeeRow[] => [
  { id: 'arm-new', name: 'Supply and arm, a new wallet', how: 'Stack 1, a real transaction', fee: 13_327_138, ceiling: FEE_CEILING.arming },
  { id: 'arm-used', name: 'Supply and arm, a used wallet', how: 'Stack 1, simulated', fee: MEASURED_FEES.armingWarmWallet, ceiling: FEE_CEILING.arming },
  { id: 'arm-s2', name: 'Supply and arm', how: 'Stack 2, simulated', fee: 7_950_000, ceiling: FEE_CEILING.arming },
  { id: 'exit-first', name: "A wallet's first exit", how: `by the bot, the model at ${STORAGE_PRICE_REFERENCE.toLocaleString('en-US')} stroops per kilobyte`, fee: feeAt('firstExit', STORAGE_PRICE_REFERENCE), ceiling: FEE_CEILING.exit, ceilingNote: `${xlmText(FEE_CEILING.exitAfterVerdict, true).replace(/\.00$/, '')} XLM once the rule's own verdict says this exact call would be allowed` },
  { id: 'exit-later', name: "A wallet's later exits", how: 'the same model', fee: feeAt('laterExit', STORAGE_PRICE_REFERENCE), ceiling: FEE_CEILING.exit },
  { id: 'pay-new', name: 'Pay to an address with no XLM yet', how: 'simulated', fee: 1_340_000, ceiling: FEE_CEILING.basic },
  { id: 'deploy', name: 'Deploy a wallet', how: 'a real transaction', fee: 742_162, ceiling: FEE_CEILING.basic },
  { id: 'fund', name: 'Fund a wallet', how: 'a real transaction', fee: 736_148, ceiling: FEE_CEILING.basic },
  { id: 'withdraw', name: 'Withdraw', how: 'simulated', fee: 721_751, ceiling: FEE_CEILING.basic },
  { id: 'disarm', name: 'Disarm', how: 'simulated', fee: 719_205, ceiling: FEE_CEILING.basic },
  { id: 'observe', name: 'Observation of the dearest reserve', how: 'simulated', fee: 115_000, ceiling: FEE_CEILING.observation },
];
/** The share of the network's storage target, and the price at it, past which the ceilings and the protocol's fee limit matter (packages/chain/src/rent.ts). */
export const STORAGE = { warnShare: 80, targetRescuePercent: 107.8, targetArmingPercent: 101.35, visitorMaxXlm: 420, rescueMaxXlm: 200, steepFactor: 5_000 } as const;

// ---- the practice controls and their waits (packages/chain: PRACTICE_LIMITS, COVER_LIMITS)
export const practiceFacts = () => ({
  ledgerSeconds: LEDGER_SECONDS,
  restoreAfter: PRACTICE_LIMITS.restoreAfter,
  jumpAfter: PRACTICE_LIMITS.jumpAfter,
  jumpsPerDay: PRACTICE_LIMITS.jumpsPerDay,
  pullAfter: COVER_LIMITS.pullAfter,
  replaceAfter: COVER_LIMITS.replaceAfter,
  maxStanding: COVER_LIMITS.maxStanding,
  pullsPerDay: COVER_LIMITS.pullsPerDay,
  pullPercent: Number(COVER_LIMITS.pullPct) / 100_000,
  dripXlm: Number(PRACTICE_LIMITS.drip.xlm / 10_000_000n),
  dripPusdc: Number(PRACTICE_LIMITS.drip.pusdc / 10_000_000n),
  dripsPerWalletPerDay: PRACTICE_LIMITS.drip.perWalletPerDay,
});

/** The devices the team tried by hand (the README says the same): only what passed. */
export const DEVICES: readonly { readonly device: string; readonly passed: string }[] = [
  { device: 'MacBook', passed: 'The full path on both stacks, and signing in from the passkey alone.' },
  { device: 'iPhone, Safari', passed: 'Stack 2: create, fund, supply and arm, alarm 2 and the bot\'s exit, Supply more, Disarm, Exit now, sign in again.' },
  { device: 'Android, Chrome', passed: 'Stack 1: the same path with alarm 3, and signing in from the passkey alone after clearing the site\'s data.' },
  { device: 'Windows, Chrome', passed: 'Signing in with a passkey synced through Google Password Manager from the Android, and the full path on Stack 2.' },
];

// ---- the recorded rescue, read from the committed record
export interface RescueFigures {
  readonly run: number;
  readonly symbol: string;
  readonly pump: number;
  readonly alarmSeen: number;
  readonly exitLedger: number;
  readonly accepted: number;
  readonly borrow: number;
  readonly windowLedgers: number;
  readonly windowSeconds: number;
  readonly lead: number;
  readonly armedNames: readonly string[];
  readonly borrowed: string;
  readonly unarmedSupplied: string;
  readonly unarmedBack: string;
  readonly unarmedLost: string;
  readonly armedBack: string;
  readonly falseAlarm: { readonly ledger: number; readonly seen: number; readonly gainStroops: string; readonly back: string };
  readonly seen: readonly number[];
  readonly notSeen: readonly number[];
  readonly bad: { readonly alarm6: number; readonly alarm2: number };
  readonly date: string;
  /** what each wallet of the record put in and got back, with the share returned (0 to 100) for the bars */
  readonly outcomes: readonly { readonly name: string; readonly supplied: string; readonly returned: string; readonly lost: string; readonly share: number; readonly note: string }[];
  /** every ledger of the record's list of steps that the ruler marks */
  readonly marks: readonly { readonly ledger: number; readonly kind: 'pump' | 'alarm' | 'exit' | 'accepted' | 'borrow' | 'unarmed'; readonly text: string }[];
}

export function rescueFigures(record: PublicReplay): RescueFigures {
  const window = windowFacts(record);
  const step = (id: string) => {
    const s = record.steps.find((x) => x.id === id);
    if (s === undefined) throw new Error(`the record has no step ${id}`);
    return s;
  };
  if (window?.lead === undefined || record.window === undefined) throw new Error('the record has no window or no lead');
  const pump = step('pump');
  const exitsIn = record.exits.filter((e) => e.by === 'bot' && e.ledger !== undefined && e.ledger >= pump.ledger && e.ledger <= (record.window?.acceptedLedger ?? 0));
  const exitLedger = Math.min(...exitsIn.map((e) => e.ledger as number));
  const alarmSeen = Math.min(...exitsIn.map((e) => e.alarmSeenLedger as number));
  const unarmed = record.wallets.find((w) => w.role === 'unarmed');
  if (unarmed === undefined) throw new Error('the record has no unarmed wallet');
  const first = exitsIn[0];
  const armedWallet = record.wallets.find((w) => w.wallet.toUpperCase() === first?.wallet.toUpperCase());
  const c = record.exits.find((e) => e.by === 'bot' && e.ledger !== undefined && e.ledger < pump.ledger);
  const cWallet = record.wallets.find((w) => w.wallet.toUpperCase() === c?.wallet.toUpperCase());
  if (c === undefined || cWallet === undefined || armedWallet === undefined) throw new Error('the record lacks the false alarm or an armed wallet');
  const seen = alarmsSeen(record);
  const markOf = (ledger: number, kind: RescueFigures['marks'][number]['kind'], text: string) => ({ ledger, kind, text });
  const borrow = record.window.borrowLedger;
  const unarmedExit = record.exits.find((e) => e.wallet.toUpperCase() === unarmed.wallet.toUpperCase() && e.ledger !== undefined && e.ledger > borrow);
  return {
    run: record.run,
    symbol: 'PUSDC',
    pump: pump.ledger,
    alarmSeen,
    exitLedger,
    accepted: record.window.acceptedLedger,
    borrow,
    windowLedgers: record.window.ledgers,
    windowSeconds: record.window.seconds,
    lead: window.lead.ledgers,
    armedNames: window.lead.names,
    borrowed: amountText(String(step('borrow').numbers['borrowed'])),
    unarmedSupplied: amountText(unarmed.supplied),
    unarmedBack: amountText(unarmed.returned),
    unarmedLost: amountText(unarmed.lost),
    armedBack: amountText(armedWallet.returned),
    falseAlarm: {
      ledger: c.ledger as number,
      seen: c.alarmSeenLedger ?? (c.ledger as number),
      gainStroops: String(BigInt(c.returned) - BigInt(cWallet.supplied)),
      back: amountText(c.returned),
    },
    seen,
    notSeen: [2, 3, 4, 5, 6, 7].filter((n) => !seen.includes(n)),
    bad: { alarm6: step('observe-6').ledger, alarm2: step('observe-2').ledger },
    date: record.startedAt.slice(0, 10),
    outcomes: ['W', 'W2', 'W3', 'U'].flatMap((key) => {
      const w = record.wallets.find((x) => x.wallet.toUpperCase() === key);
      if (w === undefined) return [];
      const share = Math.max(0, Math.min(100, Number((BigInt(w.returned) * 10_000n) / (BigInt(w.supplied) === 0n ? 1n : BigInt(w.supplied))) / 100));
      const note = w.role === 'unarmed' ? 'stayed in the pool' : key === 'W3' ? `false alarm, out at ledger ${c.ledger}` : `out at ledger ${exitLedger}`;
      return [{ name: walletName(key), supplied: amountText(w.supplied), returned: amountText(w.returned), lost: amountText(w.lost), share, note }];
    }),
    marks: [
      markOf(pump.ledger, 'pump', 'The attacker pumps the thin market'),
      markOf(alarmSeen, 'alarm', 'The bot reads alarm 3 (no price)'),
      markOf(exitLedger, 'exit', 'The bot exits the armed wallets'),
      markOf(record.window.acceptedLedger, 'accepted', 'The pool accepts the pumped price'),
      markOf(borrow, 'borrow', 'The attacker borrows'),
      ...(unarmedExit?.ledger !== undefined ? [markOf(unarmedExit.ledger, 'unarmed', 'The unarmed wallet takes out what the pool allows')] : []),
    ],
  };
}

export const bandExample = () => {
  const b = bandBps(POLICY.exampleFactors.collateral, POLICY.exampleFactors.liability);
  return { standard: { up: pct(b.standard.up), down: pct(b.standard.down) }, cautious: { up: pct(b.cautious.up), down: pct(b.cautious.down) }, raw: b };
};

export const hoursOfLedgers = (ledgers: number): string => {
  const hours = (ledgers * LEDGER_SECONDS) / 3600;
  return Number.isInteger(hours) ? `${hours} hours` : `${hours.toFixed(1)} hours`;
};

export interface Figures {
  readonly rescue: RescueFigures;
}
export const buildFigures = (record: PublicReplay): Figures => ({ rescue: rescueFigures(record) });
