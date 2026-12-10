//! The exit rule of an Astro la Vista wallet.
//!
//! A smart account installs this policy on a rule that matches calls to one Blend pool and has no
//! signers. The rule then accepts a `submit` that withdraws the wallet's own non-collateral supply
//! (Blend request type 1) to the wallet itself, signed by nobody, but only while the chain shows danger: the pool's price feed has no
//! price for a watched asset, a price has left its band, or the pool's first-loss cover is leaving.
//! The policy has no administrator and cannot be upgraded.
#![no_std]

mod alarm;
mod chain;
mod types;

#[cfg(test)]
extern crate std;
#[cfg(test)]
mod test;

use alarm::{Level, Reason};
use soroban_sdk::{
    auth::Context, contract, contractevent, contractimpl, panic_with_error, symbol_short, Address,
    Env, TryFromVal, Val, Vec,
};
use types::{Armed, Error, Key, Params, Request, Watch};

/// Pools with more reserves than this are refused, which bounds the cost of arming and of every check.
const MAX_RESERVES: u32 = 16;
/// The only request type of Blend's `submit` an exit may use: withdrawing non-collateral supply. That
/// supply earns interest but is outside the health check, so whoever picks the amount cannot move the
/// wallet toward liquidation, and a partial amount works when the pool has little free liquidity.
/// Collateral (types 2 and 3) is never touched by an exit.
const WITHDRAW: u32 = 1;
const DAY: u32 = 17_280;
/// An arming is renewed on use when fewer than the threshold's days are left, to the extension's days.
const TTL_THRESHOLD_DAYS: u32 = 15;
const TTL_EXTEND_DAYS: u32 = 45;

#[contractevent(topics = ["armed"])]
struct ArmedEvent {
    #[topic]
    account: Address,
    #[topic]
    rule: u32,
    pool: Address,
    level: u32,
}

#[contractevent(topics = ["exit"])]
struct ExitEvent {
    #[topic]
    account: Address,
    #[topic]
    rule: u32,
    reason: u32,
}

#[contract]
pub struct ExitPolicy;

#[contractimpl]
impl ExitPolicy {
    /// Fixes the factory that vouches for pools and the backstop that holds their first-loss cover.
    pub fn __constructor(e: Env, factory: Address, backstop: Address) {
        e.storage().instance().set(&Key::Factory, &factory);
        e.storage().instance().set(&Key::Backstop, &backstop);
    }

    /// Arms a rule. Called by the wallet when the policy is added to a rule.
    pub fn install(e: Env, install_params: Params, context_rule: Val, smart_account: Address) {
        smart_account.require_auth();
        let rule = chain::parse_rule(&e, &context_rule);
        match rule.kind {
            chain::RuleType::CallContract(target)
                if target == install_params.pool && !rule.has_signers && !rule.has_expiry => {}
            _ => panic_with_error!(&e, Error::BadRule),
        }
        let level = Level::from_u32(install_params.level)
            .unwrap_or_else(|| panic_with_error!(&e, Error::BadParams));
        if !chain::is_pool(&e, &factory(&e), &install_params.pool) {
            panic_with_error!(&e, Error::NotPool);
        }

        // The pool is not on the call stack while arming, so it can be read here.
        let pool = &install_params.pool;
        let oracle = chain::pool_oracle(&e, pool);
        let list = chain::reserve_list(&e, pool);
        if list.len() > MAX_RESERVES {
            panic_with_error!(&e, Error::BadParams);
        }
        let mut reserves: Vec<chain::ReserveInfo> = Vec::new(&e);
        for asset in list.iter() {
            reserves.push_back(chain::reserve_info(&e, pool, &asset));
        }
        // The wallet must really hold plain supply of the asset it names.
        let supply = chain::plain_supply(&e, pool, &smart_account);
        let held = |reserve: &chain::ReserveInfo| supply.get(reserve.index).unwrap_or(0) > 0;
        let supplied = reserves
            .iter()
            .find(|reserve| reserve.asset == install_params.supplied)
            .unwrap_or_else(|| panic_with_error!(&e, Error::BadParams));
        if !held(&supplied) {
            panic_with_error!(&e, Error::NotSupplied);
        }
        // The bands follow the most cautious liability factor among everything the wallet holds, so
        // naming a reserve it holds only a crumb of cannot widen them.
        let supplied_l_factor = reserves
            .iter()
            .filter(|reserve| held(reserve))
            .map(|reserve| reserve.l_factor)
            .max()
            .unwrap_or(supplied.l_factor);
        let highest_c = reserves
            .iter()
            .map(|reserve| reserve.c_factor)
            .max()
            .unwrap_or(0);

        let mut watch = Vec::new(&e);
        for reserve in reserves.iter() {
            let (asset, c_factor) = (reserve.asset, reserve.c_factor);
            let is_supplied = asset == install_params.supplied;
            if c_factor == 0 && !is_supplied {
                continue;
            }
            // the supplied asset is judged by the pool's best collateral factor
            let c_factor = if is_supplied { highest_c } else { c_factor };
            let band = alarm::band(c_factor, supplied_l_factor, level)
                .unwrap_or_else(|| panic_with_error!(&e, Error::BadParams));
            let anchor = chain::last_price(&e, &oracle, &asset)
                .filter(|price| alarm::usable(*price))
                .unwrap_or_else(|| panic_with_error!(&e, Error::NoPrice));
            watch.push_back(Watch {
                asset,
                anchor,
                up_bps: band.up_bps,
                down_bps: band.down_bps,
            });
        }

        let cover = chain::cover(&e, &backstop(&e), pool);
        let armed = Armed {
            pool: install_params.pool.clone(),
            oracle,
            level: install_params.level,
            armed_ledger: e.ledger().sequence(),
            tokens_anchor: cover.tokens,
            watch,
        };
        let key = Key::Armed(smart_account.clone(), rule.id);
        e.storage().persistent().set(&key, &armed);
        keep_alive(&e, &key);
        ArmedEvent {
            account: smart_account,
            rule: rule.id,
            pool: install_params.pool,
            level: install_params.level,
        }
        .publish(&e);
    }

    /// Called by the wallet for every authorization that uses this rule. Panics unless the call is
    /// a withdrawal of the wallet's own position to the wallet, and the alarm is on.
    pub fn enforce(
        e: Env,
        context: Context,
        _authenticated_signers: Val,
        context_rule: Val,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        let rule = chain::parse_rule(&e, &context_rule);
        let armed = load(&e, &smart_account, rule.id);

        let Context::Contract(call) = context else {
            panic_with_error!(&e, Error::NotExit)
        };
        if call.contract != armed.pool
            || call.fn_name != symbol_short!("submit")
            || call.args.len() != 4
        {
            panic_with_error!(&e, Error::NotExit);
        }
        for position in 0..3 {
            let party = Address::try_from_val(&e, &call.args.get_unchecked(position))
                .unwrap_or_else(|_| panic_with_error!(&e, Error::NotExit));
            if party != smart_account {
                panic_with_error!(&e, Error::WrongTarget);
            }
        }
        let requests = Vec::<Request>::try_from_val(&e, &call.args.get_unchecked(3))
            .unwrap_or_else(|_| panic_with_error!(&e, Error::NotExit));
        if requests.is_empty() {
            panic_with_error!(&e, Error::NotExit);
        }
        for request in requests.iter() {
            if request.request_type != WITHDRAW || request.amount <= 0 {
                panic_with_error!(&e, Error::NotExit);
            }
        }

        let reason = evaluate(&e, &armed);
        if reason == Reason::Quiet {
            panic_with_error!(&e, Error::NoAlarm);
        }
        keep_alive(&e, &Key::Armed(smart_account.clone(), rule.id));
        ExitEvent {
            account: smart_account,
            rule: rule.id,
            reason: reason as u32,
        }
        .publish(&e);
    }

    /// Forgets the arming. Called by the wallet when the rule or the policy is removed.
    pub fn uninstall(e: Env, context_rule: Val, smart_account: Address) {
        smart_account.require_auth();
        let id = chain::rule_id(&e, &context_rule);
        e.storage()
            .persistent()
            .remove(&Key::Armed(smart_account, id));
    }

    /// Why an exit is allowed right now: 0 quiet, 2 backstop leaving, 3 no price, 4 outside the band.
    pub fn alarm(e: Env, account: Address, rule: u32) -> u32 {
        evaluate(&e, &load(&e, &account, rule)) as u32
    }

    /// What was recorded when the rule was armed.
    pub fn armed(e: Env, account: Address, rule: u32) -> Armed {
        load(&e, &account, rule)
    }

    /// The factory and the backstop this policy trusts.
    pub fn config(e: Env) -> (Address, Address) {
        (factory(&e), backstop(&e))
    }
}

fn factory(e: &Env) -> Address {
    e.storage().instance().get(&Key::Factory).unwrap()
}

fn backstop(e: &Env) -> Address {
    e.storage().instance().get(&Key::Backstop).unwrap()
}

fn load(e: &Env, account: &Address, rule: u32) -> Armed {
    e.storage()
        .persistent()
        .get(&Key::Armed(account.clone(), rule))
        .unwrap_or_else(|| panic_with_error!(e, Error::NotInstalled))
}

/// Reads the alarm in a fixed order: cover first, then each watched asset in the order recorded.
fn evaluate(e: &Env, armed: &Armed) -> Reason {
    let cover = chain::cover(e, &backstop(e), &armed.pool);
    if alarm::cover_leaving(cover.queued_pct, cover.tokens, armed.tokens_anchor) {
        return Reason::Backstop;
    }
    for watch in armed.watch.iter() {
        let price =
            chain::last_price(e, &armed.oracle, &watch.asset).filter(|price| alarm::usable(*price));
        let Some(price) = price else {
            return Reason::NoPrice;
        };
        let band = alarm::Band {
            up_bps: watch.up_bps,
            down_bps: watch.down_bps,
        };
        if alarm::outside(watch.anchor, price, band) {
            return Reason::OutsideBand;
        }
    }
    Reason::Quiet
}

/// Keeps one wallet's arming from expiring while the wallet is in use. The policy's own instance and
/// code are shared by every wallet, and renewing them here would make one wallet pay for all, because
/// renewing an instance renews the whole wasm. The TTL keeper renews those; anyone may.
fn keep_alive(e: &Env, key: &Key) {
    let extend_to = (TTL_EXTEND_DAYS * DAY).min(e.storage().max_ttl());
    let threshold = (TTL_THRESHOLD_DAYS * DAY).min(extend_to);
    e.storage()
        .persistent()
        .extend_ttl(key, threshold, extend_to);
}
