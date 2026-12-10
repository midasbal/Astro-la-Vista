//! The two read-only views: `exit_verdict` must say what `enforce` does, and `status` must show what
//! the alarm sees. Both run against the real account wasm and the same stubs as the other tests.
use super::*;
use crate::types::{Error, Status};

const NO_ALARM: u32 = Error::NoAlarm as u32;
const NOT_EXIT: u32 = Error::NotExit as u32;
const WRONG_TARGET: u32 = Error::WrongTarget as u32;
const NOT_INSTALLED: u32 = Error::NotInstalled as u32;

/// A wallet armed on a pool of two reserves.
fn quiet() -> (World, u32) {
    let w = World::new(2);
    let rule = w.arm(&w.assets[0], 0);
    (w, rule)
}

fn alarmed() -> (World, u32) {
    let (w, rule) = quiet();
    w.price_at_bps(&w.assets[1], 100_000);
    (w, rule)
}

/// The view's answer for a call, as a number: 0 for accepted.
fn verdict(w: &World, rule: u32, call: &Context) -> u32 {
    let Context::Contract(call) = call else {
        panic!("not a contract call")
    };
    w.policy.exit_verdict(
        &w.account.address,
        &rule,
        &call.contract,
        &call.fn_name,
        &call.args,
    )
}

/// What the wallet's own authorization check answers, as the same number.
fn enforced(w: &World, rule: u32, call: &Context) -> u32 {
    match w.check(rule, core::slice::from_ref(call)) {
        Ok(()) => 0,
        Err(code) => code,
    }
}

/// Every kind of refusal `enforce` has, plus the accepted calls, as calls to the armed pool.
fn calls(w: &World) -> std::vec::Vec<(&'static str, Context)> {
    let env = &w.env;
    let me = &w.account.address;
    let pool = &w.pool.address;
    let other = Address::generate(env);
    let mut list = std::vec![
        ("plain withdrawal", w.withdraw(i128::MAX)),
        ("partial withdrawal", w.withdraw(1)),
        (
            "recipient is someone else",
            w.submit(me, me, &other, &[w.request(WITHDRAW, 5)]),
        ),
        (
            "spender is someone else",
            w.submit(me, &other, me, &[w.request(WITHDRAW, 5)]),
        ),
        (
            "owner is someone else",
            w.submit(&other, me, me, &[w.request(WITHDRAW, 5)]),
        ),
        ("empty list", w.submit(me, me, me, &[])),
        (
            "mixed with collateral",
            w.submit(me, me, me, &[w.request(WITHDRAW, 5), w.request(3, 5)]),
        ),
        (
            "zero amount",
            w.submit(me, me, me, &[w.request(WITHDRAW, 0)]),
        ),
        (
            "negative amount",
            w.submit(me, me, me, &[w.request(WITHDRAW, -1)]),
        ),
        (
            "wrong number of arguments",
            w.call(pool, "submit", vec![env, me.into_val(env)]),
        ),
        (
            "fourth argument is not a list",
            w.call(
                pool,
                "submit",
                vec![
                    env,
                    me.into_val(env),
                    me.into_val(env),
                    me.into_val(env),
                    5u32.into_val(env),
                ],
            ),
        ),
        (
            "a party is not an address",
            w.call(
                pool,
                "submit",
                vec![
                    env,
                    1u32.into_val(env),
                    me.into_val(env),
                    me.into_val(env),
                    Vec::<Request>::new(env).into_val(env),
                ],
            ),
        ),
        (
            "a request that is not a request",
            w.call(
                pool,
                "submit",
                vec![
                    env,
                    me.into_val(env),
                    me.into_val(env),
                    me.into_val(env),
                    Vec::<u32>::from_array(env, [1]).into_val(env),
                ],
            ),
        ),
        (
            "flash loan",
            w.call(
                pool,
                "flash_loan",
                vec![env, me.into_val(env), me.into_val(env), 1u32.into_val(env)],
            ),
        ),
    ];
    for request_type in [0, 2, 3, 4, 5, 6, 99, u32::MAX] {
        list.push((
            "other request type",
            w.submit(me, me, me, &[w.request(request_type, 5)]),
        ));
    }
    list
}

#[test]
fn the_view_gives_the_same_answer_as_an_exit_for_every_kind_of_call() {
    for alarm_on in [false, true] {
        let (w, rule) = if alarm_on { alarmed() } else { quiet() };
        for (name, call) in calls(&w) {
            let (answer, outcome) = (verdict(&w, rule, &call), enforced(&w, rule, &call));
            assert_eq!(answer, outcome, "{name}, alarm on: {alarm_on}");
        }
    }
}

#[test]
fn the_view_names_the_reason_for_each_kind_of_refusal() {
    let (w, rule) = alarmed();
    let me = &w.account.address;
    let other = Address::generate(&w.env);
    assert_eq!(verdict(&w, rule, &w.withdraw(i128::MAX)), 0);
    assert_eq!(
        verdict(
            &w,
            rule,
            &w.submit(me, me, &other, &[w.request(WITHDRAW, 5)])
        ),
        WRONG_TARGET
    );
    assert_eq!(
        verdict(&w, rule, &w.submit(me, me, me, &[w.request(2, 5)])),
        NOT_EXIT
    );
    let (w, rule) = quiet();
    assert_eq!(verdict(&w, rule, &w.withdraw(i128::MAX)), NO_ALARM);
}

#[test]
fn the_view_agrees_with_an_exit_for_every_alarm_reason() {
    let (w, rule) = quiet();
    let withdraw = w.withdraw(i128::MAX);
    w.backstop
        .set(&w.pool.address, &QUEUE_LIMIT, &10_000_000_000);
    assert_eq!(verdict(&w, rule, &withdraw), enforced(&w, rule, &withdraw));
    assert_eq!(verdict(&w, rule, &withdraw), 0);
    w.backstop.set(&w.pool.address, &0, &10_000_000_000);
    assert_eq!(verdict(&w, rule, &withdraw), NO_ALARM);
    w.oracle.clear_price(&w.assets[1]);
    assert_eq!(verdict(&w, rule, &withdraw), 0);
    assert_eq!(enforced(&w, rule, &withdraw), 0);
}

#[test]
fn a_rule_that_is_not_armed_is_reported_not_panicked() {
    let (w, rule) = alarmed();
    assert_eq!(verdict(&w, rule + 40, &w.withdraw(1)), NOT_INSTALLED);
}

#[test]
fn a_call_to_another_contract_is_not_an_exit() {
    let (w, rule) = alarmed();
    let token_transfer = w.call(
        &w.assets[0],
        "transfer",
        vec![
            &w.env,
            w.account.address.into_val(&w.env),
            Address::generate(&w.env).into_val(&w.env),
            1i128.into_val(&w.env),
        ],
    );
    assert_eq!(verdict(&w, rule, &token_transfer), NOT_EXIT);
}

#[test]
fn the_view_changes_nothing_and_publishes_nothing() {
    let (w, rule) = alarmed();
    let before = w.armed(rule);
    verdict(&w, rule, &w.withdraw(i128::MAX));
    assert_eq!(w.policy_events().len(), 0);
    assert_eq!(w.armed(rule), before);
    // an exit still publishes exactly one event
    w.check(rule, &[w.withdraw(i128::MAX)]).unwrap();
    assert_eq!(w.policy_events().len(), 1);
}

#[test]
fn a_failing_feed_is_no_price_in_the_view_as_in_an_exit() {
    let (w, rule) = quiet();
    w.oracle.set_failing(&true);
    let call = w.withdraw(i128::MAX);
    assert!(!enforced_fails(&w, rule, &call));
    let Context::Contract(call) = call else {
        unreachable!()
    };
    let verdict = w.policy.exit_verdict(
        &w.account.address,
        &rule,
        &call.contract,
        &call.fn_name,
        &call.args,
    );
    assert_eq!(verdict, 0);
}

fn enforced_fails(w: &World, rule: u32, call: &Context) -> bool {
    w.check(rule, core::slice::from_ref(call)).is_err()
}

fn status(w: &World, rule: u32) -> Status {
    w.policy.status(&w.account.address, &rule)
}

#[test]
fn status_shows_each_watched_asset_with_its_lines_and_room() {
    let (w, rule) = quiet();
    let s = status(&w, rule);
    assert_eq!(s.reason, 0);
    assert_eq!(s.assets.len(), 2);
    let upper = ONE * (10_000 + STANDARD_UP) / 10_000;
    let lower = ONE * (10_000 - STANDARD_DOWN) / 10_000;
    for (i, row) in s.assets.iter().enumerate() {
        assert_eq!(row.asset, w.assets[i]);
        assert_eq!(row.anchor, ONE);
        assert_eq!(row.price, Some(ONE));
        assert_eq!((row.upper, row.lower), (upper, lower));
        assert_eq!(row.room_up, Some(upper - ONE));
        assert_eq!(row.room_down, Some(ONE - lower));
    }
}

#[test]
fn status_room_reaches_zero_on_a_line_and_goes_negative_beyond_it() {
    let (w, rule) = quiet();
    let upper = ONE * (10_000 + STANDARD_UP) / 10_000;
    let asset = &w.assets[1];
    w.oracle.set_price(asset, &upper);
    let row = status(&w, rule).assets.get(1).unwrap();
    assert_eq!(row.room_up, Some(0));
    assert_eq!(status(&w, rule).reason, 0);
    w.oracle.set_price(asset, &(upper + 1));
    let s = status(&w, rule);
    assert_eq!(s.assets.get(1).unwrap().room_up, Some(-1));
    assert_eq!(s.reason, 4);
}

#[test]
fn status_shows_a_missing_price_as_none_and_reports_it_as_the_reason() {
    let (w, rule) = quiet();
    w.oracle.clear_price(&w.assets[1]);
    let s = status(&w, rule);
    let row = s.assets.get(1).unwrap();
    assert_eq!((row.price, row.room_up, row.room_down), (None, None, None));
    assert_eq!(s.reason, 3);
}

#[test]
fn status_shows_the_cover_against_its_limits() {
    let (w, rule) = quiet();
    let s = status(&w, rule);
    assert_eq!((s.queued_pct, s.queue_limit), (0, QUEUE_LIMIT));
    assert_eq!(
        (s.tokens, s.tokens_anchor, s.tokens_floor),
        (10_000_000_000, 10_000_000_000, 5_000_000_000)
    );
    w.backstop.set(&w.pool.address, &1_000_000, &4_999_999_999);
    let s = status(&w, rule);
    assert_eq!((s.queued_pct, s.tokens), (1_000_000, 4_999_999_999));
    assert_eq!(s.reason, 2);
    w.backstop.set(&w.pool.address, &1_000_000, &5_000_000_000);
    assert_eq!(status(&w, rule).reason, 0);
}

#[test]
fn status_reports_the_same_reason_as_the_alarm_view_in_every_state() {
    let (w, rule) = quiet();
    let states: [&dyn Fn(&World); 5] = [
        &|w| w.price_at_bps(&w.assets[0], 10_000),
        &|w| w.price_at_bps(&w.assets[1], 100_000),
        &|w| w.oracle.clear_price(&w.assets[0]),
        &|w| {
            w.backstop
                .set(&w.pool.address, &QUEUE_LIMIT, &10_000_000_000)
        },
        &|w| w.backstop.set(&w.pool.address, &0, &1),
    ];
    assert_eq!(status(&w, rule).reason, w.alarm(rule));
    for state in states {
        state(&w);
        assert_eq!(status(&w, rule).reason, w.alarm(rule));
    }
}

#[test]
fn status_of_a_rule_that_is_not_armed_is_refused() {
    let (w, rule) = quiet();
    assert!(w
        .policy
        .try_status(&w.account.address, &(rule + 40))
        .is_err());
}

#[test]
fn a_failing_feed_reads_as_no_price_in_status_as_in_the_alarm() {
    let (w, rule) = quiet();
    w.oracle.set_failing(&true);
    let s = status(&w, rule);
    assert_eq!(s.reason, 3);
    assert_eq!(s.reason, w.alarm(rule));
    assert!(s
        .assets
        .iter()
        .all(|row| row.oracle_failed && row.price.is_none()));
}

#[test]
fn status_still_answers_when_the_feed_fails_while_the_cover_is_already_leaving() {
    // an exit does not read the feed once the cover alarm is on, so status must not fail either
    let (w, rule) = quiet();
    w.backstop
        .set(&w.pool.address, &QUEUE_LIMIT, &10_000_000_000);
    w.oracle.set_failing(&true);
    let s = status(&w, rule);
    assert_eq!(s.reason, 2);
    assert_eq!(s.assets.get(0).unwrap().price, None);
    assert_eq!(w.alarm(rule), 2);
    assert_eq!(w.check(rule, &[w.withdraw(i128::MAX)]), Ok(()));
}
