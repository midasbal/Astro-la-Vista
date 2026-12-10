//! Enforcement (C): what the wallet's own authorization check lets through under the exit rule,
//! with nobody's signature. These run the real account wasm, which calls the policy.
use super::*;
use crate::types::Error;

const NO_ALARM: u32 = Error::NoAlarm as u32;
const NOT_EXIT: u32 = Error::NotExit as u32;
const WRONG_TARGET: u32 = Error::WrongTarget as u32;
const NOT_INSTALLED: u32 = Error::NotInstalled as u32;

/// A wallet armed on a pool of two reserves, with the alarm on because the first price jumped.
fn alarmed() -> (World, u32) {
    let w = World::new(2);
    let rule = w.arm(&w.assets[0], 0);
    w.price_at_bps(&w.assets[1], 100_000);
    (w, rule)
}

fn quiet() -> (World, u32) {
    let w = World::new(2);
    let rule = w.arm(&w.assets[0], 0);
    (w, rule)
}

#[test]
fn an_exit_is_accepted_while_the_alarm_is_on_and_needs_no_signature() {
    let (w, rule) = alarmed();
    assert_eq!(w.check(rule, &[w.withdraw(i128::MAX)]), Ok(()));
}

#[test]
fn an_accepted_exit_publishes_an_exit_event() {
    let (w, rule) = alarmed();
    w.check(rule, &[w.withdraw(i128::MAX)]).unwrap();
    assert_eq!(w.policy_events().len(), 1);
}

#[test]
fn c1_c17_an_exit_while_the_alarm_is_quiet_is_refused() {
    let (w, rule) = quiet();
    assert_eq!(w.check(rule, &[w.withdraw(i128::MAX)]), Err(NO_ALARM));
}

#[test]
fn every_alarm_reason_lets_the_exit_through() {
    let (w, rule) = quiet();
    w.backstop
        .set(&w.pool.address, &QUEUE_LIMIT, &10_000_000_000);
    assert_eq!(w.check(rule, &[w.withdraw(i128::MAX)]), Ok(()));
    w.backstop.set(&w.pool.address, &0, &10_000_000_000);
    assert_eq!(w.check(rule, &[w.withdraw(i128::MAX)]), Err(NO_ALARM));
    w.oracle.clear_price(&w.assets[1]);
    assert_eq!(w.check(rule, &[w.withdraw(i128::MAX)]), Ok(()));
}

#[test]
fn c2_a_recipient_other_than_the_wallet_is_refused() {
    let (w, rule) = alarmed();
    let me = &w.account.address;
    let thief = Address::generate(&w.env);
    let call = w.submit(me, me, &thief, &[w.request(WITHDRAW, i128::MAX)]);
    assert_eq!(w.check(rule, &[call]), Err(WRONG_TARGET));
}

#[test]
fn c3_another_spender_or_another_owner_is_refused() {
    let (w, rule) = alarmed();
    let me = &w.account.address;
    let other = Address::generate(&w.env);
    let by_other_spender = w.submit(me, &other, me, &[w.request(WITHDRAW, i128::MAX)]);
    let from_other_owner = w.submit(&other, me, me, &[w.request(WITHDRAW, i128::MAX)]);
    assert_eq!(w.check(rule, &[by_other_spender]), Err(WRONG_TARGET));
    assert_eq!(w.check(rule, &[from_other_owner]), Err(WRONG_TARGET));
}

#[test]
fn c4_supplying_borrowing_mixing_and_an_empty_list_are_refused() {
    let (w, rule) = alarmed();
    let me = &w.account.address;
    for request_type in [0, 2, 4, 5] {
        let call = w.submit(me, me, me, &[w.request(request_type, i128::MAX)]);
        assert_eq!(w.check(rule, &[call]), Err(NOT_EXIT), "type {request_type}");
    }
    let mixed = w.submit(
        me,
        me,
        me,
        &[w.request(WITHDRAW, i128::MAX), w.request(2, i128::MAX)],
    );
    assert_eq!(w.check(rule, &[mixed]), Err(NOT_EXIT));
    let empty = w.submit(me, me, me, &[]);
    assert_eq!(w.check(rule, &[empty]), Err(NOT_EXIT));
}

#[test]
fn c5_every_request_type_other_than_the_plain_withdrawal_is_refused() {
    let (w, rule) = alarmed();
    let me = &w.account.address;
    for request_type in [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 99, u32::MAX] {
        let call = w.submit(me, me, me, &[w.request(request_type, i128::MAX)]);
        assert_eq!(w.check(rule, &[call]), Err(NOT_EXIT), "type {request_type}");
    }
    let call = w.submit(me, me, me, &[w.request(1, i128::MAX)]);
    assert_eq!(w.check(rule, &[call]), Ok(()));
}

#[test]
fn c6_zero_and_negative_amounts_are_refused() {
    let (w, rule) = alarmed();
    let me = &w.account.address;
    for amount in [0, -1, i128::MIN] {
        let call = w.submit(me, me, me, &[w.request(WITHDRAW, amount)]);
        assert_eq!(w.check(rule, &[call]), Err(NOT_EXIT), "amount {amount}");
    }
}

#[test]
fn c7_claims_allowance_submits_and_flash_loans_are_refused() {
    let (w, rule) = alarmed();
    let env = &w.env;
    let me = &w.account.address;
    let pool = &w.pool.address;
    let claim = w.call(
        pool,
        "claim",
        vec![
            env,
            me.into_val(env),
            Vec::<u32>::new(env).into_val(env),
            me.into_val(env),
        ],
    );
    let allowance = w.call(
        pool,
        "submit_with_allowance",
        vec![
            env,
            me.into_val(env),
            me.into_val(env),
            me.into_val(env),
            Vec::from_slice(env, &[w.request(WITHDRAW, i128::MAX)]).into_val(env),
        ],
    );
    let flash = w.call(
        pool,
        "flash_loan",
        vec![env, me.into_val(env), me.into_val(env), 1u32.into_val(env)],
    );
    for call in [claim, allowance, flash] {
        assert_eq!(w.check(rule, &[call]), Err(NOT_EXIT));
    }
}

#[test]
fn c7_a_call_with_the_wrong_number_of_arguments_is_refused() {
    let (w, rule) = alarmed();
    let me = &w.account.address;
    let short = w.call(&w.pool.address, "submit", vec![&w.env, me.into_val(&w.env)]);
    assert_eq!(w.check(rule, &[short]), Err(NOT_EXIT));
}

#[test]
fn c7_arguments_of_the_wrong_type_are_refused() {
    let (w, rule) = alarmed();
    let env = &w.env;
    let me = &w.account.address;
    let garbled = w.call(
        &w.pool.address,
        "submit",
        vec![
            env,
            me.into_val(env),
            me.into_val(env),
            me.into_val(env),
            5u32.into_val(env),
        ],
    );
    assert_eq!(w.check(rule, &[garbled]), Err(NOT_EXIT));
    let not_addresses = w.call(
        &w.pool.address,
        "submit",
        vec![
            env,
            1u32.into_val(env),
            me.into_val(env),
            me.into_val(env),
            Vec::<Request>::new(env).into_val(env),
        ],
    );
    assert_eq!(w.check(rule, &[not_addresses]), Err(NOT_EXIT));
}

#[test]
fn c8_a_call_to_another_pool_or_a_token_transfer_does_not_match_the_rule() {
    let (w, rule) = alarmed();
    let env = &w.env;
    let me = &w.account.address;
    let other_pool = Address::generate(env);
    let elsewhere = w.call(
        &other_pool,
        "submit",
        vec![
            env,
            me.into_val(env),
            me.into_val(env),
            me.into_val(env),
            Vec::from_slice(env, &[w.request(WITHDRAW, i128::MAX)]).into_val(env),
        ],
    );
    let transfer = w.call(
        &w.assets[0],
        "transfer",
        vec![
            env,
            me.into_val(env),
            other_pool.into_val(env),
            1i128.into_val(env),
        ],
    );
    assert!(w.check(rule, &[elsewhere]).is_err());
    assert!(w.check(rule, &[transfer]).is_err());
}

#[test]
fn c9_wallet_administration_is_refused_under_the_exit_rule() {
    let (w, rule) = alarmed();
    let env = &w.env;
    let account = &w.account.address;
    let admin = [
        w.call(
            account,
            "remove_context_rule",
            vec![env, rule.into_val(env)],
        ),
        w.call(
            account,
            "remove_context_rule",
            vec![env, 0u32.into_val(env)],
        ),
        w.call(
            account,
            "remove_policy",
            vec![env, rule.into_val(env), 0u32.into_val(env)],
        ),
        w.call(
            account,
            "remove_signer",
            vec![env, 0u32.into_val(env), 0u32.into_val(env)],
        ),
    ];
    for call in admin {
        assert!(w.check(rule, &[call]).is_err());
    }
}

#[test]
fn c9_the_passkey_rule_without_a_signature_authorizes_nothing() {
    let (w, _) = alarmed();
    assert!(w.check(0, &[w.withdraw(i128::MAX)]).is_err());
    let call = w.call(
        &w.account.address,
        "remove_context_rule",
        vec![&w.env, 1u32.into_val(&w.env)],
    );
    assert!(w.check(0, &[call]).is_err());
}

#[test]
fn c10_a_stranger_cannot_uninstall_the_policy() {
    let (w, rule) = alarmed();
    let rule_val: Val = w.account.get_context_rule(&rule).into_val(&w.env);
    w.env.set_auths(&[]);
    assert!(w
        .policy
        .try_uninstall(&rule_val, &w.account.address)
        .is_err());
    assert_eq!(w.alarm(rule), 4);
}

#[test]
fn c11_install_and_enforce_called_directly_fail_for_want_of_the_wallets_authorization() {
    let (w, rule) = alarmed();
    let rule_val: Val = w.account.get_context_rule(&rule).into_val(&w.env);
    let withdraw = w.withdraw(i128::MAX);
    w.env.set_auths(&[]);
    let params = w.params(&w.assets[0], 0);
    assert!(w
        .policy
        .try_install(&params, &rule_val, &w.account.address)
        .is_err());
    assert!(w
        .policy
        .try_enforce(
            &withdraw,
            &Val::VOID.into_val(&w.env),
            &rule_val,
            &w.account.address
        )
        .is_err());
}

#[test]
fn c12_adding_a_signer_a_policy_or_an_expiry_to_the_exit_rule_is_refused() {
    let (w, rule) = alarmed();
    let env = &w.env;
    let account = &w.account.address;
    let thief = account::Signer::Delegated(Address::generate(env));
    let calls = [
        w.call(
            account,
            "add_signer",
            vec![env, rule.into_val(env), thief.into_val(env)],
        ),
        w.call(
            account,
            "add_policy",
            vec![
                env,
                rule.into_val(env),
                Address::generate(env).into_val(env),
                Val::VOID.into_val(env),
            ],
        ),
        w.call(
            account,
            "update_context_rule_valid_until",
            vec![env, rule.into_val(env), Some(5u32).into_val(env)],
        ),
    ];
    for call in calls {
        assert!(w.check(rule, &[call]).is_err());
    }
}

#[test]
fn c13_the_wallets_execute_and_upgrade_are_refused_under_the_exit_rule() {
    let (w, rule) = alarmed();
    let env = &w.env;
    let account = &w.account.address;
    let me = account.clone();
    let execute = w.call(
        account,
        "execute",
        vec![
            env,
            w.pool.address.into_val(env),
            Symbol::new(env, "submit").into_val(env),
            Vec::<Val>::new(env).into_val(env),
        ],
    );
    let upgrade = w.call(
        account,
        "upgrade",
        vec![
            env,
            BytesN::from_array(env, &[1; 32]).into_val(env),
            me.into_val(env),
        ],
    );
    assert!(w.check(rule, &[execute]).is_err());
    assert!(w.check(rule, &[upgrade]).is_err());
}

#[test]
fn c14_a_rule_that_does_not_exist_is_refused() {
    let (w, rule) = alarmed();
    assert!(w.check(rule + 40, &[w.withdraw(i128::MAX)]).is_err());
    assert!(w
        .policy
        .try_alarm(&w.account.address, &(rule + 40))
        .is_err());
    assert_eq!(
        w.policy
            .try_armed(&w.account.address, &(rule + 40))
            .err()
            .map(|e| e.ok().map(code_of)),
        Some(Some(NOT_INSTALLED))
    );
}

#[test]
fn c19_a_withdrawal_started_from_someone_elses_account_is_refused() {
    // a contract that calls `submit` on the wallet's behalf still shows the wallet's authorization
    // the same arguments, so a call that names another owner is refused whoever makes it
    let (w, rule) = alarmed();
    let me = &w.account.address;
    let stranger = Address::generate(&w.env);
    let call = w.submit(&stranger, me, me, &[w.request(WITHDRAW, i128::MAX)]);
    assert_eq!(w.check(rule, &[call]), Err(WRONG_TARGET));
}

#[test]
fn c20_two_calls_in_one_authorization_are_each_checked() {
    let (w, rule) = alarmed();
    let me = &w.account.address;
    let supply = w.submit(me, me, me, &[w.request(2, i128::MAX)]);
    assert_eq!(
        w.check_ids(&[rule, rule], &[w.withdraw(i128::MAX), supply]),
        Err(NOT_EXIT)
    );
    assert_eq!(
        w.check_ids(
            &[rule, rule],
            &[w.withdraw(i128::MAX), w.withdraw(i128::MAX - 1)]
        ),
        Ok(())
    );
}

#[test]
fn c25_a_failing_price_feed_fails_the_exit_it_is_neither_an_alarm_nor_a_pass() {
    let (w, rule) = quiet();
    w.oracle.set_failing(&true);
    let outcome = w.check(rule, &[w.withdraw(i128::MAX)]);
    assert!(outcome.is_err());
    assert_ne!(outcome, Err(NO_ALARM));
}

#[test]
fn a_partial_or_whole_plain_withdrawal_is_accepted() {
    let (w, rule) = alarmed();
    for amount in [1, 50_000_000, i128::MAX - 1, i128::MAX] {
        assert_eq!(
            w.check(rule, &[w.withdraw(amount)]),
            Ok(()),
            "amount {amount}"
        );
    }
}

/// A stranger picking the amount of a collateral withdrawal could leave a
/// borrower on the liquidation edge. The exit cannot withdraw collateral at all, whatever the amount.
#[test]
fn a_collateral_withdrawal_is_refused_so_no_borrower_can_be_pushed_to_the_edge() {
    let (w, rule) = alarmed();
    let me = &w.account.address;
    for amount in [1, 50_000_000, i128::MAX] {
        let call = w.submit(me, me, me, &[w.request(3, amount)]);
        assert_eq!(w.check(rule, &[call]), Err(NOT_EXIT), "amount {amount}");
        let mixed = w.submit(
            me,
            me,
            me,
            &[w.request(WITHDRAW, amount), w.request(3, amount)],
        );
        assert_eq!(w.check(rule, &[mixed]), Err(NOT_EXIT), "mixed {amount}");
    }
}

#[test]
fn the_arming_stays_alive_while_the_wallet_is_used() {
    use crate::types::Key;
    use soroban_sdk::testutils::storage::Persistent;
    let (w, rule) = alarmed();
    let key = Key::Armed(w.account.address.clone(), rule);
    let ttl = |w: &World| {
        w.env.as_contract(&w.policy.address, || {
            w.env.storage().persistent().get_ttl(&key)
        })
    };
    let forty_five_days = 45 * 17_280;
    // a new entry starts short of the threshold in this environment, so arming lifts it
    assert_eq!(ttl(&w), forty_five_days);

    w.advance_days(20);
    assert_eq!(ttl(&w), forty_five_days - 20 * 17_280);
    // more than 15 days are left, so a use does not renew it
    w.check(rule, &[w.withdraw(i128::MAX)]).unwrap();
    assert_eq!(ttl(&w), forty_five_days - 20 * 17_280);

    w.advance_days(15);
    // fewer than 15 days are left, so the next use renews it to 45 days
    w.check(rule, &[w.withdraw(i128::MAX)]).unwrap();
    assert_eq!(ttl(&w), forty_five_days);
}

#[test]
fn an_exit_is_still_authorized_when_the_wallet_has_since_withdrawn_everything() {
    let (w, rule) = alarmed();
    w.pool.set_supply(&w.account.address, &0, &0);
    // the policy cannot read the pool during an exit; the pool pays what is there, here nothing
    assert_eq!(w.check(rule, &[w.withdraw(i128::MAX)]), Ok(()));
}
