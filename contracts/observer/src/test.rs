//! Tests of the observer against the stub factory, backstop and pool.
use crate::{
    fell, tokens_ceil, tokens_floor, worth, Error, Key, Observer, ObserverClient, PoolDebt, Reading,
};
use soroban_sdk::{
    testutils::{storage::Persistent, Address as _, EnvTestConfig, Ledger},
    Address, Env,
};
use test_stubs::{
    StubBackstop, StubFactory, StubFactoryClient, StubOracle, StubOracleClient, StubPool,
    StubPoolClient, PAR_RATE,
};

const DAY: u32 = 17_280;

struct World {
    env: Env,
    observer: ObserverClient<'static>,
    pool: StubPoolClient<'static>,
    oracle: StubOracleClient<'static>,
    backstop: Address,
    asset: Address,
}

fn world() -> World {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    // a live chain is never at ledger 0, which the record uses for "no loss yet"
    let mut ledger = env.ledger().get();
    ledger.sequence_number = 1_000_000;
    env.ledger().set(ledger);
    let factory = env.register(StubFactory, ());
    let backstop = env.register(StubBackstop, ());
    let oracle = env.register(StubOracle, ());
    let pool = env.register(StubPool, (oracle.clone(),));
    StubFactoryClient::new(&env, &factory).add_pool(&pool);
    let pool = StubPoolClient::new(&env, &pool);
    let asset = Address::generate(&env);
    pool.add_reserve(&asset, &9_000_000, &9_000_000);
    let observer = env.register(Observer, (factory, backstop.clone()));
    World {
        observer: ObserverClient::new(&env, &observer),
        pool,
        oracle: StubOracleClient::new(&env, &oracle),
        backstop,
        asset,
        env,
    }
}

fn code_of<T>(result: Result<T, Result<soroban_sdk::Error, soroban_sdk::InvokeError>>) -> u32 {
    match result {
        Err(Ok(error)) => error.get_code(),
        _ => panic!("expected a contract error"),
    }
}

fn advance(w: &World, ledgers: u32) {
    let mut ledger = w.env.ledger().get();
    ledger.sequence_number += ledgers;
    w.env.ledger().set(ledger);
}

fn reading(w: &World) -> Reading {
    w.observer.reading(&w.pool.address, &w.asset).unwrap()
}

#[test]
fn nothing_is_known_before_the_first_observation() {
    let w = world();
    assert_eq!(w.observer.reading(&w.pool.address, &w.asset), None);
}

#[test]
fn the_first_observation_records_the_rate_the_pool_reports_with_the_ledger_and_no_loss() {
    let w = world();
    w.pool.set_b_rate(&w.asset, &1_050_000_000_000);
    w.observer.observe(&w.pool.address, &w.asset);
    let ledger = w.env.ledger().sequence();
    assert_eq!(
        reading(&w),
        Reading {
            high: 1_050_000_000_000,
            latest: 1_050_000_000_000,
            ledger,
            loss_ledger: 0,
            loss_before: 0,
            loss_after: 0,
            debt: 0,
            supply: 1_000_000 * 10_000_000 * 1_050_000_000_000 / PAR_RATE,
            debt_value: Some(0),
            price_decimals: 0,
        }
    );
}

#[test]
fn the_high_only_rises_while_the_rate_stays_within_the_tolerance() {
    let w = world();
    w.observer.observe(&w.pool.address, &w.asset);
    advance(&w, 10);
    w.pool.set_b_rate(&w.asset, &(PAR_RATE + 1_000));
    w.observer.observe(&w.pool.address, &w.asset);
    advance(&w, 10);
    // within one basis point below the high: the latest follows, the high stays, no loss
    w.pool
        .set_b_rate(&w.asset, &(PAR_RATE + 1_000 - PAR_RATE / 10_000));
    w.observer.observe(&w.pool.address, &w.asset);
    let r = reading(&w);
    assert_eq!(r.high, PAR_RATE + 1_000);
    assert_eq!(r.latest, PAR_RATE + 1_000 - PAR_RATE / 10_000);
    assert_eq!(r.loss_ledger, 0);
    // and it rises again with a higher rate
    w.pool.set_b_rate(&w.asset, &(PAR_RATE + 9_000));
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(reading(&w).high, PAR_RATE + 9_000);
}

#[test]
fn a_fall_of_more_than_a_basis_point_is_a_loss_that_is_remembered_and_resets_the_high() {
    let w = world();
    w.observer.observe(&w.pool.address, &w.asset);
    advance(&w, 10);
    let lower = PAR_RATE - PAR_RATE / 10_000 - 1;
    w.pool.set_b_rate(&w.asset, &lower);
    w.observer.observe(&w.pool.address, &w.asset);
    let ledger = w.env.ledger().sequence();
    let r = reading(&w);
    assert_eq!(
        (r.loss_ledger, r.loss_before, r.loss_after),
        (ledger, PAR_RATE, lower)
    );
    // the next loss is measured from the lower rate
    assert_eq!((r.high, r.latest), (lower, lower));

    // observing again changes nothing about the loss, and interest does not erase it
    advance(&w, 100);
    w.pool.set_b_rate(&w.asset, &(PAR_RATE * 2));
    w.observer.observe(&w.pool.address, &w.asset);
    let r = reading(&w);
    assert_eq!(
        (r.loss_ledger, r.loss_before, r.loss_after),
        (ledger, PAR_RATE, lower)
    );
    assert_eq!(r.high, PAR_RATE * 2);
}

#[test]
fn two_losses_keep_the_later_one() {
    let w = world();
    w.observer.observe(&w.pool.address, &w.asset);
    advance(&w, 10);
    w.pool.set_b_rate(&w.asset, &(PAR_RATE / 2));
    w.observer.observe(&w.pool.address, &w.asset);
    advance(&w, 10);
    w.pool.set_b_rate(&w.asset, &(PAR_RATE / 4));
    w.observer.observe(&w.pool.address, &w.asset);
    let r = reading(&w);
    assert_eq!(r.loss_ledger, w.env.ledger().sequence());
    assert_eq!((r.loss_before, r.loss_after), (PAR_RATE / 2, PAR_RATE / 4));
}

#[test]
fn a_loss_that_interest_makes_up_before_anyone_observes_is_not_seen() {
    // the remaining liveness duty: observing has to be more frequent than the recovery takes
    let w = world();
    w.observer.observe(&w.pool.address, &w.asset);
    w.pool.set_b_rate(&w.asset, &(PAR_RATE - PAR_RATE / 100));
    w.pool.set_b_rate(&w.asset, &(PAR_RATE + 1));
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(reading(&w).loss_ledger, 0);
}

#[test]
fn bad_debt_is_the_backstops_own_debt_in_the_reserve_in_the_assets_units() {
    let w = world();
    // 5 debt shares at a debt rate of 1.5 are 8 tokens, rounded up
    w.pool
        .set_totals(&w.asset, &(PAR_RATE * 3 / 2), &10_000_000_000_000, &100);
    w.pool.set_liability(&w.backstop, &0, &5);
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(reading(&w).debt, 8);
    // another wallet's debt is not the backstop's
    w.pool.set_liability(&w.backstop, &0, &0);
    w.pool.set_liability(&Address::generate(&w.env), &0, &5);
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(reading(&w).debt, 0);
}

#[test]
fn the_debt_is_valued_at_the_pools_own_price_rounded_down() {
    let w = world();
    // 5 debt shares at 1.5 are 8 tokens; at a price of 2.0 (14 decimals) and a scalar of 10^7
    w.pool
        .set_totals(&w.asset, &(PAR_RATE * 3 / 2), &10_000_000_000_000, &100);
    w.pool.set_liability(&w.backstop, &0, &5);
    w.oracle.set_price(&w.asset, &200_000_000_000_001);
    w.observer.observe(&w.pool.address, &w.asset);
    let r = reading(&w);
    assert_eq!((r.debt, r.price_decimals), (8, 14));
    assert_eq!(r.debt_value, Some(200_000_000_000_001 * 8 / 10_000_000));
}

#[test]
fn a_price_that_cannot_be_had_leaves_the_debt_unvalued_but_still_records_everything_else() {
    let w = world();
    w.pool.set_liability(&w.backstop, &0, &5);
    // no price at all
    w.observer.observe(&w.pool.address, &w.asset);
    let r = reading(&w);
    assert_eq!((r.debt, r.debt_value), (5, None));
    // a failing oracle
    w.oracle.set_price(&w.asset, &100_000_000_000_000);
    w.oracle.set_failing(&true);
    w.pool.set_b_rate(&w.asset, &(PAR_RATE / 2));
    w.observer.observe(&w.pool.address, &w.asset);
    let r = reading(&w);
    assert_eq!(r.debt_value, None);
    assert_ne!(
        r.loss_ledger, 0,
        "the loss is recorded although the oracle fails"
    );
    // no debt: nothing to value, and the oracle is not asked
    w.pool.set_liability(&w.backstop, &0, &0);
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(reading(&w).debt_value, Some(0));
}

#[test]
fn debt_in_another_reserve_is_not_counted_for_this_one() {
    let w = world();
    let other = Address::generate(&w.env);
    w.pool.add_reserve(&other, &9_000_000, &9_000_000);
    w.pool.set_liability(&w.backstop, &1, &1_000_000);
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(reading(&w).debt, 0);
    w.observer.observe(&w.pool.address, &other);
    assert_eq!(
        w.observer.reading(&w.pool.address, &other).unwrap().debt,
        1_000_000
    );
}

#[test]
fn the_supply_is_the_supplied_shares_at_the_share_rate_rounded_down() {
    let w = world();
    w.pool.set_totals(&w.asset, &PAR_RATE, &1_001, &0);
    w.pool.set_b_rate(&w.asset, &(PAR_RATE * 3 / 2));
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(reading(&w).supply, 1_501);
}

#[test]
fn the_pure_rules() {
    let high = 1_000_000_000_000;
    // exactly one basis point below is still quiet; one unit more counts
    assert!(!fell(high, high));
    assert!(!fell(high, high - high / 10_000));
    assert!(fell(high, high - high / 10_000 - 1));
    assert!(fell(high, 0));
    // a rise, nothing recorded, or values that cannot be compared never count
    assert!(!fell(high, high + 1));
    assert!(!fell(0, 0));
    assert!(!fell(-1, 0));
    assert!(!fell(high, -1));
    assert!(!fell(i128::MAX, 0));
    assert!(!fell(high, i128::MAX));
    // shares to tokens
    assert_eq!(tokens_floor(3, PAR_RATE / 2), Some(1));
    assert_eq!(tokens_ceil(3, PAR_RATE / 2), Some(2));
    assert_eq!(tokens_ceil(0, PAR_RATE), Some(0));
    assert_eq!(tokens_floor(-1, PAR_RATE), None);
    assert_eq!(tokens_ceil(1, -1), None);
    assert_eq!(
        tokens_floor(i128::MAX, i128::MAX),
        Some(i128::MAX / 1_000_000_000_000)
    );
}

#[test]
fn a_contract_that_the_factory_did_not_deploy_is_refused() {
    let w = world();
    let impostor = w.env.register(StubPool, (Address::generate(&w.env),));
    let impostor_client = StubPoolClient::new(&w.env, &impostor);
    impostor_client.add_reserve(&w.asset, &9_000_000, &9_000_000);
    impostor_client.set_b_rate(&w.asset, &(PAR_RATE * 100));
    assert_eq!(
        code_of(w.observer.try_observe(&impostor, &w.asset)),
        Error::NotPool as u32
    );
    assert_eq!(w.observer.reading(&impostor, &w.asset), None);
}

#[test]
fn an_asset_that_is_not_a_reserve_writes_nothing() {
    let w = world();
    let stranger = Address::generate(&w.env);
    assert!(w.observer.try_observe(&w.pool.address, &stranger).is_err());
    assert_eq!(w.observer.reading(&w.pool.address, &stranger), None);
}

#[test]
fn nobody_needs_to_authorize_an_observation() {
    let w = world();
    w.env.set_auths(&[]);
    w.observer.observe(&w.pool.address, &w.asset);
    assert!(w.observer.reading(&w.pool.address, &w.asset).is_some());
}

#[test]
fn records_are_kept_alive_by_observing() {
    let w = world();
    w.observer.observe(&w.pool.address, &w.asset);
    let key = Key::Reading(w.pool.address.clone(), w.asset.clone());
    let ttl = |w: &World| {
        w.env.as_contract(&w.observer.address, || {
            w.env.storage().persistent().get_ttl(&key)
        })
    };
    assert_eq!(ttl(&w), 45 * DAY);
    advance(&w, 20 * DAY);
    assert_eq!(ttl(&w), 25 * DAY);
    // more than 15 days are left, so an observation does not renew
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(ttl(&w), 25 * DAY);
    advance(&w, 15 * DAY);
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(ttl(&w), 45 * DAY);
}

#[test]
fn the_pinned_factory_and_backstop_are_reported() {
    let w = world();
    let (factory, backstop) = w.observer.config();
    assert_eq!(backstop, w.backstop);
    assert_ne!(factory, backstop);
}

#[test]
fn the_value_of_a_debt_is_rounded_down_and_refuses_what_cannot_be_valued() {
    assert_eq!(worth(100, 7, 10), Some(70));
    assert_eq!(worth(105, 7, 10), Some(73));
    assert_eq!(worth(100, 0, 10), Some(0));
    assert_eq!(worth(0, 7, 10), None);
    assert_eq!(worth(100, -1, 10), None);
    assert_eq!(worth(100, 7, 0), None);
    assert_eq!(worth(i128::MAX, 2, 10), None);
}

fn pool_debt(w: &World) -> PoolDebt {
    w.observer.pool_debt(&w.pool.address).unwrap()
}

/// Adds a reserve to the pool with a price at the oracle, and returns its asset and index.
fn add_priced(w: &World, price: i128) -> (Address, u32) {
    let asset = Address::generate(&w.env);
    let index = w.pool.get_reserve_list().len();
    w.pool.add_reserve(&asset, &9_000_000, &9_000_000);
    w.oracle.set_price(&asset, &price);
    (asset, index)
}

#[test]
fn nothing_is_known_of_a_pools_debt_before_an_observation() {
    let w = world();
    assert_eq!(w.observer.pool_debt(&w.pool.address), None);
}

#[test]
fn with_no_debt_anywhere_the_pool_record_is_zero_and_no_oracle_is_read() {
    let w = world();
    add_priced(&w, 100_000_000_000_000);
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(
        pool_debt(&w),
        PoolDebt {
            ledger: w.env.ledger().sequence(),
            value: 0,
            price_decimals: 0,
            complete: true
        }
    );
    assert_eq!(w.oracle.reads(), 0);
}

#[test]
fn the_pool_record_adds_up_the_debt_of_every_reserve_that_has_one() {
    let w = world();
    let (second, second_index) = add_priced(&w, 300_000_000_000_000);
    let (third, third_index) = add_priced(&w, 50_000_000_000_000);
    w.oracle.set_price(&w.asset, &200_000_000_000_000);
    // own reserve: 5 shares at par; second: 100 shares at 1.5; third: 7 shares at par
    w.pool.set_liability(&w.backstop, &0, &5);
    w.pool
        .set_totals(&second, &(PAR_RATE * 3 / 2), &10_000_000_000_000, &0);
    w.pool.set_liability(&w.backstop, &second_index, &100);
    w.pool.set_liability(&w.backstop, &third_index, &7);
    let _ = third;
    w.observer.observe(&w.pool.address, &w.asset);
    let expected = 200_000_000_000_000i128 * 5 / 10_000_000
        + 300_000_000_000_000i128 * 150 / 10_000_000
        + 50_000_000_000_000i128 * 7 / 10_000_000;
    assert_eq!(
        pool_debt(&w),
        PoolDebt {
            ledger: w.env.ledger().sequence(),
            value: expected,
            price_decimals: 14,
            complete: true
        }
    );
    // the own reserve's record is unchanged by the others
    assert_eq!(
        reading(&w).debt_value,
        Some(200_000_000_000_000 * 5 / 10_000_000)
    );
    // observed through another reserve, the same total
    w.observer.observe(&w.pool.address, &second);
    assert_eq!(pool_debt(&w).value, expected);
}

#[test]
fn debt_only_in_another_reserve_is_found_from_a_reserve_with_none() {
    let w = world();
    let (_, index) = add_priced(&w, 100_000_000_000_000);
    w.pool.set_liability(&w.backstop, &index, &10_000_000);
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(reading(&w).debt, 0);
    assert_eq!(
        pool_debt(&w).value,
        100_000_000_000_000 * 10_000_000 / 10_000_000
    );
}

#[test]
fn a_reserve_that_cannot_be_valued_adds_nothing_and_marks_the_record_incomplete() {
    let w = world();
    let (priced, priced_index) = add_priced(&w, 100_000_000_000_000);
    let (unpriced, unpriced_index) = add_priced(&w, 100_000_000_000_000);
    w.oracle.clear_price(&unpriced);
    w.pool.set_liability(&w.backstop, &priced_index, &10);
    w.pool.set_liability(&w.backstop, &unpriced_index, &10);
    let _ = priced;
    w.observer.observe(&w.pool.address, &w.asset);
    let record = pool_debt(&w);
    assert_eq!(record.value, 100_000_000_000_000 * 10 / 10_000_000);
    assert!(!record.complete);
    // an index the reserve list does not have is not valued either
    w.pool.set_liability(&w.backstop, &unpriced_index, &0);
    w.pool.set_liability(&w.backstop, &40, &10);
    w.observer.observe(&w.pool.address, &w.asset);
    assert!(!pool_debt(&w).complete);
    // a failing oracle: the observation still works and nothing is valued
    w.pool.set_liability(&w.backstop, &40, &0);
    w.oracle.set_failing(&true);
    w.observer.observe(&w.pool.address, &w.asset);
    let record = pool_debt(&w);
    assert_eq!((record.value, record.complete), (0, false));
}

#[test]
fn the_pool_record_follows_the_latest_observation_and_clears_with_the_debt() {
    let w = world();
    let (_, index) = add_priced(&w, 100_000_000_000_000);
    w.pool.set_liability(&w.backstop, &index, &10);
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(pool_debt(&w).value, 100_000_000_000_000 * 10 / 10_000_000);
    advance(&w, 100);
    w.pool.set_liability(&w.backstop, &index, &0);
    w.observer.observe(&w.pool.address, &w.asset);
    let record = pool_debt(&w);
    assert_eq!(
        (record.value, record.complete, record.ledger),
        (0, true, w.env.ledger().sequence())
    );
}

#[test]
fn the_pool_record_is_kept_alive_and_a_pool_the_factory_did_not_deploy_writes_nothing() {
    let w = world();
    w.observer.observe(&w.pool.address, &w.asset);
    advance(&w, 20 * DAY);
    w.observer.observe(&w.pool.address, &w.asset);
    let ttl = w.env.as_contract(&w.observer.address, || {
        w.env
            .storage()
            .persistent()
            .get_ttl(&Key::PoolDebt(w.pool.address.clone()))
    });
    assert!(ttl > 20 * DAY);
    let stranger = Address::generate(&w.env);
    assert_eq!(
        code_of(w.observer.try_observe(&stranger, &w.asset)),
        Error::NotPool as u32
    );
    assert_eq!(w.observer.pool_debt(&stranger), None);
}

#[test]
fn up_to_the_cap_of_other_reserves_with_debt_are_valued_and_more_than_that_are_left_out() {
    let w = world();
    // the observed reserve plus the others, each with debt of 10 units at a price of 1
    w.oracle.set_price(&w.asset, &100_000_000_000_000);
    w.pool.set_liability(&w.backstop, &0, &10_000_000);
    let unit = 100_000_000_000_000i128 * 10_000_000 / 10_000_000;
    for others in 1..=20u32 {
        let (_, index) = add_priced(&w, 100_000_000_000_000);
        w.pool.set_liability(&w.backstop, &index, &10_000_000);
        w.observer.observe(&w.pool.address, &w.asset);
        let record = pool_debt(&w);
        let valued = i128::from(others.min(crate::MAX_OTHER_RESERVES)) + 1;
        assert_eq!(record.value, unit * valued, "{others} other reserves");
        assert_eq!(record.complete, others <= crate::MAX_OTHER_RESERVES);
    }
}

#[test]
fn a_reserve_that_reports_another_index_than_its_place_in_the_list_is_not_valued() {
    let w = world();
    let odd = Address::generate(&w.env);
    // listed second but reporting index 5
    w.pool.add_reserve_at(&odd, &9_000_000, &9_000_000, &5);
    w.oracle.set_price(&odd, &100_000_000_000_000);
    w.pool.set_liability(&w.backstop, &1, &10_000_000);
    w.observer.observe(&w.pool.address, &w.asset);
    let record = pool_debt(&w);
    assert_eq!((record.value, record.complete), (0, false));
}

#[test]
fn the_debt_of_another_reserve_is_rounded_up_as_blend_does_before_it_is_valued() {
    let w = world();
    let (other, index) = add_priced(&w, 100_000_000_000_000);
    // 3 shares at 1.5 are 4.5 units: 5 rounded up, at a price of 1 per unit of 10^7
    w.pool
        .set_totals(&other, &(PAR_RATE * 3 / 2), &10_000_000_000_000, &0);
    w.pool.set_liability(&w.backstop, &index, &3);
    w.observer.observe(&w.pool.address, &w.asset);
    assert_eq!(pool_debt(&w).value, 100_000_000_000_000 * 5 / 10_000_000);
}
