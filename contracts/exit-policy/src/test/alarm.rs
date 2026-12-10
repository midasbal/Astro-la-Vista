//! The alarm read from the chain (B): what the policy reports for each state of the pool.
use super::*;

const QUIET: u32 = 0;
const BACKSTOP: u32 = 2;
const NO_PRICE: u32 = 3;
const OUTSIDE: u32 = 4;

fn armed_world(reserves: u32, level: u32) -> (World, u32) {
    let w = World::new(reserves);
    let rule = w.arm(&w.assets[0], level);
    (w, rule)
}

#[test]
fn b1_a_quiet_pool_reads_zero() {
    let (w, rule) = armed_world(4, 0);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn b2_no_price_on_any_one_watched_asset_reads_three() {
    for position in 0..4 {
        let (w, rule) = armed_world(4, 0);
        w.oracle.clear_price(&w.assets[position]);
        assert_eq!(w.alarm(rule), NO_PRICE, "asset {position}");
    }
}

#[test]
fn b3_a_price_above_the_upper_line_reads_four() {
    let (w, rule) = armed_world(2, 0);
    w.price_at_bps(&w.assets[1], 10_000 + STANDARD_UP + 1);
    assert_eq!(w.alarm(rule), OUTSIDE);
}

#[test]
fn b4_a_price_below_the_lower_line_reads_four() {
    let (w, rule) = armed_world(2, 0);
    w.price_at_bps(&w.assets[1], 10_000 - STANDARD_DOWN - 1);
    assert_eq!(w.alarm(rule), OUTSIDE);
}

#[test]
fn b5_exactly_on_a_line_is_quiet_and_one_unit_beyond_fires() {
    let (w, rule) = armed_world(1, 0);
    let asset = &w.assets[0];
    let upper = ONE * (10_000 + STANDARD_UP) / 10_000;
    let lower = ONE * (10_000 - STANDARD_DOWN) / 10_000;
    w.oracle.set_price(asset, &upper);
    assert_eq!(w.alarm(rule), QUIET);
    w.oracle.set_price(asset, &(upper + 1));
    assert_eq!(w.alarm(rule), OUTSIDE);
    w.oracle.set_price(asset, &lower);
    assert_eq!(w.alarm(rule), QUIET);
    w.oracle.set_price(asset, &(lower - 1));
    assert_eq!(w.alarm(rule), OUTSIDE);
}

#[test]
fn b6_cautious_uses_half_the_width() {
    let (w, cautious) = armed_world(1, 1);
    let standard = w.arm(&w.assets[0], 0);
    let asset = &w.assets[0];
    w.price_at_bps(asset, 10_000 + STANDARD_UP / 2 + 1);
    assert_eq!(w.alarm(cautious), OUTSIDE);
    assert_eq!(w.alarm(standard), QUIET);
    w.price_at_bps(asset, 10_000 - STANDARD_DOWN / 2 - 1);
    assert_eq!(w.alarm(cautious), OUTSIDE);
    assert_eq!(w.alarm(standard), QUIET);
}

#[test]
fn b7_thirty_percent_queued_in_the_backstop_reads_two() {
    let (w, rule) = armed_world(1, 0);
    w.backstop
        .set(&w.pool.address, &(QUEUE_LIMIT - 1), &10_000_000_000);
    assert_eq!(w.alarm(rule), QUIET);
    w.backstop
        .set(&w.pool.address, &QUEUE_LIMIT, &10_000_000_000);
    assert_eq!(w.alarm(rule), BACKSTOP);
}

#[test]
fn b8_backstop_tokens_below_half_of_the_anchor_read_two() {
    let (w, rule) = armed_world(1, 0);
    w.backstop.set(&w.pool.address, &0, &5_000_000_000);
    assert_eq!(w.alarm(rule), QUIET);
    w.backstop.set(&w.pool.address, &0, &(5_000_000_000 - 1));
    assert_eq!(w.alarm(rule), BACKSTOP);
}

#[test]
fn b9_an_empty_backstop_at_arm_time_skips_the_token_test() {
    let w = World::new(1);
    w.backstop.set(&w.pool.address, &0, &0);
    let rule = w.arm(&w.assets[0], 0);
    assert_eq!(w.armed(rule).tokens_anchor, 0);
    assert_eq!(w.alarm(rule), QUIET);
    w.backstop.set(&w.pool.address, &QUEUE_LIMIT, &0);
    assert_eq!(w.alarm(rule), BACKSTOP);
}

#[test]
fn b10_a_failing_price_feed_is_no_price() {
    let (w, rule) = armed_world(2, 0);
    w.oracle.set_failing(&true);
    assert_eq!(w.alarm(rule), NO_PRICE);
    w.oracle.set_failing(&false);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn b11_a_price_of_zero_or_below_reads_as_no_price() {
    let (w, rule) = armed_world(2, 0);
    w.oracle.set_price(&w.assets[1], &0);
    assert_eq!(w.alarm(rule), NO_PRICE);
    w.oracle.set_price(&w.assets[1], &-5);
    assert_eq!(w.alarm(rule), NO_PRICE);
}

#[test]
fn b11_an_absurdly_large_price_reads_as_no_price_rather_than_overflowing() {
    let (w, rule) = armed_world(2, 0);
    w.oracle.set_price(&w.assets[1], &i128::MAX);
    assert_eq!(w.alarm(rule), NO_PRICE);
}

#[test]
fn b12_one_asset_tripping_among_eight_is_enough() {
    for position in 0..8 {
        let (w, rule) = armed_world(8, 0);
        w.price_at_bps(&w.assets[position], 20_000);
        assert_eq!(w.alarm(rule), OUTSIDE, "asset {position}");
    }
}

#[test]
fn b13_a_nine_percent_ramp_is_quiet_until_it_crosses_the_band() {
    // with the practice pool's factors a climb of 9% a round crosses Cautious in round 2 and Standard in round 3
    let (w, standard) = armed_world(1, 0);
    let cautious = w.arm(&w.assets[0], 1);
    let asset = &w.assets[0];
    let mut price = ONE;
    let mut readings = std::vec::Vec::new();
    for _ in 0..3 {
        price = price * 109 / 100;
        w.oracle.set_price(asset, &price);
        readings.push((w.alarm(cautious), w.alarm(standard)));
    }
    assert_eq!(
        readings,
        [(QUIET, QUIET), (OUTSIDE, QUIET), (OUTSIDE, OUTSIDE)]
    );
}

#[test]
fn b14_a_reserve_listed_after_arming_changes_nothing() {
    let (w, rule) = armed_world(3, 0);
    let before = w.armed(rule);
    let late = Address::generate(&w.env);
    w.pool.add_reserve(&late, &C, &L);
    w.oracle.set_price(&late, &(ONE * 50));
    assert_eq!(w.armed(rule).watch, before.watch);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn the_cover_is_read_before_the_prices() {
    let (w, rule) = armed_world(2, 0);
    w.oracle.clear_price(&w.assets[0]);
    w.backstop
        .set(&w.pool.address, &QUEUE_LIMIT, &10_000_000_000);
    assert_eq!(w.alarm(rule), BACKSTOP);
}

#[test]
fn a_price_that_returns_to_the_band_reads_quiet_again() {
    let (w, rule) = armed_world(1, 0);
    w.price_at_bps(&w.assets[0], 30_000);
    assert_eq!(w.alarm(rule), OUTSIDE);
    w.price_at_bps(&w.assets[0], 10_100);
    assert_eq!(w.alarm(rule), QUIET);
}

/// The backstop's USDC figure follows the reserves of the exchange pool behind the backstop token, so
/// one swap inside a transaction moves it. It must never decide an alarm.
#[test]
fn b8_a_moved_usdc_reading_alone_is_not_an_alarm() {
    let (w, rule) = armed_world(1, 0);
    w.backstop.set_usdc(&w.pool.address, &1);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn b8_a_usdc_reading_inflated_while_arming_does_not_poison_the_anchor() {
    let w = World::new(1);
    w.backstop
        .set_usdc(&w.pool.address, &(1_000_000 * 10_000_000));
    let rule = w.arm(&w.assets[0], 0);
    w.backstop.set_usdc(&w.pool.address, &10_000_000_000);
    assert_eq!(w.alarm(rule), QUIET);
}
