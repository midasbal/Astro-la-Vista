//! Reads of the contracts around the policy. Each answer is read by field name, so the policy does
//! not depend on the order or the extra fields of Blend's and the account's records.
use crate::{
    alarm::{Cover, LossFact, PoolDebtFact},
    types::Error,
};
use soroban_sdk::{
    contracttype, panic_with_error, vec, Address, BytesN, Env, IntoVal, Map, String, Symbol,
    TryFromVal, Val, Vec,
};

/// How a feed names an asset. Only assets held on Stellar are priced here.
#[contracttype]
#[derive(Clone)]
pub enum FeedAsset {
    Stellar(Address),
    Other(Symbol),
}

/// An independent feed, the assets it lists and the decimals of its prices.
#[contracttype]
#[derive(Clone)]
pub struct Listed {
    pub feed: Address,
    pub decimals: u32,
    pub assets: Vec<FeedAsset>,
}

/// The account's own description of a rule type.
#[contracttype]
#[derive(Clone)]
pub enum RuleType {
    Default,
    CallContract(Address),
    CreateContract(BytesN<32>),
    CreateContractExternalRef(Address, String),
}

/// The parts of a context rule the policy checks.
pub struct Rule {
    pub id: u32,
    pub kind: RuleType,
    pub has_signers: bool,
    pub has_expiry: bool,
}

/// One reserve of the pool with the risk settings the policy uses.
#[contracttype]
#[derive(Clone)]
pub struct ReserveInfo {
    pub asset: Address,
    pub c_factor: u32,
    pub l_factor: u32,
    pub index: u32,
}

fn field<T: TryFromVal<Env, Val>>(e: &Env, record: &Val, name: &str, error: Error) -> T {
    let map: Map<Symbol, Val> =
        Map::try_from_val(e, record).unwrap_or_else(|_| panic_with_error!(e, error));
    let value = map
        .get(Symbol::new(e, name))
        .unwrap_or_else(|| panic_with_error!(e, error));
    T::try_from_val(e, &value).unwrap_or_else(|_| panic_with_error!(e, error))
}

/// Only the id, so that removing the arming never depends on the rest of the record.
pub fn rule_id(e: &Env, context_rule: &Val) -> u32 {
    field(e, context_rule, "id", Error::BadRule)
}

pub fn parse_rule(e: &Env, context_rule: &Val) -> Rule {
    let signers: Vec<Val> = field(e, context_rule, "signers", Error::BadRule);
    let valid_until: Option<u32> = field(e, context_rule, "valid_until", Error::BadRule);
    Rule {
        id: field(e, context_rule, "id", Error::BadRule),
        kind: field(e, context_rule, "context_type", Error::BadRule),
        has_signers: !signers.is_empty(),
        has_expiry: valid_until.is_some(),
    }
}

pub fn is_pool(e: &Env, factory: &Address, pool: &Address) -> bool {
    e.invoke_contract(
        factory,
        &Symbol::new(e, "is_pool"),
        vec![e, pool.into_val(e)],
    )
}

pub fn pool_oracle(e: &Env, pool: &Address) -> Address {
    let config: Val = e.invoke_contract(pool, &Symbol::new(e, "get_config"), Vec::new(e));
    field(e, &config, "oracle", Error::BadParams)
}

pub fn reserve_list(e: &Env, pool: &Address) -> Vec<Address> {
    e.invoke_contract(pool, &Symbol::new(e, "get_reserve_list"), Vec::new(e))
}

pub fn reserve_info(e: &Env, pool: &Address, asset: &Address) -> ReserveInfo {
    let record: Val = e.invoke_contract(
        pool,
        &Symbol::new(e, "get_reserve"),
        vec![e, asset.into_val(e)],
    );
    let config: Val = field(e, &record, "config", Error::BadParams);
    ReserveInfo {
        asset: asset.clone(),
        c_factor: field(e, &config, "c_factor", Error::BadParams),
        l_factor: field(e, &config, "l_factor", Error::BadParams),
        index: field(e, &config, "index", Error::BadParams),
    }
}

/// The wallet's plain (non-collateral) supply by reserve index. Collateral and debt are separate
/// records of the pool and do not count. Only readable while arming: the pool is on the call stack
/// during an exit.
pub fn plain_supply(e: &Env, pool: &Address, account: &Address) -> Map<u32, i128> {
    let positions: Val = e.invoke_contract(
        pool,
        &Symbol::new(e, "get_positions"),
        vec![e, account.into_val(e)],
    );
    field(e, &positions, "supply", Error::BadParams)
}

/// A call whose contract error, or whose answer in an unexpected shape, is `None` instead of an error.
/// For readings that may only ever add to an alarm. It does not cover what the host treats as not
/// recoverable: running out of budget, or an entry outside the footprint, which includes an entry
/// that has expired and not been restored. Those fail the whole call, so the observer's records must
/// be kept alive by observing, and a keeper retries on a footprint error.
fn soft_call<T: TryFromVal<Env, Val>>(
    e: &Env,
    contract: &Address,
    function: &str,
    args: Vec<Val>,
) -> Option<T> {
    let answer = e
        .try_invoke_contract::<Val, soroban_sdk::Error>(contract, &Symbol::new(e, function), args)
        .ok()?
        .ok()?;
    T::try_from_val(e, &answer).ok()
}

fn soft_field<T: TryFromVal<Env, Val>>(e: &Env, record: &Val, name: &str) -> Option<T> {
    let map = Map::<Symbol, Val>::try_from_val(e, record).ok()?;
    T::try_from_val(e, &map.get(Symbol::new(e, name))?).ok()
}

/// What the pool's oracle answers for an asset: its latest price and the time it is stamped, in seconds.
/// Read with a soft call, so that an oracle that fails is a reading and not an error.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PoolPrice {
    /// The call failed, or the answer is not a record with a price and a timestamp.
    Failed,
    /// The oracle answered that it has no price for the asset.
    Missing,
    Priced {
        price: i128,
        timestamp: u64,
    },
}

/// The pool's oracle's latest price record for the asset. Never fails the transaction for a contract
/// error or a wrong shape; what the host does not let a contract recover from (running out of budget,
/// an entry outside the footprint) still does, as for every soft read.
pub fn pool_price(e: &Env, oracle: &Address, asset: &Address) -> PoolPrice {
    let args = vec![e, FeedAsset::Stellar(asset.clone()).into_val(e)];
    let Some(answer) = soft_call::<Option<Val>>(e, oracle, "lastprice", args) else {
        return PoolPrice::Failed;
    };
    let Some(record) = answer else {
        return PoolPrice::Missing;
    };
    match (
        soft_field(e, &record, "price"),
        soft_field(e, &record, "timestamp"),
    ) {
        (Some(price), Some(timestamp)) => PoolPrice::Priced { price, timestamp },
        _ => PoolPrice::Failed,
    }
}

/// An independent feed with its listing and decimals, or `None` when it cannot be read.
pub fn listed(e: &Env, feed: &Address) -> Option<Listed> {
    Some(Listed {
        feed: feed.clone(),
        decimals: soft_call(e, feed, "decimals", Vec::new(e))?,
        assets: soft_call(e, feed, "assets", Vec::new(e))?,
    })
}

/// The latest price of an asset on an independent feed and its timestamp in seconds.
pub fn reference_price(e: &Env, feed: &Address, asset: &Address) -> Option<(i128, u64)> {
    let record: Option<Val> = soft_call(
        e,
        feed,
        "lastprice",
        vec![e, FeedAsset::Stellar(asset.clone()).into_val(e)],
    )?;
    let record = record?;
    Some((
        soft_field(e, &record, "price")?,
        soft_field(e, &record, "timestamp")?,
    ))
}

/// Has the observer record the pool's share rate for the asset and its bad debt now. The observer
/// reads both from the pool, so this is only possible while the pool is not on the call stack.
pub fn observe(e: &Env, observer: &Address, pool: &Address, asset: &Address) {
    e.invoke_contract::<()>(
        observer,
        &Symbol::new(e, "observe"),
        vec![e, pool.into_val(e), asset.into_val(e)],
    );
}

/// What the observer holds for a reserve, if it can be read.
pub fn observed_loss(
    e: &Env,
    observer: &Address,
    pool: &Address,
    asset: &Address,
) -> Option<LossFact> {
    let record: Option<Val> = soft_call(
        e,
        observer,
        "reading",
        vec![e, pool.into_val(e), asset.into_val(e)],
    )?;
    let record = record?;
    Some(LossFact {
        high: soft_field(e, &record, "high")?,
        latest: soft_field(e, &record, "latest")?,
        ledger: soft_field(e, &record, "ledger")?,
        loss_ledger: soft_field(e, &record, "loss_ledger")?,
        loss_before: soft_field(e, &record, "loss_before")?,
        loss_after: soft_field(e, &record, "loss_after")?,
        debt: soft_field(e, &record, "debt")?,
        supply: soft_field(e, &record, "supply")?,
        debt_value: soft_field(e, &record, "debt_value")?,
        price_decimals: soft_field(e, &record, "price_decimals")?,
    })
}

/// What the observer holds of the backstop's debt in all of a pool's reserves, if it can be read.
pub fn observed_pool_debt(e: &Env, observer: &Address, pool: &Address) -> Option<PoolDebtFact> {
    let record: Option<Val> = soft_call(e, observer, "pool_debt", vec![e, pool.into_val(e)])?;
    let record = record?;
    Some(PoolDebtFact {
        ledger: soft_field(e, &record, "ledger")?,
        value: soft_field(e, &record, "value")?,
        price_decimals: soft_field(e, &record, "price_decimals")?,
        complete: soft_field(e, &record, "complete")?,
    })
}

/// The decimals a price feed reports now, if it answers. For the pool's own feed and for an
/// independent one alike.
pub fn feed_decimals(e: &Env, feed: &Address) -> Option<u32> {
    soft_call(e, feed, "decimals", Vec::new(e))
}

pub fn cover(e: &Env, backstop: &Address, pool: &Address) -> Cover {
    let data: Val = e.invoke_contract(
        backstop,
        &Symbol::new(e, "pool_data"),
        vec![e, pool.into_val(e)],
    );
    Cover {
        queued_pct: field(e, &data, "q4w_pct", Error::BadParams),
        tokens: field(e, &data, "tokens", Error::BadParams),
        blnd: field(e, &data, "blnd", Error::BadParams),
        usdc: field(e, &data, "usdc", Error::BadParams),
        spot_price: field(e, &data, "token_spot_price", Error::BadParams),
    }
}
