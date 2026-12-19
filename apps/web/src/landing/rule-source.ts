// Written by scripts/make-rule-source.ts from the contract source; do not edit by hand. scripts/test/rule.test.ts fails if it differs from the source.
export const RULE_FILE = "contracts/exit-policy/src/decision.rs";
export const RULE_FROM = 72;
export const RULE_TO = 91;
export const RULE_PROOFS = 22;
export const RULE_PROOFS_FILE = "contracts/exit-policy/src/proofs.rs";
export const RULE_LINES: readonly string[] = [
  "if !call.on_armed_pool || !call.is_submit || call.argument_count != SUBMIT_ARGUMENTS {",
  "    return Err(Error::NotExit);",
  "}",
  "for party in call.parties {",
  "    match party {",
  "        Party::Wallet => {}",
  "        Party::Other => return Err(Error::WrongTarget),",
  "        Party::NotAnAddress => return Err(Error::NotExit),",
  "    }",
  "}",
  "let Some(requests) = call.requests else {",
  "    return Err(Error::NotExit);",
  "};",
  "let mut count = 0;",
  "for request in requests {",
  "    match request {",
  "        Some(request) if request.request_type == WITHDRAW && request.amount > 0 => count += 1,",
  "        _ => return Err(Error::NotExit),",
  "    }",
  "}"
];
