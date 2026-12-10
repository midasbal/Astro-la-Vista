//! Proofs of the pure core with Kani, a model checker that tries every input rather than a sample.
//! They compile only under `cargo kani` (see `scripts/prove`) and never in a normal build or test.
//!
//! What they establish is about the decision and the alarm arithmetic, over plain data. They do not
//! cover reading the chain, the smart account, or Blend: those are covered by the tests against the
//! real account wasm.
use crate::alarm::{
    asset_reason, backstop_threshold, band, cover_leaving, debt_fresh, diverged, evaluate,
    lower_limit, material_debt, outside, pool_price_fresh, price_age, reference_fresh,
    reference_limit, share_loss, tokens_floor, upper_limit, usable, Band, Basis, Cover, DebtTotal,
    Level, LossFact, PoolDebtFact, Readings, Reason, ReferenceFact, Watched,
    BAD_DEBT_MAX_AGE_LEDGERS, POOL_PRICE_MAX_AGE_SECS, QUEUE_LIMIT, RECENT_LOSS_LEDGERS,
    REFERENCE_MAX_AGE_SECS, REFERENCE_MAX_SKEW_SECS,
};
use crate::decision::{decide, Call, Facts, Party, RequestFact, SUBMIT_ARGUMENTS, WITHDRAW};
use crate::types::Error;
use core::cell::Cell;

const BPS: i128 = 10_000;
const FACTOR_SCALE: i128 = 10_000_000;

fn any_level() -> Level {
    if kani::any() {
        Level::Standard
    } else {
        Level::Cautious
    }
}

/// A band as `band` can produce it: any width up, and a width down of at most a whole.
fn any_band() -> Band {
    let band: Band = kani::any();
    kani::assume(band.down_bps as i128 <= BPS);
    band
}

fn any_usable_price() -> i128 {
    let price: i128 = kani::any();
    kani::assume(usable(price));
    price
}

// ---- no overflow in the alarm arithmetic, over every input ----

#[kani::proof]
fn band_never_overflows() {
    let _ = band(kani::any(), kani::any(), any_level());
}

#[kani::proof]
fn outside_never_overflows() {
    let _ = outside(any_usable_price(), any_usable_price(), any_band());
}

/// The two lines, and the distances `status` computes from them, never overflow.
#[kani::proof]
fn limits_and_distances_never_overflow() {
    let (anchor, band, price) = (any_usable_price(), any_band(), any_usable_price());
    let (upper, lower) = (upper_limit(anchor, band), lower_limit(anchor, band));
    let _ = (upper - price, price - lower);
}

#[kani::proof]
fn cover_test_never_overflows() {
    let _ = cover_leaving(kani::any(), kani::any(), kani::any());
    let _ = tokens_floor(kani::any());
}

// ---- the alarm says what it should ----

/// The cover is leaving exactly below the floor, or at the queue limit. Quantities are never negative.
#[kani::proof]
fn the_cover_floor_is_the_edge_of_the_quiet_range() {
    let anchor: i128 = kani::any();
    let tokens: i128 = kani::any();
    kani::assume(anchor >= 0 && tokens >= 0);
    let floor = tokens_floor(anchor);
    assert_eq!(cover_leaving(0, tokens, anchor), tokens < floor);
    assert!(cover_leaving(QUEUE_LIMIT, tokens, anchor));
    assert!(!cover_leaving(QUEUE_LIMIT - 1, floor, anchor));
}

/// Factors outside (0, 1] have no band, so the claims below need only the factors a pool can hold.
#[kani::proof]
fn factors_outside_zero_to_one_have_no_band() {
    let (c, l): (u32, u32) = (kani::any(), kani::any());
    kani::assume(c == 0 || l == 0 || c as i128 > FACTOR_SCALE || l as i128 > FACTOR_SCALE);
    assert_eq!(band(c, l, any_level()), None);
}

fn any_factor() -> u32 {
    let factor: u32 = kani::any();
    kani::assume(factor >= 1 && factor as i128 <= FACTOR_SCALE);
    factor
}

/// For every pair of factors, the upper line is no wider than `1 / (c x l) - 1`.
#[kani::proof]
#[kani::solver(kissat)]
fn the_upper_line_is_never_wider_than_the_bad_debt_limit() {
    let (c, l) = (any_factor(), any_factor());
    if let Some(band) = band(c, l, any_level()) {
        let product = c as i128 * l as i128;
        assert!((BPS + band.up_bps as i128) * product <= BPS * FACTOR_SCALE * FACTOR_SCALE);
    }
}

/// For every pair of factors, the lower line is no wider than `1 - c x l`.
#[kani::proof]
#[kani::solver(kissat)]
fn the_lower_line_is_never_wider_than_the_bad_debt_limit() {
    let (c, l) = (any_factor(), any_factor());
    if let Some(band) = band(c, l, any_level()) {
        let product = c as i128 * l as i128;
        assert!((BPS - band.down_bps as i128) * FACTOR_SCALE * FACTOR_SCALE >= BPS * product);
    }
}

/// The readings of the order proof: every reading is chosen from a few concrete facts, so the proof
/// is about which reading is taken when, and how the reasons are ranked, not about wide arithmetic,
/// which is proven on its own. Each reading counts how often it is taken.
struct Counted {
    cover: Cover,
    loss: Option<LossFact>,
    pool: Option<PoolDebtFact>,
    prices: [Option<i128>; 2],
    references: [Option<ReferenceFact>; 2],
    decimals: [Option<u32>; 2],
    cover_reads: Cell<u32>,
    loss_reads: Cell<u32>,
    pool_reads: Cell<u32>,
    price_reads: Cell<u32>,
    /// The step at which each kind of reading was first taken, counted from 1, and the steps taken.
    cover_at: Cell<u32>,
    loss_at: Cell<u32>,
    pool_at: Cell<u32>,
    price_at: Cell<u32>,
    steps: Cell<u32>,
    reference_reads: Cell<u32>,
    decimals_reads: Cell<u32>,
}

impl Counted {
    /// Notes the step of a reading the first time its kind is taken.
    fn mark(&self, at: &Cell<u32>) {
        self.steps.set(self.steps.get() + 1);
        if at.get() == 0 {
            at.set(self.steps.get());
        }
    }
}

impl Readings for Counted {
    fn cover(&mut self) -> Cover {
        self.cover_reads.set(self.cover_reads.get() + 1);
        self.mark(&self.cover_at);
        self.cover
    }
    fn loss(&mut self, index: usize) -> Option<LossFact> {
        assert!(index < 1);
        self.loss_reads.set(self.loss_reads.get() + 1);
        self.mark(&self.loss_at);
        self.loss
    }
    fn pool_debt(&mut self) -> Option<PoolDebtFact> {
        self.pool_reads.set(self.pool_reads.get() + 1);
        self.mark(&self.pool_at);
        self.pool
    }
    fn price(&mut self, index: usize) -> Option<i128> {
        assert!(index < 2);
        self.price_reads.set(self.price_reads.get() + 1);
        self.mark(&self.price_at);
        self.prices[index]
    }
    fn reference(&mut self, index: usize) -> Option<ReferenceFact> {
        assert!(index < 2);
        self.reference_reads.set(self.reference_reads.get() + 1);
        self.references[index]
    }
    fn reference_decimals(&mut self, index: usize) -> Option<u32> {
        assert!(index < 2);
        self.decimals_reads.set(self.decimals_reads.get() + 1);
        self.decimals[index]
    }
}

const NOW_LEDGER: u32 = 100_000;
const NOW_SECONDS: u64 = 50_000;
const ARMED_LEDGER: u32 = 40_000;
const POOL_DECIMALS: u32 = 6;

fn quiet_loss() -> LossFact {
    LossFact {
        high: 1_000_000,
        latest: 1_000_000,
        ledger: NOW_LEDGER,
        loss_ledger: 0,
        loss_before: 0,
        loss_after: 0,
        debt: 0,
        supply: 1_000_000,
        debt_value: Some(0),
        price_decimals: 7,
    }
}

/// A bad debt of two basis points of the supply, valued at 40 dollars: with the backstop of `rich`
/// it leaves a healthy backstop, with that of `weak` it does not.
fn big_debt() -> LossFact {
    LossFact {
        debt: 200,
        debt_value: Some(400_000_000),
        ..quiet_loss()
    }
}

/// Backstops of a hundred tokens at a dollar each, with the whole of the threshold's size in them
/// (`rich`) or a small part of it (`weak`), and one that is not priced at all (`unpriced`).
fn backstop_of(kind: u8) -> Cover {
    let rich = 100_000_000_000_000;
    let weak = 10_000_000_000;
    let (blnd, usdc, spot_price) = match kind % 3 {
        0 => (rich, rich, 10_000_000),
        1 => (weak, weak, 10_000_000),
        _ => (rich, rich, 0),
    };
    Cover {
        tokens: 1_000_000_000,
        blnd,
        usdc,
        spot_price,
        ..Cover::NONE
    }
}

fn any_loss() -> Option<LossFact> {
    let quiet = quiet_loss();
    Some(match kani::any::<u8>() % 8 {
        0 => return None,
        1 => quiet,
        // a debt of exactly one basis point of the supply is not material
        2 => LossFact { debt: 100, ..quiet },
        3 => big_debt(),
        4 => LossFact {
            ledger: NOW_LEDGER - BAD_DEBT_MAX_AGE_LEDGERS - 1,
            ..big_debt()
        },
        5 => LossFact {
            loss_ledger: ARMED_LEDGER - 1,
            ..quiet
        },
        6 => LossFact {
            loss_ledger: ARMED_LEDGER,
            ..quiet
        },
        _ => LossFact {
            loss_ledger: ARMED_LEDGER + 5,
            ledger: NOW_LEDGER - BAD_DEBT_MAX_AGE_LEDGERS - 1,
            ..quiet
        },
    })
}

/// The observer's record of the whole pool's debt: missing, big and recent, small and recent, or big
/// and one ledger too old.
fn any_pool() -> Option<PoolDebtFact> {
    let recent = PoolDebtFact {
        ledger: NOW_LEDGER,
        value: 900_000_000,
        price_decimals: 7,
        complete: true,
    };
    Some(match kani::any::<u8>() % 4 {
        0 => return None,
        1 => recent,
        2 => PoolDebtFact { value: 1, ..recent },
        _ => PoolDebtFact {
            ledger: NOW_LEDGER - BAD_DEBT_MAX_AGE_LEDGERS - 1,
            ..recent
        },
    })
}

fn any_price() -> Option<i128> {
    match kani::any::<u8>() % 4 {
        0 => None,
        1 => Some(1_000_000),
        2 => Some(5_000_000),
        _ => Some(10),
    }
}

fn any_reference() -> Option<ReferenceFact> {
    let (price, timestamp) = match kani::any::<u8>() % 4 {
        0 => return None,
        1 => (1_000_000, NOW_SECONDS),
        2 => (100_000, NOW_SECONDS),
        _ => (100_000, NOW_SECONDS - REFERENCE_MAX_AGE_SECS - 1),
    };
    Some(ReferenceFact {
        price,
        decimals: POOL_DECIMALS,
        timestamp,
    })
}

fn any_decimals() -> Option<u32> {
    match kani::any::<u8>() % 3 {
        0 => None,
        1 => Some(POOL_DECIMALS),
        _ => Some(POOL_DECIMALS + 1),
    }
}

fn counted(cover: Cover) -> Counted {
    Counted {
        cover,
        loss: None,
        pool: None,
        prices: [Some(1_000_000); 2],
        references: [None; 2],
        decimals: [None; 2],
        cover_reads: Cell::new(0),
        loss_reads: Cell::new(0),
        pool_reads: Cell::new(0),
        price_reads: Cell::new(0),
        cover_at: Cell::new(0),
        loss_at: Cell::new(0),
        pool_at: Cell::new(0),
        price_at: Cell::new(0),
        steps: Cell::new(0),
        reference_reads: Cell::new(0),
        decimals_reads: Cell::new(0),
    }
}

fn basis(tokens_anchor: i128) -> Basis {
    Basis {
        tokens_anchor,
        pool_decimals: POOL_DECIMALS,
        now_ledger: NOW_LEDGER,
        now_seconds: NOW_SECONDS,
        armed_ledger: ARMED_LEDGER,
        arming: false,
        guarded: 1,
    }
}

fn the_asset() -> Watched {
    Watched {
        anchor: 1_000_000,
        band: Band {
            up_bps: 2_000,
            down_bps: 1_000,
        },
    }
}

/// The cover and then the loss, with one guarded reserve: `evaluate` reads the cover first and once,
/// and reports Backstop if it is leaving, reading nothing more; otherwise it reads the reserve's
/// loss, and reports ShareLoss if it counts, reading no pool record and no price. The pool's record
/// is never needed for these two. The cover and the loss are symbolic or one of a few facts,
/// including missing and too old ones.
#[kani::proof]
#[kani::unwind(5)]
fn the_cover_comes_first_and_then_the_loss() {
    let asset = the_asset();
    let mut readings = counted(Cover {
        queued_pct: kani::any(),
        tokens: [0, 10, 1_000_000_000][kani::any::<usize>() % 3],
        ..backstop_of(0)
    });
    readings.loss = any_loss();
    let tokens_anchor: i128 = kani::any();
    let (cover, loss) = (readings.cover, readings.loss);

    let reason = evaluate(basis(tokens_anchor), [asset; 2], &mut readings);

    let loss_alarm = matches!(loss, Some(f) if share_loss(f, ARMED_LEDGER, NOW_LEDGER, false));
    assert_eq!(readings.cover_reads.get(), 1);
    assert_eq!(readings.cover_at.get(), 1);
    if cover_leaving(cover.queued_pct, cover.tokens, tokens_anchor) {
        assert_eq!(reason, Reason::Backstop);
        assert_eq!(readings.loss_reads.get(), 0);
        assert_eq!(readings.steps.get(), 1);
    } else {
        assert_eq!(readings.loss_reads.get(), 1);
        assert_eq!(readings.loss_at.get(), 2);
        if loss_alarm {
            assert_eq!(reason, Reason::ShareLoss);
            assert_eq!(readings.steps.get(), 2);
            assert_eq!(readings.pool_reads.get(), 0);
        }
    }
}

/// A guarded reserve's loss facts that carry debt and no loss to suppliers: none, quiet, dust, big
/// and recent, big and too old.
fn any_debt_loss() -> Option<LossFact> {
    match kani::any::<u8>() % 5 {
        0 => None,
        1 => Some(quiet_loss()),
        2 => Some(LossFact {
            debt: 100,
            ..quiet_loss()
        }),
        3 => Some(big_debt()),
        _ => Some(LossFact {
            ledger: NOW_LEDGER - BAD_DEBT_MAX_AGE_LEDGERS - 1,
            ..big_debt()
        }),
    }
}

/// The debt, after a quiet cover and a loss that does not count, with one guarded reserve: the pool's
/// record is read once, after the loss and before any price, and only when the guarded reserve holds
/// material, recent debt. Alarm 6 then ends the reading (no price is read); otherwise both prices are
/// read. The backstop, the loss and the pool record are one of a few facts, including missing and
/// too old ones.
#[kani::proof]
#[kani::unwind(5)]
fn the_pool_record_is_read_once_after_the_loss_and_only_for_material_debt() {
    let asset = the_asset();
    let mut readings = counted(Cover {
        queued_pct: 0,
        tokens: 1_000_000_000,
        ..backstop_of(kani::any())
    });
    readings.loss = any_debt_loss();
    readings.pool = any_pool();
    let tokens_anchor: i128 = kani::any();
    kani::assume(!cover_leaving(0, 1_000_000_000, tokens_anchor));
    let loss = readings.loss;

    let reason = evaluate(basis(tokens_anchor), [asset; 2], &mut readings);

    let mut total = DebtTotal::default();
    if let Some(f) = loss {
        total.add(f, NOW_LEDGER);
    }
    let material = total.material;
    assert_eq!(readings.pool_reads.get(), u32::from(material));
    if reason == Reason::BadDebt {
        assert!(material);
        assert_eq!(readings.price_reads.get(), 0);
        assert!(readings.loss_at.get() < readings.pool_at.get());
    } else {
        assert_eq!(reason, Reason::Quiet);
        assert_eq!(readings.price_reads.get(), 2);
        if material {
            assert!(readings.loss_at.get() < readings.pool_at.get());
            assert!(readings.pool_at.get() < readings.price_at.get());
        }
    }
}

/// Widening never turns a true alarm quiet: for a backstop of a few kinds, any recorded debt and any
/// pool record, if the guarded reserves show alarm 6 alone it is still true after the pool record is
/// added, and the widening does not change whether the debt is material.
#[kani::proof]
#[kani::unwind(5)]
fn widening_to_the_pool_never_turns_a_true_alarm_quiet() {
    let cover = backstop_of(kani::any());
    let mut total = DebtTotal::default();
    if let Some(f) = any_debt_loss() {
        total.add(f, NOW_LEDGER);
    }
    let before = total.headed_to_suppliers(cover);
    let material = total.material;
    total.widen(any_pool(), NOW_LEDGER);
    // widening never changes whether the guarded debt is material, and never quiets a true alarm
    assert_eq!(total.material, material);
    assert!(!before || total.headed_to_suppliers(cover));
}

/// The watched assets, with the cover and the losses quiet: the first asset whose price is missing or
/// outside its band is the alarm, and nothing is read after it. Prices are one of a few facts,
/// including missing ones; there are no references.
#[kani::proof]
#[kani::unwind(5)]
fn the_prices_are_read_in_order_and_stop_at_the_first_alarm() {
    let asset = the_asset();
    let mut readings = counted(Cover {
        queued_pct: 0,
        tokens: 10,
        ..backstop_of(0)
    });
    readings.loss = Some(quiet_loss());
    readings.prices = [any_price(), any_price()];
    let tokens_anchor: i128 = kani::any();
    kani::assume(!cover_leaving(0, 10, tokens_anchor));
    let prices = readings.prices;

    let reason = evaluate(basis(tokens_anchor), [asset; 2], &mut readings);

    assert_eq!(readings.pool_reads.get(), 0);
    assert_eq!(readings.decimals_reads.get(), 0);
    // a reference is asked for after each price that is in its band
    match (0..2).find(|i| asset_reason(asset, prices[*i]) != Reason::Quiet) {
        None => {
            assert_eq!(reason, Reason::Quiet);
            assert_eq!(readings.price_reads.get(), 2);
            assert_eq!(readings.reference_reads.get(), 2);
        }
        Some(i) => {
            assert_eq!(reason, asset_reason(asset, prices[i]));
            assert_eq!(readings.price_reads.get(), i as u32 + 1);
            assert_eq!(readings.reference_reads.get(), i as u32);
        }
    }
}

/// The references, with the cover and the losses quiet and every price in band: the first asset
/// whose reference is far enough below the pool's price, with the decimals the feed reports now equal
/// to the recorded ones, is the alarm. Each reference is read once after its price, and its decimals
/// only when its alarm is about to fire. Missing and old references are quiet.
#[kani::proof]
#[kani::unwind(5)]
fn the_references_are_read_after_their_prices_and_their_decimals_only_when_about_to_fire() {
    let asset = the_asset();
    let mut readings = counted(Cover {
        queued_pct: 0,
        tokens: 10,
        ..backstop_of(0)
    });
    readings.loss = Some(quiet_loss());
    readings.references = [any_reference(), any_reference()];
    readings.decimals = [any_decimals(), any_decimals()];
    let tokens_anchor: i128 = kani::any();
    kani::assume(!cover_leaving(0, 10, tokens_anchor));
    let (references, decimals) = (readings.references, readings.decimals);

    let reason = evaluate(basis(tokens_anchor), [asset; 2], &mut readings);

    // whether the reference of asset `i` is far enough below the pool's price to fire, decimals aside
    let far = |i: usize| match references[i] {
        Some(r) => {
            reference_fresh(r.timestamp, NOW_SECONDS)
                && diverged(
                    1_000_000,
                    reference_limit(r.price, r.decimals, POOL_DECIMALS, asset.band.up_bps),
                )
        }
        None => false,
    };
    let fires = |i: usize| far(i) && decimals[i] == Some(POOL_DECIMALS);

    assert_eq!(readings.pool_reads.get(), 0);
    match (0..2).find(|i| fires(*i)) {
        None => {
            assert_eq!(reason, Reason::Quiet);
            assert_eq!(readings.price_reads.get(), 2);
            assert_eq!(readings.reference_reads.get(), 2);
        }
        Some(i) => {
            assert_eq!(reason, Reason::Diverged);
            assert_eq!(readings.price_reads.get(), i as u32 + 1);
            assert_eq!(readings.reference_reads.get(), i as u32 + 1);
        }
    }
    // the decimals are never read for an asset whose reference is not far enough below
    if !far(0) && !far(1) {
        assert_eq!(readings.decimals_reads.get(), 0);
    }
    assert!(readings.decimals_reads.get() <= readings.reference_reads.get());
}

/// A reference or an observation that is missing or too old, a reference whose decimals changed, and
/// an old loss are never an alarm: with the cover quiet and every price in band, nothing else can
/// raise anything.
#[kani::proof]
#[kani::unwind(5)]
fn readings_that_are_missing_or_old_alone_never_raise_an_alarm() {
    let asset = the_asset();
    let quiet = quiet_loss();
    let stale_debt = LossFact {
        ledger: NOW_LEDGER - BAD_DEBT_MAX_AGE_LEDGERS - 1,
        ..big_debt()
    };
    let old_loss = LossFact {
        loss_ledger: ARMED_LEDGER - 1,
        ..quiet
    };
    let stale_reference = ReferenceFact {
        price: 1,
        decimals: POOL_DECIMALS,
        timestamp: NOW_SECONDS - REFERENCE_MAX_AGE_SECS - 1,
    };
    let fresh_but_changed = ReferenceFact {
        price: 1,
        decimals: POOL_DECIMALS,
        timestamp: NOW_SECONDS,
    };
    let pick: u8 = kani::any();
    let mut readings = counted(Cover {
        queued_pct: 0,
        tokens: 10,
        ..backstop_of(1)
    });
    readings.loss = match pick % 3 {
        0 => None,
        1 => Some(stale_debt),
        _ => Some(old_loss),
    };
    readings.references = [
        match (pick >> 2) % 3 {
            0 => None,
            1 => Some(stale_reference),
            _ => Some(fresh_but_changed),
        },
        match (pick >> 4) % 3 {
            0 => None,
            1 => Some(stale_reference),
            _ => Some(fresh_but_changed),
        },
    ];
    // a feed that now reports other decimals, or none at all
    readings.decimals = [
        if pick & 64 == 0 {
            None
        } else {
            Some(POOL_DECIMALS + 1)
        },
        if pick & 128 == 0 {
            None
        } else {
            Some(POOL_DECIMALS + 1)
        },
    ];
    assert_eq!(
        evaluate(basis(10), [asset; 2], &mut readings),
        Reason::Quiet
    );
}

// ---- the loss rules ----

/// A loss observed at or after the arming counts for the armed wallet whatever the time, one
/// observed before it never does, and none observed (0) never does.
#[kani::proof]
fn a_loss_counts_for_an_armed_wallet_exactly_when_it_came_at_or_after_the_arming() {
    let fact: LossFact = kani::any();
    let (armed, now): (u32, u32) = (kani::any(), kani::any());
    let counts = share_loss(fact, armed, now, false);
    assert_eq!(counts, fact.loss_ledger != 0 && fact.loss_ledger >= armed);
}

/// When arming, a loss counts exactly when it was observed within the recent window.
#[kani::proof]
fn arming_counts_exactly_the_recent_losses() {
    let fact: LossFact = kani::any();
    let (armed, now): (u32, u32) = (kani::any(), kani::any());
    let counts = share_loss(fact, armed, now, true);
    assert_eq!(
        counts,
        fact.loss_ledger != 0 && now.saturating_sub(fact.loss_ledger) <= RECENT_LOSS_LEDGERS
    );
}

/// `material_debt` never panics, for any two values.
#[kani::proof]
#[kani::solver(kissat)]
fn the_debt_test_never_overflows() {
    let (debt, supply): (i128, i128) = (kani::any(), kani::any());
    let _ = material_debt(debt, supply);
}

/// For values that fit without overflow, debt is material exactly when it is more than one basis
/// point of the supply.
#[kani::proof]
#[kani::solver(kissat)]
fn debt_is_material_exactly_above_one_basis_point_of_the_supply() {
    let (debt, supply): (i128, i128) = (kani::any(), kani::any());
    kani::assume(debt >= 0 && debt < (1 << 60) && supply >= 0 && supply < (1 << 60));
    assert_eq!(material_debt(debt, supply), debt > 0 && debt * BPS > supply);
}

// ---- no overflow in the new arithmetic ----

/// The threshold on the backstop's size never panics, for any balances, and is zero for none.
#[kani::proof]
#[kani::solver(kissat)]
fn the_backstop_threshold_never_overflows() {
    let (blnd, usdc): (i128, i128) = (kani::any(), kani::any());
    kani::assume(blnd >= 0 && blnd < (1 << 70) && usdc >= 0 && usdc < (1 << 70));
    let _ = backstop_threshold(blnd, usdc);
}

/// Freshness never panics and a reading is fresh at the very ledger or second it was taken.
#[kani::proof]
fn freshness_never_overflows() {
    let (ledger, now): (u32, u32) = (kani::any(), kani::any());
    let (timestamp, seconds): (u64, u64) = (kani::any(), kani::any());
    assert!(debt_fresh(ledger, ledger));
    assert!(reference_fresh(timestamp, timestamp));
    let _ = (debt_fresh(ledger, now), reference_fresh(timestamp, seconds));
}

/// The pool price's age rule is exactly Blend's, for every stamp and every time: Blend refuses a price
/// when `timestamp + 24 * 60 * 60 < now` (computed here without overflow), and the policy also refuses
/// a stamp ahead of the ledger by more than the skew. Nothing else changes the answer, the age is
/// never beyond what is shown, and a price stamped now is always good.
#[kani::proof]
fn the_pool_price_age_rule_is_blends_limit_plus_the_skew() {
    let (timestamp, now): (u64, u64) = (kani::any(), kani::any());
    let blend_refuses = (timestamp as u128) + (POOL_PRICE_MAX_AGE_SECS as u128) < (now as u128);
    let too_far_ahead = (timestamp as u128) > (now as u128) + (REFERENCE_MAX_SKEW_SECS as u128);
    assert_eq!(POOL_PRICE_MAX_AGE_SECS, 24 * 60 * 60);
    assert_eq!(
        pool_price_fresh(timestamp, now),
        !blend_refuses && !too_far_ahead
    );
    assert!(pool_price_fresh(now, now));
    // a price the rule accepts is never shown as older than the limit
    if pool_price_fresh(timestamp, now) {
        assert!(price_age(timestamp, now) <= POOL_PRICE_MAX_AGE_SECS);
    }
}

// ---- the decision ----

type Requests = core::iter::Take<core::array::IntoIter<Option<RequestFact>, 3>>;

/// Whether a request is a plain withdrawal of something.
fn plain(request: &Option<RequestFact>) -> bool {
    matches!(request, Some(r) if r.request_type == WITHDRAW && r.amount > 0)
}

/// `decide`, given the facts, lets a call through only when it is `submit` on the armed pool with
/// exactly four arguments, `from`, `spender` and `to` are all the wallet, the list is not empty and
/// every request is a withdrawal (type 1) of a positive amount, and an alarm reason is present. It
/// refuses every other call with the error that names the first thing wrong, and it reads the alarm
/// only for a call that has passed every other check. Lists of up to three requests are covered.
/// Turning the authorization's values into these facts is not part of the proof; the tests against
/// the real account wasm cover it.
#[kani::proof]
#[kani::unwind(5)]
fn only_a_plain_withdrawal_to_the_owner_while_the_alarm_is_on_gets_through() {
    let on_armed_pool: bool = kani::any();
    let is_submit: bool = kani::any();
    let argument_count: u32 = kani::any();
    let parties: [Party; 3] = kani::any();
    let is_a_contract_call: bool = kani::any();
    let is_a_list: bool = kani::any();
    let elements: [Option<RequestFact>; 3] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= 3);
    let alarm_reason: Reason = kani::any();
    let alarm_read = Cell::new(false);

    let requests: Option<Requests> = is_a_list.then(|| elements.into_iter().take(length));
    let call = is_a_contract_call.then_some(Call {
        on_armed_pool,
        is_submit,
        argument_count,
        parties,
        requests,
    });
    let outcome = decide(Facts {
        call,
        alarm: || {
            alarm_read.set(true);
            alarm_reason
        },
    });

    let listed = &elements[..length];
    let shape_ok = is_a_contract_call
        && on_armed_pool
        && is_submit
        && argument_count == SUBMIT_ARGUMENTS
        && parties.iter().all(|party| *party == Party::Wallet)
        && is_a_list
        && length > 0
        && listed.iter().all(plain);

    let expected = if !shape_ok {
        let first_stranger = parties.iter().find(|party| **party != Party::Wallet);
        let reaches_parties =
            is_a_contract_call && on_armed_pool && is_submit && argument_count == SUBMIT_ARGUMENTS;
        match first_stranger {
            Some(Party::Other) if reaches_parties => Err(Error::WrongTarget),
            _ => Err(Error::NotExit),
        }
    } else if alarm_reason == Reason::Quiet {
        Err(Error::NoAlarm)
    } else {
        Ok(alarm_reason)
    };

    assert_eq!(outcome, expected);
    // the alarm is read only after every check of the call has passed
    assert_eq!(alarm_read.get(), shape_ok);
    // and whatever is accepted came with a real reason
    if let Ok(reason) = outcome {
        assert!(reason != Reason::Quiet);
    }
}
