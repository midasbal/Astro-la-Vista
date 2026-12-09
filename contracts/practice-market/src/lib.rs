//! A deliberately thin two-token market for the labeled practice pool.
//!
//! It answers the calls Blend's price adapter makes of a Reflector style feed, so a practice token
//! can be priced the way a real thin Stellar market is. The price comes only from the market's own
//! token balances after real swaps; nothing here lets anyone set a price. It is seeded one unit
//! deep, so a few test dollars move it by an order of magnitude. There is no reset function:
//! the market is put back by a real trade in the opposite direction.
#![no_std]

#[cfg(test)]
extern crate std;
#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token, Address, Env,
    Symbol, Vec,
};

/// Decimals of the prices this market reports.
const DECIMALS: u32 = 14;
const SCALE: i128 = 100_000_000_000_000;
/// The longest history one call may ask for, as in the feed this stands in for.
const MAX_RECORDS: u32 = 20;
/// Trading rounds remembered. More than any call can look back over.
const KEPT_ROUNDS: u32 = 30;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The market holds no tokens yet, or has not been opened.
    NotOpen = 1,
    AlreadyOpen = 2,
    /// The amount is not positive, or too small to buy anything.
    BadAmount = 3,
}

/// How the feed names an asset. This market prices its one token whichever asset is asked about.
#[contracttype]
#[derive(Clone)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// The price at the end of one trading round.
#[contracttype]
#[derive(Clone)]
struct Point {
    round: u64,
    price: i128,
}

#[contracttype]
enum Key {
    Token,
    Quote,
    Resolution,
    History,
}

#[contract]
pub struct Market;

#[contractimpl]
impl Market {
    /// `token` is the practice token, priced in `quote`. `resolution` is the round length in seconds.
    pub fn __constructor(e: Env, token: Address, quote: Address, resolution: u32) {
        e.storage().instance().set(&Key::Token, &token);
        e.storage().instance().set(&Key::Quote, &quote);
        e.storage().instance().set(&Key::Resolution, &resolution);
    }

    /// Records the opening price once the market holds both tokens. Callable once.
    pub fn open(e: Env) {
        if e.storage().instance().has(&Key::History) {
            panic_with_error!(&e, Error::AlreadyOpen);
        }
        let mut history = Vec::new(&e);
        history.push_back(Point {
            round: 0,
            price: spot(&e),
        });
        e.storage().instance().set(&Key::History, &history);
    }

    /// Sells `amount_in` of the quote token for the practice token, or the other way round, at the
    /// constant-product price with no fee. Returns the amount received.
    pub fn swap(e: Env, from: Address, sell_quote: bool, amount_in: i128) -> i128 {
        from.require_auth();
        if amount_in <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        let (token_id, quote_id) = pair(&e);
        let (token_balance, quote_balance) = balances(&e);
        let (sold, bought, reserve_in, reserve_out) = if sell_quote {
            (quote_id, token_id, quote_balance, token_balance)
        } else {
            (token_id, quote_id, token_balance, quote_balance)
        };
        let amount_out = reserve_out * amount_in / (reserve_in + amount_in);
        if amount_out <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        let market = e.current_contract_address();
        token::Client::new(&e, &sold).transfer(&from, &market, &amount_in);
        token::Client::new(&e, &bought).transfer(&market, &from, &amount_out);
        record(&e);
        amount_out
    }

    pub fn resolution(e: Env) -> u32 {
        resolution(&e) as u32
    }

    pub fn decimals(_e: Env) -> u32 {
        DECIMALS
    }

    /// Start of the latest round that has closed.
    pub fn last_timestamp(e: Env) -> u64 {
        let round = resolution(&e);
        (e.ledger().timestamp() / round).saturating_sub(1) * round
    }

    /// The price at the end of the round that starts at `timestamp`: the last trade price up to then.
    /// A round that has not closed yet has no price. A round without trades repeats the previous one.
    pub fn price(e: Env, _asset: Asset, timestamp: u64) -> Option<PriceData> {
        let round = timestamp / resolution(&e) * resolution(&e);
        if round > Self::last_timestamp(e.clone()) {
            return None;
        }
        history(&e)
            .iter()
            .rev()
            .find(|point| point.round <= round)
            .map(|point| PriceData {
                price: point.price,
                timestamp: round,
            })
    }

    pub fn lastprice(e: Env, asset: Asset) -> Option<PriceData> {
        Self::price(e.clone(), asset, Self::last_timestamp(e))
    }

    /// Prices of the latest round and of every round back to `records` rounds earlier, newest first,
    /// so up to `records + 1` entries. More than 20 records is refused.
    pub fn prices(e: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        if records > MAX_RECORDS {
            return None;
        }
        let round = resolution(&e);
        let latest = Self::last_timestamp(e.clone());
        let mut out = Vec::new(&e);
        for back in 0..=records as u64 {
            let Some(timestamp) = latest.checked_sub(round * back) else {
                break;
            };
            if let Some(price) = Self::price(e.clone(), asset.clone(), timestamp) {
                out.push_back(price);
            }
        }
        if out.is_empty() {
            None
        } else {
            Some(out)
        }
    }
}

fn pair(e: &Env) -> (Address, Address) {
    (
        e.storage().instance().get(&Key::Token).unwrap(),
        e.storage().instance().get(&Key::Quote).unwrap(),
    )
}

fn resolution(e: &Env) -> u64 {
    e.storage()
        .instance()
        .get::<_, u32>(&Key::Resolution)
        .unwrap() as u64
}

fn balances(e: &Env) -> (i128, i128) {
    let (token_id, quote_id) = pair(e);
    let market = e.current_contract_address();
    (
        token::Client::new(e, &token_id).balance(&market),
        token::Client::new(e, &quote_id).balance(&market),
    )
}

fn spot(e: &Env) -> i128 {
    let (token_balance, quote_balance) = balances(e);
    if token_balance <= 0 || quote_balance <= 0 {
        panic_with_error!(e, Error::NotOpen);
    }
    quote_balance * SCALE / token_balance
}

fn history(e: &Env) -> Vec<Point> {
    e.storage()
        .instance()
        .get(&Key::History)
        .unwrap_or_else(|| panic_with_error!(e, Error::NotOpen))
}

/// Notes the price after a trade as the price of the current round.
fn record(e: &Env) {
    let round = e.ledger().timestamp() / resolution(e) * resolution(e);
    let mut points = history(e);
    let point = Point {
        round,
        price: spot(e),
    };
    match points.last() {
        Some(last) if last.round == round => {
            points.set(points.len() - 1, point);
        }
        _ => {
            points.push_back(point);
            if points.len() > KEPT_ROUNDS {
                points.pop_front();
            }
        }
    }
    e.storage().instance().set(&Key::History, &points);
}
