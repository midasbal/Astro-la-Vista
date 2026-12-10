use soroban_sdk::{contracterror, contracttype, Address, Vec};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The alarm is quiet, so nobody may exit the position yet.
    NoAlarm = 1,
    /// The call is not a plain withdrawal from the armed pool.
    NotExit = 2,
    /// A withdrawal that does not start from and end at the wallet.
    WrongTarget = 3,
    /// No rule with this id is armed for this wallet.
    NotInstalled = 4,
    /// The context rule cannot carry the exit rule.
    BadRule = 5,
    /// A watched asset has no usable price, so it cannot be armed.
    NoPrice = 6,
    /// The pool was not deployed by the pool factory.
    NotPool = 7,
    /// The pool, asset or level cannot be armed.
    BadParams = 8,
    /// The wallet holds no plain supply (Blend request type 0) of the asset in the pool.
    NotSupplied = 9,
}

/// What the wallet passes when it installs the policy on a rule.
#[contracttype]
#[derive(Clone)]
pub struct Params {
    pub pool: Address,
    /// The asset the wallet supplied. It is watched even if the pool gives it no collateral value.
    pub supplied: Address,
    /// 0 for Standard, 1 for Cautious.
    pub level: u32,
}

/// One watched asset and the price recorded for it when the rule was armed.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Watch {
    pub asset: Address,
    pub anchor: i128,
    pub up_bps: u32,
    pub down_bps: u32,
}

/// Everything recorded when a rule was armed. Never changed afterwards.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Armed {
    pub pool: Address,
    pub oracle: Address,
    pub level: u32,
    pub armed_ledger: u32,
    /// USDC behind the pool's backstop at arm time. Zero when the backstop was empty.
    pub tokens_anchor: i128,
    pub watch: Vec<Watch>,
}

/// One request of Blend's `submit`.
#[contracttype]
#[derive(Clone)]
pub struct Request {
    pub address: Address,
    pub amount: i128,
    pub request_type: u32,
}

#[contracttype]
#[derive(Clone)]
pub enum Key {
    Factory,
    Backstop,
    Armed(Address, u32),
}
