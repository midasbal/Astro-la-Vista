//! The decision to let an exit through, as a pure function of plain facts. Nothing here reads the
//! chain or touches the host, so every rule can be tested on plain data and proven with Kani.
//!
//! The policy gathers the facts from the wallet's authorization and from the chain, `decide` judges
//! them, and `enforce` and the read-only `exit_verdict` both go through the same two steps, so the
//! view cannot disagree with what an exit would do.
//!
//! Extending it: a new alarm is a new `Reason` and a new reading in `alarm::evaluate`; `decide` only
//! asks whether the alarm is on. A new gate on the call itself is a new field of `Call` and a new
//! branch below.
use crate::alarm::Reason;
use crate::types::Error;

/// The only request type of Blend's `submit` an exit may use: withdrawing non-collateral supply. That
/// supply earns interest but is outside the health check, so whoever picks the amount cannot move the
/// wallet toward liquidation, and a partial amount works when the pool has little free liquidity.
/// Collateral (types 2 and 3) is never touched by an exit.
pub const WITHDRAW: u32 = 1;
/// `submit(from, spender, to, requests)`.
pub const SUBMIT_ARGUMENTS: u32 = 4;

/// How one of the three parties of a `submit` relates to the wallet.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Party {
    Wallet,
    Other,
    NotAnAddress,
}

/// One request of the `submit`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct RequestFact {
    pub request_type: u32,
    pub amount: i128,
}

/// A call to a contract, as far as the decision needs it.
pub struct Call<R> {
    /// The callee is the pool the rule was armed for.
    pub on_armed_pool: bool,
    /// The function called is `submit`.
    pub is_submit: bool,
    pub argument_count: u32,
    /// `from`, `spender` and `to`, in that order.
    pub parties: [Party; 3],
    /// The requests, or `None` when the fourth argument is not a list. An element that is not a
    /// request is `None` inside the list.
    pub requests: Option<R>,
}

/// Everything `decide` needs. The alarm is a reading that costs calls to the backstop and the price
/// feed, so it is taken only once the call itself has passed every check.
pub struct Facts<R, A> {
    /// `None` when the authorization is not a contract call.
    pub call: Option<Call<R>>,
    pub alarm: A,
}

/// Accepts a plain withdrawal of the wallet's own position to the wallet while the alarm is on, and
/// returns the reason for the alarm. Otherwise the error says why not. The checks run in a fixed
/// order, so a call is always refused for the same reason.
pub fn decide<R, A>(facts: Facts<R, A>) -> Result<Reason, Error>
where
    R: Iterator<Item = Option<RequestFact>>,
    A: FnOnce() -> Reason,
{
    let Some(call) = facts.call else {
        return Err(Error::NotExit);
    };
    if !call.on_armed_pool || !call.is_submit || call.argument_count != SUBMIT_ARGUMENTS {
        return Err(Error::NotExit);
    }
    for party in call.parties {
        match party {
            Party::Wallet => {}
            Party::Other => return Err(Error::WrongTarget),
            Party::NotAnAddress => return Err(Error::NotExit),
        }
    }
    let Some(requests) = call.requests else {
        return Err(Error::NotExit);
    };
    let mut count = 0;
    for request in requests {
        match request {
            Some(request) if request.request_type == WITHDRAW && request.amount > 0 => count += 1,
            _ => return Err(Error::NotExit),
        }
    }
    if count == 0 {
        return Err(Error::NotExit);
    }
    match (facts.alarm)() {
        Reason::Quiet => Err(Error::NoAlarm),
        reason => Ok(reason),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::cell::Cell;
    use std::vec::{IntoIter, Vec};

    fn withdrawal(amount: i128) -> Option<RequestFact> {
        Some(RequestFact {
            request_type: WITHDRAW,
            amount,
        })
    }

    fn plain_call(requests: Vec<Option<RequestFact>>) -> Call<IntoIter<Option<RequestFact>>> {
        Call {
            on_armed_pool: true,
            is_submit: true,
            argument_count: SUBMIT_ARGUMENTS,
            parties: [Party::Wallet; 3],
            requests: Some(requests.into_iter()),
        }
    }

    /// The outcome, and whether the alarm was read to reach it.
    fn judge(
        call: Call<IntoIter<Option<RequestFact>>>,
        alarm: Reason,
    ) -> (Result<Reason, Error>, bool) {
        let read = Cell::new(false);
        let outcome = decide(Facts {
            call: Some(call),
            alarm: || {
                read.set(true);
                alarm
            },
        });
        (outcome, read.get())
    }

    #[test]
    fn a_plain_withdrawal_is_accepted_with_the_reason_for_the_alarm() {
        let call = plain_call(std::vec![withdrawal(5), withdrawal(1)]);
        assert_eq!(
            judge(call, Reason::OutsideBand),
            (Ok(Reason::OutsideBand), true)
        );
    }

    #[test]
    fn a_quiet_alarm_refuses_even_a_plain_withdrawal() {
        let call = plain_call(std::vec![withdrawal(5)]);
        assert_eq!(judge(call, Reason::Quiet), (Err(Error::NoAlarm), true));
    }

    #[test]
    fn the_alarm_is_not_read_for_a_call_that_is_refused() {
        let wrong_function = Call {
            is_submit: false,
            ..plain_call(std::vec![withdrawal(5)])
        };
        assert_eq!(
            judge(wrong_function, Reason::Backstop),
            (Err(Error::NotExit), false)
        );

        let not_a_request = plain_call(std::vec![withdrawal(5), None]);
        assert_eq!(
            judge(not_a_request, Reason::Backstop),
            (Err(Error::NotExit), false)
        );
    }

    #[test]
    fn a_call_that_is_not_to_a_contract_is_refused() {
        let outcome = decide(Facts::<IntoIter<Option<RequestFact>>, _> {
            call: None,
            alarm: || Reason::Backstop,
        });
        assert_eq!(outcome, Err(Error::NotExit));
    }

    #[test]
    fn parties_are_checked_in_order_and_the_first_failure_names_the_error() {
        let call = Call {
            parties: [Party::Wallet, Party::NotAnAddress, Party::Other],
            ..plain_call(std::vec![withdrawal(5)])
        };
        assert_eq!(judge(call, Reason::Backstop).0, Err(Error::NotExit));
        let call = Call {
            parties: [Party::Wallet, Party::Other, Party::NotAnAddress],
            ..plain_call(std::vec![withdrawal(5)])
        };
        assert_eq!(judge(call, Reason::Backstop).0, Err(Error::WrongTarget));
    }

    #[test]
    fn a_list_that_is_empty_or_missing_is_refused() {
        let empty = plain_call(Vec::new());
        assert_eq!(judge(empty, Reason::Backstop), (Err(Error::NotExit), false));
        let missing = Call {
            requests: None,
            ..plain_call(Vec::new())
        };
        assert_eq!(
            judge(missing, Reason::Backstop),
            (Err(Error::NotExit), false)
        );
    }

    #[test]
    fn one_bad_request_among_good_ones_refuses_the_whole_call() {
        let collateral = Some(RequestFact {
            request_type: 3,
            amount: 5,
        });
        let call = plain_call(std::vec![withdrawal(5), collateral]);
        assert_eq!(judge(call, Reason::Backstop).0, Err(Error::NotExit));
        let call = plain_call(std::vec![withdrawal(5), withdrawal(0)]);
        assert_eq!(judge(call, Reason::Backstop).0, Err(Error::NotExit));
    }
}
