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

/// The alarm in its fixed order: cover first, then each watched asset in the order recorded.
/// Readings are taken only when needed, so nothing is read after the first alarm: an exit does not
/// depend on a feed that is read after the danger has already been seen.
pub fn evaluate(
    tokens_anchor: i128,
    watched: impl IntoIterator<Item = Watched>,
    cover: impl FnOnce() -> Cover,
    mut price: impl FnMut(usize) -> Option<i128>,
) -> Reason {
    let cover = cover();
    if cover_leaving(cover.queued_pct, cover.tokens, tokens_anchor) {
        return Reason::Backstop;
    }
    for (index, watched) in watched.into_iter().enumerate() {
        let reason = asset_reason(watched, price(index));
        if reason != Reason::Quiet {
            return reason;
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

    #[test]
    fn evaluate_reads_the_cover_first_and_stops_at_the_first_alarm() {
        use core::cell::Cell;
        let quiet = Cover {
            queued_pct: 0,
            tokens: 10,
        };
        let leaving = Cover {
            queued_pct: QUEUE_LIMIT,
            tokens: 10,
        };
        let reads = Cell::new(0);
        let prices = |index: usize| {
            reads.set(reads.get() + 1);
            [Some(100), None, Some(500)][index]
        };
        let assets = [watched(100), watched(100), watched(100)];

        assert_eq!(evaluate(10, assets, || leaving, prices), Reason::Backstop);
        assert_eq!(reads.get(), 0);

        // the second asset has no price: the third is never read
        assert_eq!(evaluate(10, assets, || quiet, prices), Reason::NoPrice);
        assert_eq!(reads.get(), 2);

        reads.set(0);
        let prices = |index: usize| {
            reads.set(reads.get() + 1);
            [Some(100), Some(100), Some(500)][index]
        };
        assert_eq!(evaluate(10, assets, || quiet, prices), Reason::OutsideBand);
        assert_eq!(reads.get(), 3);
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
}
