//! Arming (U-A): what the policy refuses to install on, and what it records when it accepts.
use super::*;
use crate::types::Error;
use soroban_sdk::testutils::Events;

const NO_PRICE: u32 = Error::NoPrice as u32;
const NOT_POOL: u32 = Error::NotPool as u32;
const BAD_PARAMS: u32 = Error::BadParams as u32;
const BAD_RULE: u32 = Error::BadRule as u32;
const NOT_SUPPLIED: u32 = Error::NotSupplied as u32;

#[test]
fn arming_records_the_pool_the_anchors_and_the_bands() {
    let w = World::new(3);
    w.backstop.set(&w.pool.address, &0, &50_000_000_000);
    w.env.ledger().set_sequence_number(1_234);
    let rule = w.arm(&w.assets[0], 0);
    let armed = w.armed(rule);
    assert_eq!(armed.pool, w.pool.address);
    assert_eq!(armed.oracle, w.oracle.address);
    assert_eq!(armed.level, 0);
    assert_eq!(armed.armed_ledger, 1_234);
    assert_eq!(armed.tokens_anchor, 50_000_000_000);
    assert_eq!(armed.watch.len(), 3);
    for (i, watch) in armed.watch.iter().enumerate() {
        assert_eq!(watch.asset, w.assets[i]);
        assert_eq!(watch.anchor, ONE);
        assert_eq!(
            (watch.up_bps as i128, watch.down_bps as i128),
            (STANDARD_UP, STANDARD_DOWN)
        );
    }
    assert_eq!(
        w.policy.config(),
        (w.factory.address.clone(), w.backstop.address.clone())
    );
    assert_eq!(w.alarm(rule), 0);
}

#[test]
fn arming_publishes_an_armed_event_for_the_sender() {
    let w = World::new(1);
    w.arm(&w.assets[0], 1);
    assert_eq!(
        w.env
            .events()
            .all()
            .filter_by_contract(&w.policy.address)
            .events()
            .len(),
        1
    );
}

#[test]
fn a1_a_catch_all_rule_is_refused() {
    let w = World::new(1);
    let refused = w.try_arm(
        account::ContextRuleType::Default,
        &w.params(&w.assets[0], 0),
    );
    assert_eq!(refused, Err(BAD_RULE));
}

#[test]
fn a1_a_rule_for_another_contract_is_refused() {
    let w = World::new(1);
    let other = account::ContextRuleType::CallContract(Address::generate(&w.env));
    assert_eq!(w.try_arm(other, &w.params(&w.assets[0], 0)), Err(BAD_RULE));
}

#[test]
fn a2_a_rule_with_a_signer_is_refused() {
    let w = World::new(1);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    let signers = vec![&w.env, account::Signer::Delegated(w.owner.clone())];
    let refused = w.try_arm_with(
        kind,
        None,
        signers,
        w.params(&w.assets[0], 0).into_val(&w.env),
    );
    assert_eq!(refused, Err(BAD_RULE));
}

#[test]
fn a3_a_rule_with_an_expiry_is_refused() {
    let w = World::new(1);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    let refused = w.try_arm_with(
        kind,
        Some(5_000_000),
        vec![&w.env],
        w.params(&w.assets[0], 0).into_val(&w.env),
    );
    assert_eq!(refused, Err(BAD_RULE));
}

#[test]
fn a4_a_pool_the_factory_did_not_deploy_is_refused() {
    let w = World::new(1);
    let stranger_pool = w.env.register(StubPool, (w.oracle.address.clone(),));
    StubPoolClient::new(&w.env, &stranger_pool).add_reserve(&w.assets[0], &C, &L);
    let params = Params {
        pool: stranger_pool.clone(),
        supplied: w.assets[0].clone(),
        level: 0,
    };
    let refused = w.try_arm(
        account::ContextRuleType::CallContract(stranger_pool),
        &params,
    );
    assert_eq!(refused, Err(NOT_POOL));
}

#[test]
fn a5_a_supplied_asset_the_pool_does_not_list_is_refused() {
    let w = World::new(2);
    let unknown = Address::generate(&w.env);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    assert_eq!(w.try_arm(kind, &w.params(&unknown, 0)), Err(BAD_PARAMS));
}

#[test]
fn a6_an_unknown_level_is_refused() {
    let w = World::new(1);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    assert_eq!(w.try_arm(kind, &w.params(&w.assets[0], 2)), Err(BAD_PARAMS));
}

#[test]
fn a7_a_watched_asset_without_a_price_refuses_arming() {
    let w = World::new(4);
    w.oracle.clear_price(&w.assets[2]);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    assert_eq!(w.try_arm(kind, &w.params(&w.assets[0], 0)), Err(NO_PRICE));
}

#[test]
fn a7_a_price_of_zero_refuses_arming() {
    let w = World::new(2);
    w.oracle.set_price(&w.assets[1], &0);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    assert_eq!(w.try_arm(kind, &w.params(&w.assets[0], 0)), Err(NO_PRICE));
}

#[test]
fn a7_a_failing_price_feed_fails_arming_rather_than_arming_blind() {
    let w = World::new(2);
    w.oracle.set_failing(&true);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    let refused = w.try_arm(kind, &w.params(&w.assets[0], 0));
    assert!(refused.is_err());
    assert_ne!(refused, Err(NO_PRICE));
}

#[test]
fn a7_reserves_without_collateral_value_are_not_watched_unless_supplied() {
    let w = World::new(2);
    let no_collateral = Address::generate(&w.env);
    w.pool.add_reserve(&no_collateral, &0, &L);
    // no price is needed for it, because it is neither watched nor supplied
    let rule = w.arm(&w.assets[0], 0);
    assert_eq!(w.armed(rule).watch.len(), 2);
    // supplying it makes it watched, and then it needs a price
    w.hold(2);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    assert_eq!(
        w.try_arm(kind.clone(), &w.params(&no_collateral, 0)),
        Err(NO_PRICE)
    );
    w.oracle.set_price(&no_collateral, &ONE);
    let rule = w.try_arm(kind, &w.params(&no_collateral, 0)).unwrap();
    assert_eq!(w.armed(rule).watch.len(), 3);
}

#[test]
fn a7_the_supplied_asset_is_judged_by_the_pools_best_collateral_factor() {
    let w = World::new(1);
    let strong = Address::generate(&w.env);
    w.pool.add_reserve(&strong, &9_500_000, &L);
    w.oracle.set_price(&strong, &ONE);
    let weak = Address::generate(&w.env);
    w.pool.add_reserve(&weak, &5_000_000, &L);
    w.oracle.set_price(&weak, &ONE);
    w.hold(2);
    let rule = w.arm(&weak, 0);
    let widths = |asset: &Address| {
        let watch = w
            .armed(rule)
            .watch
            .iter()
            .find(|x| x.asset == *asset)
            .unwrap();
        (watch.up_bps, watch.down_bps)
    };
    // the supplied asset gets the band of the best collateral factor (0.95), its own factor is ignored
    assert_eq!(widths(&weak), widths(&strong));
    assert_eq!(widths(&strong), (1_695, 1_450));
    // an asset's own factor decides its band when it is not the supplied one
    assert_eq!(
        widths(&w.assets[0]),
        (STANDARD_UP as u32, STANDARD_DOWN as u32)
    );
}

#[test]
fn a8_a_stranger_cannot_arm_or_disarm_directly() {
    let w = World::new(1);
    let rule = w.arm(&w.assets[0], 0);
    let rule_val: Val = w.account.get_context_rule(&rule).into_val(&w.env);
    w.env.set_auths(&[]);
    let params = w.params(&w.assets[0], 0);
    assert!(w
        .policy
        .try_install(&params, &rule_val, &w.account.address)
        .is_err());
    assert!(w
        .policy
        .try_uninstall(&rule_val, &w.account.address)
        .is_err());
    assert_eq!(w.alarm(rule), 0);
}

#[test]
fn a9_install_parameters_of_the_wrong_shape_are_refused() {
    let w = World::new(1);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    let policies = map![&w.env, (w.policy.address.clone(), 7u32.into_val(&w.env))];
    let name = soroban_sdk::String::from_str(&w.env, "exit");
    assert!(w
        .account
        .try_add_context_rule(&kind, &name, &None, &vec![&w.env], &policies)
        .is_err());
}

#[test]
fn a10_two_exit_rules_on_one_wallet_work_independently() {
    let w = World::new(2);
    let standard = w.arm(&w.assets[0], 0);
    let cautious = w.arm(&w.assets[0], 1);
    assert_ne!(standard, cautious);
    // 15% above the anchor: outside the Cautious band, inside the Standard band
    w.price_at_bps(&w.assets[1], 11_500);
    assert_eq!(w.alarm(standard), 0);
    assert_eq!(w.alarm(cautious), 4);
}

#[test]
fn a11_a_pool_with_more_reserves_than_the_bound_is_refused() {
    let w = World::new(17);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    assert_eq!(w.try_arm(kind, &w.params(&w.assets[0], 0)), Err(BAD_PARAMS));
}

#[test]
fn a11_a_pool_at_the_bound_arms() {
    let w = World::new(16);
    let rule = w.arm(&w.assets[0], 0);
    assert_eq!(w.armed(rule).watch.len(), 16);
}

#[test]
fn a12_risk_factors_that_leave_no_room_for_a_band_are_refused() {
    let w = World::new(1);
    let tight = Address::generate(&w.env);
    w.pool.add_reserve(&tight, &10_000_000, &10_000_000);
    w.oracle.set_price(&tight, &ONE);
    w.hold(1);
    let kind = account::ContextRuleType::CallContract(w.pool.address.clone());
    assert_eq!(w.try_arm(kind, &w.params(&tight, 0)), Err(BAD_PARAMS));
}

#[test]
fn the_wallet_removing_the_rule_removes_the_arming() {
    let w = World::new(1);
    let rule = w.arm(&w.assets[0], 0);
    w.account.remove_context_rule(&rule);
    assert!(w.policy.try_alarm(&w.account.address, &rule).is_err());
}

#[test]
fn a11_removing_the_arming_needs_only_the_rule_id() {
    let w = World::new(1);
    let rule = w.arm(&w.assets[0], 0);
    let id: Val = rule.into_val(&w.env);
    let record: Val = map![&w.env, (Symbol::new(&w.env, "id"), id)].into_val(&w.env);
    w.policy.uninstall(&record, &w.account.address);
    assert!(w.policy.try_armed(&w.account.address, &rule).is_err());
}

fn call_rule(w: &World) -> account::ContextRuleType {
    account::ContextRuleType::CallContract(w.pool.address.clone())
}

#[test]
fn a13_arming_needs_a_plain_supply_of_the_supplied_asset() {
    let w = World::new(2);
    w.pool.set_supply(&w.account.address, &0, &0);
    // supplied in the other reserve does not count for this one
    assert_eq!(
        w.try_arm(call_rule(&w), &w.params(&w.assets[0], 0)),
        Err(NOT_SUPPLIED)
    );
    assert!(w.try_arm(call_rule(&w), &w.params(&w.assets[1], 0)).is_ok());
    w.hold(0);
    assert!(w.try_arm(call_rule(&w), &w.params(&w.assets[0], 0)).is_ok());
}

#[test]
fn a13_collateral_is_not_a_supply() {
    let w = World::new(1);
    w.pool.set_supply(&w.account.address, &0, &0);
    w.pool.set_collateral(&w.account.address, &0, &SUPPLY);
    assert_eq!(
        w.try_arm(call_rule(&w), &w.params(&w.assets[0], 0)),
        Err(NOT_SUPPLIED)
    );
}

#[test]
fn a13_another_wallets_supply_does_not_count() {
    let w = World::new(1);
    let stranger = Address::generate(&w.env);
    w.pool.set_supply(&w.account.address, &0, &0);
    w.pool.set_supply(&stranger, &0, &SUPPLY);
    assert_eq!(
        w.try_arm(call_rule(&w), &w.params(&w.assets[0], 0)),
        Err(NOT_SUPPLIED)
    );
}

#[test]
fn a13_the_smallest_positive_supply_is_enough() {
    let w = World::new(1);
    w.pool.set_supply(&w.account.address, &0, &1);
    assert!(w.try_arm(call_rule(&w), &w.params(&w.assets[0], 0)).is_ok());
}

#[test]
fn a13_an_asset_the_pool_does_not_list_is_still_a_parameter_error() {
    let w = World::new(1);
    let unknown = Address::generate(&w.env);
    assert_eq!(
        w.try_arm(call_rule(&w), &w.params(&unknown, 0)),
        Err(BAD_PARAMS)
    );
}

#[test]
fn a13_supply_is_checked_when_arming_only_so_a_later_withdrawal_keeps_the_arming() {
    let w = World::new(1);
    let rule = w.arm(&w.assets[0], 0);
    w.pool.set_supply(&w.account.address, &0, &0);
    assert_eq!(w.alarm(rule), 0);
    assert_eq!(w.armed(rule).watch.len(), 1);
}

#[test]
fn a13_the_index_the_pool_reports_decides_not_the_place_in_the_list() {
    let w = World::new(0);
    let (first, second) = (Address::generate(&w.env), Address::generate(&w.env));
    w.pool.add_reserve_at(&first, &C, &L, &1);
    w.pool.add_reserve_at(&second, &C, &L, &0);
    w.oracle.set_price(&first, &ONE);
    w.oracle.set_price(&second, &ONE);
    w.pool.set_supply(&w.account.address, &1, &SUPPLY);
    assert!(w.try_arm(call_rule(&w), &w.params(&first, 0)).is_ok());
    assert_eq!(
        w.try_arm(call_rule(&w), &w.params(&second, 0)),
        Err(NOT_SUPPLIED)
    );
}

#[test]
fn a13_debt_alone_is_not_a_supply() {
    let w = World::new(1);
    w.pool.set_supply(&w.account.address, &0, &0);
    w.pool.set_liability(&w.account.address, &0, &SUPPLY);
    assert_eq!(
        w.try_arm(call_rule(&w), &w.params(&w.assets[0], 0)),
        Err(NOT_SUPPLIED)
    );
}

#[test]
fn a13_a_wallet_with_no_position_at_all_is_refused() {
    let w = World::new(2);
    w.pool.set_supply(&w.account.address, &0, &0);
    w.pool.set_supply(&w.account.address, &1, &0);
    assert_eq!(
        w.try_arm(call_rule(&w), &w.params(&w.assets[1], 0)),
        Err(NOT_SUPPLIED)
    );
}

#[test]
fn a13_the_other_refusals_come_first() {
    let w = World::new(1);
    w.pool.set_supply(&w.account.address, &0, &0);
    // a catch-all rule, and a pool the factory did not make, are refused for those reasons
    assert_eq!(
        w.try_arm(
            account::ContextRuleType::Default,
            &w.params(&w.assets[0], 0)
        ),
        Err(BAD_RULE)
    );
    let other = w
        .env
        .register(test_stubs::StubPool, (w.oracle.address.clone(),));
    let params = Params {
        pool: other.clone(),
        supplied: w.assets[0].clone(),
        level: 0,
    };
    let kind = account::ContextRuleType::CallContract(other);
    assert_eq!(w.try_arm(kind, &params), Err(NOT_POOL));
}

#[test]
fn a13_arming_again_after_withdrawing_fails_and_keeps_the_first_arming() {
    let w = World::new(1);
    let rule = w.arm(&w.assets[0], 0);
    w.pool.set_supply(&w.account.address, &0, &0);
    assert_eq!(
        w.try_arm(call_rule(&w), &w.params(&w.assets[0], 1)),
        Err(NOT_SUPPLIED)
    );
    assert_eq!(w.armed(rule).level, 0);
}

#[test]
fn a13_naming_a_reserve_held_only_in_a_crumb_does_not_widen_the_bands() {
    let w = World::new(1);
    let crumb = Address::generate(&w.env);
    // a reserve with a much lower liability factor, of which the wallet holds one unit
    w.pool.add_reserve(&crumb, &C, &5_000_000);
    w.oracle.set_price(&crumb, &ONE);
    w.pool.set_supply(&w.account.address, &1, &1);
    let honest = w.arm(&w.assets[0], 0);
    let named_crumb = w.arm(&crumb, 0);
    let widths = |rule: u32, asset: &Address| {
        let watch = w
            .armed(rule)
            .watch
            .iter()
            .find(|x| x.asset == *asset)
            .unwrap();
        (watch.up_bps, watch.down_bps)
    };
    assert_eq!(
        widths(named_crumb, &w.assets[0]),
        widths(honest, &w.assets[0])
    );
    assert_eq!(
        widths(honest, &w.assets[0]),
        (STANDARD_UP as u32, STANDARD_DOWN as u32)
    );
}
