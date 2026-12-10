//! Tests of the batch helper through the real smart account wasm (the fixture of the exit policy
//! tests, byte for byte what runs on testnet), the real exit policy and observer, and the stub pool,
//! factory, backstop and price feed, with real token contracts for the supplied asset.
//!
//! The wallet's default rule has no signer and a policy that accepts everything, so its real
//! authorization check passes for an entry nobody signed. That lets the tests hand write the entry
//! (the tree of calls the wallet "signed") and leave the matching to the host and the wallet:
//! - flows, with every authorization accepted, to see what the helper does and that a refused step
//!   leaves nothing behind;
//! - exact trees, where only one tree is accepted, to see that the helper can do nothing the
//!   wallet did not sign;
//! - the wallet's own check of the contexts the helper creates, to see that a stranger cannot get
//!   the helper through the exit rule.
use crate::{BatchHelper, BatchHelperClient, Params};
use exit_policy::{ExitPolicy, ExitPolicyClient};
use observer::Observer;
use soroban_sdk::{
    auth::{Context, ContractContext},
    map,
    testutils::{
        Address as _, AuthorizedFunction, AuthorizedInvocation, EnvTestConfig, Ledger, MockAuth,
        MockAuthInvoke,
    },
    token, vec, xdr, Address, BytesN, Env, IntoVal, Map, String, Symbol, TryFromVal, Val, Vec,
};
use test_stubs::{
    StubBackstop, StubBackstopClient, StubFactory, StubFactoryClient, StubOpenPolicy, StubOracle,
    StubOracleClient, StubPool, StubPoolClient, StubRequest,
};

mod account {
    soroban_sdk::contractimport!(file = "../exit-policy/tests/fixtures/smart_account.wasm");
}

const ONE: i128 = 100_000_000_000_000;
const C: u32 = 9_000_000;
const L: u32 = 9_000_000;
const AMOUNT: i128 = 10_000_000;
const FUNDS: i128 = 100_000_000;
const STANDARD: u32 = 0;
const CAUTIOUS: u32 = 1;
const ALARM_ON: u32 = 10;
const NOT_AN_EXIT_RULE: u32 = 2;
const BAD_AMOUNT: u32 = 1;

struct Rig {
    env: Env,
    owner: Address,
    open: Address,
    wallet: account::Client<'static>,
    helper: BatchHelperClient<'static>,
    policy: ExitPolicyClient<'static>,
    pool: StubPoolClient<'static>,
    reference: StubOracleClient<'static>,
    oracle: StubOracleClient<'static>,
    asset: Address,
    token: token::Client<'static>,
}

impl Rig {
    fn new() -> Rig {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.cost_estimate()
            .budget()
            .reset_limits(400_000_000, 400_000_000);
        env.mock_all_auths();
        let mut ledger = env.ledger().get();
        ledger.sequence_number = 1_000_000;
        env.ledger().set(ledger);

        let owner = Address::generate(&env);
        let open = env.register(StubOpenPolicy, ());
        let open_policies: Map<Address, Val> = map![&env, (open.clone(), Val::VOID.into())];
        let wallet_id = env.register(
            account::WASM,
            (Vec::<account::Signer>::new(&env), open_policies),
        );
        let oracle_id = env.register(StubOracle, ());
        let pool_id = env.register(StubPool, (oracle_id.clone(),));
        let factory_id = env.register(StubFactory, ());
        let backstop_id = env.register(StubBackstop, ());
        let reference_id = env.register(StubOracle, ());
        let observer_id = env.register(Observer, (factory_id.clone(), backstop_id.clone()));
        let policy_id = env.register(
            ExitPolicy,
            (
                factory_id.clone(),
                backstop_id.clone(),
                observer_id,
                vec![&env, reference_id.clone()],
            ),
        );
        let helper_id = env.register(BatchHelper, ());
        let asset = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        token::StellarAssetClient::new(&env, &asset).mint(&wallet_id, &FUNDS);

        StubFactoryClient::new(&env, &factory_id).add_pool(&pool_id);
        StubBackstopClient::new(&env, &backstop_id).set(&pool_id, &0, &10_000_000_000);
        let pool = StubPoolClient::new(&env, &pool_id);
        pool.add_reserve(&asset, &C, &L);
        StubOracleClient::new(&env, &oracle_id).set_price(&asset, &ONE);
        Rig {
            owner,
            open,
            wallet: account::Client::new(&env, &wallet_id),
            helper: BatchHelperClient::new(&env, &helper_id),
            policy: ExitPolicyClient::new(&env, &policy_id),
            pool,
            reference: StubOracleClient::new(&env, &reference_id),
            oracle: StubOracleClient::new(&env, &oracle_id),
            token: token::Client::new(&env, &asset),
            asset,
            env,
        }
    }

    fn supplied(&self) -> i128 {
        self.pool
            .get_positions(&self.wallet.address)
            .supply
            .get(0)
            .unwrap_or(0)
    }

    fn balance(&self) -> i128 {
        self.token.balance(&self.wallet.address)
    }

    fn rules(&self) -> u32 {
        self.wallet.get_context_rules_count()
    }

    /// The id of the newest rule: the wallet numbers rules in order, the default rule is 0.
    fn newest(&self) -> u32 {
        (0..64)
            .filter(|id| self.wallet.try_get_context_rule(id).is_ok())
            .max()
            .unwrap()
    }

    fn params(&self, level: u32) -> Params {
        Params {
            level,
            pool: self.pool.address.clone(),
            supplied: self.asset.clone(),
        }
    }

    fn request(&self, amount: i128) -> StubRequest {
        StubRequest {
            address: self.asset.clone(),
            amount,
            request_type: 0,
        }
    }

    /// Makes the exit policy refuse to be installed: the independent feed lists the asset far from
    /// the pool's price, so an alarm is true.
    fn start_an_alarm(&self) {
        self.reference.set_price(&self.asset, &(ONE / 10));
    }

    fn supply_and_arm(&self, amount: i128, level: u32) -> Result<(), u32> {
        refusal(self.helper.try_supply_and_arm(
            &self.wallet.address,
            &self.pool.address,
            &self.asset,
            &amount,
            &self.policy.address,
            &level,
        ))
    }

    fn rearm(&self, old_rule: u32, level: u32) -> Result<(), u32> {
        refusal(self.helper.try_rearm(
            &self.wallet.address,
            &old_rule,
            &self.pool.address,
            &self.asset,
            &self.policy.address,
            &level,
        ))
    }

    // ---- the trees the wallet signs ----

    fn supply_node(&self, pool: &Address, amount: i128) -> MockAuthInvoke<'static> {
        let env = &self.env;
        let wallet = &self.wallet.address;
        let transfer = MockAuthInvoke {
            contract: leak(&self.asset),
            fn_name: "transfer",
            args: vec![
                env,
                wallet.into_val(env),
                pool.into_val(env),
                amount.into_val(env),
            ],
            sub_invokes: &[],
        };
        MockAuthInvoke {
            contract: leak(pool),
            fn_name: "submit",
            args: vec![
                env,
                wallet.into_val(env),
                wallet.into_val(env),
                wallet.into_val(env),
                vec![env, self.request(amount)].into_val(env),
            ],
            sub_invokes: many(std::vec![transfer]),
        }
    }

    fn add_node(&self, pool: &Address, level: u32) -> MockAuthInvoke<'static> {
        let env = &self.env;
        let policies: Map<Address, Val> = map![
            env,
            (
                self.policy.address.clone(),
                self.params(level).into_val(env)
            )
        ];
        MockAuthInvoke {
            contract: leak(&self.wallet.address),
            fn_name: "add_context_rule",
            args: vec![
                env,
                account::ContextRuleType::CallContract(pool.clone()).into_val(env),
                String::from_str(env, "exit").into_val(env),
                Option::<u32>::None.into_val(env),
                Vec::<account::Signer>::new(env).into_val(env),
                policies.into_val(env),
            ],
            sub_invokes: &[],
        }
    }

    fn remove_node(&self, rule: u32) -> MockAuthInvoke<'static> {
        let env = &self.env;
        MockAuthInvoke {
            contract: leak(&self.wallet.address),
            fn_name: "remove_context_rule",
            args: vec![env, rule.into_val(env)],
            sub_invokes: &[],
        }
    }

    /// The tree the wallet signs for a supply and arm. A part can be left out to see what happens.
    fn supply_tree(
        &self,
        pool: &Address,
        amount: i128,
        level: u32,
        with_supply: bool,
        with_rule: bool,
    ) -> MockAuthInvoke<'static> {
        let env = &self.env;
        let mut nodes = std::vec::Vec::new();
        if with_supply {
            nodes.push(self.supply_node(pool, amount));
        }
        if with_rule {
            nodes.push(self.add_node(pool, level));
        }
        MockAuthInvoke {
            contract: leak(&self.helper.address),
            fn_name: "supply_and_arm",
            args: vec![
                env,
                self.wallet.address.into_val(env),
                pool.into_val(env),
                self.asset.into_val(env),
                amount.into_val(env),
                self.policy.address.into_val(env),
                level.into_val(env),
            ],
            sub_invokes: many(nodes),
        }
    }

    /// The tree the wallet signs for a re-arm. A part can be left out to see what happens.
    fn rearm_tree(
        &self,
        old: u32,
        level: u32,
        with_remove: bool,
        with_add: bool,
    ) -> MockAuthInvoke<'static> {
        let env = &self.env;
        let mut nodes = std::vec::Vec::new();
        if with_remove {
            nodes.push(self.remove_node(old));
        }
        if with_add {
            nodes.push(self.add_node(&self.pool.address, level));
        }
        MockAuthInvoke {
            contract: leak(&self.helper.address),
            fn_name: "rearm",
            args: vec![
                env,
                self.wallet.address.into_val(env),
                old.into_val(env),
                self.pool.address.into_val(env),
                self.asset.into_val(env),
                self.policy.address.into_val(env),
                level.into_val(env),
            ],
            sub_invokes: many(nodes),
        }
    }

    /// Accepts only this tree for the wallet, as a real authorization entry: the wallet's own check
    /// runs on it (every call under the default rule) and the host matches every call that needs the
    /// wallet against the tree, once each. Nothing else is authorized.
    fn only(&self, tree: &MockAuthInvoke<'_>) {
        let env = &self.env;
        let mut entry: xdr::SorobanAuthorizationEntry = (&MockAuth {
            address: &self.wallet.address,
            invoke: tree,
        })
            .into();
        let payload = account::AuthPayload {
            context_rule_ids: Vec::from_slice(env, &std::vec![0u32; nodes(tree)]),
            signers: Map::new(env),
        };
        let val: Val = payload.into_val(env);
        match &mut entry.credentials {
            xdr::SorobanCredentials::Address(credentials) => {
                credentials.signature = xdr::ScVal::try_from_val(env, &val).unwrap();
            }
            _ => panic!("an entry for an address"),
        }
        env.set_auths(&[entry]);
    }

    fn call_supply_and_arm(
        &self,
        pool: &Address,
        amount: i128,
        level: u32,
    ) -> Result<(), std::string::String> {
        match self.helper.try_supply_and_arm(
            &self.wallet.address,
            pool,
            &self.asset,
            &amount,
            &self.policy.address,
            &level,
        ) {
            Ok(Ok(())) => Ok(()),
            other => Err(std::format!("{other:?}")),
        }
    }

    /// The wallet's own check of these contexts under these rules, with nobody's signature.
    fn check(&self, rules: &[u32], contexts: &[Context]) -> Result<(), u32> {
        let env = &self.env;
        env.set_auths(&[]);
        let payload = account::AuthPayload {
            context_rule_ids: Vec::from_slice(env, rules),
            signers: Map::new(env),
        };
        match env.try_invoke_contract_check_auth::<soroban_sdk::Error>(
            &self.wallet.address,
            &BytesN::from_array(env, &[7; 32]),
            payload.into_val(env),
            &Vec::from_slice(env, contexts),
        ) {
            Ok(()) => Ok(()),
            Err(Ok(error)) => Err(error.get_code()),
            Err(Err(invoke)) => panic!("host failure while checking: {invoke:?}"),
        }
    }

    fn context(&self, contract: &Address, function: &str, args: Vec<Val>) -> Context {
        Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(&self.env, function),
            args,
        })
    }
}

/// A node list that lives as long as the test process, which is short.
fn many(nodes: std::vec::Vec<MockAuthInvoke<'static>>) -> &'static [MockAuthInvoke<'static>] {
    std::boxed::Box::leak(nodes.into_boxed_slice())
}

fn leak(address: &Address) -> &'static Address {
    std::boxed::Box::leak(std::boxed::Box::new(address.clone()))
}

fn nodes(tree: &MockAuthInvoke<'_>) -> usize {
    1 + tree.sub_invokes.iter().map(nodes).sum::<usize>()
}

type Attempt<T, E> = Result<Result<T, E>, Result<soroban_sdk::Error, soroban_sdk::InvokeError>>;

fn refusal<T: core::fmt::Debug, E: core::fmt::Debug>(result: Attempt<T, E>) -> Result<(), u32> {
    match result {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(e)) => panic!("conversion failure {e:?}"),
        Err(Ok(error)) => Err(error.get_code()),
        Err(Err(soroban_sdk::InvokeError::Contract(code))) => Err(code),
        Err(Err(other)) => panic!("host failure {other:?}"),
    }
}

// ---------------------------------------------------------------------------------------------
// Flows
// ---------------------------------------------------------------------------------------------

#[test]
fn supply_and_arm_supplies_and_adds_the_exit_rule_in_one_call() {
    let rig = Rig::new();
    assert_eq!(rig.rules(), 1);
    assert_eq!(rig.supplied(), 0);
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    assert_eq!(rig.supplied(), AMOUNT);
    assert_eq!(rig.balance(), FUNDS - AMOUNT);
    assert_eq!(rig.rules(), 2);
    let rule = rig.wallet.get_context_rule(&rig.newest());
    assert_eq!(
        rule.context_type,
        account::ContextRuleType::CallContract(rig.pool.address.clone())
    );
    assert_eq!(rule.signers.len(), 0);
    assert_eq!(rule.valid_until, None);
    assert_eq!(rule.policies, vec![&rig.env, rig.policy.address.clone()]);
    // the policy holds the arming it would hold had the wallet added the rule itself
    let armed = rig.policy.armed(&rig.wallet.address, &rule.id);
    assert_eq!(armed.pool, rig.pool.address);
    assert_eq!(armed.level, STANDARD);
    assert_eq!(armed.guarded, vec![&rig.env, rig.asset.clone()]);
    // quiet, and the only request type the pool saw was a supply
    assert_eq!(rig.policy.alarm(&rig.wallet.address, &rule.id), 0);
    assert_eq!(rig.pool.requests_seen(), vec![&rig.env, 0u32]);
}

#[test]
fn the_rule_the_helper_adds_is_the_rule_the_wallet_adds() {
    // the same rule, added by the wallet directly and by the helper, compared field by field
    let by_hand = Rig::new();
    by_hand
        .pool
        .set_supply(&by_hand.wallet.address, &0, &AMOUNT);
    let policies: Map<Address, Val> = map![
        &by_hand.env,
        (
            by_hand.policy.address.clone(),
            by_hand.params(CAUTIOUS).into_val(&by_hand.env)
        )
    ];
    let direct = by_hand.wallet.add_context_rule(
        &account::ContextRuleType::CallContract(by_hand.pool.address.clone()),
        &String::from_str(&by_hand.env, "exit"),
        &None,
        &Vec::new(&by_hand.env),
        &policies,
    );
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, CAUTIOUS).unwrap();
    let helped = rig.wallet.get_context_rule(&rig.newest());
    assert_eq!(helped.id, direct.id);
    assert_eq!(helped.name, direct.name);
    assert_eq!(helped.context_type, direct.context_type);
    assert_eq!(helped.signers.len(), direct.signers.len());
    assert_eq!(helped.valid_until, direct.valid_until);
    assert_eq!(helped.policies.len(), direct.policies.len());
    assert_eq!(
        rig.policy.armed(&rig.wallet.address, &helped.id),
        by_hand.policy.armed(&by_hand.wallet.address, &direct.id)
    );
}

#[test]
fn the_policy_sees_the_supply_made_in_the_same_call() {
    // the wallet holds nothing in the pool before the call; arming alone is refused for that
    let rig = Rig::new();
    let policies: Map<Address, Val> = map![
        &rig.env,
        (
            rig.policy.address.clone(),
            rig.params(STANDARD).into_val(&rig.env)
        )
    ];
    let alone = rig.wallet.try_add_context_rule(
        &account::ContextRuleType::CallContract(rig.pool.address.clone()),
        &String::from_str(&rig.env, "exit"),
        &None,
        &Vec::new(&rig.env),
        &policies,
    );
    assert!(alone.is_err(), "arming without supply must be refused");
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    assert_eq!(rig.rules(), 2);
}

#[test]
fn rearm_replaces_the_rule_in_one_call() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let old = rig.newest();
    rig.rearm(old, CAUTIOUS).unwrap();
    assert!(rig.wallet.try_get_context_rule(&old).is_err());
    let new = rig.newest();
    assert_ne!(new, old);
    assert_eq!(rig.rules(), 2);
    let armed = rig.policy.armed(&rig.wallet.address, &new);
    assert_eq!(armed.level, CAUTIOUS);
    assert_eq!(armed.pool, rig.pool.address);
    // the old arming is gone from the policy, and the supply is as it was
    assert!(rig.policy.try_armed(&rig.wallet.address, &old).is_err());
    assert_eq!(rig.supplied(), AMOUNT);
    assert_eq!(rig.balance(), FUNDS - AMOUNT);
}

#[test]
fn rearm_sees_supply_that_arrived_after_the_first_arming() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    rig.pool.set_supply(&rig.wallet.address, &0, &(AMOUNT * 3));
    let old = rig.newest();
    rig.rearm(old, STANDARD).unwrap();
    let new = rig.newest();
    assert_eq!(rig.policy.armed(&rig.wallet.address, &new).guarded.len(), 1);
    assert_eq!(rig.rules(), 2);
}

// ---------------------------------------------------------------------------------------------
// A refused step undoes the whole call
// ---------------------------------------------------------------------------------------------

#[test]
fn a_refused_arming_undoes_the_supply() {
    let rig = Rig::new();
    rig.start_an_alarm();
    assert_eq!(rig.supply_and_arm(AMOUNT, STANDARD), Err(ALARM_ON));
    assert_eq!(rig.supplied(), 0);
    assert_eq!(rig.balance(), FUNDS);
    assert_eq!(rig.rules(), 1);
    assert_eq!(rig.pool.requests_seen().len(), 0);
}

#[test]
fn a_refused_rearm_keeps_the_old_rule() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let old = rig.newest();
    rig.start_an_alarm();
    assert_eq!(rig.rearm(old, STANDARD), Err(ALARM_ON));
    assert!(rig.wallet.try_get_context_rule(&old).is_ok());
    assert_eq!(rig.rules(), 2);
    assert_eq!(rig.policy.armed(&rig.wallet.address, &old).level, STANDARD);
}

#[test]
fn a_refused_supply_does_not_arm() {
    // the wallet cannot pay: the token refuses, nothing is armed
    let rig = Rig::new();
    assert!(rig.supply_and_arm(FUNDS + 1, STANDARD).is_err());
    assert_eq!(rig.rules(), 1);
    assert_eq!(rig.supplied(), 0);
    assert_eq!(rig.balance(), FUNDS);
}

#[test]
fn an_amount_that_is_not_positive_is_refused() {
    let rig = Rig::new();
    assert_eq!(rig.supply_and_arm(0, STANDARD), Err(BAD_AMOUNT));
    assert_eq!(rig.supply_and_arm(-5, STANDARD), Err(BAD_AMOUNT));
    assert_eq!(rig.rules(), 1);
    assert_eq!(rig.pool.requests_seen().len(), 0);
}

#[test]
fn a_bad_level_is_refused_and_undoes_the_supply() {
    let rig = Rig::new();
    assert!(rig.supply_and_arm(AMOUNT, 7).is_err());
    assert_eq!(rig.supplied(), 0);
    assert_eq!(rig.balance(), FUNDS);
    assert_eq!(rig.rules(), 1);
}

#[test]
fn a_pool_the_factory_did_not_deploy_is_refused_and_undoes_the_supply() {
    let rig = Rig::new();
    let other = rig.env.register(StubPool, (rig.pool.address.clone(),));
    StubPoolClient::new(&rig.env, &other).add_reserve(&rig.asset, &C, &L);
    let result = rig.helper.try_supply_and_arm(
        &rig.wallet.address,
        &other,
        &rig.asset,
        &AMOUNT,
        &rig.policy.address,
        &STANDARD,
    );
    assert!(refusal(result).is_err());
    assert_eq!(rig.balance(), FUNDS);
    assert_eq!(rig.rules(), 1);
}

// ---------------------------------------------------------------------------------------------
// A re-arm removes only this pool's exit rule
// ---------------------------------------------------------------------------------------------

#[test]
fn rearm_will_not_remove_the_default_rule() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    assert_eq!(rig.rearm(0, STANDARD), Err(NOT_AN_EXIT_RULE));
    assert!(rig.wallet.try_get_context_rule(&0).is_ok());
    assert_eq!(rig.rules(), 2);
}

#[test]
fn rearm_will_not_remove_a_rule_without_the_policy_or_for_another_contract() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let signers = vec![&rig.env, account::Signer::Delegated(rig.owner.clone())];
    let open: Map<Address, Val> = map![&rig.env, (rig.open.clone(), Val::VOID.into())];
    // a rule for calls to the pool, with a signer and no policy
    let no_policy = rig
        .wallet
        .add_context_rule(
            &account::ContextRuleType::CallContract(rig.pool.address.clone()),
            &String::from_str(&rig.env, "plain"),
            &None,
            &signers,
            &Map::new(&rig.env),
        )
        .id;
    // a rule for calls to the pool, with another policy
    let other_policy = rig
        .wallet
        .add_context_rule(
            &account::ContextRuleType::CallContract(rig.pool.address.clone()),
            &String::from_str(&rig.env, "open"),
            &None,
            &Vec::new(&rig.env),
            &open,
        )
        .id;
    // a rule for calls to another contract
    let elsewhere = rig
        .wallet
        .add_context_rule(
            &account::ContextRuleType::CallContract(Address::generate(&rig.env)),
            &String::from_str(&rig.env, "elsewhere"),
            &None,
            &Vec::new(&rig.env),
            &open,
        )
        .id;
    for rule in [no_policy, other_policy, elsewhere] {
        assert_eq!(rig.rearm(rule, STANDARD), Err(NOT_AN_EXIT_RULE));
        assert!(rig.wallet.try_get_context_rule(&rule).is_ok());
    }
    assert_eq!(rig.rules(), 5);
}

#[test]
fn rearm_of_a_rule_that_does_not_exist_is_refused() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    assert!(rig.rearm(99, STANDARD).is_err());
    assert_eq!(rig.rules(), 2);
}

// ---------------------------------------------------------------------------------------------
// The helper can do nothing the wallet did not sign
// ---------------------------------------------------------------------------------------------

#[test]
fn the_signed_tree_is_exactly_the_supply_the_token_move_and_the_rule() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let auths = rig.env.auths();
    // only the wallet authorizes anything: no other address is asked
    assert!(auths.iter().all(|(who, _)| *who == rig.wallet.address));
    let (_, root) = &auths[0];
    let names = |tree: &AuthorizedInvocation| match &tree.function {
        AuthorizedFunction::Contract((contract, function, _)) => {
            (contract.clone(), function.clone())
        }
        _ => panic!("not a contract call"),
    };
    assert_eq!(
        names(root),
        (
            rig.helper.address.clone(),
            Symbol::new(&rig.env, "supply_and_arm")
        )
    );
    let children: std::vec::Vec<_> = root.sub_invocations.iter().map(names).collect();
    assert_eq!(
        children,
        std::vec![
            (rig.pool.address.clone(), Symbol::new(&rig.env, "submit")),
            (
                rig.wallet.address.clone(),
                Symbol::new(&rig.env, "add_context_rule")
            ),
        ]
    );
    let submit = &root.sub_invocations[0];
    assert_eq!(submit.sub_invocations.len(), 1);
    assert_eq!(
        names(&submit.sub_invocations[0]),
        (rig.asset.clone(), Symbol::new(&rig.env, "transfer"))
    );
    assert_eq!(root.sub_invocations[1].sub_invocations.len(), 0);
}

#[test]
fn a_supply_and_arm_works_when_the_wallet_signed_exactly_this_tree() {
    // checks the tree builder of these tests, which everything below rests on, and runs the
    // wallet's real authorization check on the helper's calls
    let rig = Rig::new();
    let tree = rig.supply_tree(&rig.pool.address, AMOUNT, STANDARD, true, true);
    rig.only(&tree);
    rig.call_supply_and_arm(&rig.pool.address, AMOUNT, STANDARD)
        .unwrap();
    assert_eq!(rig.supplied(), AMOUNT);
    assert_eq!(rig.rules(), 2);
}

#[test]
fn a_rearm_works_when_the_wallet_signed_exactly_this_tree() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let old = rig.newest();
    rig.only(&rig.rearm_tree(old, CAUTIOUS, true, true));
    rig.rearm(old, CAUTIOUS).unwrap();
    assert!(rig.wallet.try_get_context_rule(&old).is_err());
    assert_eq!(
        rig.policy.armed(&rig.wallet.address, &rig.newest()).level,
        CAUTIOUS
    );
}

#[test]
fn a_different_amount_than_signed_is_refused() {
    let rig = Rig::new();
    rig.only(&rig.supply_tree(&rig.pool.address, AMOUNT, STANDARD, true, true));
    assert!(rig
        .call_supply_and_arm(&rig.pool.address, AMOUNT + 1, STANDARD)
        .is_err());
    assert_eq!(rig.supplied(), 0);
    assert_eq!(rig.rules(), 1);
    assert_eq!(rig.balance(), FUNDS);
}

#[test]
fn a_different_level_than_signed_is_refused() {
    let rig = Rig::new();
    rig.only(&rig.supply_tree(&rig.pool.address, AMOUNT, STANDARD, true, true));
    assert!(rig
        .call_supply_and_arm(&rig.pool.address, AMOUNT, CAUTIOUS)
        .is_err());
    assert_eq!(rig.rules(), 1);
    assert_eq!(rig.balance(), FUNDS);
}

#[test]
fn a_different_pool_than_signed_is_refused() {
    let rig = Rig::new();
    let other = rig.env.register(StubPool, (rig.pool.address.clone(),));
    rig.only(&rig.supply_tree(&rig.pool.address, AMOUNT, STANDARD, true, true));
    assert!(rig.call_supply_and_arm(&other, AMOUNT, STANDARD).is_err());
    assert_eq!(rig.rules(), 1);
    assert_eq!(rig.balance(), FUNDS);
}

#[test]
fn a_tree_without_the_supply_does_not_allow_it() {
    let rig = Rig::new();
    rig.only(&rig.supply_tree(&rig.pool.address, AMOUNT, STANDARD, false, true));
    assert!(rig
        .call_supply_and_arm(&rig.pool.address, AMOUNT, STANDARD)
        .is_err());
    assert_eq!(rig.balance(), FUNDS);
    assert_eq!(rig.rules(), 1);
}

#[test]
fn a_tree_without_the_rule_does_not_allow_it() {
    let rig = Rig::new();
    rig.only(&rig.supply_tree(&rig.pool.address, AMOUNT, STANDARD, true, false));
    assert!(rig
        .call_supply_and_arm(&rig.pool.address, AMOUNT, STANDARD)
        .is_err());
    // the supply was part of the same call, so it is undone as well
    assert_eq!(rig.supplied(), 0);
    assert_eq!(rig.balance(), FUNDS);
    assert_eq!(rig.rules(), 1);
}

#[test]
fn a_call_with_no_signature_at_all_is_refused() {
    let rig = Rig::new();
    rig.env.set_auths(&[]);
    assert!(rig
        .call_supply_and_arm(&rig.pool.address, AMOUNT, STANDARD)
        .is_err());
    assert_eq!(rig.rules(), 1);
    assert_eq!(rig.balance(), FUNDS);
}

#[test]
fn a_signature_for_a_rearm_does_not_carry_over_to_a_supply_and_arm() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let old = rig.newest();
    rig.only(&rig.rearm_tree(old, STANDARD, true, true));
    assert!(rig
        .call_supply_and_arm(&rig.pool.address, AMOUNT, STANDARD)
        .is_err());
    assert_eq!(rig.supplied(), AMOUNT);
    assert_eq!(rig.rules(), 2);
}

#[test]
fn a_rearm_signed_for_one_rule_cannot_remove_another() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let old = rig.newest();
    // signed for removing the exit rule, called for removing the default rule
    rig.only(&rig.rearm_tree(old, STANDARD, true, true));
    assert!(rig.rearm(0, STANDARD).is_err());
    assert!(rig.wallet.try_get_context_rule(&0).is_ok());
    assert!(rig.wallet.try_get_context_rule(&old).is_ok());
}

#[test]
fn a_rearm_without_the_removal_signed_removes_nothing() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let old = rig.newest();
    rig.only(&rig.rearm_tree(old, STANDARD, false, true));
    assert!(rig.rearm(old, STANDARD).is_err());
    assert!(rig.wallet.try_get_context_rule(&old).is_ok());
    assert_eq!(rig.rules(), 2);
}

#[test]
fn a_rearm_without_the_new_rule_signed_leaves_the_old_one() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let old = rig.newest();
    rig.only(&rig.rearm_tree(old, STANDARD, true, false));
    assert!(rig.rearm(old, STANDARD).is_err());
    assert!(rig.wallet.try_get_context_rule(&old).is_ok());
    assert_eq!(rig.rules(), 2);
}

#[test]
fn a_signed_tree_is_used_once() {
    // the second call under the same entry finds every node of the tree already used
    let rig = Rig::new();
    rig.only(&rig.supply_tree(&rig.pool.address, AMOUNT, STANDARD, true, true));
    rig.call_supply_and_arm(&rig.pool.address, AMOUNT, STANDARD)
        .unwrap();
    assert!(rig
        .call_supply_and_arm(&rig.pool.address, AMOUNT, STANDARD)
        .is_err());
    assert_eq!(rig.supplied(), AMOUNT);
    assert_eq!(rig.rules(), 2);
}

// ---------------------------------------------------------------------------------------------
// The exit rule is out of the helper's reach, and the helper out of the exit rule's
// ---------------------------------------------------------------------------------------------

#[test]
fn a_stranger_cannot_reach_the_helper_through_the_exit_rule() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let exit = rig.newest();
    let env = &rig.env;
    let wallet = &rig.wallet.address;
    let supply = rig.context(
        &rig.helper.address,
        "supply_and_arm",
        vec![
            env,
            wallet.into_val(env),
            rig.pool.address.into_val(env),
            rig.asset.into_val(env),
            AMOUNT.into_val(env),
            rig.policy.address.into_val(env),
            STANDARD.into_val(env),
        ],
    );
    let rearm = rig.context(
        &rig.helper.address,
        "rearm",
        vec![
            env,
            wallet.into_val(env),
            exit.into_val(env),
            rig.pool.address.into_val(env),
            rig.asset.into_val(env),
            rig.policy.address.into_val(env),
            STANDARD.into_val(env),
        ],
    );
    let remove = rig.context(wallet, "remove_context_rule", vec![env, exit.into_val(env)]);
    let add = rig.context(wallet, "add_context_rule", vec![env]);
    for context in [supply, rearm, remove, add] {
        // the exit rule is for calls to the pool: every other context is the wrong type
        assert!(
            rig.check(&[exit], &[context]).is_err(),
            "the exit rule must not accept a call of the helper or of the wallet itself"
        );
    }
}

#[test]
fn the_supply_the_helper_makes_is_not_a_withdrawal_the_exit_rule_would_accept() {
    // the supply, as the wallet's check sees it, is refused by the exit rule: it is request type
    // 0, and the exit rule accepts only a withdrawal to the wallet
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let exit = rig.newest();
    let env = &rig.env;
    let wallet = &rig.wallet.address;
    let supply = rig.context(
        &rig.pool.address,
        "submit",
        vec![
            env,
            wallet.into_val(env),
            wallet.into_val(env),
            wallet.into_val(env),
            vec![env, rig.request(AMOUNT)].into_val(env),
        ],
    );
    assert!(rig.check(&[exit], &[supply]).is_err());
}

#[test]
fn the_helper_never_sends_a_withdrawal() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let old = rig.newest();
    rig.rearm(old, CAUTIOUS).unwrap();
    assert_eq!(rig.pool.requests_seen(), vec![&rig.env, 0u32]);
    assert_eq!(rig.balance(), FUNDS - AMOUNT);
    assert_eq!(rig.supplied(), AMOUNT);
}

// ---------------------------------------------------------------------------------------------
// No state, no administrator, no way to change it
// ---------------------------------------------------------------------------------------------

#[test]
fn the_helper_keeps_nothing() {
    let rig = Rig::new();
    rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
    let old = rig.newest();
    rig.rearm(old, STANDARD).unwrap();
    // it holds no tokens and is not a party to the wallet's position
    assert_eq!(rig.token.balance(&rig.helper.address), 0);
    assert_eq!(rig.pool.get_positions(&rig.helper.address).supply.len(), 0);
    // no storage of any kind in its code, no constructor, no upgrade, no owner
    let source = include_str!("lib.rs");
    for word in [
        ".storage(",
        "__constructor",
        "update_current_contract_wasm",
        "fn upgrade",
        "require_auth_for_args",
    ] {
        assert!(!source.contains(word), "the helper source mentions {word}");
    }
}

#[test]
fn the_helper_exposes_exactly_two_functions() {
    let source = include_str!("lib.rs");
    let public = source
        .lines()
        .filter(|line| line.starts_with("    pub fn "))
        .count();
    assert_eq!(public, 2);
}

// ---------------------------------------------------------------------------------------------
// Resource estimate (run by hand: cargo test -p batch-helper fee_estimates -- --ignored --nocapture)
// ---------------------------------------------------------------------------------------------

/// What the test host counts for the flows, with the fee schedule of the SDK. The contracts run
/// natively here, so the instruction counts and the code reads are not those of the network; the
/// entry counts and bytes are what the notes use.
#[test]
#[ignore]
fn fee_estimates() {
    for guarded in [1u32, 4] {
        // a first call of a contract in the test host bumps its code entry for the whole of its
        // life, which no real transaction pays for: touch every contract once before measuring
        let rig = Rig::new();
        for index in 1..guarded {
            let asset = Address::generate(&rig.env);
            rig.pool.add_reserve(&asset, &C, &L);
            rig.oracle.set_price(&asset, &ONE);
            rig.pool.set_supply(&rig.wallet.address, &index, &AMOUNT);
        }
        rig.wallet.get_context_rules_count();
        rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
        let old = rig.newest();
        rig.rearm(old, STANDARD).unwrap();
        let old = rig.newest();
        rig.rearm(old, STANDARD).unwrap();
        let resources = rig.env.cost_estimate().resources();
        let fee = rig.env.cost_estimate().fee();
        std::eprintln!("warm rearm, {guarded} guarded: {resources:?} fee {fee:?}");

        let rig = Rig::new();
        for index in 1..guarded {
            let asset = Address::generate(&rig.env);
            rig.pool.add_reserve(&asset, &C, &L);
            rig.oracle.set_price(&asset, &ONE);
            rig.pool.set_supply(&rig.wallet.address, &index, &AMOUNT);
        }
        rig.wallet.get_context_rules_count();
        rig.supply_and_arm(AMOUNT, STANDARD).unwrap();
        let first = rig.env.cost_estimate().resources();
        let fee = rig.env.cost_estimate().fee();
        std::eprintln!("first supply_and_arm, {guarded} guarded: {first:?} fee {fee:?}");
    }
}
