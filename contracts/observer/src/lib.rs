//! Records what a Blend pool shows about its suppliers' losses.
//!
//! The exit policy runs while the pool is on the call stack and cannot call the pool, so it reads
//! these records instead. Anyone may call `observe`. It takes nothing from the caller: the pool
//! and the asset only name what to read, and every value comes from the pool itself, which must be
//! one the pinned factory deployed.
//!
//! Per reserve it keeps one record:
//! - the share rate (`b_rate`), which only falls when the pool defaults on debt. A fall of more than
//!   one basis point below the highest rate seen is a loss event: the ledger of the observation and
//!   the rate before and after are kept, and the high starts again from the lower rate. The last
//!   loss is a permanent fact, so a wallet armed before it can always tell;
//! - the debt the backstop holds in the reserve and the reserve's total supply, both in the
//!   reserve's own asset, as of the same observation, and the debt valued at the pool's own oracle,
//!   so that the reader can tell whether the debt matters and what Blend's auction for it would cost
//!   the backstop. The price is read softly: a pool whose oracle fails is still observed.
//!
//! Per pool it keeps one more record: the value, at the pool's own oracle, of the debt the backstop
//! holds in EVERY reserve of the pool, as of the latest observation of any of its reserves, and
//! whether every reserve that has debt could be valued. Blend's default takes the backstop's
//! liabilities in all reserves at once, and its auctions take them in turn (one auction may take only
//! some of them), so this is the debt a default would write off and an upper bound for one auction.
//! Reserves where the backstop holds no debt are not read at all.
//!
//! The contract has no administrator and cannot be upgraded.
#![no_std]

#[cfg(kani)]
mod proofs;
#[cfg(test)]
extern crate std;
#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, vec, Address, Env,
    IntoVal, Map, Symbol, TryFromVal, Val, Vec,
};

const DAY: u32 = 17_280;
/// Basis points in one whole.
const BPS: i128 = 10_000;
/// A share rate has to fall by more than this many basis points of its high to count as a loss.
pub const LOSS_TOLERANCE_BPS: i128 = 1;
/// Blend's rates have twelve decimals.
const RATE_SCALE: i128 = 1_000_000_000_000;
/// Entries are renewed to this many days when fewer than the threshold's days are left.
const TTL_THRESHOLD_DAYS: u32 = 15;
const TTL_EXTEND_DAYS: u32 = 45;
/// At most this many reserves besides the observed one are valued for the pool record. Arming
/// observes up to four reserves in one transaction, and the observer must never be kept from
/// recording a loss by the cost of valuing debt: each reserve with debt costs about 4 million
/// instructions, so eight others make an observation about 45 million and an arming about 220
/// million of the network's 400 million. A pool with more reserves in debt than that has the rest
/// left out, and the record says it is not complete.
pub const MAX_OTHER_RESERVES: u32 = 8;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The pool is not one the factory deployed.
    NotPool = 1,
    /// The pool answered in a shape the observer does not read.
    Unreadable = 2,
}

/// What was seen of one reserve, with the ledger of the latest observation.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reading {
    /// The highest share rate seen since the last loss, and the latest one.
    pub high: i128,
    pub latest: i128,
    /// The ledger of the latest observation, which dates every field below that is not a loss.
    pub ledger: u32,
    /// The ledger at which the last loss was observed, 0 when none was, and the rates around it.
    pub loss_ledger: u32,
    pub loss_before: i128,
    pub loss_after: i128,
    /// What the backstop owes in this reserve, and the reserve's whole supply, in the asset's units.
    pub debt: i128,
    pub supply: i128,
    /// The debt at the pool's prices (`price x debt / scalar`, rounded down as Blend does), 0 when
    /// there is no debt, `None` when there is debt and no price could be had; and the decimals of
    /// those prices.
    pub debt_value: Option<i128>,
    pub price_decimals: u32,
}

/// What the backstop owes in all the reserves of a pool, valued at the pool's own oracle.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PoolDebt {
    /// The ledger of the observation that wrote this.
    pub ledger: u32,
    /// The sum of the values of the debts, in the oracle's decimals, rounded down per reserve as
    /// Blend does. A reserve that could not be valued adds nothing, so this is a lower bound.
    pub value: i128,
    pub price_decimals: u32,
    /// Whether every reserve in which the backstop has debt was valued.
    pub complete: bool,
}

/// How a price feed names an asset. Only assets held on Stellar are priced here.
#[contracttype]
#[derive(Clone)]
enum FeedAsset {
    Stellar(Address),
}

/// Where the contract keeps its records.
#[contracttype]
#[derive(Clone)]
pub enum Key {
    Factory,
    Backstop,
    Reading(Address, Address),
    PoolDebt(Address),
}

#[contract]
pub struct Observer;

#[contractimpl]
impl Observer {
    /// Fixes the factory that vouches for pools and the backstop whose bad debt is read.
    pub fn __constructor(e: Env, factory: Address, backstop: Address) {
        e.storage().instance().set(&Key::Factory, &factory);
        e.storage().instance().set(&Key::Backstop, &backstop);
    }

    /// Records what the pool shows for `asset`: its share rate, a loss if the rate has fallen, what
    /// the backstop owes in it, and its supply. Panics when the pool is not one of the factory's, or
    /// the asset is not one of its reserves.
    pub fn observe(e: Env, pool: Address, asset: Address) {
        let (factory, backstop) = config(&e);
        let is_pool: bool = e.invoke_contract(
            &factory,
            &Symbol::new(&e, "is_pool"),
            vec![&e, pool.clone().into_val(&e)],
        );
        if !is_pool {
            panic_with_error!(&e, Error::NotPool);
        }
        let ledger = e.ledger().sequence();

        let reserve: Val = e.invoke_contract(
            &pool,
            &Symbol::new(&e, "get_reserve"),
            vec![&e, asset.clone().into_val(&e)],
        );
        let config_record: Val = field(&e, &reserve, "config");
        let index: u32 = field(&e, &config_record, "index");
        let data: Val = field(&e, &reserve, "data");
        let rate: i128 = field(&e, &data, "b_rate");
        let supply = tokens_floor(field(&e, &data, "b_supply"), rate)
            .unwrap_or_else(|| panic_with_error!(&e, Error::Unreadable));

        let positions: Val = e.invoke_contract(
            &pool,
            &Symbol::new(&e, "get_positions"),
            vec![&e, backstop.into_val(&e)],
        );
        let liabilities: Map<u32, i128> = field(&e, &positions, "liabilities");
        let debt = tokens_ceil(
            liabilities.get(index).unwrap_or(0),
            field(&e, &data, "d_rate"),
        )
        .unwrap_or_else(|| panic_with_error!(&e, Error::Unreadable));

        let scalar: i128 = field(&e, &reserve, "scalar");
        // The oracle is read only when the backstop owes something somewhere in the pool.
        let oracle = if liabilities.iter().any(|(_, shares)| shares > 0) {
            oracle_of(&e, &pool)
        } else {
            None
        };
        let (debt_value, price_decimals) = value_debt(&e, oracle.as_ref(), &asset, debt, scalar);
        let pool_debt = pool_debt(
            &e,
            &pool,
            oracle.as_ref(),
            &liabilities,
            (index, debt_value),
            ledger,
        );
        let pool_key = Key::PoolDebt(pool.clone());
        e.storage().persistent().set(&pool_key, &pool_debt);
        renew(&e, &pool_key);

        let key = Key::Reading(pool, asset);
        let before = e.storage().persistent().get::<_, Reading>(&key);
        let mut reading = Reading {
            high: rate,
            latest: rate,
            ledger,
            loss_ledger: 0,
            loss_before: 0,
            loss_after: 0,
            debt,
            supply,
            debt_value,
            price_decimals,
        };
        if let Some(before) = before {
            reading.loss_ledger = before.loss_ledger;
            reading.loss_before = before.loss_before;
            reading.loss_after = before.loss_after;
            if fell(before.high, rate) {
                // a loss: remembered for good, and the next one is measured from here
                reading.loss_ledger = ledger;
                reading.loss_before = before.high;
                reading.loss_after = rate;
            } else {
                reading.high = before.high.max(rate);
            }
        }
        e.storage().persistent().set(&key, &reading);
        renew(&e, &key);

        // The instance and the code are shared by every caller; whoever observes keeps them alive.
        let extend_to = (TTL_EXTEND_DAYS * DAY).min(e.storage().max_ttl());
        e.storage()
            .instance()
            .extend_ttl((TTL_THRESHOLD_DAYS * DAY).min(extend_to), extend_to);
    }

    /// What was last observed for one reserve, if it ever was.
    pub fn reading(e: Env, pool: Address, asset: Address) -> Option<Reading> {
        e.storage().persistent().get(&Key::Reading(pool, asset))
    }

    /// What the backstop owed in all of a pool's reserves at the latest observation of the pool.
    pub fn pool_debt(e: Env, pool: Address) -> Option<PoolDebt> {
        e.storage().persistent().get(&Key::PoolDebt(pool))
    }

    /// The factory and the backstop this observer trusts.
    pub fn config(e: Env) -> (Address, Address) {
        config(&e)
    }
}

/// Whether the latest share rate is more than the tolerance below the highest one seen. Rates that
/// cannot be compared without overflow never count.
pub fn fell(high: i128, latest: i128) -> bool {
    if high <= 0 || latest < 0 {
        return false;
    }
    match (
        latest.checked_mul(BPS),
        high.checked_mul(BPS - LOSS_TOLERANCE_BPS),
    ) {
        (Some(latest), Some(high)) => latest < high,
        _ => false,
    }
}

/// Shares at a rate with twelve decimals, in the asset's units, rounded down as Blend does for
/// supply. A product too large to hold is capped, which only makes a supply look larger. `None` for
/// a negative share count or rate.
pub fn tokens_floor(shares: i128, rate: i128) -> Option<i128> {
    if shares < 0 || rate < 0 {
        return None;
    }
    Some(shares.saturating_mul(rate) / RATE_SCALE)
}

/// Shares at a rate with twelve decimals, in the asset's units, rounded up as Blend does for debt.
/// A product too large to hold is capped, which only makes a debt look larger. `None` for a
/// negative share count or rate.
pub fn tokens_ceil(shares: i128, rate: i128) -> Option<i128> {
    if shares < 0 || rate < 0 {
        return None;
    }
    let product = shares.saturating_mul(rate);
    Some(product / RATE_SCALE + i128::from(product % RATE_SCALE != 0))
}

/// The pool's oracle and the decimals of its prices, if they can be read. A failing pool or oracle
/// gives `None`, never an error.
fn oracle_of(e: &Env, pool: &Address) -> Option<(Address, u32)> {
    let config: Val = soft(e, pool, "get_config", Vec::new(e))?;
    let oracle: Address = Address::try_from_val(
        e,
        &Map::<Symbol, Val>::try_from_val(e, &config)
            .ok()?
            .get(Symbol::new(e, "oracle"))?,
    )
    .ok()?;
    let decimals: u32 = u32::try_from_val(e, &soft(e, &oracle, "decimals", Vec::new(e))?).ok()?;
    Some((oracle, decimals))
}

/// The oracle's latest price of an asset, if it has one.
fn price_of(e: &Env, oracle: &Address, asset: &Address) -> Option<i128> {
    let answer: Val = soft(
        e,
        oracle,
        "lastprice",
        vec![e, FeedAsset::Stellar(asset.clone()).into_val(e)],
    )?;
    let record = Option::<Val>::try_from_val(e, &answer).ok()??;
    soft_field(e, &record, "price")
}

/// The debt at the pool's own prices, as Blend values it for a bad debt auction, and the decimals of
/// those prices. Nothing is read when there is no debt. No oracle or no price gives `None`.
fn value_debt(
    e: &Env,
    oracle: Option<&(Address, u32)>,
    asset: &Address,
    debt: i128,
    scalar: i128,
) -> (Option<i128>, u32) {
    if debt <= 0 {
        return (Some(0), 0);
    }
    let Some((oracle, decimals)) = oracle else {
        return (None, 0);
    };
    match price_of(e, oracle, asset).and_then(|price| worth(price, debt, scalar)) {
        Some(value) => (Some(value), *decimals),
        None => (None, 0),
    }
}

/// The value of what the backstop owes in every reserve of the pool. `own` is the reserve being
/// observed, already valued. The others with debt are looked up in the pool's reserve list and valued
/// the same way; one that cannot be found or priced adds nothing and marks the total incomplete.
fn pool_debt(
    e: &Env,
    pool: &Address,
    oracle: Option<&(Address, u32)>,
    liabilities: &Map<u32, i128>,
    own: (u32, Option<i128>),
    ledger: u32,
) -> PoolDebt {
    let mut total = PoolDebt {
        ledger,
        value: 0,
        price_decimals: oracle.map_or(0, |(_, decimals)| *decimals),
        complete: true,
    };
    let mut list: Option<Option<Vec<Address>>> = None;
    let mut others = 0;
    for (index, shares) in liabilities.iter() {
        if shares <= 0 {
            continue;
        }
        let value = if index == own.0 {
            own.1
        } else if others >= MAX_OTHER_RESERVES {
            None
        } else {
            others += 1;
            let list = list.get_or_insert_with(|| {
                soft(e, pool, "get_reserve_list", Vec::new(e))
                    .and_then(|list| Vec::<Address>::try_from_val(e, &list).ok())
            });
            other_value(e, pool, oracle, list.as_ref(), index, shares)
        };
        match value {
            Some(value) => total.value = total.value.saturating_add(value),
            None => total.complete = false,
        }
    }
    total
}

/// The value of the debt in the reserve at `index`, by the pool's reserve list. `None` when anything
/// needed cannot be had, or the reserve does not report the index it was found at.
fn other_value(
    e: &Env,
    pool: &Address,
    oracle: Option<&(Address, u32)>,
    list: Option<&Vec<Address>>,
    index: u32,
    shares: i128,
) -> Option<i128> {
    let (oracle, _) = oracle?;
    let asset = list?.get(index)?;
    let reserve: Val = soft(e, pool, "get_reserve", vec![e, asset.clone().into_val(e)])?;
    let config: Val = soft_field(e, &reserve, "config")?;
    if soft_field::<u32>(e, &config, "index")? != index {
        return None;
    }
    let data: Val = soft_field(e, &reserve, "data")?;
    let debt = tokens_ceil(shares, soft_field(e, &data, "d_rate")?)?;
    worth(
        price_of(e, oracle, &asset)?,
        debt,
        soft_field(e, &reserve, "scalar")?,
    )
}

/// Reads one field of a record by name, `None` when it is not there or not of the expected type.
fn soft_field<T: TryFromVal<Env, Val>>(e: &Env, record: &Val, name: &str) -> Option<T> {
    let map = Map::<Symbol, Val>::try_from_val(e, record).ok()?;
    T::try_from_val(e, &map.get(Symbol::new(e, name))?).ok()
}

/// The value of `debt` units of an asset at `price`, in the oracle's decimals, rounded down.
pub fn worth(price: i128, debt: i128, scalar: i128) -> Option<i128> {
    if price <= 0 || debt < 0 || scalar <= 0 {
        return None;
    }
    Some(price.checked_mul(debt)? / scalar)
}

/// A call whose failure is `None` instead of an error.
fn soft(e: &Env, contract: &Address, function: &str, args: Vec<Val>) -> Option<Val> {
    e.try_invoke_contract::<Val, soroban_sdk::Error>(contract, &Symbol::new(e, function), args)
        .ok()?
        .ok()
}

fn config(e: &Env) -> (Address, Address) {
    (
        e.storage().instance().get(&Key::Factory).unwrap(),
        e.storage().instance().get(&Key::Backstop).unwrap(),
    )
}

/// Reads one field of a record by name, so the observer does not depend on the order or the extra
/// fields of Blend's records.
fn field<T: TryFromVal<Env, Val>>(e: &Env, record: &Val, name: &str) -> T {
    let map: Map<Symbol, Val> =
        Map::try_from_val(e, record).unwrap_or_else(|_| panic_with_error!(e, Error::Unreadable));
    let value = map
        .get(Symbol::new(e, name))
        .unwrap_or_else(|| panic_with_error!(e, Error::Unreadable));
    T::try_from_val(e, &value).unwrap_or_else(|_| panic_with_error!(e, Error::Unreadable))
}

fn renew(e: &Env, key: &Key) {
    let extend_to = (TTL_EXTEND_DAYS * DAY).min(e.storage().max_ttl());
    let threshold = (TTL_THRESHOLD_DAYS * DAY).min(extend_to);
    e.storage()
        .persistent()
        .extend_ttl(key, threshold, extend_to);
}
