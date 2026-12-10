//! The exit rule of an Astro la Vista wallet.
//!
//! A smart account installs this policy on a rule that matches calls to one Blend pool and has no
//! signers. The rule then accepts a `submit` that withdraws the wallet's own non-collateral supply
//! (Blend request type 1) to the wallet itself, signed by nobody, but only while the chain shows
//! danger: the pool's price feed has no price for a watched asset, a price has left its band, the
//! pool's first-loss cover is leaving, the pool's price is above what an independent feed supports,
//! the pool has recorded a loss to suppliers after the wallet was armed (a fall of a reserve's share
//! rate), or the backstop holds material bad debt and is near the line at which Blend defaults it
//! onto suppliers. Arming is refused while any of these is already true.
//! Losses are recorded by a separate permissionless observer contract, because the pool is on the
//! call stack during an exit and cannot be read then.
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

use alarm::{Band, Basis, Level, LossFact, Readings, Reason, ReferenceFact, Watched};
use decision::{Call, Facts, Party, RequestFact};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractevent, contractimpl, panic_with_error, symbol_short, Address, Env, Symbol,
    TryFromVal, Val, Vec,
};
use types::{Armed, AssetStatus, Error, Key, LossStatus, Params, Request, Status, Watch};

/// Pools with more reserves than this are refused, which bounds the cost of arming and of every check.
const MAX_RESERVES: u32 = 16;
/// Reserves whose share rate is watched for one wallet. Each costs an observation when arming.
const MAX_GUARDED: u32 = 4;
/// Independent feeds a policy can be deployed with.
const MAX_REFERENCES: u32 = 4;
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
    /// Fixes the factory that vouches for pools, the backstop that holds their first-loss cover, the
    /// observer that records losses, and the independent price feeds an asset's price is checked
    /// against. The observer must trust the same factory and backstop.
    pub fn __constructor(
        e: Env,
        factory: Address,
        backstop: Address,
        observer: Address,
        references: Vec<Address>,
    ) {
        let observed: (Address, Address) =
            e.invoke_contract(&observer, &Symbol::new(&e, "config"), Vec::new(&e));
        if references.len() > MAX_REFERENCES || observed != (factory.clone(), backstop.clone()) {
            panic_with_error!(&e, Error::BadParams);
        }
        e.storage().instance().set(&Key::Factory, &factory);
        e.storage().instance().set(&Key::Backstop, &backstop);
        e.storage().instance().set(&Key::Observer, &observer);
        e.storage().instance().set(&Key::References, &references);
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
        // an oracle that cannot say its decimals is as good as one with no price
        let pool_decimals = chain::feed_decimals(&e, &oracle)
            .unwrap_or_else(|| panic_with_error!(&e, Error::NoPrice));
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

        // an independent feed counts for an asset only if it lists the very same contract
        let mut feeds = Vec::new(&e);
        for feed in references(&e).iter() {
            if let Some(listed) = chain::listed(&e, &feed) {
                feeds.push_back(listed);
            }
        }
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
            let anchor = fresh_pool_price(&e, &oracle, &asset)
                .unwrap_or_else(|| panic_with_error!(&e, Error::NoPrice));
            let listing = chain::FeedAsset::Stellar(asset.clone());
            let listed = feeds.iter().find(|listed| listed.assets.contains(&listing));
            watch.push_back(Watch {
                asset,
                anchor,
                up_bps: band.up_bps,
                down_bps: band.down_bps,
                reference: listed.as_ref().map(|listed| listed.feed.clone()),
                reference_decimals: listed.map_or(0, |listed| listed.decimals),
            });
        }

        // the share rate is watched for the supplied asset and for the other reserves held now
        let mut guarded = Vec::new(&e);
        guarded.push_back(supplied.asset.clone());
        for reserve in reserves.iter() {
            if guarded.len() < MAX_GUARDED && held(&reserve) && reserve.asset != supplied.asset {
                guarded.push_back(reserve.asset);
            }
        }

        let cover = chain::cover(&e, &backstop(&e), pool);
        let armed = Armed {
            pool: install_params.pool.clone(),
            oracle,
            level: install_params.level,
            armed_ledger: e.ledger().sequence(),
            tokens_anchor: cover.tokens,
            pool_decimals,
            watch,
            guarded,
        };

        // The observer records what the pool shows now, so that a loss already there is dated before
        // this arming and cannot be taken for one after it.
        for asset in armed.guarded.iter() {
            chain::observe(&e, &observer(&e), pool, &asset);
        }
        // Arming is refused while any alarm is true, the cover's and the independent feed's included,
        // and while the pool has lost within the last day: the prices read are the anchors just taken.
        let mut readings = Arming {
            chain: Chain {
                e: &e,
                armed: &armed,
            },
        };
        let basis = Basis {
            arming: true,
            ..basis(&e, &armed)
        };
        let watched = armed.watch.iter().map(|watch| watched_of(&watch));
        if alarm::evaluate(basis, watched, &mut readings) != Reason::Quiet {
            panic_with_error!(&e, Error::AlarmOn);
        }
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

    /// Why an exit is allowed right now: 0 quiet, 2 backstop leaving, 3 no price, 4 outside the
    /// band, 5 diverged from the independent feed, 6 material bad debt headed to suppliers, 7 a loss to suppliers since
    /// the arming. These are alarm numbers, not error numbers: 6 is also the error `NoPrice`.
    pub fn alarm(e: Env, account: Address, rule: u32) -> u32 {
        read_alarm(&e, &load(&e, &account, rule)) as u32
    }

    /// What `enforce` would answer to a call of `function` on `contract` with `args`, as the number of
    /// the error it would refuse with, or 0 when it would let the call through. The facts and the
    /// decision are the very ones `enforce` uses; only the wallet's own authorization and the shape of
    /// the rule record are not checked, because the caller names the rule by its id. It changes
    /// nothing, so anyone can simulate it. A backstop that fails fails this call as it fails an exit;
    /// a pool price feed that fails is no price, here and in an exit.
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

    /// Everything the alarm looks at right now: for each watched asset the anchor, the price, the
    /// two lines and the independent price, for the backstop the queue and the cover against their
    /// limits, and what the observer holds. Unlike an exit it reads every asset. A pool price feed that
    /// fails or is too old reads as no price, with its age and whether the call failed shown beside
    /// it; the reason is the alarm's own, and a backstop that fails fails this call exactly when it
    /// fails an exit.
    pub fn status(e: Env, account: Address, rule: u32) -> Status {
        let armed = load(&e, &account, rule);
        let cover = chain::cover(&e, &backstop(&e), &armed.pool);
        let basis = basis(&e, &armed);
        let mut readings = Chain {
            e: &e,
            armed: &armed,
        };
        let mut assets = Vec::new(&e);
        for (index, watch) in armed.watch.iter().enumerate() {
            let reading = chain::pool_price(&e, &armed.oracle, &watch.asset);
            let price = fresh_pool_price(&e, &armed.oracle, &watch.asset);
            let (price_age, oracle_failed) = match reading {
                chain::PoolPrice::Priced { timestamp, .. } => {
                    (Some(alarm::price_age(timestamp, basis.now_seconds)), false)
                }
                chain::PoolPrice::Missing => (None, false),
                chain::PoolPrice::Failed => (None, true),
            };
            let band = band_of(&watch);
            let (upper, lower) = (
                alarm::upper_limit(watch.anchor, band),
                alarm::lower_limit(watch.anchor, band),
            );
            let reference = readings
                .reference(index)
                .filter(|r| alarm::reference_fresh(r.timestamp, basis.now_seconds));
            let reference_limit = reference.and_then(|r| {
                alarm::reference_limit(r.price, r.decimals, armed.pool_decimals, watch.up_bps)
            });
            let decimals_now = watch
                .reference
                .as_ref()
                .and_then(|feed| chain::feed_decimals(&e, feed));
            assets.push_back(AssetStatus {
                asset: watch.asset,
                anchor: watch.anchor,
                price,
                price_age,
                oracle_failed,
                upper,
                reference: watch.reference,
                reference_price: reference.map(|r| r.price),
                reference_decimals: watch.reference_decimals,
                reference_decimals_now: decimals_now,
                reference_limit,
                room_reference: price
                    .zip(reference_limit)
                    .map(|(price, limit)| limit - price),
                lower,
                room_up: price.map(|price| upper - price),
                room_down: price.map(|price| price - lower),
            });
        }
        let mut losses = Vec::new(&e);
        let mut debt = alarm::DebtTotal::default();
        for (index, asset) in armed.guarded.iter().enumerate() {
            let fact = readings.loss(index);
            if let Some(fact) = fact {
                debt.add(fact, basis.now_ledger);
            }
            let fresh = fact.is_some_and(|f| alarm::debt_fresh(f.ledger, basis.now_ledger));
            losses.push_back(LossStatus {
                asset,
                high: fact.map(|f| f.high),
                latest: fact.map(|f| f.latest),
                observed_ledger: fact.map_or(0, |f| f.ledger),
                loss_ledger: fact.map_or(0, |f| f.loss_ledger),
                loss_before: fact.map_or(0, |f| f.loss_before),
                loss_after: fact.map_or(0, |f| f.loss_after),
                debt: fact.map_or(0, |f| f.debt),
                supply: fact.map_or(0, |f| f.supply),
                debt_value: fact.and_then(|f| f.debt_value),
                price_decimals: fact.map_or(0, |f| f.price_decimals),
                fresh,
                bad_debt: fact.is_some_and(|f| alarm::debt_alarm(f, basis.now_ledger)),
                lost: fact.is_some_and(|f| {
                    alarm::share_loss(f, armed.armed_ledger, basis.now_ledger, false)
                }),
            });
        }
        // the same widening as the alarm: the pool's record is read only for material guarded debt
        let pool_record = if debt.material {
            readings.pool_debt()
        } else {
            None
        };
        debt.widen(pool_record, basis.now_ledger);
        Status {
            reason: read_alarm(&e, &armed) as u32,
            queued_pct: cover.queued_pct,
            queue_limit: alarm::QUEUE_LIMIT,
            tokens: cover.tokens,
            tokens_anchor: armed.tokens_anchor,
            tokens_floor: alarm::tokens_floor(armed.tokens_anchor),
            threshold: alarm::backstop_threshold(cover.blnd, cover.usdc),
            threshold_after: debt.threshold_after(cover),
            warning_line: alarm::WARNING_LINE,
            debt_value: debt.value,
            pool_debt_fresh: pool_record
                .is_some_and(|p| alarm::debt_fresh(p.ledger, basis.now_ledger)),
            pool_debt_complete: pool_record.is_some_and(|p| p.complete),
            losses,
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

    /// The observer that records losses and the independent price feeds this policy was deployed with.
    pub fn sources(e: Env) -> (Address, Vec<Address>) {
        (observer(&e), references(&e))
    }
}

fn factory(e: &Env) -> Address {
    e.storage().instance().get(&Key::Factory).unwrap()
}

fn backstop(e: &Env) -> Address {
    e.storage().instance().get(&Key::Backstop).unwrap()
}

fn observer(e: &Env) -> Address {
    e.storage().instance().get(&Key::Observer).unwrap()
}

fn references(e: &Env) -> Vec<Address> {
    e.storage().instance().get(&Key::References).unwrap()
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

/// The pool's own price for the asset when the pool itself would still take it and the band
/// arithmetic can use it: the oracle answers, the answer has a price and a stamp, the stamp is not
/// older than Blend's limit nor ahead of the ledger beyond the skew, and the price is usable. Anything
/// else is no price, which is alarm 3 at exit and a refusal at arming.
fn fresh_pool_price(e: &Env, oracle: &Address, asset: &Address) -> Option<i128> {
    match chain::pool_price(e, oracle, asset) {
        chain::PoolPrice::Priced { price, timestamp }
            if alarm::pool_price_fresh(timestamp, e.ledger().timestamp())
                && alarm::usable(price) =>
        {
            Some(price)
        }
        _ => None,
    }
}

/// The feed's latest price for the asset when it is one the band arithmetic can use.
fn price_of(e: &Env, armed: &Armed, asset: &Address) -> Option<i128> {
    fresh_pool_price(e, &armed.oracle, asset)
}

/// What the alarm needs besides the readings.
fn basis(e: &Env, armed: &Armed) -> Basis {
    Basis {
        tokens_anchor: armed.tokens_anchor,
        pool_decimals: armed.pool_decimals,
        now_ledger: e.ledger().sequence(),
        now_seconds: e.ledger().timestamp(),
        armed_ledger: armed.armed_ledger,
        arming: false,
        guarded: armed.guarded.len() as usize,
    }
}

/// The chain as the alarm reads it, one reading at a time and only when the alarm gets to it.
struct Chain<'a> {
    e: &'a Env,
    armed: &'a Armed,
}

impl Readings for Chain<'_> {
    fn cover(&mut self) -> alarm::Cover {
        chain::cover(self.e, &backstop(self.e), &self.armed.pool)
    }

    fn loss(&mut self, index: usize) -> Option<LossFact> {
        let asset = self.armed.guarded.get(index as u32)?;
        chain::observed_loss(self.e, &observer(self.e), &self.armed.pool, &asset)
    }

    fn pool_debt(&mut self) -> Option<alarm::PoolDebtFact> {
        chain::observed_pool_debt(self.e, &observer(self.e), &self.armed.pool)
    }

    fn price(&mut self, index: usize) -> Option<i128> {
        let watch = self.armed.watch.get_unchecked(index as u32);
        price_of(self.e, self.armed, &watch.asset)
    }

    fn reference(&mut self, index: usize) -> Option<ReferenceFact> {
        let watch = self.armed.watch.get(index as u32)?;
        let feed = watch.reference?;
        let (price, timestamp) = chain::reference_price(self.e, &feed, &watch.asset)?;
        Some(ReferenceFact {
            price,
            decimals: watch.reference_decimals,
            timestamp,
        })
    }

    fn reference_decimals(&mut self, index: usize) -> Option<u32> {
        let feed = self.armed.watch.get(index as u32)?.reference?;
        chain::feed_decimals(self.e, &feed)
    }
}

/// The readings taken when arming: the same, except that the price of an asset is the anchor just
/// taken, and the reference's decimals are the ones just recorded.
struct Arming<'a> {
    chain: Chain<'a>,
}

impl Readings for Arming<'_> {
    fn cover(&mut self) -> alarm::Cover {
        self.chain.cover()
    }

    fn loss(&mut self, index: usize) -> Option<LossFact> {
        self.chain.loss(index)
    }

    fn pool_debt(&mut self) -> Option<alarm::PoolDebtFact> {
        self.chain.pool_debt()
    }

    fn price(&mut self, index: usize) -> Option<i128> {
        Some(self.chain.armed.watch.get_unchecked(index as u32).anchor)
    }

    fn reference(&mut self, index: usize) -> Option<ReferenceFact> {
        self.chain.reference(index)
    }

    fn reference_decimals(&mut self, index: usize) -> Option<u32> {
        Some(
            self.chain
                .armed
                .watch
                .get_unchecked(index as u32)
                .reference_decimals,
        )
    }
}

/// Reads the alarm in a fixed order, taking each reading only when it is reached.
fn read_alarm(e: &Env, armed: &Armed) -> Reason {
    alarm::evaluate(
        basis(e, armed),
        armed.watch.iter().map(|watch| watched_of(&watch)),
        &mut Chain { e, armed },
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
