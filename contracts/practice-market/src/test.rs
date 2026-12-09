use super::*;
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Ledger},
    token::StellarAssetClient,
    Env,
};

const ROUND: u64 = 60;
/// One unit of either token, at seven decimals.
const UNIT: i128 = 10_000_000;
const ONE: i128 = SCALE;

struct Setup {
    env: Env,
    market: MarketClient<'static>,
    trader: Address,
    asset: Asset,
}

fn at(env: &Env, timestamp: u64) {
    let mut ledger = env.ledger().get();
    ledger.timestamp = timestamp;
    env.ledger().set(ledger);
}

/// A market seeded with one unit of each token and opened, with a funded trader. The clock sits
/// at the start of round 100.
fn setup() -> Setup {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    at(&env, 100 * ROUND);
    let issuer = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    let quote = env.register_stellar_asset_contract_v2(issuer).address();
    let market = MarketClient::new(
        &env,
        &env.register(Market, (token.clone(), quote.clone(), ROUND as u32)),
    );
    let trader = Address::generate(&env);
    for asset in [&token, &quote] {
        StellarAssetClient::new(&env, asset).mint(&market.address, &UNIT);
        StellarAssetClient::new(&env, asset).mint(&trader, &(1_000 * UNIT));
    }
    market.open();
    let asset = Asset::Stellar(token);
    Setup {
        env,
        market,
        trader,
        asset,
    }
}

impl Setup {
    fn price(&self, timestamp: u64) -> Option<i128> {
        self.market.price(&self.asset, &timestamp).map(|p| p.price)
    }

    fn last(&self) -> Option<i128> {
        self.market.lastprice(&self.asset).map(|p| p.price)
    }
}

#[test]
fn a_new_market_reports_its_opening_price_and_never_a_future_round() {
    let s = setup();
    assert_eq!(s.last(), Some(ONE));
    assert_eq!(s.market.last_timestamp(), 99 * ROUND);
    assert_eq!(s.price(100 * ROUND), None);
}

#[test]
fn tm1_six_units_of_quote_move_the_price_about_forty_nine_times_and_it_shows_in_the_next_round() {
    let s = setup();
    at(&s.env, 101 * ROUND + 5);
    s.market.swap(&s.trader, &true, &(6 * UNIT));
    // the round of the trade has not closed yet
    assert_eq!(s.last(), Some(ONE));
    at(&s.env, 102 * ROUND);
    let jumped = s.last().unwrap();
    assert!((jumped - 49 * ONE).abs() < ONE / 1_000, "price {jumped}");
}

#[test]
fn tm2_a_nine_percent_climb_each_round_takes_the_price_up_nine_percent_each_round() {
    let s = setup();
    let mut previous = ONE;
    for round in 101..104 {
        at(&s.env, round * ROUND + 5);
        let quote = s.env.as_contract(&s.market.address, || balances(&s.env).1);
        // x * (sqrt(1.09) - 1) of quote lifts a constant-product price by 9%
        s.market
            .swap(&s.trader, &true, &(quote * 4_403_065 / 100_000_000));
        at(&s.env, (round + 1) * ROUND);
        let now = s.last().unwrap();
        let step = now * 10_000 / previous;
        assert!(
            (10_899..=10_901).contains(&step),
            "step {step} in round {round}"
        );
        previous = now;
    }
}

#[test]
fn tm3_a_round_without_trades_repeats_the_last_price() {
    let s = setup();
    at(&s.env, 101 * ROUND + 5);
    s.market.swap(&s.trader, &true, &UNIT);
    at(&s.env, 102 * ROUND);
    let traded = s.last().unwrap();
    for later in [103, 104, 110] {
        at(&s.env, later * ROUND + 30);
        let answer = s.market.lastprice(&s.asset).unwrap();
        assert_eq!(answer.price, traded);
        assert_eq!(answer.timestamp, (later - 1) * ROUND);
    }
}

#[test]
fn tm3_the_last_trade_of_a_round_sets_that_rounds_price() {
    let s = setup();
    at(&s.env, 101 * ROUND + 5);
    s.market.swap(&s.trader, &true, &UNIT);
    s.market.swap(&s.trader, &true, &UNIT);
    let after_two = s.env.as_contract(&s.market.address, || spot(&s.env));
    at(&s.env, 102 * ROUND);
    assert_eq!(s.last(), Some(after_two));
}

#[test]
fn tm4_prices_returns_one_more_record_than_asked_newest_first() {
    let s = setup();
    for round in [101u64, 103, 105] {
        at(&s.env, round * ROUND + 5);
        s.market.swap(&s.trader, &true, &UNIT);
    }
    at(&s.env, 108 * ROUND);
    let records = s.market.prices(&s.asset, &3).unwrap();
    assert_eq!(records.len(), 4);
    let stamps: std::vec::Vec<u64> = records.iter().map(|p| p.timestamp).collect();
    assert_eq!(stamps, [107 * ROUND, 106 * ROUND, 105 * ROUND, 104 * ROUND]);
    assert_eq!(s.market.prices(&s.asset, &0).unwrap().len(), 1);
    assert_eq!(s.market.prices(&s.asset, &20).unwrap().len(), 21);
    assert_eq!(s.market.prices(&s.asset, &21), None);
}

#[test]
fn tm4_prices_before_the_market_opened_show_the_opening_price() {
    let s = setup();
    let records = s.market.prices(&s.asset, &5).unwrap();
    assert_eq!(records.len(), 6);
    assert!(records.iter().all(|p| p.price == ONE));
}

#[test]
fn the_feed_answers_for_any_asset_name_and_reports_its_settings() {
    let s = setup();
    let other = Asset::Other(Symbol::new(&s.env, "XYZ"));
    assert_eq!(s.market.lastprice(&other).unwrap().price, ONE);
    assert_eq!(s.market.resolution(), ROUND as u32);
    assert_eq!(s.market.decimals(), 14);
}

#[test]
fn an_opposite_real_trade_puts_the_price_back() {
    let s = setup();
    at(&s.env, 101 * ROUND + 5);
    let received = s.market.swap(&s.trader, &true, &(6 * UNIT));
    at(&s.env, 102 * ROUND + 5);
    s.market.swap(&s.trader, &false, &received);
    at(&s.env, 103 * ROUND);
    let restored = s.last().unwrap();
    assert!((restored - ONE).abs() < ONE / 1_000_000, "price {restored}");
}

#[test]
fn the_history_is_bounded() {
    let s = setup();
    for round in 101..151 {
        at(&s.env, round * ROUND + 5);
        s.market.swap(&s.trader, &true, &1_000);
    }
    let kept = s
        .env
        .as_contract(&s.market.address, || history(&s.env).len());
    assert_eq!(kept, KEPT_ROUNDS);
    at(&s.env, 152 * ROUND);
    assert_eq!(s.market.prices(&s.asset, &20).unwrap().len(), 21);
}

#[test]
fn swaps_need_the_traders_authorization_and_a_positive_amount() {
    let s = setup();
    assert_eq!(
        s.market
            .try_swap(&s.trader, &true, &0)
            .err()
            .map(|e| e.unwrap()),
        Some(Error::BadAmount.into())
    );
    assert_eq!(
        s.market
            .try_swap(&s.trader, &true, &-5)
            .err()
            .map(|e| e.unwrap()),
        Some(Error::BadAmount.into())
    );
    s.env.set_auths(&[]);
    assert!(s.market.try_swap(&s.trader, &true, &UNIT).is_err());
}

#[test]
fn a_market_opens_once_and_only_with_tokens() {
    let s = setup();
    assert_eq!(
        s.market.try_open().err().map(|e| e.unwrap()),
        Some(Error::AlreadyOpen.into())
    );

    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    let issuer = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    let quote = env.register_stellar_asset_contract_v2(issuer).address();
    let empty = MarketClient::new(&env, &env.register(Market, (token, quote, 60u32)));
    assert_eq!(
        empty.try_open().err().map(|e| e.unwrap()),
        Some(Error::NotOpen.into())
    );
}
