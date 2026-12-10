//! Reads of the contracts around the policy. Each answer is read by field name, so the policy does
//! not depend on the order or the extra fields of Blend's and the account's records.
use crate::{alarm::Cover, types::Error};
use soroban_sdk::{
    contracttype, panic_with_error, vec, Address, BytesN, Env, IntoVal, Map, String, Symbol,
    TryFromVal, Val, Vec,
};

/// How the feed names an asset. Only assets held on Stellar are priced here.
#[contracttype]
#[derive(Clone)]
enum FeedAsset {
    Stellar(Address),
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

/// The oracle's latest price for the asset, or `None` when it has none. A call that fails fails
/// the whole transaction: it is not an alarm.
pub fn last_price(e: &Env, oracle: &Address, asset: &Address) -> Option<i128> {
    let answer: Option<Val> = e.invoke_contract(
        oracle,
        &Symbol::new(e, "lastprice"),
        vec![e, FeedAsset::Stellar(asset.clone()).into_val(e)],
    );
    answer.map(|record| field(e, &record, "price", Error::BadParams))
}

/// The oracle's latest price for the asset for a view that must not fail where an exit would not:
/// a feed that fails, or answers in an unexpected shape, reads as no price. Never used to decide.
pub fn peek_price(e: &Env, oracle: &Address, asset: &Address) -> Option<i128> {
    let answer = e.try_invoke_contract::<Option<Val>, soroban_sdk::Error>(
        oracle,
        &Symbol::new(e, "lastprice"),
        vec![e, FeedAsset::Stellar(asset.clone()).into_val(e)],
    );
    let record = answer.ok()?.ok()??;
    let map = Map::<Symbol, Val>::try_from_val(e, &record).ok()?;
    i128::try_from_val(e, &map.get(Symbol::new(e, "price"))?).ok()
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
    }
}
