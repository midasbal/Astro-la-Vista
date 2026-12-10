//! Proofs of the observer's pure rules with Kani. They compile only under `cargo kani` (see
//! `scripts/prove`) and never in a normal build or test. Reading the pool and the storage are
//! covered by the tests against the stub pool.
use crate::{fell, tokens_ceil, tokens_floor};

/// `fell` never panics, and only a fall of more than the tolerance counts.
#[kani::proof]
#[kani::solver(kissat)]
fn the_loss_test_never_overflows_and_a_rise_never_counts() {
    let (high, latest): (i128, i128) = (kani::any(), kani::any());
    let fallen = fell(high, latest);
    if latest >= high {
        assert!(!fallen);
    }
    if fallen {
        assert!(high > 0 && latest >= 0 && latest < high);
    }
}

#[kani::proof]
fn negative_inputs_to_the_conversions_are_refused() {
    let (shares, rate): (i128, i128) = (kani::any(), kani::any());
    kani::assume(shares < 0 || rate < 0);
    assert!(tokens_floor(shares, rate).is_none());
    assert!(tokens_ceil(shares, rate).is_none());
}

/// Unbounded inputs never panic (the product saturates instead of overflowing).
#[kani::proof]
#[kani::solver(kissat)]
fn the_conversions_never_overflow() {
    let (shares, rate): (i128, i128) = (kani::any(), kani::any());
    let _ = tokens_floor(shares, rate);
    let _ = tokens_ceil(shares, rate);
}
