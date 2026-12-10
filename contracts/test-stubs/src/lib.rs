//! Test-only stand-ins for the contracts the exit policy reads. They answer the same calls as
//! Blend's pool factory, backstop and pool and as a Reflector style price feed, with values a test
//! can set. They are never listed in a deployment manifest.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token, Address, Env,
    IntoVal, Map, Symbol, Val, Vec,
};

#[contracttype]
#[derive(Clone)]
enum Key {
    Pools,
    Oracle,
    Reserves,
    Prices,
    Failing,
    Decimals,
    Timestamps,
    Rates,
    Totals,
    Reads,
    Requests,
    Shape,
    DecimalsFailing,
}

#[contracttype]
#[derive(Clone)]
pub enum FeedAsset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone)]
pub struct FeedPrice {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
pub struct PoolConfig {
    pub bstop_rate: u32,
    pub max_positions: u32,
    pub min_collateral: i128,
    pub oracle: Address,
    pub status: u32,
}

#[contracttype]
#[derive(Clone)]
pub struct ReserveConfig {
    pub c_factor: u32,
    pub index: u32,
    pub l_factor: u32,
    pub max_util: u32,
}

/// A wallet's records in the pool, by reserve index. Plain supply, collateral and debt are separate.
/// One request of Blend's `submit`.
#[contracttype]
#[derive(Clone)]
pub struct StubRequest {
    pub address: Address,
    pub amount: i128,
    pub request_type: u32,
}

#[contracttype]
#[derive(Clone)]
pub struct Positions {
    pub collateral: Map<u32, i128>,
    pub liabilities: Map<u32, i128>,
    pub supply: Map<u32, i128>,
}

/// The part of a reserve's record that changes: the share and debt rates and the totals.
#[contracttype]
#[derive(Clone)]
pub struct ReserveData {
    pub b_rate: i128,
    pub d_rate: i128,
    pub b_supply: i128,
    pub d_supply: i128,
}

/// A fresh stub reserve's supplied shares: one million tokens at seven decimals.
pub const DEFAULT_B_SUPPLY: i128 = 10_000_000_000_000;

#[contracttype]
#[derive(Clone)]
pub struct Reserve {
    pub asset: Address,
    pub config: ReserveConfig,
    pub data: ReserveData,
    pub scalar: i128,
}

/// A fresh Blend reserve's share rate, with twelve decimals.
pub const PAR_RATE: i128 = 1_000_000_000_000;

#[contracttype]
#[derive(Clone)]
pub struct PoolBackstopData {
    pub blnd: i128,
    pub q4w_pct: i128,
    pub shares: i128,
    pub token_spot_price: i128,
    pub tokens: i128,
    pub usdc: i128,
}

#[contracterror]
#[derive(Copy, Clone)]
#[repr(u32)]
pub enum StubError {
    Unknown = 1,
    Failing = 2,
}

/// Answers `is_pool` for the pools a test registers.
#[contract]
pub struct StubFactory;

#[contractimpl]
impl StubFactory {
    pub fn add_pool(e: Env, pool: Address) {
        let mut pools: Vec<Address> = e
            .storage()
            .instance()
            .get(&Key::Pools)
            .unwrap_or(Vec::new(&e));
        pools.push_back(pool);
        e.storage().instance().set(&Key::Pools, &pools);
    }

    pub fn is_pool(e: Env, pool: Address) -> bool {
        let pools: Vec<Address> = e
            .storage()
            .instance()
            .get(&Key::Pools)
            .unwrap_or(Vec::new(&e));
        pools.contains(pool)
    }
}

/// Reports a settable queued-withdrawal share, backstop token amount and USDC figure for each pool.
#[contract]
pub struct StubBackstop;

#[contractimpl]
impl StubBackstop {
    /// `q4w_pct` has 7 decimals, like Blend: 3_000_000 is 30%. `tokens` is the backstop token held for
    /// the pool.
    pub fn set(e: Env, pool: Address, q4w_pct: i128, tokens: i128) {
        let data = PoolBackstopData {
            blnd: 10_000_000_000_000,
            q4w_pct,
            shares: 10_000_000_000,
            token_spot_price: 10_000_000,
            tokens,
            usdc: 10_000_000_000,
        };
        e.storage().persistent().set(&pool, &data);
    }

    /// Sets what the backstop's tokens stand for: the BLND and USDC and the price of a token in USDC,
    /// all with seven decimals.
    pub fn set_worth(e: Env, pool: Address, blnd: i128, usdc: i128, token_spot_price: i128) {
        let mut data: PoolBackstopData = e
            .storage()
            .persistent()
            .get(&pool)
            .unwrap_or_else(|| panic_with_error!(&e, StubError::Unknown));
        data.blnd = blnd;
        data.usdc = usdc;
        data.token_spot_price = token_spot_price;
        e.storage().persistent().set(&pool, &data);
    }

    /// Moves only the USDC figure, as one swap in the exchange pool behind the backstop token would.
    pub fn set_usdc(e: Env, pool: Address, usdc: i128) {
        let mut data: PoolBackstopData = e
            .storage()
            .persistent()
            .get(&pool)
            .unwrap_or_else(|| panic_with_error!(&e, StubError::Unknown));
        data.usdc = usdc;
        e.storage().persistent().set(&pool, &data);
    }

    pub fn pool_data(e: Env, pool: Address) -> PoolBackstopData {
        e.storage()
            .persistent()
            .get(&pool)
            .unwrap_or_else(|| panic_with_error!(&e, StubError::Unknown))
    }
}

/// A pool that serves a settable configuration, reserve list, risk factors and wallet positions.
#[contract]
pub struct StubPool;

#[contractimpl]
impl StubPool {
    pub fn __constructor(e: Env, oracle: Address) {
        e.storage().instance().set(&Key::Oracle, &oracle);
        e.storage()
            .instance()
            .set(&Key::Reserves, &Vec::<Address>::new(&e));
    }

    pub fn add_reserve(e: Env, asset: Address, c_factor: u32, l_factor: u32) {
        let index = e
            .storage()
            .instance()
            .get::<_, Vec<Address>>(&Key::Reserves)
            .unwrap()
            .len();
        Self::add_reserve_at(e, asset, c_factor, l_factor, index);
    }

    /// Adds a reserve whose index differs from its place in the list, to test that the policy reads
    /// the index the pool reports.
    pub fn add_reserve_at(e: Env, asset: Address, c_factor: u32, l_factor: u32, index: u32) {
        let mut list: Vec<Address> = e.storage().instance().get(&Key::Reserves).unwrap();
        let config = ReserveConfig {
            c_factor,
            index,
            l_factor,
            max_util: 9_500_000,
        };
        e.storage().persistent().set(&asset, &config);
        list.push_back(asset);
        e.storage().instance().set(&Key::Reserves, &list);
    }

    /// Sets the plain supply of a wallet in the reserve with this index. Zero removes the entry, as
    /// the real pool does.
    pub fn set_supply(e: Env, user: Address, reserve_index: u32, amount: i128) {
        let mut positions = Self::get_positions(e.clone(), user.clone());
        if amount == 0 {
            positions.supply.remove(reserve_index);
        } else {
            positions.supply.set(reserve_index, amount);
        }
        e.storage().persistent().set(&user, &positions);
    }

    /// Sets the debt of a wallet in the reserve with this index.
    pub fn set_liability(e: Env, user: Address, reserve_index: u32, amount: i128) {
        let mut positions = Self::get_positions(e.clone(), user.clone());
        positions.liabilities.set(reserve_index, amount);
        e.storage().persistent().set(&user, &positions);
    }

    /// Sets the collateral of a wallet in the reserve with this index.
    pub fn set_collateral(e: Env, user: Address, reserve_index: u32, amount: i128) {
        let mut positions = Self::get_positions(e.clone(), user.clone());
        positions.collateral.set(reserve_index, amount);
        e.storage().persistent().set(&user, &positions);
    }

    /// Blend's `submit` for the two request types a wallet's own flows use: 0 supplies and 1
    /// withdraws plain supply. The spender and the sender authorize, and the asset moves through the
    /// token contract, so the authorization tree is the one the real pool needs. Every request type
    /// seen is remembered for the tests.
    pub fn submit(
        e: Env,
        from: Address,
        spender: Address,
        to: Address,
        requests: Vec<StubRequest>,
    ) -> Positions {
        spender.require_auth();
        if from != spender {
            from.require_auth();
        }
        let me = e.current_contract_address();
        let mut positions = Self::get_positions(e.clone(), from.clone());
        let mut seen: Vec<u32> = e
            .storage()
            .instance()
            .get(&Key::Requests)
            .unwrap_or(Vec::new(&e));
        for request in requests.iter() {
            let config: ReserveConfig = e
                .storage()
                .persistent()
                .get(&request.address)
                .unwrap_or_else(|| panic_with_error!(&e, StubError::Unknown));
            let held = positions.supply.get(config.index).unwrap_or(0);
            let client = token::Client::new(&e, &request.address);
            seen.push_back(request.request_type);
            match request.request_type {
                0 => {
                    client.transfer(&spender, &me, &request.amount);
                    positions.supply.set(config.index, held + request.amount);
                }
                1 => {
                    let amount = request.amount.min(held);
                    client.transfer(&me, &to, &amount);
                    positions.supply.set(config.index, held - amount);
                }
                _ => panic_with_error!(&e, StubError::Unknown),
            }
        }
        e.storage().instance().set(&Key::Requests, &seen);
        e.storage().persistent().set(&from, &positions);
        positions
    }

    /// The request types `submit` was given, in order.
    pub fn requests_seen(e: Env) -> Vec<u32> {
        e.storage()
            .instance()
            .get(&Key::Requests)
            .unwrap_or(Vec::new(&e))
    }

    pub fn get_positions(e: Env, user: Address) -> Positions {
        e.storage().persistent().get(&user).unwrap_or(Positions {
            collateral: Map::new(&e),
            liabilities: Map::new(&e),
            supply: Map::new(&e),
        })
    }

    pub fn get_config(e: Env) -> PoolConfig {
        PoolConfig {
            bstop_rate: 2_000_000,
            max_positions: 4,
            min_collateral: 10_000_000,
            oracle: e.storage().instance().get(&Key::Oracle).unwrap(),
            status: 2,
        }
    }

    pub fn get_reserve_list(e: Env) -> Vec<Address> {
        e.storage().instance().get(&Key::Reserves).unwrap()
    }

    /// Sets the share rate the pool reports for a reserve.
    pub fn set_b_rate(e: Env, asset: Address, b_rate: i128) {
        let mut rates: Map<Address, i128> = e
            .storage()
            .instance()
            .get(&Key::Rates)
            .unwrap_or(Map::new(&e));
        rates.set(asset, b_rate);
        e.storage().instance().set(&Key::Rates, &rates);
    }

    /// Sets the debt rate and the supplied and borrowed shares the pool reports for a reserve.
    pub fn set_totals(e: Env, asset: Address, d_rate: i128, b_supply: i128, d_supply: i128) {
        let mut totals: Map<Address, (i128, i128, i128)> = e
            .storage()
            .instance()
            .get(&Key::Totals)
            .unwrap_or(Map::new(&e));
        totals.set(asset, (d_rate, b_supply, d_supply));
        e.storage().instance().set(&Key::Totals, &totals);
    }

    pub fn get_reserve(e: Env, asset: Address) -> Reserve {
        let config: ReserveConfig = e
            .storage()
            .persistent()
            .get(&asset)
            .unwrap_or_else(|| panic_with_error!(&e, StubError::Unknown));
        let rates: Map<Address, i128> = e
            .storage()
            .instance()
            .get(&Key::Rates)
            .unwrap_or(Map::new(&e));
        let totals: Map<Address, (i128, i128, i128)> = e
            .storage()
            .instance()
            .get(&Key::Totals)
            .unwrap_or(Map::new(&e));
        let (d_rate, b_supply, d_supply) =
            totals
                .get(asset.clone())
                .unwrap_or((PAR_RATE, DEFAULT_B_SUPPLY, 0));
        Reserve {
            data: ReserveData {
                b_rate: rates.get(asset.clone()).unwrap_or(PAR_RATE),
                d_rate,
                b_supply,
                d_supply,
            },
            asset,
            config,
            scalar: 10_000_000,
        }
    }
}

/// A price feed whose prices a test sets and clears. It can also be made to fail outright.
#[contract]
pub struct StubOracle;

#[contractimpl]
impl StubOracle {
    pub fn set_price(e: Env, asset: Address, price: i128) {
        let mut prices: Map<Address, i128> = e
            .storage()
            .instance()
            .get(&Key::Prices)
            .unwrap_or(Map::new(&e));
        prices.set(asset, price);
        e.storage().instance().set(&Key::Prices, &prices);
    }

    /// The feed then answers "no price" for the asset.
    pub fn clear_price(e: Env, asset: Address) {
        let mut prices: Map<Address, i128> = e
            .storage()
            .instance()
            .get(&Key::Prices)
            .unwrap_or(Map::new(&e));
        prices.remove(asset);
        e.storage().instance().set(&Key::Prices, &prices);
    }

    /// While set, every price read panics instead of answering.
    /// Makes the feed answer in a wrong shape (see `lastprice`); 0 is the normal shape.
    pub fn set_shape(e: Env, shape: u32) {
        e.storage().instance().set(&Key::Shape, &shape);
    }
    pub fn set_failing(e: Env, failing: bool) {
        e.storage().instance().set(&Key::Failing, &failing);
    }

    /// Sets the number of decimals the feed reports. A new feed reports 14, like Reflector.
    pub fn set_decimals(e: Env, decimals: u32) {
        e.storage().instance().set(&Key::Decimals, &decimals);
    }

    /// Makes `decimals` fail while `lastprice` still answers.
    pub fn set_decimals_failing(e: Env, failing: bool) {
        e.storage().instance().set(&Key::DecimalsFailing, &failing);
    }
    pub fn decimals(e: Env) -> u32 {
        Self::count(&e);
        if e.storage()
            .instance()
            .get(&Key::DecimalsFailing)
            .unwrap_or(false)
        {
            panic_with_error!(&e, StubError::Failing);
        }
        e.storage().instance().get(&Key::Decimals).unwrap_or(14)
    }

    /// How many times the feed was asked for its decimals or a price.
    pub fn reads(e: Env) -> u32 {
        e.storage().instance().get(&Key::Reads).unwrap_or(0)
    }

    fn count(e: &Env) {
        let reads: u32 = e.storage().instance().get(&Key::Reads).unwrap_or(0);
        e.storage().instance().set(&Key::Reads, &(reads + 1));
    }

    /// Stamps the asset's price with this time instead of the ledger's, to make it old.
    pub fn set_timestamp(e: Env, asset: Address, timestamp: u64) {
        let mut stamps: Map<Address, u64> = e
            .storage()
            .instance()
            .get(&Key::Timestamps)
            .unwrap_or(Map::new(&e));
        stamps.set(asset, timestamp);
        e.storage().instance().set(&Key::Timestamps, &stamps);
    }

    /// The assets that have a price, as Reflector lists the assets of a feed.
    pub fn assets(e: Env) -> Vec<FeedAsset> {
        let prices: Map<Address, i128> = e
            .storage()
            .instance()
            .get(&Key::Prices)
            .unwrap_or(Map::new(&e));
        let mut list = Vec::new(&e);
        for asset in prices.keys() {
            list.push_back(FeedAsset::Stellar(asset));
        }
        list
    }

    pub fn lastprice(e: Env, asset: FeedAsset) -> Val {
        Self::count(&e);
        if e.storage().instance().get(&Key::Failing).unwrap_or(false) {
            panic_with_error!(&e, StubError::Failing);
        }
        let FeedAsset::Stellar(asset) = asset else {
            return Val::VOID.into();
        };
        let prices: Map<Address, i128> = e
            .storage()
            .instance()
            .get(&Key::Prices)
            .unwrap_or(Map::new(&e));
        let stamps: Map<Address, u64> = e
            .storage()
            .instance()
            .get(&Key::Timestamps)
            .unwrap_or(Map::new(&e));
        let record = prices.get(asset.clone()).map(|price| FeedPrice {
            price,
            timestamp: stamps.get(asset).unwrap_or(e.ledger().timestamp()),
        });
        // a feed that answers in a shape a Reflector feed never would, to test that the policy
        // treats it as no price: 1 a bare number, 2 a record without a stamp, 3 a stamp that is
        // not a number
        let shape: u32 = e.storage().instance().get(&Key::Shape).unwrap_or(0);
        match (shape, record) {
            (1, _) => 7u32.into_val(&e),
            (2, Some(record)) => {
                let mut map = Map::<Symbol, Val>::new(&e);
                map.set(Symbol::new(&e, "price"), record.price.into_val(&e));
                map.into_val(&e)
            }
            (3, Some(record)) => {
                let mut map = Map::<Symbol, Val>::new(&e);
                map.set(Symbol::new(&e, "price"), record.price.into_val(&e));
                map.set(
                    Symbol::new(&e, "timestamp"),
                    Symbol::new(&e, "soon").into_val(&e),
                );
                map.into_val(&e)
            }
            (_, record) => record.into_val(&e),
        }
    }
}

/// A policy that accepts everything. A wallet whose default rule has this policy and no signers
/// accepts any call without a signature, which lets a test run the wallet's real authorization
/// check with a hand written authorization entry and nobody's key.
#[contract]
pub struct StubOpenPolicy;

#[contractimpl]
impl StubOpenPolicy {
    pub fn install(_e: Env, _params: Val, _context_rule: Val, _smart_account: Address) {}

    pub fn enforce(
        _e: Env,
        _context: Val,
        _authenticated_signers: Val,
        _context_rule: Val,
        _smart_account: Address,
    ) {
    }

    pub fn uninstall(_e: Env, _context_rule: Val, _smart_account: Address) {}
}
