//! Lets a wallet supply and arm its exit rule, or re-arm it, with one authorization.
//!
//! Without it the wallet signs twice: once to supply to the pool and once to add the exit rule,
//! with the supply unprotected in between; and re-arming is removing the old rule and adding a new
//! one with a gap between them. Here the wallet signs one invocation of one function of this
//! contract, and the contract makes the two calls in a fixed order.
//!
//! What it is not:
//! - It holds nothing. It has no storage, no constructor, no administrator and no way to be
//!   upgraded or repointed: the only things it knows are its arguments.
//! - It is not general. It cannot call any contract the caller names or any function the caller
//!   names. It makes exactly these calls, with these arguments, all of which the wallet signed:
//!   `pool.submit(wallet, wallet, wallet, [supply of the asset])` and
//!   `wallet.add_context_rule(calls to the pool, "exit", no expiry, no signers, [the policy and its
//!   parameters])`, and, for re-arming, `wallet.remove_context_rule(old rule)` first.
//! - It does not withdraw. The one request type it ever sends is a supply, so the exit rule (which
//!   matches only a withdrawal to the wallet) is never reached through it, and nothing here can
//!   move the wallet's position anywhere.
//!
//! Every call is a plain invocation, not a `try_` one: if any step is refused (the pool, or the
//! policy, which refuses to be installed while an alarm is true), the whole transaction fails and
//! nothing is done.
#![no_std]

#[cfg(test)]
extern crate std;
#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, map, vec, Address, BytesN, Env, IntoVal,
    Map, String, Symbol, TryFromVal, Val, Vec,
};

/// Blend's request type for supplying plain supply. The only one this contract ever sends.
const SUPPLY: u32 = 0;
/// The name of the rule, as the wallet library gives it.
const RULE_NAME: &str = "exit";

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The amount to supply is not above zero.
    BadAmount = 1,
    /// The rule to replace is not the exit rule of this pool with this policy.
    NotAnExitRule = 2,
}

/// One request of Blend's `submit`.
#[contracttype]
#[derive(Clone)]
struct Request {
    address: Address,
    amount: i128,
    request_type: u32,
}

/// The kinds of call a rule applies to, as the smart account names them. All four are listed so
/// that reading any rule of the wallet back is possible; the helper only ever adds the second.
#[contracttype]
#[derive(Clone)]
enum RuleType {
    Default,
    CallContract(Address),
    CreateContract(BytesN<32>),
    CreateContractExternalRef(Address, String),
}

/// What the exit policy is installed with: the pool, the reserve supplied, and the band level.
#[contracttype]
#[derive(Clone)]
struct Params {
    level: u32,
    pool: Address,
    supplied: Address,
}

#[contract]
pub struct BatchHelper;

#[contractimpl]
impl BatchHelper {
    /// Supplies `amount` of `asset` to `pool` from `wallet` and adds the exit rule to the wallet, as
    /// one step under one authorization of the wallet. The policy sees the supply made here, so a
    /// wallet is never supplied and unprotected. `level` is the policy's band level.
    pub fn supply_and_arm(
        e: Env,
        wallet: Address,
        pool: Address,
        asset: Address,
        amount: i128,
        policy: Address,
        level: u32,
    ) {
        wallet.require_auth();
        if amount <= 0 {
            soroban_sdk::panic_with_error!(&e, Error::BadAmount);
        }
        let request = Request {
            address: asset.clone(),
            amount,
            request_type: SUPPLY,
        };
        e.invoke_contract::<Val>(
            &pool,
            &Symbol::new(&e, "submit"),
            vec![
                &e,
                wallet.into_val(&e),
                wallet.into_val(&e),
                wallet.into_val(&e),
                vec![&e, request].into_val(&e),
            ],
        );
        add_rule(&e, &wallet, &pool, &asset, &policy, level);
    }

    /// Removes the wallet's rule `old_rule` and adds the exit rule again, as one step under one
    /// authorization of the wallet: there is no moment without a rule, and if the new rule is
    /// refused the old one stays.
    pub fn rearm(
        e: Env,
        wallet: Address,
        old_rule: u32,
        pool: Address,
        asset: Address,
        policy: Address,
        level: u32,
    ) {
        wallet.require_auth();
        check_exit_rule(&e, &wallet, old_rule, &pool, &policy);
        e.invoke_contract::<Val>(
            &wallet,
            &Symbol::new(&e, "remove_context_rule"),
            vec![&e, old_rule.into_val(&e)],
        );
        add_rule(&e, &wallet, &pool, &asset, &policy, level);
    }
}

/// Fails unless the wallet's rule `rule` applies to calls to `pool` and has `policy` among its
/// policies, so that a re-arm can never be made to remove some other rule of the wallet.
fn check_exit_rule(e: &Env, wallet: &Address, rule: u32, pool: &Address, policy: &Address) {
    let record: Val = e.invoke_contract(
        wallet,
        &Symbol::new(e, "get_context_rule"),
        vec![e, rule.into_val(e)],
    );
    let fields: Map<Symbol, Val> = Map::try_from_val(e, &record)
        .unwrap_or_else(|_| soroban_sdk::panic_with_error!(e, Error::NotAnExitRule));
    let kind: Option<RuleType> = fields
        .get(Symbol::new(e, "context_type"))
        .and_then(|value| RuleType::try_from_val(e, &value).ok());
    let policies: Option<Vec<Address>> = fields
        .get(Symbol::new(e, "policies"))
        .and_then(|value| Vec::try_from_val(e, &value).ok());
    let for_this_pool = matches!(kind, Some(RuleType::CallContract(target)) if target == *pool);
    let has_policy = policies.is_some_and(|list| list.contains(policy));
    if !(for_this_pool && has_policy) {
        soroban_sdk::panic_with_error!(e, Error::NotAnExitRule);
    }
}

/// Adds to the wallet a rule for calls to the pool, with no signers and no expiry, whose only check
/// is the policy.
fn add_rule(
    e: &Env,
    wallet: &Address,
    pool: &Address,
    asset: &Address,
    policy: &Address,
    level: u32,
) {
    let params = Params {
        level,
        pool: pool.clone(),
        supplied: asset.clone(),
    };
    let policies: Map<Address, Val> = map![e, (policy.clone(), params.into_val(e))];
    e.invoke_contract::<Val>(
        wallet,
        &Symbol::new(e, "add_context_rule"),
        vec![
            e,
            RuleType::CallContract(pool.clone()).into_val(e),
            String::from_str(e, RULE_NAME).into_val(e),
            Option::<u32>::None.into_val(e),
            Vec::<Val>::new(e).into_val(e),
            policies.into_val(e),
        ],
    );
}
