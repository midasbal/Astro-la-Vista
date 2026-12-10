//! The pool's own price: how old it may be, what a feed that fails or answers in a wrong shape
//! means, and that none of this changes what a healthy feed reads.
use super::*;
use crate::types::Error;

const QUIET: u32 = 0;
const NO_PRICE: u32 = 3;
const REFUSED_NO_PRICE: u32 = Error::NoPrice as u32;
const DIVERGED: u32 = 5;
const NO_ALARM: u32 = Error::NoAlarm as u32;
const NOW: u64 = 10_000_000;
/// Blend's limit: its pool refuses a price whose stamp plus a day is before the ledger time.
const DAY: u64 = 86_400;
/// How far ahead of the ledger a stamp may be, as for a reference feed.
const SKEW: u64 = 60;

/// A world at a fixed time, armed on the first of two assets.
fn armed_at_now() -> (World, u32) {
    let w = World::new(2);
    w.set_time(NOW);
    let rule = w.arm(&w.assets[0], 0);
    (w, rule)
}

fn stamp(w: &World, asset: usize, timestamp: u64) {
    w.oracle.set_timestamp(&w.assets[asset], &timestamp);
}

fn exit_works(w: &World, rule: u32) -> bool {
    w.check(rule, &[w.withdraw(i128::MAX)]) == Ok(())
}

#[test]
fn a_price_exactly_a_day_old_is_good_and_one_second_older_is_no_price() {
    for asset in [0, 1] {
        let (w, rule) = armed_at_now();
        stamp(&w, asset, NOW - DAY);
        assert_eq!(w.alarm(rule), QUIET, "asset {asset} at the limit");
        assert_eq!(w.check(rule, &[w.withdraw(1)]), Err(NO_ALARM));
        stamp(&w, asset, NOW - DAY - 1);
        assert_eq!(w.alarm(rule), NO_PRICE, "asset {asset} one second older");
        assert!(exit_works(&w, rule));
    }
}

#[test]
fn a_price_stamped_ahead_is_good_up_to_the_skew_and_no_price_beyond_it() {
    let (w, rule) = armed_at_now();
    stamp(&w, 1, NOW + SKEW);
    assert_eq!(w.alarm(rule), QUIET);
    stamp(&w, 1, NOW + SKEW + 1);
    assert_eq!(w.alarm(rule), NO_PRICE);
    assert!(exit_works(&w, rule));
    stamp(&w, 1, u64::MAX);
    assert_eq!(w.alarm(rule), NO_PRICE);
}

#[test]
fn an_old_price_is_good_again_when_the_feed_updates() {
    let (w, rule) = armed_at_now();
    stamp(&w, 0, 1);
    assert_eq!(w.alarm(rule), NO_PRICE);
    stamp(&w, 0, NOW);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn arming_takes_a_price_a_day_old_and_refuses_anything_older_or_too_far_ahead() {
    let try_at = |timestamp: u64| {
        let w = World::new(2);
        w.set_time(NOW);
        w.oracle.set_timestamp(&w.assets[1], &timestamp);
        w.try_arm(
            account::ContextRuleType::CallContract(w.pool.address.clone()),
            &w.params(&w.assets[0], 0),
        )
        .map(|_| ())
    };
    assert_eq!(try_at(NOW - DAY), Ok(()));
    assert_eq!(try_at(NOW - DAY - 1), Err(REFUSED_NO_PRICE));
    assert_eq!(try_at(NOW + SKEW), Ok(()));
    assert_eq!(try_at(NOW + SKEW + 1), Err(REFUSED_NO_PRICE));
}

#[test]
fn a_feed_that_fails_is_no_price_at_exit_and_at_arming() {
    let (w, rule) = armed_at_now();
    w.oracle.set_failing(&true);
    assert_eq!(w.alarm(rule), NO_PRICE);
    assert!(exit_works(&w, rule));
    // arming is a call the wallet authorizes, and the exit check above made authorizations real
    w.env.mock_all_auths();
    // a second rule cannot be armed against the dead feed
    let refused = w.try_arm(
        account::ContextRuleType::CallContract(w.pool.address.clone()),
        &w.params(&w.assets[0], 0),
    );
    assert_eq!(refused, Err(REFUSED_NO_PRICE));
    // and the arming that was there reads quiet again when the feed does
    w.oracle.set_failing(&false);
    assert_eq!(w.alarm(rule), QUIET);
    assert_eq!(w.check(rule, &[w.withdraw(1)]), Err(NO_ALARM));
}

#[test]
fn a_feed_that_answers_in_a_wrong_shape_is_no_price_at_exit_and_at_arming() {
    // 1 a bare number, 2 a record without a stamp, 3 a stamp that is not a number
    for shape in [1, 2, 3] {
        let (w, rule) = armed_at_now();
        w.oracle.set_shape(&shape);
        assert_eq!(w.alarm(rule), NO_PRICE, "shape {shape}");
        assert!(exit_works(&w, rule), "shape {shape}");
        w.env.mock_all_auths();
        let refused = w.try_arm(
            account::ContextRuleType::CallContract(w.pool.address.clone()),
            &w.params(&w.assets[0], 0),
        );
        assert_eq!(refused, Err(REFUSED_NO_PRICE), "shape {shape}");
        w.oracle.set_shape(&0);
        assert_eq!(w.alarm(rule), QUIET, "shape {shape} back to normal");
    }
}

#[test]
fn a_feed_that_cannot_say_its_decimals_refuses_arming_as_no_price() {
    let w = World::new(2);
    w.oracle.set_decimals_failing(&true);
    let refused = w.try_arm(
        account::ContextRuleType::CallContract(w.pool.address.clone()),
        &w.params(&w.assets[0], 0),
    );
    assert_eq!(refused, Err(REFUSED_NO_PRICE));
    w.oracle.set_decimals_failing(&false);
    assert!(w
        .try_arm(
            account::ContextRuleType::CallContract(w.pool.address.clone()),
            &w.params(&w.assets[0], 0),
        )
        .is_ok());
}

#[test]
fn a_feed_with_no_price_for_the_asset_is_still_no_price() {
    let (w, rule) = armed_at_now();
    w.oracle.clear_price(&w.assets[1]);
    assert_eq!(w.alarm(rule), NO_PRICE);
}

#[test]
fn a_failing_pool_feed_no_longer_hides_a_divergence_or_blocks_the_exit() {
    // asset 1 is listed on the independent feed, which later says the pool's price is far too high
    let w = World::new(2);
    w.set_time(NOW);
    w.reference.set_price(&w.assets[1], &ONE);
    let rule = w.arm(&w.assets[0], 0);
    w.reference.set_price(&w.assets[1], &(ONE / 10));
    assert_eq!(w.alarm(rule), DIVERGED);
    assert!(exit_works(&w, rule));
    // the pool feed now fails: the exit used to fail with it and now goes through, as no price
    w.oracle.set_failing(&true);
    assert_eq!(w.alarm(rule), NO_PRICE);
    assert!(exit_works(&w, rule));
    // when the feed is back the divergence is read again
    w.oracle.set_failing(&false);
    assert_eq!(w.alarm(rule), DIVERGED);
}

#[test]
fn a_healthy_feed_reads_as_before() {
    let (w, rule) = armed_at_now();
    // stamped now, which is also what the stubs do when told nothing
    stamp(&w, 0, NOW);
    stamp(&w, 1, NOW - 5);
    assert_eq!(w.alarm(rule), QUIET);
    w.price_at_bps(&w.assets[0], 10_000 + STANDARD_UP + 1);
    assert_eq!(w.alarm(rule), 4);
    assert!(exit_works(&w, rule));
    w.price_at_bps(&w.assets[0], 10_000);
    assert_eq!(w.alarm(rule), QUIET);
    assert_eq!(w.check(rule, &[w.withdraw(1)]), Err(NO_ALARM));
}

#[test]
fn status_shows_the_price_age_and_whether_the_feed_failed() {
    let (w, rule) = armed_at_now();
    let row = |w: &World, i: u32| {
        w.policy
            .status(&w.account.address, &rule)
            .assets
            .get(i)
            .unwrap()
    };
    // healthy, stamped now
    let r = row(&w, 0);
    assert_eq!(
        (r.price, r.price_age, r.oracle_failed),
        (Some(ONE), Some(0), false)
    );
    // a minute old
    stamp(&w, 0, NOW - 60);
    let r = row(&w, 0);
    assert_eq!(
        (r.price, r.price_age, r.oracle_failed),
        (Some(ONE), Some(60), false)
    );
    // stamped a little ahead: age zero, still a price
    stamp(&w, 0, NOW + 30);
    let r = row(&w, 0);
    assert_eq!(
        (r.price, r.price_age, r.oracle_failed),
        (Some(ONE), Some(0), false)
    );
    // too old: no usable price, but the age is shown
    stamp(&w, 0, NOW - DAY - 1);
    let s = w.policy.status(&w.account.address, &rule);
    let r = s.assets.get(0).unwrap();
    assert_eq!(
        (r.price, r.price_age, r.oracle_failed),
        (None, Some(DAY + 1), false)
    );
    assert_eq!(s.reason, NO_PRICE);
    // no price at all: no age, not a failure
    w.oracle.clear_price(&w.assets[1]);
    let r = row(&w, 1);
    assert_eq!((r.price, r.price_age, r.oracle_failed), (None, None, false));
    // a feed that fails, and one that answers wrongly: no age, failed
    w.oracle.set_price(&w.assets[1], &ONE);
    for failing in [true, false] {
        w.oracle.set_failing(&failing);
        w.oracle.set_shape(&if failing { 0 } else { 2 });
        let r = row(&w, 1);
        assert_eq!((r.price, r.price_age, r.oracle_failed), (None, None, true));
    }
}
