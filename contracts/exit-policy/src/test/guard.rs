//! Alarm D (the pool's price against an independent feed), the realized-loss guard (what the
//! observer recorded), arming refusals, and what fails quiet. Run against the real account wasm.
use super::*;
use crate::types::{Error, Key};
use observer::Key as ObserverKey;
use test_stubs::{StubBackstop, StubPool, StubPoolClient};

const QUIET: u32 = 0;
const BACKSTOP: u32 = 2;
const OUTSIDE: u32 = 4;
const DIVERGED: u32 = 5;
const BAD_DEBT: u32 = 6;
const SHARE_LOSS: u32 = 7;
const NO_ALARM: u32 = Error::NoAlarm as u32;
const ALARM_ON: u32 = Error::AlarmOn as u32;
const DAY_LEDGERS: u32 = 17_280;
/// Bad debt that was observed longer ago than this many ledgers, about three and a half hours, says
/// nothing.
const BAD_DEBT_WINDOW: u32 = 2_520;
/// One basis point of a fresh stub reserve's supply, in the asset's units: a million tokens of seven
/// decimals.
const ONE_BP_OF_SUPPLY: i128 = 1_000_000_000;

/// The lowest reference price that still supports a pool price of one unit with the Standard band:
/// `reference x 1.2345 >= 1`, rounded up so that one unit less does not.
const SUPPORTING_REFERENCE: i128 = (ONE * 10_000 + 12_344) / 12_345;

/// A wallet armed on a pool of `count` reserves, all of them priced on the reference feed too, so
/// each has a reference.
fn referenced(count: u32) -> (World, u32) {
    let w = World::new(count);
    for asset in &w.assets {
        w.reference.set_price(asset, &ONE);
    }
    let rule = w.arm(&w.assets[0], 0);
    (w, rule)
}

fn plain(count: u32) -> (World, u32) {
    let w = World::new(count);
    let rule = w.arm(&w.assets[0], 0);
    (w, rule)
}

fn exit_works(w: &World, rule: u32) -> bool {
    w.check(rule, &[w.withdraw(i128::MAX)]) == Ok(())
}

/// The view's answer for the plain withdrawal, as a number: 0 for accepted.
fn verdict(w: &World, rule: u32) -> u32 {
    let me = &w.account.address;
    w.policy.exit_verdict(
        me,
        &rule,
        &w.pool.address,
        &soroban_sdk::Symbol::new(&w.env, "submit"),
        &vec![
            &w.env,
            me.into_val(&w.env),
            me.into_val(&w.env),
            me.into_val(&w.env),
            Vec::from_slice(&w.env, &[w.request(WITHDRAW, 5)]).into_val(&w.env),
        ],
    )
}

// ---- alarm D ----

#[test]
fn d1_a_pool_price_the_reference_does_not_support_raises_alarm_five_and_lets_an_exit_through() {
    let (w, rule) = referenced(2);
    assert_eq!(w.alarm(rule), QUIET);
    w.reference.set_price(&w.assets[1], &(ONE / 2));
    assert_eq!(w.alarm(rule), DIVERGED);
    assert!(exit_works(&w, rule));
    assert_eq!(verdict(&w, rule), 0);
    let row = w
        .policy
        .status(&w.account.address, &rule)
        .assets
        .get(1)
        .unwrap();
    assert_eq!(row.reference, Some(w.reference.address.clone()));
    assert_eq!(row.reference_price, Some(ONE / 2));
    assert_eq!(row.reference_limit, Some(ONE / 2 * 12_345 / 10_000));
    assert_eq!(row.room_reference, Some(ONE / 2 * 12_345 / 10_000 - ONE));
}

#[test]
fn d2_the_reference_that_exactly_supports_the_price_is_quiet_and_one_unit_less_fires() {
    let (w, rule) = referenced(1);
    let asset = &w.assets[0];
    w.reference.set_price(asset, &SUPPORTING_REFERENCE);
    assert_eq!(w.alarm(rule), QUIET);
    w.reference.set_price(asset, &(SUPPORTING_REFERENCE - 1));
    assert_eq!(w.alarm(rule), DIVERGED);
}

#[test]
fn d3_a_reference_above_the_pool_price_never_fires() {
    let (w, rule) = referenced(2);
    w.reference.set_price(&w.assets[1], &(ONE * 50));
    assert_eq!(w.alarm(rule), QUIET);
    assert_eq!(w.check(rule, &[w.withdraw(i128::MAX)]), Err(NO_ALARM));
}

#[test]
fn d4_a_missing_or_failing_reference_never_raises_an_alarm() {
    let (w, rule) = referenced(2);
    w.reference.clear_price(&w.assets[1]);
    assert_eq!(w.alarm(rule), QUIET);
    w.reference.set_failing(&true);
    assert_eq!(w.alarm(rule), QUIET);
    assert_eq!(verdict(&w, rule), NO_ALARM);
    let s = w.policy.status(&w.account.address, &rule);
    assert_eq!(s.reason, QUIET);
    assert_eq!(s.assets.get(1).unwrap().reference_price, None);
    assert_eq!(s.assets.get(1).unwrap().room_reference, None);
}

#[test]
fn d4_a_failing_reference_blocks_no_other_alarm() {
    let (w, rule) = referenced(2);
    w.reference.set_failing(&true);
    w.backstop
        .set(&w.pool.address, &QUEUE_LIMIT, &10_000_000_000);
    assert!(exit_works(&w, rule));
    w.backstop.set(&w.pool.address, &0, &10_000_000_000);
    assert!(!exit_works(&w, rule));
    // a band alarm on the second asset is still reached after the first asset's reference failed
    w.price_at_bps(&w.assets[1], 100_000);
    assert_eq!(w.alarm(rule), OUTSIDE);
    assert!(exit_works(&w, rule));
}

#[test]
fn d5b_a_reference_stamped_in_the_future_is_not_fresh() {
    let (w, rule) = referenced(1);
    let asset = &w.assets[0];
    w.set_time(100_000);
    w.reference.set_price(asset, &(ONE / 2));
    w.reference.set_timestamp(asset, &u64::MAX);
    assert_eq!(w.alarm(rule), QUIET);
    w.reference.set_timestamp(asset, &(100_000 + 60));
    assert_eq!(w.alarm(rule), DIVERGED);
    w.reference.set_timestamp(asset, &(100_000 + 61));
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn d5_a_reference_older_than_fifteen_minutes_is_ignored() {
    let (w, rule) = referenced(1);
    let asset = &w.assets[0];
    w.set_time(100_000);
    w.reference.set_price(asset, &(ONE / 2));
    w.reference.set_timestamp(asset, &(100_000 - 900));
    assert_eq!(w.alarm(rule), DIVERGED);
    w.reference.set_timestamp(asset, &(100_000 - 901));
    assert_eq!(w.alarm(rule), QUIET);
    assert!(!exit_works(&w, rule));
}

#[test]
fn d6_an_asset_the_reference_does_not_list_has_no_reference() {
    let w = World::new(2);
    w.reference.set_price(&w.assets[0], &ONE);
    let rule = w.arm(&w.assets[0], 0);
    let armed = w.armed(rule);
    assert_eq!(
        armed.watch.get(0).unwrap().reference,
        Some(w.reference.address.clone())
    );
    assert_eq!(armed.watch.get(1).unwrap().reference, None);
    // listed later, it is still not compared: the feed is chosen when arming
    w.reference.set_price(&w.assets[1], &(ONE / 10));
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn d7_the_reference_and_the_pool_may_have_different_decimals() {
    let w = World::new(1);
    // the reference has 7 decimals: one unit is 10_000_000
    w.reference.set_decimals(&7);
    w.reference.set_price(&w.assets[0], &10_000_000);
    let rule = w.arm(&w.assets[0], 0);
    assert_eq!(w.armed(rule).watch.get(0).unwrap().reference_decimals, 7);
    let supporting = (10_000_000 * 10_000 + 12_344) / 12_345;
    w.reference.set_price(&w.assets[0], &supporting);
    assert_eq!(w.alarm(rule), QUIET);
    w.reference.set_price(&w.assets[0], &(supporting - 1));
    assert_eq!(w.alarm(rule), DIVERGED);
}

#[test]
fn d8_arming_is_refused_while_the_reference_already_disagrees() {
    let w = World::new(2);
    w.reference.set_price(&w.assets[0], &ONE);
    w.reference
        .set_price(&w.assets[1], &(SUPPORTING_REFERENCE - 1));
    let refused = w.try_arm(
        account::ContextRuleType::CallContract(w.pool.address.clone()),
        &w.params(&w.assets[0], 0),
    );
    assert_eq!(refused, Err(ALARM_ON));
    // with the reference back in line, the same wallet arms
    w.reference.set_price(&w.assets[1], &SUPPORTING_REFERENCE);
    assert!(w
        .try_arm(
            account::ContextRuleType::CallContract(w.pool.address.clone()),
            &w.params(&w.assets[0], 0),
        )
        .is_ok());
}

#[test]
fn d8_a_stale_or_missing_reference_does_not_stop_arming() {
    let w = World::new(1);
    w.set_time(100_000);
    w.reference.set_price(&w.assets[0], &(ONE / 4));
    w.reference.set_timestamp(&w.assets[0], &1);
    assert!(w
        .try_arm(
            account::ContextRuleType::CallContract(w.pool.address.clone()),
            &w.params(&w.assets[0], 0),
        )
        .is_ok());
}

#[test]
fn d9_the_band_alarm_of_an_asset_is_reported_before_its_reference() {
    let (w, rule) = referenced(1);
    w.price_at_bps(&w.assets[0], 100_000);
    w.reference.set_price(&w.assets[0], &(ONE / 100));
    assert_eq!(w.alarm(rule), OUTSIDE);
}

#[test]
fn d10_the_cautious_band_makes_the_reference_stricter() {
    let w = World::new(1);
    w.reference.set_price(&w.assets[0], &ONE);
    let rule = w.arm(&w.assets[0], 1);
    // the Cautious up band is 11.72%: a reference of 0.88 supports only 0.983
    w.reference.set_price(&w.assets[0], &(ONE * 88 / 100));
    assert_eq!(w.alarm(rule), DIVERGED);
    // the same reference under the Standard band supports 1.086
    let (standard, standard_rule) = referenced(1);
    standard
        .reference
        .set_price(&standard.assets[0], &(ONE * 88 / 100));
    assert_eq!(standard.alarm(standard_rule), QUIET);
}

// ---- decimals of the reference ----

#[test]
fn d11_the_alarm_fires_only_while_the_feed_still_reports_the_decimals_it_had_when_armed() {
    let (w, rule) = referenced(1);
    let asset = &w.assets[0];
    w.reference.set_price(asset, &(ONE / 2));
    assert_eq!(w.alarm(rule), DIVERGED);
    // the feed's owner changes its decimals: the stored ones no longer describe its prices
    w.reference.set_decimals(&7);
    assert_eq!(w.alarm(rule), QUIET);
    assert!(!exit_works(&w, rule));
    assert_eq!(verdict(&w, rule), NO_ALARM);
    let row = w
        .policy
        .status(&w.account.address, &rule)
        .assets
        .get(0)
        .unwrap();
    assert_eq!(
        (row.reference_decimals, row.reference_decimals_now),
        (14, Some(7))
    );
    w.reference.set_decimals(&14);
    assert_eq!(w.alarm(rule), DIVERGED);
}

#[test]
fn d11_a_failing_feed_stays_quiet() {
    let (w, rule) = referenced(1);
    assert_eq!(w.alarm(rule), QUIET);
    w.reference.set_price(&w.assets[0], &(ONE / 2));
    w.reference.set_failing(&true);
    assert_eq!(w.alarm(rule), QUIET);
}

// ---- the realized-loss guard ----

/// The pool's share rate for the asset falls by `bps` basis points of par, and someone observes.
fn lose(w: &World, asset: usize, bps: i128) {
    w.pool
        .set_b_rate(&w.assets[asset], &(PAR - PAR * bps / 10_000));
    w.observer.observe(&w.pool.address, &w.assets[asset]);
}

fn observe(w: &World, asset: usize) {
    w.observer.observe(&w.pool.address, &w.assets[asset]);
}

fn arm_refused(w: &World, asset: usize) -> Result<u32, u32> {
    w.try_arm(
        account::ContextRuleType::CallContract(w.pool.address.clone()),
        &w.params(&w.assets[asset], 0),
    )
}

#[test]
fn g1_arming_observes_every_guarded_reserve() {
    let (w, rule) = plain(2);
    let pool = &w.pool.address;
    for asset in &w.assets {
        let r = w.observer.reading(pool, asset).unwrap();
        assert_eq!((r.high, r.latest, r.loss_ledger), (PAR, PAR, 0));
        assert_eq!(r.ledger, w.env.ledger().sequence());
    }
    let armed = w.armed(rule);
    assert_eq!(armed.guarded.len(), 2);
    assert_eq!(armed.guarded.get(0), Some(w.assets[0].clone()));
}

#[test]
fn g2_a_loss_after_the_arming_raises_alarm_seven_for_good() {
    let (w, rule) = plain(1);
    lose(&w, 0, 1_000);
    let lost_at = w.env.ledger().sequence();
    assert_eq!(w.alarm(rule), SHARE_LOSS);
    assert!(exit_works(&w, rule));
    assert_eq!(verdict(&w, rule), 0);
    let row = w
        .policy
        .status(&w.account.address, &rule)
        .losses
        .get(0)
        .unwrap();
    assert!(row.lost);
    assert_eq!(
        (row.loss_ledger, row.loss_before, row.loss_after),
        (lost_at, PAR, PAR - PAR / 10)
    );
    // no freshness window: months later, without anyone observing again, it still holds
    w.advance_ledgers(30 * DAY_LEDGERS);
    assert_eq!(w.alarm(rule), SHARE_LOSS);
    assert!(
        !w.policy
            .status(&w.account.address, &rule)
            .losses
            .get(0)
            .unwrap()
            .fresh
    );
    // and interest making the rate good again does not undo it
    w.pool.set_b_rate(&w.assets[0], &(PAR * 2));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), SHARE_LOSS);
}

#[test]
fn g2_until_someone_observes_the_loss_is_not_known() {
    let (w, rule) = plain(1);
    w.pool.set_b_rate(&w.assets[0], &(PAR / 2));
    assert_eq!(w.alarm(rule), QUIET);
    assert!(!exit_works(&w, rule));
}

#[test]
fn g3_a_fall_of_one_basis_point_is_quiet_and_a_little_more_fires() {
    let (w, rule) = plain(1);
    let asset = &w.assets[0];
    w.pool.set_b_rate(asset, &(PAR - PAR / 10_000));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), QUIET);
    w.pool.set_b_rate(asset, &(PAR - PAR / 10_000 - 1));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), SHARE_LOSS);
}

#[test]
fn g4_a_loss_observed_after_the_arming_in_the_same_ledger_still_counts() {
    let (w, rule) = plain(1);
    // no ledger passes between the arming and the loss
    lose(&w, 0, 500);
    assert_eq!(w.armed(rule).armed_ledger, w.env.ledger().sequence());
    assert_eq!(w.alarm(rule), SHARE_LOSS);
}

#[test]
fn g4_a_loss_that_came_before_the_arming_but_was_first_seen_by_it_refuses_the_arming() {
    let w = World::new(1);
    observe(&w, 0);
    w.advance_ledgers(50);
    // the rate falls, and nobody looks until the wallet is armed
    w.pool.set_b_rate(&w.assets[0], &(PAR - PAR / 10));
    assert_eq!(arm_refused(&w, 0), Err(ALARM_ON));
}

#[test]
fn g4_a_recent_loss_refuses_arming_and_an_old_one_does_not() {
    let w = World::new(1);
    observe(&w, 0);
    lose(&w, 0, 1_000);
    assert_eq!(arm_refused(&w, 0), Err(ALARM_ON));
    w.advance_ledgers(DAY_LEDGERS);
    assert_eq!(arm_refused(&w, 0), Err(ALARM_ON));
    w.advance_ledgers(1);
    let rule = arm_refused(&w, 0).unwrap();
    // the old loss is not an alarm for the wallet armed after it
    assert_eq!(w.alarm(rule), QUIET);
    assert_eq!(w.armed(rule).guarded.len(), 1);
}

#[test]
fn g4_the_rate_sitting_below_an_old_high_does_not_keep_the_pool_closed() {
    // the loss reset the high, so once a day has passed the pool can be armed on at the lower rate
    let w = World::new(1);
    observe(&w, 0);
    lose(&w, 0, 3_000);
    w.advance_ledgers(DAY_LEDGERS + 1);
    let rule = arm_refused(&w, 0).unwrap();
    assert_eq!(w.alarm(rule), QUIET);
    // a second loss after that is an alarm
    lose(&w, 0, 5_000);
    assert_eq!(w.alarm(rule), SHARE_LOSS);
}

#[test]
fn g4_two_losses_and_two_wallets() {
    let w = World::new(1);
    observe(&w, 0);
    let early = arm_refused(&w, 0).unwrap();
    lose(&w, 0, 1_000);
    w.advance_ledgers(DAY_LEDGERS + 1);
    let late = arm_refused(&w, 0).unwrap();
    assert_eq!(w.alarm(early), SHARE_LOSS);
    assert_eq!(w.alarm(late), QUIET);
    // a second loss warns both
    w.pool.set_b_rate(&w.assets[0], &(PAR / 4));
    observe(&w, 0);
    assert_eq!(w.alarm(early), SHARE_LOSS);
    assert_eq!(w.alarm(late), SHARE_LOSS);
}

#[test]
fn g4_a_loss_that_interest_makes_up_before_anyone_observes_is_missed() {
    // the remaining liveness duty: the observer has to look more often than interest takes to
    // make the loss good again
    let (w, rule) = plain(1);
    w.pool.set_b_rate(&w.assets[0], &(PAR - PAR / 100));
    w.pool.set_b_rate(&w.assets[0], &(PAR + 1));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn g4_a_refused_arming_records_nothing_so_the_loss_has_to_be_observed_to_open_the_pool() {
    // the refusal rolls the arming back, observation included: until someone observes, the next
    // arming is refused again, and a day after that observation it opens
    let w = World::new(1);
    observe(&w, 0);
    w.advance_ledgers(50);
    w.pool.set_b_rate(&w.assets[0], &(PAR - PAR / 10));
    assert_eq!(arm_refused(&w, 0), Err(ALARM_ON));
    assert_eq!(
        w.observer
            .reading(&w.pool.address, &w.assets[0])
            .unwrap()
            .loss_ledger,
        0
    );
    w.advance_ledgers(10 * DAY_LEDGERS);
    assert_eq!(arm_refused(&w, 0), Err(ALARM_ON));
    observe(&w, 0);
    assert_eq!(arm_refused(&w, 0), Err(ALARM_ON));
    w.advance_ledgers(DAY_LEDGERS + 1);
    assert!(arm_refused(&w, 0).is_ok());
}

#[test]
fn g5_a_loss_and_a_debt_in_the_fourth_guarded_reserve_are_found() {
    let w = World::new(6);
    let rule = w.arm(&w.assets[3], 0);
    // guarded: 3, 0, 1, 2 in that order, so reserve 2 is the fourth
    assert_eq!(w.armed(rule).guarded.get(3), Some(w.assets[2].clone()));
    lose(&w, 2, 1_000);
    assert_eq!(w.alarm(rule), SHARE_LOSS);
    let w = World::new(6);
    let rule = w.arm(&w.assets[3], 0);
    w.pool
        .set_liability(&w.backstop.address, &2, &(ONE_BP_OF_SUPPLY + 1));
    observe(&w, 2);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    // the first three guarded reserves are quiet and the exit still goes through
    assert!(exit_works(&w, rule));
}

#[test]
fn g5_bad_debt_counts_above_one_basis_point_of_the_supply_and_not_at_or_below() {
    let (w, rule) = plain(1);
    w.pool
        .set_liability(&w.backstop.address, &0, &ONE_BP_OF_SUPPLY);
    observe(&w, 0);
    assert_eq!(w.alarm(rule), QUIET);
    w.pool
        .set_liability(&w.backstop.address, &0, &(ONE_BP_OF_SUPPLY + 1));
    assert_eq!(w.alarm(rule), QUIET, "not seen until observed");
    observe(&w, 0);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    assert!(exit_works(&w, rule));
    let row = w
        .policy
        .status(&w.account.address, &rule)
        .losses
        .get(0)
        .unwrap();
    assert_eq!(
        (row.debt, row.supply, row.bad_debt),
        (ONE_BP_OF_SUPPLY + 1, 10 * ONE_BP_OF_SUPPLY * 1_000, true)
    );
    // cleared and observed: quiet again
    w.pool.set_liability(&w.backstop.address, &0, &0);
    observe(&w, 0);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn g5_the_debt_is_valued_at_the_debt_rate_and_the_supply_at_the_share_rate() {
    let (w, rule) = plain(1);
    let asset = &w.assets[0];
    // shares of debt at twice par are worth twice as many tokens
    w.pool
        .set_totals(asset, &(PAR * 2), &10_000_000_000_000, &0);
    w.pool
        .set_liability(&w.backstop.address, &0, &(ONE_BP_OF_SUPPLY / 2));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), QUIET);
    w.pool
        .set_liability(&w.backstop.address, &0, &(ONE_BP_OF_SUPPLY / 2 + 1));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    // the same debt against a supply twice as large is half as big
    w.pool.set_b_rate(asset, &(PAR * 2));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn g5_debt_in_a_reserve_that_is_not_guarded_does_not_count() {
    let w = World::new(2);
    w.pool.set_supply(&w.account.address, &1, &0);
    let rule = w.arm(&w.assets[0], 0);
    assert_eq!(w.armed(rule).guarded.len(), 1);
    w.pool
        .set_liability(&w.backstop.address, &1, &(ONE_BP_OF_SUPPLY * 50));
    observe(&w, 1);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn g5_bad_debt_observed_more_than_three_and_a_half_hours_ago_is_ignored() {
    let (w, rule) = plain(1);
    w.pool
        .set_liability(&w.backstop.address, &0, &(ONE_BP_OF_SUPPLY * 2));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    w.advance_ledgers(BAD_DEBT_WINDOW);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    w.advance_ledgers(1);
    assert_eq!(w.alarm(rule), QUIET);
    let row = w
        .policy
        .status(&w.account.address, &rule)
        .losses
        .get(0)
        .unwrap();
    assert!(!row.fresh && !row.bad_debt);
    // bad debt can clear, so a stale reading says nothing; a new observation brings it back
    observe(&w, 0);
    assert_eq!(w.alarm(rule), BAD_DEBT);
}

#[test]
fn g6_a_missing_observation_never_raises_an_alarm() {
    let (w, rule) = plain(1);
    lose(&w, 0, 5_000);
    w.pool
        .set_liability(&w.backstop.address, &0, &(ONE_BP_OF_SUPPLY * 2));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), SHARE_LOSS);
    w.env.as_contract(&w.observer.address, || {
        w.env.storage().persistent().remove(&ObserverKey::Reading(
            w.pool.address.clone(),
            w.assets[0].clone(),
        ));
    });
    assert_eq!(w.alarm(rule), QUIET);
    let row = w
        .policy
        .status(&w.account.address, &rule)
        .losses
        .get(0)
        .unwrap();
    assert_eq!(
        (row.high, row.observed_ledger, row.loss_ledger),
        (None, 0, 0)
    );
    assert!(!exit_works(&w, rule));
}

#[test]
fn g7_arming_is_refused_while_material_bad_debt_is_there_and_not_for_dust() {
    let w = World::new(1);
    w.pool
        .set_liability(&w.backstop.address, &0, &ONE_BP_OF_SUPPLY);
    assert!(arm_refused(&w, 0).is_ok());
    let w = World::new(1);
    w.pool
        .set_liability(&w.backstop.address, &0, &(ONE_BP_OF_SUPPLY + 1));
    assert_eq!(arm_refused(&w, 0), Err(ALARM_ON));
    w.pool.set_liability(&w.backstop.address, &0, &0);
    assert!(arm_refused(&w, 0).is_ok());
}

#[test]
fn g7_arming_is_refused_while_the_cover_alarm_is_on() {
    let w = World::new(1);
    w.backstop
        .set(&w.pool.address, &QUEUE_LIMIT, &10_000_000_000);
    assert_eq!(arm_refused(&w, 0), Err(ALARM_ON));
    w.backstop
        .set(&w.pool.address, &(QUEUE_LIMIT - 1), &10_000_000_000);
    assert!(arm_refused(&w, 0).is_ok());
}

#[test]
fn g7_arming_is_not_refused_for_a_reference_that_cannot_be_used() {
    let w = World::new(1);
    w.reference.set_price(&w.assets[0], &(ONE / 4));
    w.reference.set_failing(&true);
    assert!(arm_refused(&w, 0).is_ok());
}

#[test]
fn g8_a_reserve_the_wallet_does_not_hold_is_not_guarded() {
    let w = World::new(2);
    w.pool.set_supply(&w.account.address, &1, &0);
    let rule = w.arm(&w.assets[0], 0);
    assert_eq!(w.armed(rule).guarded.len(), 1);
    lose(&w, 1, 5_000);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn g9_the_guard_lists_the_named_reserve_first_and_at_most_four() {
    let w = World::new(6);
    let rule = w.arm(&w.assets[3], 0);
    let guarded = w.armed(rule).guarded;
    assert_eq!(guarded.len(), 4);
    assert_eq!(guarded.get(0), Some(w.assets[3].clone()));
    assert_eq!(
        (guarded.get(1), guarded.get(2), guarded.get(3)),
        (
            Some(w.assets[0].clone()),
            Some(w.assets[1].clone()),
            Some(w.assets[2].clone())
        )
    );
}

#[test]
fn g10_observations_of_another_pool_do_not_count() {
    let (w, rule) = plain(1);
    let other = w.env.register(StubPool, (w.oracle.address.clone(),));
    let other = StubPoolClient::new(&w.env, &other);
    w.factory.add_pool(&other.address);
    other.add_reserve(&w.assets[0], &C, &L);
    other.set_b_rate(&w.assets[0], &(PAR / 2));
    other.set_liability(&w.backstop.address, &0, &(ONE_BP_OF_SUPPLY * 5));
    w.observer.observe(&other.address, &w.assets[0]);
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn g11_a_rise_then_a_fall_back_is_a_loss_from_the_new_high() {
    let (w, rule) = plain(1);
    let asset = &w.assets[0];
    w.pool.set_b_rate(asset, &(PAR + PAR / 10));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), QUIET);
    w.pool.set_b_rate(asset, &PAR);
    observe(&w, 0);
    assert_eq!(w.alarm(rule), SHARE_LOSS);
}

// ---- order and views ----

#[test]
fn o1_the_alarm_reports_the_first_reason_in_the_fixed_order() {
    let (w, rule) = referenced(2);
    let asset = &w.assets[1];
    let reason = |w: &World| w.policy.status(&w.account.address, &rule).reason;
    w.reference.set_price(asset, &(ONE / 2));
    assert_eq!(reason(&w), DIVERGED);
    w.price_at_bps(asset, 100_000);
    assert_eq!(reason(&w), OUTSIDE);
    w.pool
        .set_liability(&w.backstop.address, &0, &(ONE_BP_OF_SUPPLY * 2));
    w.observer.observe(&w.pool.address, &w.assets[0]);
    assert_eq!(reason(&w), BAD_DEBT);
    // a loss to suppliers comes before bad debt, in the same reserve or another
    w.pool.set_b_rate(&w.assets[1], &(PAR / 2));
    w.observer.observe(&w.pool.address, &w.assets[1]);
    assert_eq!(reason(&w), SHARE_LOSS);
    w.backstop
        .set(&w.pool.address, &QUEUE_LIMIT, &10_000_000_000);
    assert_eq!(reason(&w), BACKSTOP);
    assert_eq!(w.alarm(rule), BACKSTOP);
}

#[test]
fn o2_the_view_and_an_exit_agree_for_every_new_reason() {
    let (w, rule) = referenced(2);
    w.reference.set_price(&w.assets[1], &(ONE / 2));
    assert_eq!(verdict(&w, rule), if exit_works(&w, rule) { 0 } else { 1 });
    assert_eq!(verdict(&w, rule), 0);
    let (w, rule) = plain(1);
    assert_eq!(verdict(&w, rule), NO_ALARM);
    w.pool.set_b_rate(&w.assets[0], &(PAR / 2));
    w.observer.observe(&w.pool.address, &w.assets[0]);
    assert_eq!((verdict(&w, rule), exit_works(&w, rule)), (0, true));
}

#[test]
fn o3_the_policy_reports_the_observer_and_references_it_was_deployed_with() {
    let (w, _) = plain(1);
    let (observer, references) = w.policy.sources();
    assert_eq!(observer, w.observer.address);
    assert_eq!(references, vec![&w.env, w.reference.address.clone()]);
    assert_eq!(
        w.policy.config(),
        (w.factory.address.clone(), w.backstop.address.clone())
    );
}

#[test]
fn o4_a_policy_cannot_be_deployed_with_an_observer_that_trusts_other_contracts() {
    let w = World::new(1);
    let other_backstop = w.env.register(StubBackstop, ());
    let observer = w.env.register(
        Observer,
        (w.factory.address.clone(), other_backstop.clone()),
    );
    let other = other_backstop;
    let factory = w.factory.address.clone();
    let backstop = w.backstop.address.clone();
    let refused = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        w.env.register(
            ExitPolicy,
            (
                factory.clone(),
                backstop.clone(),
                observer,
                Vec::<Address>::new(&w.env),
            ),
        )
    }));
    assert!(refused.is_err());
    let mut feeds = Vec::<Address>::new(&w.env);
    for _ in 0..5 {
        feeds.push_back(Address::generate(&w.env));
    }
    let observer = w.observer.address.clone();
    let too_many = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        w.env.register(
            ExitPolicy,
            (factory.clone(), backstop.clone(), observer, feeds),
        )
    }));
    assert!(too_many.is_err());
    let _ = other;
    // four feeds are fine
    let mut four = Vec::<Address>::new(&w.env);
    for _ in 0..4 {
        four.push_back(Address::generate(&w.env));
    }
    let policy = w.env.register(
        ExitPolicy,
        (factory, backstop, w.observer.address.clone(), four),
    );
    assert_eq!(ExitPolicyClient::new(&w.env, &policy).sources().1.len(), 4);
}

#[test]
fn o5_the_new_state_is_stored_with_the_arming_and_never_changed_by_a_use() {
    let (w, rule) = referenced(2);
    let before = w.armed(rule);
    w.reference.set_price(&w.assets[1], &(ONE / 2));
    w.check(rule, &[w.withdraw(i128::MAX)]).unwrap();
    assert_eq!(w.armed(rule), before);
    let _ = Key::Factory;
}

const PAR: i128 = test_stubs::PAR_RATE;

// ---- alarm 6: bad debt that is headed to suppliers ----

/// What the backstop's tokens stand for, in BLND and USDC with seven decimals, with the price of a
/// token at one USDC. The stub's backstop holds a thousand tokens.
fn worth(w: &World, blnd_whole: i128, usdc_whole: i128) {
    w.backstop.set_worth(
        &w.pool.address,
        &(blnd_whole * 10_000_000),
        &(usdc_whole * 10_000_000),
        &10_000_000,
    );
}

fn material_debt(w: &World, index: u32) {
    w.pool
        .set_liability(&w.backstop.address, &index, &(ONE_BP_OF_SUPPLY * 2));
    observe(w, index as usize);
}

#[test]
fn h1_material_debt_against_a_healthy_backstop_is_quiet() {
    let (w, rule) = plain(1);
    // far above Blend's line, and the debt, 1.2 times over, draws a small part of the tokens
    worth(&w, 10_000_000, 10_000_000);
    material_debt(&w, 0);
    let status = w.policy.status(&w.account.address, &rule);
    assert!(status.losses.get(0).unwrap().bad_debt);
    assert!(status.threshold_after > status.warning_line);
    assert_eq!(w.alarm(rule), QUIET);
    assert!(!exit_works(&w, rule), "no true alarm, no exit");
    // and arming is not refused for it
    let other = World::new(1);
    worth(&other, 10_000_000, 10_000_000);
    other
        .pool
        .set_liability(&other.backstop.address, &0, &(ONE_BP_OF_SUPPLY * 2));
    observe(&other, 0);
    assert!(arm_refused(&other, 0).is_ok());
}

#[test]
fn h2_dust_debt_is_quiet_against_a_weak_backstop_and_material_debt_is_not() {
    let (w, rule) = plain(1);
    worth(&w, 5_000, 5_000);
    w.pool
        .set_liability(&w.backstop.address, &0, &ONE_BP_OF_SUPPLY);
    observe(&w, 0);
    assert!(w.policy.status(&w.account.address, &rule).threshold < 3_000_000_000);
    assert_eq!(w.alarm(rule), QUIET);
    w.pool
        .set_liability(&w.backstop.address, &0, &(ONE_BP_OF_SUPPLY + 1));
    observe(&w, 0);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    assert!(exit_works(&w, rule));
    let other = World::new(1);
    worth(&other, 5_000, 5_000);
    other
        .pool
        .set_liability(&other.backstop.address, &0, &(ONE_BP_OF_SUPPLY + 1));
    observe(&other, 0);
    assert_eq!(arm_refused(&other, 0), Err(ALARM_ON));
}

#[test]
fn h3_the_line_is_the_first_threshold_after_the_auction_under_the_warning_line() {
    // the threshold after the auction falls with the USDC of the backstop; find where it crosses
    let after = |w: &World, rule: u32, usdc_whole: i128| {
        worth(w, 10_000_000, usdc_whole);
        w.policy.status(&w.account.address, &rule)
    };
    let (w, rule) = plain(1);
    material_debt(&w, 0);
    let (mut low, mut high) = (1i128, 1_000_000_000i128);
    assert!(after(&w, rule, low).threshold_after < after(&w, rule, low).warning_line);
    while high - low > 1 {
        let mid = (low + high) / 2;
        let s = after(&w, rule, mid);
        if s.threshold_after < s.warning_line {
            low = mid;
        } else {
            high = mid;
        }
    }
    let at_line = after(&w, rule, high);
    assert!(at_line.threshold_after >= at_line.warning_line);
    assert_eq!(w.alarm(rule), QUIET);
    let under = after(&w, rule, low);
    assert!(under.threshold_after < under.warning_line);
    assert_eq!(w.alarm(rule), BAD_DEBT);
}

#[test]
fn h4_debt_that_could_not_be_valued_is_judged_by_the_backstops_size_alone() {
    // healthy backstop: nothing to fear from debt of any size that cannot be priced
    let (w, rule) = plain(1);
    worth(&w, 10_000_000, 10_000_000);
    w.oracle.set_failing(&true);
    material_debt(&w, 0);
    w.oracle.set_failing(&false);
    let row = w
        .policy
        .status(&w.account.address, &rule)
        .losses
        .get(0)
        .unwrap();
    assert_eq!((row.bad_debt, row.debt_value), (true, None));
    assert_eq!(w.alarm(rule), QUIET);
    // a backstop already under the line can be defaulted by anyone with no auction at all
    let (w, rule) = plain(1);
    worth(&w, 100, 100);
    w.oracle.set_failing(&true);
    material_debt(&w, 0);
    w.oracle.set_failing(&false);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    // observed again with the oracle back, the debt is valued
    observe(&w, 0);
    let row = w
        .policy
        .status(&w.account.address, &rule)
        .losses
        .get(0)
        .unwrap();
    assert!(row.debt_value.is_some());
    assert_eq!(w.alarm(rule), BAD_DEBT);
}

#[test]
fn h5_the_debt_of_the_guarded_reserves_is_added_up() {
    let (w, rule) = plain(2);
    // each reserve alone leaves the backstop above the line, both together do not
    let alone = |w: &World, usdc_whole: i128| {
        worth(w, 10_000_000, usdc_whole);
        w.policy.status(&w.account.address, &rule)
    };
    material_debt(&w, 0);
    let (mut low, mut high) = (1i128, 1_000_000_000i128);
    while high - low > 1 {
        let mid = (low + high) / 2;
        let s = alone(&w, mid);
        if s.threshold_after < s.warning_line {
            low = mid;
        } else {
            high = mid;
        }
    }
    alone(&w, high);
    assert_eq!(w.alarm(rule), QUIET);
    material_debt(&w, 1);
    assert_eq!(w.alarm(rule), BAD_DEBT);
}

#[test]
fn h6_a_backstop_with_no_tokens_is_the_cover_alarm_first() {
    let (w, rule) = plain(1);
    w.backstop.set(&w.pool.address, &0, &0);
    worth(&w, 0, 0);
    material_debt(&w, 0);
    assert_eq!(w.alarm(rule), BACKSTOP);
    assert!(exit_works(&w, rule));
}

// ---- alarm 6 over the whole pool ----

/// Gives the backstop debt in reserve `index`, at a price of one dollar a whole unit, and observes
/// that reserve.
fn debt_in(w: &World, index: u32, units: i128) {
    w.pool.set_liability(&w.backstop.address, &index, &units);
    observe(w, index as usize);
}

/// A backstop of a thousand tokens worth a million BLND and a million USDC at a dollar a token, so
/// that the line is crossed by a debt of a few hundred tokens' worth.
fn thousand_tokens(w: &World) {
    worth(w, 1_000_000, 1_000_000);
}

#[test]
fn p1_the_review_f4_example_debt_elsewhere_in_the_pool_now_fires() {
    // the wallet holds only reserve 0 (guarded); reserve 1 is not guarded
    let w = World::new(2);
    w.pool.set_supply(&w.account.address, &1, &0);
    let rule = w.arm(&w.assets[0], 0);
    assert_eq!(w.armed(rule).guarded.len(), 1);
    thousand_tokens(&w);
    // material debt in the guarded reserve alone: a healthy backstop, quiet
    debt_in(&w, 0, ONE_BP_OF_SUPPLY * 2);
    assert_eq!(w.alarm(rule), QUIET);
    // a large debt in the unguarded reserve: the auction takes both, and the backstop is drained
    debt_in(&w, 1, ONE_BP_OF_SUPPLY * 50_000);
    let status = w.policy.status(&w.account.address, &rule);
    assert!(status.pool_debt_fresh && status.pool_debt_complete);
    assert!(status.debt_value > status.losses.get(0).unwrap().debt_value.unwrap());
    assert_eq!(w.alarm(rule), BAD_DEBT);
    assert!(exit_works(&w, rule));
}

#[test]
fn p2_debt_only_in_an_unguarded_reserve_is_quiet() {
    let w = World::new(2);
    w.pool.set_supply(&w.account.address, &1, &0);
    let rule = w.arm(&w.assets[0], 0);
    thousand_tokens(&w);
    debt_in(&w, 1, ONE_BP_OF_SUPPLY * 50_000);
    assert_eq!(w.alarm(rule), QUIET);
    let status = w.policy.status(&w.account.address, &rule);
    // nothing material in the guarded reserve: the pool record is not even read
    assert!(!status.pool_debt_fresh);
    // arming is not refused for it either
    let other = World::new(2);
    other.pool.set_supply(&other.account.address, &1, &0);
    thousand_tokens(&other);
    debt_in(&other, 1, ONE_BP_OF_SUPPLY * 50_000);
    assert!(arm_refused(&other, 0).is_ok());
}

#[test]
fn p3_a_missing_or_old_pool_record_falls_back_to_the_guarded_sum() {
    let w = World::new(2);
    w.pool.set_supply(&w.account.address, &1, &0);
    let rule = w.arm(&w.assets[0], 0);
    thousand_tokens(&w);
    debt_in(&w, 1, ONE_BP_OF_SUPPLY * 50_000);
    debt_in(&w, 0, ONE_BP_OF_SUPPLY * 2);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    // a record that was never written (removed): the guarded sum alone, healthy, quiet
    w.env.as_contract(&w.observer.address, || {
        w.env
            .storage()
            .persistent()
            .remove(&ObserverKey::PoolDebt(w.pool.address.clone()));
    });
    assert_eq!(w.alarm(rule), QUIET);
    // records as old as the window allows count, one ledger older they do not (here the guarded
    // record ages with the pool record, since one observation writes both; a pool record that is
    // older than a fresh guarded record is covered by the unit tests of `widen`)
    let w = World::new(2);
    w.pool.set_supply(&w.account.address, &1, &0);
    let rule = w.arm(&w.assets[0], 0);
    thousand_tokens(&w);
    debt_in(&w, 1, ONE_BP_OF_SUPPLY * 50_000);
    debt_in(&w, 0, ONE_BP_OF_SUPPLY * 2);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    w.advance_ledgers(BAD_DEBT_WINDOW);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    w.advance_ledgers(1);
    // both records are now older than the window: quiet
    assert_eq!(w.alarm(rule), QUIET);
}

#[test]
fn p4_the_bad_debt_window_edge_and_the_loss_window_are_separate() {
    let (w, rule) = plain(1);
    thousand_tokens(&w);
    worth(&w, 5_000, 5_000);
    debt_in(&w, 0, ONE_BP_OF_SUPPLY * 2);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    w.advance_ledgers(BAD_DEBT_WINDOW);
    assert_eq!(w.alarm(rule), BAD_DEBT);
    w.advance_ledgers(1);
    assert_eq!(w.alarm(rule), QUIET);
    // a loss observed three and a half hours ago still refuses arming, and still counts for the armed wallet
    let w = World::new(1);
    observe(&w, 0);
    lose(&w, 0, 5_000);
    w.advance_ledgers(BAD_DEBT_WINDOW + 1);
    assert_eq!(arm_refused(&w, 0), Err(ALARM_ON));
    w.advance_ledgers(DAY_LEDGERS);
    assert!(arm_refused(&w, 0).is_ok());
}

#[test]
fn p5_observing_a_pool_with_no_debt_reads_no_oracle() {
    let (w, rule) = plain(3);
    let before = w.oracle.reads();
    observe(&w, 0);
    observe(&w, 1);
    assert_eq!(w.oracle.reads(), before);
    assert_eq!(w.alarm(rule), QUIET);
    // debt in one reserve makes the next observation read the oracle
    debt_in(&w, 2, ONE_BP_OF_SUPPLY);
    assert!(w.oracle.reads() > before);
}
