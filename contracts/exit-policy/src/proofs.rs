//! Proofs of the pure core with Kani, a model checker that tries every input rather than a sample.
//! They compile only under `cargo kani` (see `scripts/prove`) and never in a normal build or test.
//!
//! What they establish is about the decision and the alarm arithmetic, over plain data. They do not
//! cover reading the chain, the smart account, or Blend: those are covered by the tests against the
//! real account wasm.
use crate::alarm::{
    asset_reason, band, cover_leaving, evaluate, lower_limit, outside, tokens_floor, upper_limit,
    usable, Band, Cover, Level, Reason, Watched, QUEUE_LIMIT,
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

/// Up to three watched assets and any readings: `evaluate` is quiet exactly when the cover is not
/// leaving and every asset is quiet, reports the first alarm in the fixed order, and reads nothing
/// after it. The order and the reads do not depend on the anchors and bands, whose arithmetic is
/// proven on its own, so the three assets here share one concrete anchor and band; the prices and the
/// cover are free.
#[kani::proof]
#[kani::unwind(5)]
fn the_alarm_reports_the_first_danger_and_reads_no_further() {
    let count: usize = kani::any();
    kani::assume(count <= 3);
    let asset = Watched {
        anchor: 1_000_000,
        band: Band {
            up_bps: 2_000,
            down_bps: 1_000,
        },
    };
    let watched = [asset; 3];
    let prices: [Option<i128>; 3] = kani::any();
    let cover: Cover = kani::any();
    let tokens_anchor: i128 = kani::any();
    let cover_reads = Cell::new(0);
    let price_reads = Cell::new(0);

    let reason = evaluate(
        tokens_anchor,
        watched.into_iter().take(count),
        || {
            cover_reads.set(cover_reads.get() + 1);
            cover
        },
        |index| {
            assert!(index < count);
            price_reads.set(price_reads.get() + 1);
            prices[index]
        },
    );

    assert_eq!(cover_reads.get(), 1);
    if cover_leaving(cover.queued_pct, cover.tokens, tokens_anchor) {
        assert_eq!(reason, Reason::Backstop);
        assert_eq!(price_reads.get(), 0);
    } else {
        let first = (0..count).find(|i| asset_reason(watched[*i], prices[*i]) != Reason::Quiet);
        match first {
            None => {
                assert_eq!(reason, Reason::Quiet);
                assert_eq!(price_reads.get(), count);
            }
            Some(i) => {
                assert_eq!(reason, asset_reason(watched[i], prices[i]));
                assert_eq!(price_reads.get(), i + 1);
            }
        }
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
