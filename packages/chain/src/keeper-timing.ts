// The one place where the keeper's rhythm and the limit the checks hold it to are tied together. Everything that schedules the keeper, decides
// whether a reserve is due, or judges "the keeper is late" reads these numbers, and packages/chain/test/keeper-timing.test.ts fails if the
// relations below are broken (or if the contract's own limit, read from contracts/exit-policy/src/alarm.rs, no longer leaves room).
//
// A reserve's record is as old as possible just before the keeper observes it again. For a keeper that is working, that is
//
//     skipWindow + periodLedgers + restartShift + passBudget
//
//   skipWindow       a reserve observed within this many ledgers before a pass is left alone (the bot's proof of life, or an exit's
//                    observe-first, may have just done it), so it waits one more period
//   periodLedgers    the passes start every `periodSec` (anchored: the next start is a fixed time after the last start, not after the
//                    pass ended, so the pass's own length does not stretch the period)
//   restartShift     a deploy or a moved container delays the pass that was due by its downtime plus the 60 seconds the service waits after
//                    its start: five minutes
//   passBudget       a pass is stopped after `passTimeoutSec`; a reserve is observed at some point inside that time
//
// `maxAgeLedgers` is that sum with ten percent more for ledgers that close faster than the nominal five seconds (the last two days closed
// every 5.00 seconds, so this is room, not a measurement). A failed pass does not wait for the next period: the service tries again after
// `retrySec`, so one failed pass costs at most `retrySec` more, which fits inside the same limit.
//
// The contract needs less than it is given: the policy drops an observer record of bad debt that is older than 2,520 ledgers (alarm.rs
// `BAD_DEBT_MAX_AGE_LEDGERS`). `maxAgeLedgers` must leave at least `noticeLedgers` below that, the time for the 15 minute check to see a
// late keeper and for someone to act before any alarm loses its data.

const NOMINAL_LEDGER_SECONDS = 5;
const ledgersIn = (seconds: number): number => Math.ceil(seconds / NOMINAL_LEDGER_SECONDS);

export const KEEPER_TIMING = {
  /** A reserve observed within this many ledgers before a pass is not observed again by that pass. */
  skipWindow: 300,
  /** Seconds from one pass start to the next (anchored). */
  periodSec: 3600,
  /** A pass that takes longer is stopped (and counts as failed). */
  passTimeoutSec: 900,
  /** After a failed pass the next one starts this many seconds later (when that is sooner than the period). */
  retrySec: 600,
  /** Seconds a restart can delay the pass that was due: the downtime and the service's 60 second wait after its start. */
  restartShiftSec: 300,
  /** Extra room, in percent, on the sum for ledgers that close faster than the nominal five seconds. */
  marginPercent: 10,
} as const;

/** Ledgers from one pass start to the next. */
export const periodLedgers = ledgersIn(KEEPER_TIMING.periodSec);

/** The oldest a reserve's record can be, just before a working keeper observes it again (before the margin). */
export const worstHealthyLedgers = KEEPER_TIMING.skipWindow + periodLedgers + ledgersIn(KEEPER_TIMING.restartShiftSec) + ledgersIn(KEEPER_TIMING.passTimeoutSec);

/** The limit the checks use: a reserve last observed longer ago than this means the keeper is not doing its job. */
export const maxAgeLedgers = Math.ceil((worstHealthyLedgers * (100 + KEEPER_TIMING.marginPercent)) / 100 / 50) * 50;

/** The policy's own limit for an observer record of bad debt (contracts/exit-policy/src/alarm.rs `BAD_DEBT_MAX_AGE_LEDGERS`; a test reads the file). */
export const CONTRACT_OBSERVATION_LEDGERS = 2_520;

/** What `maxAgeLedgers` must leave below the contract's limit: 50 minutes. */
export const noticeLedgers = ledgersIn(50 * 60);
