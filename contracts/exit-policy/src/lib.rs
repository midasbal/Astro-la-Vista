//! The exit rule of an Astro la Vista wallet.
//!
//! A smart account installs this policy on a rule that matches calls to one Blend pool and has no
//! signers. The rule then accepts a `submit` that withdraws the wallet's own non-collateral supply
//! (Blend request type 1) to the wallet itself, signed by nobody, but only while the chain shows
//! danger: the pool's price feed has no price for a watched asset, a price has left its band, or the
//! pool's first-loss cover is leaving.
//! The policy has no administrator and cannot be upgraded.
#![no_std]

mod alarm;
mod chain;
mod decision;
#[cfg(kani)]
mod proofs;
mod types;

#[cfg(test)]
extern crate std;
#[cfg(test)]
mod test;

use alarm::{Band, Level, Reason, Watched};
use decision::{Call, Facts, Party, RequestFact};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractevent, contractimpl, panic_with_error, symbol_short, Address, Env, Symbol,
    TryFromVal, Val, Vec,
};
use types::{Armed, AssetStatus, Error, Key, Params, Request, Status, Watch};

/// Pools with more reserves than this are refused, which bounds the cost of arming and of every check.
const MAX_RESERVES: u32 = 16;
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
        let call = match &context {
            Context::Contract(call) => Some(call),
            _ => None,
        };
        let reason = judge(&e, &smart_account, rule.id, call)
            .unwrap_or_else(|error| panic_with_error!(&e, error));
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
        read_alarm(&e, &load(&e, &account, rule)) as u32
    }

    /// What `enforce` would answer to a call of `function` on `contract` with `args`, as the number of
    /// the error it would refuse with, or 0 when it would let the call through. The facts and the
    /// decision are the very ones `enforce` uses; only the wallet's own authorization and the shape of
    /// the rule record are not checked, because the caller names the rule by its id. It changes
    /// nothing, so anyone can simulate it. A feed or backstop that fails fails this call as it fails
    /// an exit.
    pub fn exit_verdict(
        e: Env,
        account: Address,
        rule: u32,
        contract: Address,
        function: Symbol,
        args: Vec<Val>,
    ) -> u32 {
        let call = ContractContext {
            contract,
            fn_name: function,
            args,
        };
        match judge(&e, &account, rule, Some(&call)) {
            Ok(_) => 0,
            Err(error) => error as u32,
        }
    }

    /// Everything the alarm looks at right now: for each watched asset the anchor, the price and the
    /// two lines, and for the backstop the queue and the cover against their limits. Unlike an exit
    /// it reads every asset, so a feed that fails reads as no price here; the reason is the alarm's own
    /// and fails with the feed exactly when an exit would.
    pub fn status(e: Env, account: Address, rule: u32) -> Status {
        let armed = load(&e, &account, rule);
        let cover = chain::cover(&e, &backstop(&e), &armed.pool);
        let mut assets = Vec::new(&e);
        for watch in armed.watch.iter() {
            let price =
                chain::peek_price(&e, &armed.oracle, &watch.asset).filter(|p| alarm::usable(*p));
            let band = band_of(&watch);
            let (upper, lower) = (
                alarm::upper_limit(watch.anchor, band),
                alarm::lower_limit(watch.anchor, band),
            );
            assets.push_back(AssetStatus {
                asset: watch.asset,
                anchor: watch.anchor,
                price,
                upper,
                lower,
                room_up: price.map(|price| upper - price),
                room_down: price.map(|price| price - lower),
            });
        }
        Status {
            reason: read_alarm(&e, &armed) as u32,
            queued_pct: cover.queued_pct,
            queue_limit: alarm::QUEUE_LIMIT,
            tokens: cover.tokens,
            tokens_anchor: armed.tokens_anchor,
            tokens_floor: alarm::tokens_floor(armed.tokens_anchor),
            assets,
        }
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

fn load_checked(e: &Env, account: &Address, rule: u32) -> Result<Armed, Error> {
    e.storage()
        .persistent()
        .get(&Key::Armed(account.clone(), rule))
        .ok_or(Error::NotInstalled)
}

fn load(e: &Env, account: &Address, rule: u32) -> Armed {
    load_checked(e, account, rule).unwrap_or_else(|error| panic_with_error!(e, error))
}

/// Gathers the facts about a call, decides, and says why not when the answer is no. It changes
/// nothing, so `enforce` and `exit_verdict` can both call it.
fn judge(
    e: &Env,
    account: &Address,
    rule: u32,
    call: Option<&ContractContext>,
) -> Result<Reason, Error> {
    let armed = load_checked(e, account, rule)?;
    decision::decide(Facts {
        call: call.map(|call| call_facts(e, account, &armed, call)),
        alarm: || read_alarm(e, &armed),
    })
}

/// How the call relates to the armed pool and the wallet, without judging it.
fn call_facts<'a>(
    e: &'a Env,
    account: &Address,
    armed: &Armed,
    call: &ContractContext,
) -> Call<impl Iterator<Item = Option<RequestFact>> + 'a> {
    let is_submit = call.fn_name == symbol_short!("submit");
    let party = |position: u32| {
        // with the wrong number of arguments the positions mean nothing
        let value = call
            .args
            .get(position)
            .filter(|_| call.args.len() == decision::SUBMIT_ARGUMENTS);
        match value.map(|value| Address::try_from_val(e, &value)) {
            Some(Ok(address)) if address == *account => Party::Wallet,
            Some(Ok(_)) => Party::Other,
            _ => Party::NotAnAddress,
        }
    };
    let requests = call
        .args
        .get(3)
        .and_then(|value| Vec::<Request>::try_from_val(e, &value).ok())
        .map(|list| {
            list.try_iter().map(|request| {
                request.ok().map(|request| RequestFact {
                    request_type: request.request_type,
                    amount: request.amount,
                })
            })
        });
    Call {
        on_armed_pool: call.contract == armed.pool,
        is_submit,
        argument_count: call.args.len(),
        parties: [party(0), party(1), party(2)],
        requests,
    }
}

fn band_of(watch: &Watch) -> Band {
    Band {
        up_bps: watch.up_bps,
        down_bps: watch.down_bps,
    }
}

fn watched_of(watch: &Watch) -> Watched {
    Watched {
        anchor: watch.anchor,
        band: band_of(watch),
    }
}

/// The feed's latest price for the asset when it is one the band arithmetic can use.
fn price_of(e: &Env, armed: &Armed, asset: &Address) -> Option<i128> {
    chain::last_price(e, &armed.oracle, asset).filter(|price| alarm::usable(*price))
}

/// Reads the alarm in a fixed order: cover first, then each watched asset in the order recorded.
fn read_alarm(e: &Env, armed: &Armed) -> Reason {
    alarm::evaluate(
        armed.tokens_anchor,
        armed.watch.iter().map(|watch| watched_of(&watch)),
        || chain::cover(e, &backstop(e), &armed.pool),
        |index| {
            let watch = armed.watch.get_unchecked(index as u32);
            price_of(e, armed, &watch.asset)
        },
    )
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
