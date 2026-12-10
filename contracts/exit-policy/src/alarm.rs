//! The alarm rules as pure functions. Nothing here reads the chain, so every rule can be tested
//! on plain numbers.
//!
//! A price is alarming when it leaves a band around the price recorded at arm time. The band comes
//! from the pool's own risk settings: collateral priced above `1 / (c x l) - 1`, or below
//! `1 - c x l`, is where inflated collateral starts to create bad debt. `c` is the collateral
//! factor of the priced asset and `l` the liability factor of the asset that was supplied.
//! Both widths round down, so the band is never wider than the limits it comes from.

/// Basis points in one whole.
const BPS: i128 = 10_000;
/// Blend carries its risk factors with seven decimals.
const FACTOR_SCALE: i128 = 10_000_000;
/// A queued-withdrawal share of 30% at seven decimals. Blend itself puts a pool on ice at this line.
pub const QUEUE_LIMIT: i128 = 3_000_000;
/// A reference price is dropped when it is older than this: three rounds of Reflector's 5 minute feeds.
pub const REFERENCE_MAX_AGE_SECS: u64 = 900;
/// How far ahead of the ledger a reference's stamp may be and still count. A feed stamps its rounds
/// in the past; a stamp far ahead is a feed misbehaving and is not trusted.
pub const REFERENCE_MAX_SKEW_SECS: u64 = 60;
/// An observation is dropped when it is older than this many ledgers, about a day.
pub const OBSERVATION_MAX_AGE_LEDGERS: u32 = 17_280;
/// A loss recorded within this many ledgers, about a day, keeps a wallet from being armed against
/// the pool. Older losses do not, because only the wallets armed before a loss are warned by it.
pub const RECENT_LOSS_LEDGERS: u32 = 17_280;
/// Bad debt held by the backstop in a reserve counts once it is worth more than this many basis
/// points of the reserve's whole supply.
pub const DEBT_MATERIAL_BPS: i128 = 1;
/// Most decimals a price feed may have for the reference arithmetic.
const MAX_DECIMALS: u32 = 18;
/// Largest price the band arithmetic accepts, so that no product below can overflow.
pub const MAX_PRICE: i128 = i128::MAX / (BPS + u32::MAX as i128);

/// How wide the band is. Cautious is half of Standard.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Level {
    Standard,
    Cautious,
}

impl Level {
    pub fn from_u32(value: u32) -> Option<Level> {
        match value {
            0 => Some(Level::Standard),
            1 => Some(Level::Cautious),
            _ => None,
        }
    }
}

/// Why an exit is allowed. The numbers are the ones the policy reports.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
#[repr(u32)]
pub enum Reason {
    Quiet = 0,
    /// The first-loss cover behind the pool is leaving or has shrunk.
    Backstop = 2,
    /// A watched asset has no usable price.
    NoPrice = 3,
    /// A watched price is outside its band.
    OutsideBand = 4,
    /// The pool's price of a watched asset is above what an independent feed supports.
    Diverged = 5,
    /// The backstop holds bad debt in a guarded reserve worth more than a basis point of its supply.
    BadDebt = 6,
    /// A guarded reserve's share rate fell (a default) after the wallet was armed: suppliers have lost.
    ShareLoss = 7,
}

/// Distance a price may move from its anchor, in basis points, before it counts as an alarm.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Band {
    pub up_bps: u32,
    pub down_bps: u32,
}

/// The band for a watched asset with collateral factor `c_factor` when the supplied asset has
/// liability factor `l_factor`. `None` when the factors are outside (0, 1] or leave no room for a
/// band at all, in which case the pool cannot be armed.
pub fn band(c_factor: u32, l_factor: u32, level: Level) -> Option<Band> {
    let (c, l) = (c_factor as i128, l_factor as i128);
    if c <= 0 || l <= 0 || c > FACTOR_SCALE || l > FACTOR_SCALE {
        return None;
    }
    let product = c * l; // c x l with fourteen decimals
    let unit = FACTOR_SCALE * FACTOR_SCALE;
    let bps_scale = unit / BPS;
    let down = BPS - (product + bps_scale - 1) / bps_scale;
    let up = (BPS * unit / product - BPS).min(u32::MAX as i128);
    let (up, down) = match level {
        Level::Standard => (up, down),
        Level::Cautious => (up / 2, down / 2),
    };
    if up < 1 || down < 1 {
        return None;
    }
    Some(Band {
        up_bps: up as u32,
        down_bps: down as u32,
    })
}

/// A price the band arithmetic can use.
pub fn usable(price: i128) -> bool {
    price > 0 && price <= MAX_PRICE
}

/// Whether `price` lies strictly beyond either line of the band around `anchor`.
/// Both must be usable prices.
pub fn outside(anchor: i128, price: i128, band: Band) -> bool {
    let scaled = price * BPS;
    scaled > anchor * (BPS + band.up_bps as i128) || scaled < anchor * (BPS - band.down_bps as i128)
}

/// Whether the cover behind the pool is leaving: a queued share at or above the limit, or USDC
/// behind it that has fallen below half of what it was at arm time. A zero anchor skips the second test.
pub fn cover_leaving(queued_pct: i128, tokens: i128, tokens_anchor: i128) -> bool {
    queued_pct >= QUEUE_LIMIT || (tokens_anchor > 0 && tokens.saturating_mul(2) < tokens_anchor)
}

/// The highest price that is still quiet: `outside` holds for every price above it.
/// `anchor` must be a usable price.
pub fn upper_limit(anchor: i128, band: Band) -> i128 {
    anchor * (BPS + band.up_bps as i128) / BPS
}

/// The lowest price that is still quiet: `outside` holds for every price below it.
/// `anchor` must be a usable price.
pub fn lower_limit(anchor: i128, band: Band) -> i128 {
    (anchor * (BPS - band.down_bps as i128) + BPS - 1) / BPS
}

/// The fewest backstop tokens that are not yet leaving: `cover_leaving` holds below it.
pub fn tokens_floor(tokens_anchor: i128) -> i128 {
    if tokens_anchor > 0 {
        tokens_anchor / 2 + tokens_anchor % 2
    } else {
        0
    }
}

/// What is read of the first-loss cover behind the pool.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Cover {
    pub queued_pct: i128,
    pub tokens: i128,
}

/// A watched asset: the price recorded at arm time and the band around it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Watched {
    pub anchor: i128,
    pub band: Band,
}

/// What one watched asset says, given the price read for it (`None` when it has none).
pub fn asset_reason(watched: Watched, price: Option<i128>) -> Reason {
    match price.filter(|price| usable(*price)) {
        None => Reason::NoPrice,
        Some(price) if outside(watched.anchor, price, watched.band) => Reason::OutsideBand,
        Some(_) => Reason::Quiet,
    }
}

/// A reference price, as the independent feed reports it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ReferenceFact {
    pub price: i128,
    pub decimals: u32,
    pub timestamp: u64,
}

/// What the observer recorded for one reserve: the share rate and the loss events, and the debt the
/// backstop holds in it against its supply, as of one ledger.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct LossFact {
    pub high: i128,
    pub latest: i128,
    /// The ledger of the observation, which dates the debt and the supply.
    pub ledger: u32,
    /// The ledger at which the last loss was observed, 0 for none, and the rates around it.
    pub loss_ledger: u32,
    pub loss_before: i128,
    pub loss_after: i128,
    pub debt: i128,
    pub supply: i128,
}

/// The highest pool price, in the pool's own decimals, that the reference supports: the reference
/// price raised by the band's upper width. `None` when the reference cannot be used: not a usable
/// price, decimals beyond what the arithmetic takes, or a product too large to hold.
pub fn reference_limit(
    price: i128,
    reference_decimals: u32,
    pool_decimals: u32,
    up_bps: u32,
) -> Option<i128> {
    if !usable(price) || reference_decimals > MAX_DECIMALS || pool_decimals > MAX_DECIMALS {
        return None;
    }
    let mut numerator = price.checked_mul(BPS + up_bps as i128)?;
    let mut denominator = BPS;
    if pool_decimals >= reference_decimals {
        numerator = numerator.checked_mul(10i128.pow(pool_decimals - reference_decimals))?;
    } else {
        denominator *= 10i128.pow(reference_decimals - pool_decimals);
    }
    Some(numerator / denominator)
}

/// Whether the pool's price is above the highest one the reference supports. No limit, no alarm.
pub fn diverged(price: i128, limit: Option<i128>) -> bool {
    matches!(limit, Some(limit) if price > limit)
}

/// Whether a reference price stamped `timestamp` is recent enough at `now`, both in seconds, and not
/// stamped in the future beyond a small skew.
pub fn reference_fresh(timestamp: u64, now: u64) -> bool {
    now.saturating_sub(timestamp) <= REFERENCE_MAX_AGE_SECS
        && timestamp.saturating_sub(now) <= REFERENCE_MAX_SKEW_SECS
}

/// Whether an observation made at ledger `ledger` is recent enough at ledger `now`.
pub fn observation_fresh(ledger: u32, now: u32) -> bool {
    now.saturating_sub(ledger) <= OBSERVATION_MAX_AGE_LEDGERS
}

/// Whether the debt the backstop holds in a reserve is worth more than the threshold's share of the
/// reserve's whole supply. Values that cannot be compared never count; a debt too large to scale is
/// more than any supply.
pub fn material_debt(debt: i128, supply: i128) -> bool {
    if debt <= 0 || supply < 0 {
        return false;
    }
    match debt.checked_mul(BPS) {
        Some(scaled) => scaled > supply.saturating_mul(DEBT_MATERIAL_BPS),
        None => true,
    }
}

/// Whether the observation says the backstop holds material bad debt in the reserve, and is recent
/// enough to count. Bad debt can clear, so an old observation says nothing.
pub fn debt_alarm(fact: LossFact, now_ledger: u32) -> bool {
    observation_fresh(fact.ledger, now_ledger) && material_debt(fact.debt, fact.supply)
}

/// Whether a loss to the reserve's suppliers counts. For a wallet that is armed, it counts when it
/// was observed at or after the ledger of the arming, and for ever after: a loss observed in the
/// very ledger of the arming can only have come after the arming, because arming refuses a pool whose
/// loss was observed within the last day. When arming, a loss counts if it is that recent.
pub fn share_loss(fact: LossFact, armed_ledger: u32, now_ledger: u32, arming: bool) -> bool {
    if fact.loss_ledger == 0 {
        return false;
    }
    if arming {
        now_ledger.saturating_sub(fact.loss_ledger) <= RECENT_LOSS_LEDGERS
    } else {
        fact.loss_ledger >= armed_ledger
    }
}

/// What the alarm needs besides the readings.
#[derive(Clone, Copy, Debug)]
pub struct Basis {
    /// The backstop's tokens at arm time.
    pub tokens_anchor: i128,
    /// The decimals of the pool's price feed.
    pub pool_decimals: u32,
    pub now_ledger: u32,
    pub now_seconds: u64,
    /// The ledger the wallet was armed at.
    pub armed_ledger: u32,
    /// Whether the wallet is being armed now, when a recent loss counts instead of one after the
    /// arming.
    pub arming: bool,
    /// How many reserves the loss guard watches.
    pub guarded: usize,
}

/// The chain, as the alarm reads it. Each reading is taken only when the alarm reaches it. A reading
/// that cannot be had is `None`, which never raises an alarm, except the pool's own price: its
/// absence is the "no price" alarm.
pub trait Readings {
    fn cover(&mut self) -> Cover;
    /// The observer's record of guarded reserve `index`.
    fn loss(&mut self, index: usize) -> Option<LossFact>;
    /// The pool's price of watched asset `index`.
    fn price(&mut self, index: usize) -> Option<i128>;
    /// The independent price of watched asset `index`, if it has a reference.
    fn reference(&mut self, index: usize) -> Option<ReferenceFact>;
    /// The decimals the independent feed of watched asset `index` reports now.
    fn reference_decimals(&mut self, index: usize) -> Option<u32>;
}

/// Whether the pool's `price` is above what a fresh `reference` supports.
pub fn diverges(
    price: i128,
    reference: ReferenceFact,
    pool_decimals: u32,
    up_bps: u32,
    now_seconds: u64,
) -> bool {
    reference_fresh(reference.timestamp, now_seconds)
        && diverged(
            price,
            reference_limit(reference.price, reference.decimals, pool_decimals, up_bps),
        )
}

/// What the recorded losses say, reserve by reserve in the order guarded: bad debt that matters, then
/// a loss to suppliers. Quiet when there is nothing recorded.
pub fn loss_reason(basis: Basis, readings: &mut impl Readings) -> Reason {
    for index in 0..basis.guarded {
        let Some(fact) = readings.loss(index) else {
            continue;
        };
        if debt_alarm(fact, basis.now_ledger) {
            return Reason::BadDebt;
        }
        if share_loss(fact, basis.armed_ledger, basis.now_ledger, basis.arming) {
            return Reason::ShareLoss;
        }
    }
    Reason::Quiet
}

/// The alarm in its fixed order: the cover, then the recorded losses of each guarded reserve, then
/// each watched asset in the order recorded: its pool price against its band, and then against its reference. Nothing is read
/// after the first alarm, so an exit does not depend on a feed that is read after the danger has
/// already been seen.
pub fn evaluate(
    basis: Basis,
    watched: impl IntoIterator<Item = Watched>,
    readings: &mut impl Readings,
) -> Reason {
    let cover = readings.cover();
    if cover_leaving(cover.queued_pct, cover.tokens, basis.tokens_anchor) {
        return Reason::Backstop;
    }
    let loss = loss_reason(basis, readings);
    if loss != Reason::Quiet {
        return loss;
    }
    for (index, watched) in watched.into_iter().enumerate() {
        let price = readings.price(index);
        let reason = asset_reason(watched, price);
        if reason != Reason::Quiet {
            return reason;
        }
        let (Some(price), Some(reference)) = (price, readings.reference(index)) else {
            continue;
        };
        // The decimals were recorded when the wallet was armed. They are read again only when D is
        // about to fire, and D stays quiet unless the feed still reports the same ones.
        if diverges(
            price,
            reference,
            basis.pool_decimals,
            watched.band.up_bps,
            basis.now_seconds,
        ) && readings.reference_decimals(index) == Some(reference.decimals)
        {
            return Reason::Diverged;
        }
    }
    Reason::Quiet
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIDTHS: [(u32, u32); 6] = [
        (9_000_000, 9_000_000),
        (7_500_000, 8_000_000),
        (9_500_000, 9_500_000),
        (1_000_000, 5_000_000),
        (9_990_000, 9_990_000),
        (1, 1),
    ];

    #[test]
    fn b6_cautious_is_half_of_standard() {
        let std = band(9_000_000, 9_000_000, Level::Standard).unwrap();
        let cau = band(9_000_000, 9_000_000, Level::Cautious).unwrap();
        assert_eq!(
            std,
            Band {
                up_bps: 2_345,
                down_bps: 1_900
            }
        );
        assert_eq!(
            cau,
            Band {
                up_bps: 1_172,
                down_bps: 950
            }
        );
    }

    #[test]
    fn b5_a_price_exactly_on_a_line_is_quiet_and_one_unit_beyond_fires() {
        let band = Band {
            up_bps: 2_000,
            down_bps: 1_000,
        };
        let anchor = 100_000_000_000_000;
        assert!(!outside(anchor, 120_000_000_000_000, band));
        assert!(outside(anchor, 120_000_000_000_001, band));
        assert!(!outside(anchor, 90_000_000_000_000, band));
        assert!(outside(anchor, 89_999_999_999_999, band));
    }

    #[test]
    fn factors_outside_zero_to_one_have_no_band() {
        assert_eq!(band(0, 9_000_000, Level::Standard), None);
        assert_eq!(band(9_000_000, 0, Level::Standard), None);
        assert_eq!(band(10_000_001, 9_000_000, Level::Standard), None);
        assert_eq!(band(10_000_000, 10_000_000, Level::Standard), None);
        assert_eq!(band(9_999_500, 9_999_500, Level::Standard), None);
    }

    #[test]
    fn b11_prices_that_are_zero_negative_or_too_large_are_not_usable() {
        assert!(!usable(0));
        assert!(!usable(-1));
        assert!(!usable(i128::MAX));
        assert!(usable(1));
        assert!(usable(MAX_PRICE));
        assert!(!usable(MAX_PRICE + 1));
    }

    #[test]
    fn b7_and_b8_cover_leaving() {
        assert!(!cover_leaving(2_999_999, 1_000, 1_000));
        assert!(cover_leaving(3_000_000, 1_000, 1_000));
        assert!(!cover_leaving(0, 500, 1_000));
        assert!(cover_leaving(0, 499, 1_000));
        // an anchor of zero skips the USDC test
        assert!(!cover_leaving(0, 0, 0));
    }

    /// B15: the band is never wider than the limits it comes from, and no more than one basis
    /// point narrower, so rounding never costs more than a basis point of protection.
    #[test]
    fn b15_rounding_never_widens_the_band_and_loses_at_most_one_basis_point() {
        for (c, l) in WIDTHS {
            let product = c as i128 * l as i128;
            let unit = FACTOR_SCALE * FACTOR_SCALE;
            let b = band(c, l, Level::Standard);
            let Some(b) = b else { continue };
            // up <= 1/(c l) - 1  <=>  (1 + up) c l <= 1
            assert!(
                (BPS + b.up_bps as i128) * product <= BPS * unit,
                "up too wide for {c} {l}"
            );
            // down <= 1 - c l   <=>  (1 - down) >= c l
            assert!(
                (BPS - b.down_bps as i128) * unit >= BPS * product,
                "down too wide for {c} {l}"
            );
            if b.up_bps < u32::MAX {
                assert!(
                    (BPS + b.up_bps as i128 + 1) * product > BPS * unit,
                    "up loses a basis point for {c} {l}"
                );
            }
            assert!(
                (BPS - b.down_bps as i128 - 1) * unit < BPS * product,
                "down loses a basis point for {c} {l}"
            );
        }
    }

    /// Seeded generator, so a failing case can be reproduced.
    struct Seeded(u64);

    impl Seeded {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }

        fn between(&mut self, low: i128, high: i128) -> i128 {
            let wide = ((self.next() as u128) << 64) | self.next() as u128;
            low + (wide % (high - low + 1) as u128) as i128
        }
    }

    /// B16: over 2,000 seeded cases, a price inside the band never alarms, a price beyond either
    /// line always does, and the band respects B15.
    #[test]
    fn b16_two_thousand_random_cases() {
        let mut rng = Seeded(0x5eed_a570_0001);
        let mut checked = 0;
        while checked < 2_000 {
            let c = rng.between(1, 10_000_000) as u32;
            let l = rng.between(1, 10_000_000) as u32;
            let level = if rng.next().is_multiple_of(2) {
                Level::Standard
            } else {
                Level::Cautious
            };
            let Some(b) = band(c, l, level) else { continue };
            checked += 1;

            let product = c as i128 * l as i128;
            let unit = FACTOR_SCALE * FACTOR_SCALE;
            assert!((BPS + b.up_bps as i128) * product <= BPS * unit);
            assert!((BPS - b.down_bps as i128) * unit >= BPS * product);

            let anchor = rng.between(1_000_000, 1_000_000_000_000_000);
            let hi = anchor * (BPS + b.up_bps as i128);
            let lo = anchor * (BPS - b.down_bps as i128);
            // first price strictly above the upper line and last price still inside it
            let first_above = hi / BPS + 1;
            let last_inside = hi / BPS;
            assert!(
                outside(anchor, first_above, b),
                "case {checked}: {first_above} above {hi}"
            );
            assert!(
                !outside(anchor, last_inside, b),
                "case {checked}: {last_inside} inside"
            );
            // last price strictly below the lower line and first price still inside it
            let first_inside = (lo + BPS - 1) / BPS;
            assert!(
                !outside(anchor, first_inside, b),
                "case {checked}: {first_inside} inside"
            );
            if first_inside > 1 {
                assert!(
                    outside(anchor, first_inside - 1, b),
                    "case {checked}: {} below {lo}",
                    first_inside - 1
                );
            }
            let inside = rng.between(first_inside.max(1), last_inside);
            assert!(
                !outside(anchor, inside, b),
                "case {checked}: {inside} inside"
            );
        }
    }

    #[test]
    fn the_limits_are_the_edges_of_the_quiet_range() {
        let mut rng = Seeded(0x5eed_a570_0002);
        for _ in 0..2_000 {
            let anchor = rng.between(1, 1_000_000_000_000_000_000);
            let band = Band {
                up_bps: rng.between(1, 60_000) as u32,
                down_bps: rng.between(1, 9_999) as u32,
            };
            let (upper, lower) = (upper_limit(anchor, band), lower_limit(anchor, band));
            assert!(!outside(anchor, upper, band));
            assert!(outside(anchor, upper + 1, band));
            assert!(!outside(anchor, lower, band));
            assert!(lower <= 1 || outside(anchor, lower - 1, band));
        }
    }

    #[test]
    fn a_price_equal_to_its_anchor_is_never_an_alarm() {
        let mut rng = Seeded(0x5eed_a570_0003);
        for _ in 0..2_000 {
            let anchor = rng.between(1, MAX_PRICE);
            let band = Band {
                up_bps: rng.between(0, u32::MAX as i128) as u32,
                down_bps: rng.between(0, BPS) as u32,
            };
            assert!(!outside(anchor, anchor, band));
            assert_eq!(
                asset_reason(Watched { anchor, band }, Some(anchor)),
                Reason::Quiet
            );
        }
    }

    #[test]
    fn the_token_floor_is_the_first_quiet_amount() {
        for anchor in [0, 1, 2, 3, 1_000, 1_001, i128::MAX] {
            let floor = tokens_floor(anchor);
            assert!(!cover_leaving(0, floor, anchor), "anchor {anchor}");
            assert!(
                floor == 0 || cover_leaving(0, floor - 1, anchor),
                "anchor {anchor}"
            );
        }
    }

    fn watched(anchor: i128) -> Watched {
        Watched {
            anchor,
            band: Band {
                up_bps: 1_000,
                down_bps: 1_000,
            },
        }
    }

    /// Readings from fixed values that count what is read.
    struct Fixed {
        cover: Cover,
        prices: [Option<i128>; 3],
        reads: usize,
    }

    impl Readings for Fixed {
        fn cover(&mut self) -> Cover {
            self.cover
        }
        fn loss(&mut self, _index: usize) -> Option<LossFact> {
            None
        }
        fn price(&mut self, index: usize) -> Option<i128> {
            self.reads += 1;
            self.prices[index]
        }
        fn reference(&mut self, _index: usize) -> Option<ReferenceFact> {
            None
        }
        fn reference_decimals(&mut self, _index: usize) -> Option<u32> {
            None
        }
    }

    fn basis(tokens_anchor: i128) -> Basis {
        Basis {
            tokens_anchor,
            pool_decimals: 14,
            now_ledger: 100_000,
            now_seconds: 10_000,
            armed_ledger: 50_000,
            arming: false,
            guarded: 0,
        }
    }

    #[test]
    fn evaluate_reads_the_cover_first_and_stops_at_the_first_alarm() {
        let quiet = Cover {
            queued_pct: 0,
            tokens: 10,
        };
        let leaving = Cover {
            queued_pct: QUEUE_LIMIT,
            tokens: 10,
        };
        let assets = [watched(100), watched(100), watched(100)];
        let mut readings = Fixed {
            cover: leaving,
            prices: [Some(100), None, Some(500)],
            reads: 0,
        };
        assert_eq!(evaluate(basis(10), assets, &mut readings), Reason::Backstop);
        assert_eq!(readings.reads, 0);

        // the second asset has no price: the third is never read
        readings.cover = quiet;
        assert_eq!(evaluate(basis(10), assets, &mut readings), Reason::NoPrice);
        assert_eq!(readings.reads, 2);

        readings.reads = 0;
        readings.prices = [Some(100), Some(100), Some(500)];
        assert_eq!(
            evaluate(basis(10), assets, &mut readings),
            Reason::OutsideBand
        );
        assert_eq!(readings.reads, 3);
    }

    #[test]
    fn an_asset_with_an_unusable_price_counts_as_having_none() {
        let asset = watched(100);
        assert_eq!(asset_reason(asset, Some(0)), Reason::NoPrice);
        assert_eq!(asset_reason(asset, Some(-5)), Reason::NoPrice);
        assert_eq!(asset_reason(asset, Some(MAX_PRICE + 1)), Reason::NoPrice);
        assert_eq!(asset_reason(asset, None), Reason::NoPrice);
        assert_eq!(asset_reason(asset, Some(100)), Reason::Quiet);
    }

    #[test]
    fn the_reference_limit_is_the_reference_raised_by_the_band_in_the_pools_decimals() {
        // 14 decimals on both: 1.00 raised by 20% is 1.20
        assert_eq!(
            reference_limit(100_000_000_000_000, 14, 14, 2_000),
            Some(120_000_000_000_000)
        );
        // the pool has fewer decimals: 1.00 at 14 decimals is 10_000_000 at 7
        assert_eq!(
            reference_limit(100_000_000_000_000, 14, 7, 2_000),
            Some(12_000_000)
        );
        // the pool has more decimals
        assert_eq!(
            reference_limit(10_000_000, 7, 14, 2_000),
            Some(120_000_000_000_000)
        );
        // rounds down, so the limit is the last quiet price
        assert_eq!(
            reference_limit(100_000_000_000_001, 14, 7, 0),
            Some(10_000_000)
        );
    }

    #[test]
    fn a_reference_that_cannot_be_used_gives_no_limit_and_so_no_alarm() {
        assert_eq!(reference_limit(0, 14, 14, 1_000), None);
        assert_eq!(reference_limit(-5, 14, 14, 1_000), None);
        assert_eq!(reference_limit(MAX_PRICE + 1, 14, 14, 1_000), None);
        assert_eq!(reference_limit(100, 19, 14, 1_000), None);
        assert_eq!(reference_limit(100, 14, 19, 1_000), None);
        // too large once scaled up from 0 to 18 decimals
        assert_eq!(reference_limit(MAX_PRICE, 0, 18, u32::MAX), None);
        assert!(!diverged(i128::MAX, None));
    }

    #[test]
    fn diverged_is_strictly_above_the_limit() {
        assert!(!diverged(120, Some(120)));
        assert!(diverged(121, Some(120)));
        assert!(!diverged(1, Some(120)));
    }

    #[test]
    fn freshness_boundaries() {
        assert!(reference_fresh(1_000, 1_000 + REFERENCE_MAX_AGE_SECS));
        assert!(!reference_fresh(1_000, 1_001 + REFERENCE_MAX_AGE_SECS));
        // a stamp a little ahead is not old; one far ahead is not trusted
        assert!(reference_fresh(1_000 + REFERENCE_MAX_SKEW_SECS, 1_000));
        assert!(!reference_fresh(1_001 + REFERENCE_MAX_SKEW_SECS, 1_000));
        assert!(!reference_fresh(u64::MAX, 1_000));
        assert!(observation_fresh(100, 100 + OBSERVATION_MAX_AGE_LEDGERS));
        assert!(!observation_fresh(100, 101 + OBSERVATION_MAX_AGE_LEDGERS));
        assert!(observation_fresh(500, 100));
    }

    fn fact() -> LossFact {
        LossFact {
            high: 1_000,
            latest: 1_000,
            ledger: 100_000,
            loss_ledger: 0,
            loss_before: 0,
            loss_after: 0,
            debt: 0,
            supply: 1_000_000,
        }
    }

    #[test]
    fn debt_is_material_above_one_basis_point_of_the_supply() {
        // 1 bp of a supply of 1,000,000 is 100
        assert!(!material_debt(100, 1_000_000));
        assert!(material_debt(101, 1_000_000));
        assert!(!material_debt(0, 1_000_000));
        // no supply at all: any debt is more than none
        assert!(material_debt(1, 0));
        assert!(!material_debt(0, 0));
        // values that cannot be compared never count, and a debt too large to scale is material
        assert!(!material_debt(-5, 1_000_000));
        assert!(!material_debt(5, -1));
        assert!(material_debt(i128::MAX, i128::MAX));
        assert!(material_debt(i128::MAX / BPS + 1, i128::MAX));
    }

    #[test]
    fn bad_debt_counts_only_while_the_observation_is_recent() {
        let mut f = fact();
        f.debt = 101;
        assert!(debt_alarm(f, 100_000));
        assert!(debt_alarm(f, 100_000 + OBSERVATION_MAX_AGE_LEDGERS));
        assert!(!debt_alarm(f, 100_001 + OBSERVATION_MAX_AGE_LEDGERS));
        f.debt = 100;
        assert!(!debt_alarm(f, 100_000));
    }

    #[test]
    fn a_loss_counts_for_a_wallet_armed_before_it_for_ever() {
        let mut f = fact();
        assert!(!share_loss(f, 50_000, 100_000, false));
        f.loss_ledger = 60_000;
        // armed earlier: counts, however old the loss or the observation is
        assert!(share_loss(f, 50_000, 60_000, false));
        assert!(share_loss(f, 50_000, u32::MAX, false));
        // armed at the very ledger: a loss observed then came after the arming
        f.loss_ledger = 50_000;
        assert!(share_loss(f, 50_000, 50_000, false));
        // armed later: the loss was already there and does not count
        assert!(!share_loss(f, 50_001, 100_000, false));
    }

    #[test]
    fn arming_counts_a_loss_that_is_recent_and_no_other() {
        let mut f = fact();
        assert!(!share_loss(f, 100_000, 100_000, true));
        f.loss_ledger = 100_000 - RECENT_LOSS_LEDGERS;
        assert!(share_loss(f, 100_000, 100_000, true));
        f.loss_ledger -= 1;
        assert!(!share_loss(f, 100_000, 100_000, true));
        // a loss observed in the ledger of the arming is recent
        f.loss_ledger = 100_000;
        assert!(share_loss(f, 100_000, 100_000, true));
    }

    /// Readings from fixed values that record the order in which they are taken.
    struct Script {
        cover: Cover,
        losses: [Option<LossFact>; 2],
        prices: [Option<i128>; 2],
        references: [Option<ReferenceFact>; 2],
        decimals: [Option<u32>; 2],
        log: std::vec::Vec<&'static str>,
    }

    impl Script {
        fn quiet() -> Script {
            Script {
                cover: Cover {
                    queued_pct: 0,
                    tokens: 10,
                },
                losses: [Some(fact()), Some(fact())],
                prices: [Some(100), Some(100)],
                references: [Some(reference(100)), Some(reference(100))],
                decimals: [Some(14), Some(14)],
                log: std::vec::Vec::new(),
            }
        }
    }

    fn reference(price: i128) -> ReferenceFact {
        ReferenceFact {
            price,
            decimals: 14,
            timestamp: 10_000,
        }
    }

    impl Readings for Script {
        fn cover(&mut self) -> Cover {
            self.log.push("cover");
            self.cover
        }
        fn loss(&mut self, index: usize) -> Option<LossFact> {
            self.log.push(["loss0", "loss1"][index]);
            self.losses[index]
        }
        fn price(&mut self, index: usize) -> Option<i128> {
            self.log.push(["price0", "price1"][index]);
            self.prices[index]
        }
        fn reference(&mut self, index: usize) -> Option<ReferenceFact> {
            self.log.push(["reference0", "reference1"][index]);
            self.references[index]
        }
        fn reference_decimals(&mut self, index: usize) -> Option<u32> {
            self.log.push(["decimals0", "decimals1"][index]);
            self.decimals[index]
        }
    }

    fn two_assets() -> [Watched; 2] {
        [watched(100), watched(100)]
    }

    fn run(script: &mut Script) -> Reason {
        let basis = Basis {
            guarded: 2,
            ..basis(10)
        };
        evaluate(basis, two_assets(), script)
    }

    #[test]
    fn a_quiet_pool_is_read_in_the_fixed_order() {
        let mut script = Script::quiet();
        assert_eq!(run(&mut script), Reason::Quiet);
        assert_eq!(
            script.log,
            [
                "cover",
                "loss0",
                "loss1",
                "price0",
                "reference0",
                "price1",
                "reference1"
            ]
        );
    }

    #[test]
    fn material_bad_debt_is_found_before_anything_after_its_reserve_is_read() {
        let mut script = Script::quiet();
        script.losses[0] = Some(LossFact {
            debt: 101_000,
            ..fact()
        });
        assert_eq!(run(&mut script), Reason::BadDebt);
        assert_eq!(script.log, ["cover", "loss0"]);
    }

    #[test]
    fn a_loss_after_the_arming_is_found_before_any_price_is_read() {
        let mut script = Script::quiet();
        script.losses[1] = Some(LossFact {
            loss_ledger: 60_000,
            ..fact()
        });
        assert_eq!(run(&mut script), Reason::ShareLoss);
        assert_eq!(script.log, ["cover", "loss0", "loss1"]);
    }

    #[test]
    fn a_loss_before_the_arming_is_not_an_alarm() {
        let mut script = Script::quiet();
        script.losses[0] = Some(LossFact {
            loss_ledger: 49_999,
            ..fact()
        });
        assert_eq!(run(&mut script), Reason::Quiet);
    }

    #[test]
    fn a_band_alarm_is_found_before_the_reference_of_that_asset_is_read() {
        let mut script = Script::quiet();
        script.prices[0] = Some(500);
        script.references[0] = Some(reference(1));
        assert_eq!(run(&mut script), Reason::OutsideBand);
        assert!(!script.log.contains(&"reference0"));
        assert!(!script.log.contains(&"price1"));
    }

    #[test]
    fn a_reference_below_the_pool_price_by_more_than_the_band_raises_diverged() {
        let mut script = Script::quiet();
        // the pool says 100; the band is 10%, so a reference of 50 supports up to 55
        script.references[1] = Some(reference(50));
        assert_eq!(run(&mut script), Reason::Diverged);
        assert_eq!(script.log.last(), Some(&"decimals1"));
    }

    #[test]
    fn the_decimals_are_read_only_when_the_alarm_is_about_to_fire_and_must_match() {
        let mut script = Script::quiet();
        assert_eq!(run(&mut script), Reason::Quiet);
        assert!(!script.log.iter().any(|read| read.starts_with("decimals")));

        let mut script = Script::quiet();
        script.references[0] = Some(reference(50));
        script.decimals[0] = Some(7);
        // a mismatch keeps D quiet for that asset, and the next asset is still read
        assert_eq!(run(&mut script), Reason::Quiet);
        assert!(script.log.contains(&"price1"));

        let mut script = Script::quiet();
        script.references[0] = Some(reference(50));
        script.decimals[0] = None;
        assert_eq!(run(&mut script), Reason::Quiet);
    }

    #[test]
    fn a_reading_that_is_missing_or_too_old_never_raises_an_alarm() {
        let mut script = Script::quiet();
        script.losses = [None, None];
        script.references = [None, None];
        assert_eq!(run(&mut script), Reason::Quiet);

        let mut script = Script::quiet();
        script.losses[0] = Some(LossFact {
            debt: 101_000,
            ledger: 100_000 - OBSERVATION_MAX_AGE_LEDGERS - 1,
            ..fact()
        });
        script.references[0] = Some(ReferenceFact {
            price: 1,
            decimals: 14,
            timestamp: 10_000 - REFERENCE_MAX_AGE_SECS - 1,
        });
        assert_eq!(run(&mut script), Reason::Quiet);
    }
}
