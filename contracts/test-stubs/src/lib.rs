//! Test-only stand-ins for the contracts the exit policy reads. They answer the same calls as
//! Blend's pool factory, backstop and pool and as a Reflector style price feed, with values a test
//! can set. They are never listed in a deployment manifest.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, Address, Env, Map,
    Symbol, Vec,
};

#[contracttype]
#[derive(Clone)]
enum Key {
    Pools,
    Oracle,
    Reserves,
    Prices,
    Failing,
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
#[contracttype]
#[derive(Clone)]
pub struct Positions {
    pub collateral: Map<u32, i128>,
    pub liabilities: Map<u32, i128>,
    pub supply: Map<u32, i128>,
}

#[contracttype]
#[derive(Clone)]
pub struct Reserve {
    pub asset: Address,
    pub config: ReserveConfig,
    pub scalar: i128,
}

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

    pub fn get_reserve(e: Env, asset: Address) -> Reserve {
        let config: ReserveConfig = e
            .storage()
            .persistent()
            .get(&asset)
            .unwrap_or_else(|| panic_with_error!(&e, StubError::Unknown));
        Reserve {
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
    pub fn set_failing(e: Env, failing: bool) {
        e.storage().instance().set(&Key::Failing, &failing);
    }

    pub fn lastprice(e: Env, asset: FeedAsset) -> Option<FeedPrice> {
        if e.storage().instance().get(&Key::Failing).unwrap_or(false) {
            panic_with_error!(&e, StubError::Failing);
        }
        let FeedAsset::Stellar(asset) = asset else {
            return None;
        };
        let prices: Map<Address, i128> = e
            .storage()
            .instance()
            .get(&Key::Prices)
            .unwrap_or(Map::new(&e));
        prices.get(asset).map(|price| FeedPrice {
            price,
            timestamp: e.ledger().timestamp(),
        })
    }
}
