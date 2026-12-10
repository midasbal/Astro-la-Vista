//! Tests of the exit policy against the real, deployed smart account wasm.
//!
//! The account is the fixture in `tests/fixtures`, byte for byte what runs on testnet. It installs
//! the policy, builds the context rule it hands over, and calls `enforce` from its own `__check_auth`,
//! so the wire format between the two is tested rather than assumed. The pool, factory, backstop and
//! price feed are the stubs of the `test-stubs` crate.
mod alarm;
mod arming;
mod enforce;
mod guard;
mod oracle;
mod views;

use crate::{
    types::{Armed, Params, Request},
    ExitPolicy, ExitPolicyClient,
};
use observer::{Observer, ObserverClient};
use soroban_sdk::{
    auth::{Context, ContractContext},
    map,
    testutils::{Address as _, EnvTestConfig, Ledger},
    vec, Address, BytesN, Env, IntoVal, Symbol, Val, Vec,
};
use test_stubs::{
    StubBackstop, StubBackstopClient, StubFactory, StubFactoryClient, StubOracle, StubOracleClient,
    StubPool, StubPoolClient,
};

// The deployed account wasm, byte for byte. Provenance and license: tests/fixtures/NOTICE.txt
mod account {
    soroban_sdk::contractimport!(file = "tests/fixtures/smart_account.wasm");
}

/// One unit of every price: 14 decimals, as the price feeds report.
pub const ONE: i128 = 100_000_000_000_000;
/// The risk factors of the practice pool: both 0.90.
pub const C: u32 = 9_000_000;
pub const L: u32 = 9_000_000;
/// With C = L = 0.90 the Standard band is +23.45% / -19% and the Cautious band is +11.72% / -9.5%.
pub const STANDARD_UP: i128 = 2_345;
pub const STANDARD_DOWN: i128 = 1_900;
pub const WITHDRAW: u32 = 1;
/// The plain supply the wallet holds in every reserve of a new world.
pub const SUPPLY: i128 = 10_000_000;
pub const QUEUE_LIMIT: i128 = 3_000_000;
const NETWORK_INSTRUCTION_LIMIT: u64 = 400_000_000;
const NETWORK_MEMORY_LIMIT: u64 = 400_000_000;

pub struct World {
    pub env: Env,
    pub owner: Address,
    pub account: account::Client<'static>,
    pub policy: ExitPolicyClient<'static>,
    pub factory: StubFactoryClient<'static>,
    pub backstop: StubBackstopClient<'static>,
    pub oracle: StubOracleClient<'static>,
    /// The independent price feed the policy is deployed with. It lists nothing until a test prices
    /// an asset on it.
    pub reference: StubOracleClient<'static>,
    pub observer: ObserverClient<'static>,
    pub pool: StubPoolClient<'static>,
    /// The pool's reserves, each priced at one unit.
    pub assets: std::vec::Vec<Address>,
}

impl World {
    /// A wallet with its default rule, and a pool with `reserve_count` reserves priced at one unit.
    /// Nothing is armed yet.
    pub fn new(reserve_count: u32) -> World {
        let env = env();
        // the network's instruction cap per transaction; memory is loosened because the test
        // environment itself spends it recording the authorizations it mocks
        env.cost_estimate()
            .budget()
            .reset_limits(NETWORK_INSTRUCTION_LIMIT, NETWORK_MEMORY_LIMIT);
        env.mock_all_auths();
        // a live chain is never at ledger 0, which the observer uses for "no loss yet"
        let mut ledger = env.ledger().get();
        ledger.sequence_number = 1_000_000;
        env.ledger().set(ledger);
        let owner = Address::generate(&env);
        let signers = vec![&env, account::Signer::Delegated(owner.clone())];
        let account_id = env.register(
            account::WASM,
            (signers, soroban_sdk::Map::<Address, Val>::new(&env)),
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
                observer_id.clone(),
                vec![&env, reference_id.clone()],
            ),
        );

        let world = World {
            owner,
            account: account::Client::new(&env, &account_id),
            policy: ExitPolicyClient::new(&env, &policy_id),
            factory: StubFactoryClient::new(&env, &factory_id),
            backstop: StubBackstopClient::new(&env, &backstop_id),
            oracle: StubOracleClient::new(&env, &oracle_id),
            reference: StubOracleClient::new(&env, &reference_id),
            observer: ObserverClient::new(&env, &observer_id),
            pool: StubPoolClient::new(&env, &pool_id),
            assets: (0..reserve_count)
                .map(|_| Address::generate(&env))
                .collect(),
            env,
        };
        world.factory.add_pool(&world.pool.address);
        world.backstop.set(&world.pool.address, &0, &10_000_000_000);
        for (index, asset) in world.assets.iter().enumerate() {
            world.pool.add_reserve(asset, &C, &L);
            world.oracle.set_price(asset, &ONE);
            world
                .pool
                .set_supply(&world.account.address, &(index as u32), &SUPPLY);
        }
        world
    }

    /// Gives the wallet plain supply in the reserve with this index.
    pub fn hold(&self, reserve_index: u32) {
        self.pool
            .set_supply(&self.account.address, &reserve_index, &SUPPLY);
    }

    pub fn params(&self, supplied: &Address, level: u32) -> Params {
        Params {
            pool: self.pool.address.clone(),
            supplied: supplied.clone(),
            level,
        }
    }

    /// Adds a rule for calls to the pool with this policy installed. Returns the rule id.
    pub fn arm(&self, supplied: &Address, level: u32) -> u32 {
        self.try_arm(
            account::ContextRuleType::CallContract(self.pool.address.clone()),
            &self.params(supplied, level),
        )
        .unwrap_or_else(|code| panic!("arming refused with #{code}"))
    }

    /// Adds a rule of any shape. Returns its id, or the contract error code that refused it.
    pub fn try_arm(&self, kind: account::ContextRuleType, params: &Params) -> Result<u32, u32> {
        self.try_arm_with(kind, None, vec![&self.env], params.into_val(&self.env))
    }

    pub fn try_arm_with(
        &self,
        kind: account::ContextRuleType,
        valid_until: Option<u32>,
        signers: Vec<account::Signer>,
        install_param: Val,
    ) -> Result<u32, u32> {
        let policies = map![&self.env, (self.policy.address.clone(), install_param)];
        let name = soroban_sdk::String::from_str(&self.env, "exit");
        match self
            .account
            .try_add_context_rule(&kind, &name, &valid_until, &signers, &policies)
        {
            Ok(Ok(rule)) => Ok(rule.id),
            Ok(Err(_)) => panic!("rule came back in an unexpected shape"),
            Err(Ok(error)) => Err(code_of(error)),
            Err(Err(invoke)) => panic!("host failure while arming: {invoke:?}"),
        }
    }

    /// Whether the wallet's own authorization check accepts these calls under this rule, with nobody's
    /// signature. Returns the contract error code that refused them.
    pub fn check(&self, rule: u32, contexts: &[Context]) -> Result<(), u32> {
        self.check_ids(&[rule], contexts)
    }

    pub fn check_ids(&self, rules: &[u32], contexts: &[Context]) -> Result<(), u32> {
        let env = &self.env;
        // from here on authorizations are real: nothing is mocked
        env.set_auths(&[]);
        let payload = account::AuthPayload {
            context_rule_ids: Vec::from_slice(env, rules),
            signers: soroban_sdk::Map::new(env),
        };
        let contexts = Vec::from_slice(env, contexts);
        match env.try_invoke_contract_check_auth::<soroban_sdk::Error>(
            &self.account.address,
            &BytesN::from_array(env, &[7; 32]),
            payload.into_val(env),
            &contexts,
        ) {
            Ok(()) => Ok(()),
            Err(Ok(error)) => Err(code_of(error)),
            Err(Err(invoke)) => panic!("host failure while checking: {invoke:?}"),
        }
    }

    /// A call of `submit` on the pool, as the wallet's authorization check would see it.
    pub fn submit(
        &self,
        from: &Address,
        spender: &Address,
        to: &Address,
        requests: &[Request],
    ) -> Context {
        let env = &self.env;
        let list = Vec::from_slice(env, requests);
        self.call(
            &self.pool.address,
            "submit",
            vec![
                env,
                from.into_val(env),
                spender.into_val(env),
                to.into_val(env),
                list.into_val(env),
            ],
        )
    }

    /// A withdrawal of the wallet's position to itself.
    pub fn withdraw(&self, amount: i128) -> Context {
        let me = &self.account.address;
        self.submit(me, me, me, &[self.request(WITHDRAW, amount)])
    }

    pub fn request(&self, request_type: u32, amount: i128) -> Request {
        Request {
            address: self
                .assets
                .first()
                .cloned()
                .unwrap_or(Address::generate(&self.env)),
            amount,
            request_type,
        }
    }

    pub fn call(&self, contract: &Address, function: &str, args: Vec<Val>) -> Context {
        Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(&self.env, function),
            args,
        })
    }

    pub fn armed(&self, rule: u32) -> Armed {
        self.policy.armed(&self.account.address, &rule)
    }

    pub fn alarm(&self, rule: u32) -> u32 {
        self.policy.alarm(&self.account.address, &rule)
    }

    /// Moves a watched asset's price to this many basis points of its anchor of one unit.
    pub fn price_at_bps(&self, asset: &Address, bps: i128) {
        self.oracle.set_price(asset, &(ONE * bps / 10_000));
    }

    /// How many events the policy has published since the last top-level call.
    pub fn policy_events(&self) -> std::vec::Vec<soroban_sdk::xdr::ContractEvent> {
        use soroban_sdk::testutils::Events;
        self.env
            .events()
            .all()
            .filter_by_contract(&self.policy.address)
            .events()
            .to_vec()
    }

    pub fn advance_ledgers(&self, ledgers: u32) {
        let mut ledger = self.env.ledger().get();
        ledger.sequence_number += ledgers;
        self.env.ledger().set(ledger);
    }

    pub fn set_time(&self, seconds: u64) {
        let mut ledger = self.env.ledger().get();
        ledger.timestamp = seconds;
        self.env.ledger().set(ledger);
    }

    pub fn advance_days(&self, days: u32) {
        let mut ledger = self.env.ledger().get();
        ledger.sequence_number += days * 17_280;
        self.env.ledger().set(ledger);
    }
}

/// A test environment that leaves no snapshot files behind.
fn env() -> Env {
    Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

fn code_of(error: soroban_sdk::Error) -> u32 {
    assert!(
        error.is_type(soroban_sdk::xdr::ScErrorType::Contract),
        "not a contract error: {error:?}"
    );
    error.get_code()
}

/// The fixture is the exact wasm that runs on testnet.
#[test]
fn the_account_fixture_is_the_deployed_wasm() {
    let env = env();
    let hash = env.deployer().upload_contract_wasm(account::WASM);
    assert_eq!(
        hash.to_array(),
        hex_literal(*b"c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1"),
    );
}

fn hex_literal(text: [u8; 64]) -> [u8; 32] {
    let digit = |c: u8| (c as char).to_digit(16).unwrap() as u8;
    let mut out = [0u8; 32];
    for (i, pair) in text.chunks(2).enumerate() {
        out[i] = digit(pair[0]) << 4 | digit(pair[1]);
    }
    out
}
