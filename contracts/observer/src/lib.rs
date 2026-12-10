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
        let (debt_value, price_decimals) = value_debt(&e, &pool, &asset, debt, scalar);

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

/// The debt at the pool's own prices, as Blend values it for a bad debt auction. Nothing is read when
/// there is no debt. A failing oracle gives `None`, never an error.
fn value_debt(
    e: &Env,
    pool: &Address,
    asset: &Address,
    debt: i128,
    scalar: i128,
) -> (Option<i128>, u32) {
    if debt <= 0 {
        return (Some(0), 0);
    }
    let value = (|| {
        let config: Val = soft(e, pool, "get_config", Vec::new(e))?;
        let oracle: Address = Address::try_from_val(
            e,
            &Map::<Symbol, Val>::try_from_val(e, &config)
                .ok()?
                .get(Symbol::new(e, "oracle"))?,
        )
        .ok()?;
        let decimals: u32 =
            u32::try_from_val(e, &soft(e, &oracle, "decimals", Vec::new(e))?).ok()?;
        let answer: Val = soft(
            e,
            &oracle,
            "lastprice",
            vec![e, FeedAsset::Stellar(asset.clone()).into_val(e)],
        )?;
        let record = Option::<Val>::try_from_val(e, &answer).ok()??;
        let price: i128 = i128::try_from_val(
            e,
            &Map::<Symbol, Val>::try_from_val(e, &record)
                .ok()?
                .get(Symbol::new(e, "price"))?,
        )
        .ok()?;
        Some((worth(price, debt, scalar)?, decimals))
    })();
    match value {
        Some((value, decimals)) => (Some(value), decimals),
        None => (None, 0),
    }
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
