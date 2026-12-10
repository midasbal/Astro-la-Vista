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
    /// Some alarm is already true, so the wallet cannot be armed: the arming would start with an exit
    /// that anyone could use. Includes a loss to suppliers observed within the last day.
    AlarmOn = 10,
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
    /// The independent feed to compare the pool's price with, when one lists the asset, and the
    /// decimals of its prices.
    pub reference: Option<Address>,
    pub reference_decimals: u32,
}

/// Everything recorded when a rule was armed. Never changed afterwards.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Armed {
    pub pool: Address,
    pub oracle: Address,
    pub level: u32,
    pub armed_ledger: u32,
    /// Backstop tokens held for the pool at arm time. Zero when the backstop was empty.
    pub tokens_anchor: i128,
    /// The decimals of the pool's price feed.
    pub pool_decimals: u32,
    pub watch: Vec<Watch>,
    /// The reserves whose share rate is watched: the supplied asset first, then the others the
    /// wallet held at arm time.
    pub guarded: Vec<Address>,
}

/// What the policy sees of one watched asset right now.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssetStatus {
    pub asset: Address,
    pub anchor: i128,
    /// The feed's latest usable price. `None` when it has none, could not be read, or is older than
    /// Blend's limit of a day or stamped ahead of the ledger beyond a minute.
    pub price: Option<i128>,
    /// How many seconds old the price record is, or `None` when the oracle gave no record. A record
    /// stamped ahead of the ledger shows zero, so a price of age zero with no usable price means a
    /// stamp more than a minute ahead.
    pub price_age: Option<u64>,
    /// Whether the oracle call failed or answered in a shape without a price and a stamp.
    pub oracle_failed: bool,
    /// The highest price that is still quiet.
    pub upper: i128,
    /// The independent feed that lists the asset, if any.
    pub reference: Option<Address>,
    /// Its latest price in its own decimals, or `None` when it has none or the price is too old.
    pub reference_price: Option<i128>,
    /// The decimals the reference had when the wallet was armed, and the ones it reports now.
    pub reference_decimals: u32,
    pub reference_decimals_now: Option<u32>,
    /// The highest pool price the reference supports, in the pool's decimals.
    pub reference_limit: Option<i128>,
    /// How far the pool's price can still rise before it outruns the reference. Negative once it has.
    pub room_reference: Option<i128>,
    /// The lowest price that is still quiet.
    pub lower: i128,
    /// How far the price can still rise before the alarm. Negative once it has.
    pub room_up: Option<i128>,
    /// How far the price can still fall before the alarm. Negative once it has.
    pub room_down: Option<i128>,
}

/// What the observer holds for one guarded reserve.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LossStatus {
    pub asset: Address,
    /// The highest share rate seen since the last loss and the latest, `None` when nothing was
    /// recorded.
    pub high: Option<i128>,
    pub latest: Option<i128>,
    /// The ledger of the last observation, 0 when there is none.
    pub observed_ledger: u32,
    /// The ledger at which the last loss was observed, 0 for none, and the rates around it.
    pub loss_ledger: u32,
    pub loss_before: i128,
    pub loss_after: i128,
    /// What the backstop owes in the reserve and the reserve's supply, in its asset's units.
    pub debt: i128,
    pub supply: i128,
    /// The debt at the pool's prices, when they could be had, and the decimals of those prices.
    pub debt_value: Option<i128>,
    pub price_decimals: u32,
    /// Whether the observation is recent enough for the debt to count.
    pub fresh: bool,
    /// Whether the debt is material now (recent and above one basis point of the supply). It
    /// raises alarm 6 only together with the backstop's state, shown on the status.
    pub bad_debt: bool,
    /// Whether the last loss was observed at or after this wallet was armed.
    pub lost: bool,
}

/// Everything the alarm looks at right now, for one armed rule.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Status {
    /// The same number as `alarm`: 0 quiet, 2 backstop leaving, 3 no price, 4 outside the band, 5 diverged from the
    /// independent feed, 6 material bad debt, 7 a loss to suppliers since the arming. These are alarm numbers, not error numbers.
    pub reason: u32,
    /// The share of the backstop's cover queued for withdrawal, with seven decimals.
    pub queued_pct: i128,
    pub queue_limit: i128,
    /// Backstop tokens held for the pool now, at arm time, and the fewest that is not yet leaving.
    pub tokens: i128,
    pub tokens_anchor: i128,
    pub tokens_floor: i128,
    /// The backstop's size against Blend's default line: the threshold now, and after Blend's bad
    /// debt auction for the debt in `debt_value`, with the line alarm 6 uses.
    pub threshold: i128,
    pub threshold_after: i128,
    pub warning_line: i128,
    /// The value of the bad debt the margin is taken on: the guarded reserves' recent debt, widened
    /// to the debt of every reserve of the pool when the observer holds a recent record of it, which
    /// is read only while a guarded reserve holds material debt (so these two flags are false
    /// otherwise). Whether that record was whole.
    pub debt_value: i128,
    pub pool_debt_fresh: bool,
    pub pool_debt_complete: bool,
    pub losses: Vec<LossStatus>,
    pub assets: Vec<AssetStatus>,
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
    Observer,
    References,
    Armed(Address, u32),
}
