// Written by scripts/make-docs-source.ts from the repository; do not edit by hand. scripts/test/docs-developer.test.ts fails if it differs from what the script makes of the sources.
import type { DevSource } from './dev-types.ts';

export const DEV = {
  "excerpts": {
    "decide-tail": {
      "id": "decide-tail",
      "file": "contracts/exit-policy/src/decision.rs",
      "from": 95,
      "to": 98,
      "lang": "rust",
      "lines": [
        "match (facts.alarm)() {",
        "    Reason::Quiet => Err(Error::NoAlarm),",
        "    reason => Ok(reason),",
        "}"
      ]
    },
    "evaluate": {
      "id": "evaluate",
      "file": "contracts/exit-policy/src/alarm.rs",
      "from": 525,
      "to": 565,
      "lang": "rust",
      "lines": [
        "/// The alarm in its fixed order: the cover, then the recorded losses of each guarded reserve, then",
        "/// each watched asset in the order recorded: its pool price against its band, and then against its reference. Nothing is read",
        "/// after the first alarm, so an exit does not depend on a feed that is read after the danger has",
        "/// already been seen.",
        "pub fn evaluate(",
        "    basis: Basis,",
        "    watched: impl IntoIterator<Item = Watched>,",
        "    readings: &mut impl Readings,",
        ") -> Reason {",
        "    let cover = readings.cover();",
        "    if cover_leaving(cover.queued_pct, cover.tokens, basis.tokens_anchor) {",
        "        return Reason::Backstop;",
        "    }",
        "    let loss = loss_reason(basis, cover, readings);",
        "    if loss != Reason::Quiet {",
        "        return loss;",
        "    }",
        "    for (index, watched) in watched.into_iter().enumerate() {",
        "        let price = readings.price(index);",
        "        let reason = asset_reason(watched, price);",
        "        if reason != Reason::Quiet {",
        "            return reason;",
        "        }",
        "        let (Some(price), Some(reference)) = (price, readings.reference(index)) else {",
        "            continue;",
        "        };",
        "        // The decimals were recorded when the wallet was armed. They are read again only when D is",
        "        // about to fire, and D stays quiet unless the feed still reports the same ones.",
        "        if diverges(",
        "            price,",
        "            reference,",
        "            basis.pool_decimals,",
        "            watched.band.up_bps,",
        "            basis.now_seconds,",
        "        ) && readings.reference_decimals(index) == Some(reference.decimals)",
        "        {",
        "            return Reason::Diverged;",
        "        }",
        "    }",
        "    Reason::Quiet",
        "}"
      ]
    },
    "band": {
      "id": "band",
      "file": "contracts/exit-policy/src/alarm.rs",
      "from": 107,
      "to": 131,
      "lang": "rust",
      "lines": [
        "/// The band for a watched asset with collateral factor `c_factor` when the supplied asset has",
        "/// liability factor `l_factor`. `None` when the factors are outside (0, 1] or leave no room for a",
        "/// band at all, in which case the pool cannot be armed.",
        "pub fn band(c_factor: u32, l_factor: u32, level: Level) -> Option<Band> {",
        "    let (c, l) = (c_factor as i128, l_factor as i128);",
        "    if c <= 0 || l <= 0 || c > FACTOR_SCALE || l > FACTOR_SCALE {",
        "        return None;",
        "    }",
        "    let product = c * l; // c x l with fourteen decimals",
        "    let unit = FACTOR_SCALE * FACTOR_SCALE;",
        "    let bps_scale = unit / BPS;",
        "    let down = BPS - (product + bps_scale - 1) / bps_scale;",
        "    let up = (BPS * unit / product - BPS).min(u32::MAX as i128);",
        "    let (up, down) = match level {",
        "        Level::Standard => (up, down),",
        "        Level::Cautious => (up / 2, down / 2),",
        "    };",
        "    if up < 1 || down < 1 {",
        "        return None;",
        "    }",
        "    Some(Band {",
        "        up_bps: up as u32,",
        "        down_bps: down as u32,",
        "    })",
        "}"
      ]
    },
    "outside": {
      "id": "outside",
      "file": "contracts/exit-policy/src/alarm.rs",
      "from": 138,
      "to": 143,
      "lang": "rust",
      "lines": [
        "/// Whether `price` lies strictly beyond either line of the band around `anchor`.",
        "/// Both must be usable prices.",
        "pub fn outside(anchor: i128, price: i128, band: Band) -> bool {",
        "    let scaled = price * BPS;",
        "    scaled > anchor * (BPS + band.up_bps as i128) || scaled < anchor * (BPS - band.down_bps as i128)",
        "}"
      ]
    },
    "cover-leaving": {
      "id": "cover-leaving",
      "file": "contracts/exit-policy/src/alarm.rs",
      "from": 145,
      "to": 149,
      "lang": "rust",
      "lines": [
        "/// Whether the cover behind the pool is leaving: a queued share at or above the limit, or USDC",
        "/// behind it that has fallen below half of what it was at arm time. A zero anchor skips the second test.",
        "pub fn cover_leaving(queued_pct: i128, tokens: i128, tokens_anchor: i128) -> bool {",
        "    queued_pct >= QUEUE_LIMIT || (tokens_anchor > 0 && tokens.saturating_mul(2) < tokens_anchor)",
        "}"
      ]
    },
    "asset-reason": {
      "id": "asset-reason",
      "file": "contracts/exit-policy/src/alarm.rs",
      "from": 217,
      "to": 224,
      "lang": "rust",
      "lines": [
        "/// What one watched asset says, given the price read for it (`None` when it has none).",
        "pub fn asset_reason(watched: Watched, price: Option<i128>) -> Reason {",
        "    match price.filter(|price| usable(*price)) {",
        "        None => Reason::NoPrice,",
        "        Some(price) if outside(watched.anchor, price, watched.band) => Reason::OutsideBand,",
        "        Some(_) => Reason::Quiet,",
        "    }",
        "}"
      ]
    },
    "diverges": {
      "id": "diverges",
      "file": "contracts/exit-policy/src/alarm.rs",
      "from": 486,
      "to": 499,
      "lang": "rust",
      "lines": [
        "/// Whether the pool's `price` is above what a fresh `reference` supports.",
        "pub fn diverges(",
        "    price: i128,",
        "    reference: ReferenceFact,",
        "    pool_decimals: u32,",
        "    up_bps: u32,",
        "    now_seconds: u64,",
        ") -> bool {",
        "    reference_fresh(reference.timestamp, now_seconds)",
        "        && diverged(",
        "            price,",
        "            reference_limit(reference.price, reference.decimals, pool_decimals, up_bps),",
        "        )",
        "}"
      ]
    },
    "share-loss": {
      "id": "share-loss",
      "file": "contracts/exit-policy/src/alarm.rs",
      "from": 435,
      "to": 448,
      "lang": "rust",
      "lines": [
        "/// Whether a loss to the reserve's suppliers counts. For a wallet that is armed, it counts when it",
        "/// was observed at or after the ledger of the arming, and for ever after: a loss observed in the",
        "/// very ledger of the arming can only have come after the arming, because arming refuses a pool whose",
        "/// loss was observed within the last day. When arming, a loss counts if it is that recent.",
        "pub fn share_loss(fact: LossFact, armed_ledger: u32, now_ledger: u32, arming: bool) -> bool {",
        "    if fact.loss_ledger == 0 {",
        "        return false;",
        "    }",
        "    if arming {",
        "        now_ledger.saturating_sub(fact.loss_ledger) <= RECENT_LOSS_LEDGERS",
        "    } else {",
        "        fact.loss_ledger >= armed_ledger",
        "    }",
        "}"
      ]
    },
    "headed": {
      "id": "headed",
      "file": "contracts/exit-policy/src/alarm.rs",
      "from": 422,
      "to": 427,
      "lang": "rust",
      "lines": [
        "/// Whether the debt is material and Blend's own auction for it would leave the backstop within",
        "/// the headroom of the line at which Blend defaults. The auction is taken at its full lot, the",
        "/// most it can draw, so that a fill of any part of it is covered.",
        "pub fn headed_to_suppliers(&self, cover: Cover) -> bool {",
        "    self.material && self.threshold_after(cover) < WARNING_LINE",
        "}"
      ]
    },
    "judge": {
      "id": "judge",
      "file": "contracts/exit-policy/src/lib.rs",
      "from": 455,
      "to": 468,
      "lang": "rust",
      "lines": [
        "/// Gathers the facts about a call, decides, and says why not when the answer is no. It changes",
        "/// nothing, so `enforce` and `exit_verdict` can both call it.",
        "fn judge(",
        "    e: &Env,",
        "    account: &Address,",
        "    rule: u32,",
        "    call: Option<&ContractContext>,",
        ") -> Result<Reason, Error> {",
        "    let armed = load_checked(e, account, rule)?;",
        "    decision::decide(Facts {",
        "        call: call.map(|call| call_facts(e, account, &armed, call)),",
        "        alarm: || read_alarm(e, &armed),",
        "    })",
        "}"
      ]
    },
    "enforce": {
      "id": "enforce",
      "file": "contracts/exit-policy/src/lib.rs",
      "from": 232,
      "to": 256,
      "lang": "rust",
      "lines": [
        "/// Called by the wallet for every authorization that uses this rule. Panics unless the call is",
        "/// a withdrawal of the wallet's own position to the wallet, and the alarm is on.",
        "pub fn enforce(",
        "    e: Env,",
        "    context: Context,",
        "    _authenticated_signers: Val,",
        "    context_rule: Val,",
        "    smart_account: Address,",
        ") {",
        "    smart_account.require_auth();",
        "    let rule = chain::parse_rule(&e, &context_rule);",
        "    let call = match &context {",
        "        Context::Contract(call) => Some(call),",
        "        _ => None,",
        "    };",
        "    let reason = judge(&e, &smart_account, rule.id, call)",
        "        .unwrap_or_else(|error| panic_with_error!(&e, error));",
        "    keep_alive(&e, &Key::Armed(smart_account.clone(), rule.id));",
        "    ExitEvent {",
        "        account: smart_account,",
        "        rule: rule.id,",
        "        reason: reason as u32,",
        "    }",
        "    .publish(&e);",
        "}"
      ]
    },
    "constructor": {
      "id": "constructor",
      "file": "contracts/exit-policy/src/lib.rs",
      "from": 72,
      "to": 91,
      "lang": "rust",
      "lines": [
        "/// Fixes the factory that vouches for pools, the backstop that holds their first-loss cover, the",
        "/// observer that records losses, and the independent price feeds an asset's price is checked",
        "/// against. The observer must trust the same factory and backstop.",
        "pub fn __constructor(",
        "    e: Env,",
        "    factory: Address,",
        "    backstop: Address,",
        "    observer: Address,",
        "    references: Vec<Address>,",
        ") {",
        "    let observed: (Address, Address) =",
        "        e.invoke_contract(&observer, &Symbol::new(&e, \"config\"), Vec::new(&e));",
        "    if references.len() > MAX_REFERENCES || observed != (factory.clone(), backstop.clone()) {",
        "        panic_with_error!(&e, Error::BadParams);",
        "    }",
        "    e.storage().instance().set(&Key::Factory, &factory);",
        "    e.storage().instance().set(&Key::Backstop, &backstop);",
        "    e.storage().instance().set(&Key::Observer, &observer);",
        "    e.storage().instance().set(&Key::References, &references);",
        "}"
      ]
    },
    "arming-refused": {
      "id": "arming-refused",
      "file": "contracts/exit-policy/src/lib.rs",
      "from": 206,
      "to": 219,
      "lang": "rust",
      "lines": [
        "let mut readings = Arming {",
        "    chain: Chain {",
        "        e: &e,",
        "        armed: &armed,",
        "    },",
        "};",
        "let basis = Basis {",
        "    arming: true,",
        "    ..basis(&e, &armed)",
        "};",
        "let watched = armed.watch.iter().map(|watch| watched_of(&watch));",
        "if alarm::evaluate(basis, watched, &mut readings) != Reason::Quiet {",
        "    panic_with_error!(&e, Error::AlarmOn);",
        "}"
      ]
    },
    "armed-struct": {
      "id": "armed-struct",
      "file": "contracts/exit-policy/src/types.rs",
      "from": 55,
      "to": 71,
      "lang": "rust",
      "lines": [
        "/// Everything recorded when a rule was armed. Never changed afterwards.",
        "#[contracttype]",
        "#[derive(Clone, Debug, Eq, PartialEq)]",
        "pub struct Armed {",
        "    pub pool: Address,",
        "    pub oracle: Address,",
        "    pub level: u32,",
        "    pub armed_ledger: u32,",
        "    /// Backstop tokens held for the pool at arm time. Zero when the backstop was empty.",
        "    pub tokens_anchor: i128,",
        "    /// The decimals of the pool's price feed.",
        "    pub pool_decimals: u32,",
        "    pub watch: Vec<Watch>,",
        "    /// The reserves whose share rate is watched: the supplied asset first, then the others the",
        "    /// wallet held at arm time.",
        "    pub guarded: Vec<Address>,",
        "}"
      ]
    },
    "watch-struct": {
      "id": "watch-struct",
      "file": "contracts/exit-policy/src/types.rs",
      "from": 41,
      "to": 53,
      "lang": "rust",
      "lines": [
        "/// One watched asset and the price recorded for it when the rule was armed.",
        "#[contracttype]",
        "#[derive(Clone, Debug, Eq, PartialEq)]",
        "pub struct Watch {",
        "    pub asset: Address,",
        "    pub anchor: i128,",
        "    pub up_bps: u32,",
        "    pub down_bps: u32,",
        "    /// The independent feed to compare the pool's price with, when one lists the asset, and the",
        "    /// decimals of its prices.",
        "    pub reference: Option<Address>,",
        "    pub reference_decimals: u32,",
        "}"
      ]
    },
    "supply-and-arm": {
      "id": "supply-and-arm",
      "file": "contracts/batch-helper/src/lib.rs",
      "from": 84,
      "to": 117,
      "lang": "rust",
      "lines": [
        "/// Supplies `amount` of `asset` to `pool` from `wallet` and adds the exit rule to the wallet, as",
        "/// one step under one authorization of the wallet. The policy sees the supply made here, so a",
        "/// wallet is never supplied and unprotected. `level` is the policy's band level.",
        "pub fn supply_and_arm(",
        "    e: Env,",
        "    wallet: Address,",
        "    pool: Address,",
        "    asset: Address,",
        "    amount: i128,",
        "    policy: Address,",
        "    level: u32,",
        ") {",
        "    wallet.require_auth();",
        "    if amount <= 0 {",
        "        soroban_sdk::panic_with_error!(&e, Error::BadAmount);",
        "    }",
        "    let request = Request {",
        "        address: asset.clone(),",
        "        amount,",
        "        request_type: SUPPLY,",
        "    };",
        "    e.invoke_contract::<Val>(",
        "        &pool,",
        "        &Symbol::new(&e, \"submit\"),",
        "        vec![",
        "            &e,",
        "            wallet.into_val(&e),",
        "            wallet.into_val(&e),",
        "            wallet.into_val(&e),",
        "            vec![&e, request].into_val(&e),",
        "        ],",
        "    );",
        "    add_rule(&e, &wallet, &pool, &asset, &policy, level);",
        "}"
      ]
    },
    "no-admin-policy": {
      "id": "no-admin-policy",
      "file": "contracts/exit-policy/src/lib.rs",
      "from": 13,
      "to": 13,
      "lang": "rust",
      "lines": [
        "//! The policy has no administrator and cannot be upgraded."
      ]
    },
    "no-admin-observer": {
      "id": "no-admin-observer",
      "file": "contracts/observer/src/lib.rs",
      "from": 25,
      "to": 25,
      "lang": "rust",
      "lines": [
        "//! The contract has no administrator and cannot be upgraded."
      ]
    },
    "no-admin-helper": {
      "id": "no-admin-helper",
      "file": "contracts/batch-helper/src/lib.rs",
      "from": 9,
      "to": 10,
      "lang": "rust",
      "lines": [
        "//! - It holds nothing. It has no storage, no constructor, no administrator and no way to be",
        "//!   upgraded or repointed: the only things it knows are its arguments."
      ]
    },
    "proof-central": {
      "id": "proof-central",
      "file": "contracts/exit-policy/src/proofs.rs",
      "from": 769,
      "to": 798,
      "lang": "rust",
      "lines": [
        "let shape_ok = is_a_contract_call",
        "    && on_armed_pool",
        "    && is_submit",
        "    && argument_count == SUBMIT_ARGUMENTS",
        "    && parties.iter().all(|party| *party == Party::Wallet)",
        "    && is_a_list",
        "    && length > 0",
        "    && listed.iter().all(plain);",
        "",
        "let expected = if !shape_ok {",
        "    let first_stranger = parties.iter().find(|party| **party != Party::Wallet);",
        "    let reaches_parties =",
        "        is_a_contract_call && on_armed_pool && is_submit && argument_count == SUBMIT_ARGUMENTS;",
        "    match first_stranger {",
        "        Some(Party::Other) if reaches_parties => Err(Error::WrongTarget),",
        "        _ => Err(Error::NotExit),",
        "    }",
        "} else if alarm_reason == Reason::Quiet {",
        "    Err(Error::NoAlarm)",
        "} else {",
        "    Ok(alarm_reason)",
        "};",
        "",
        "assert_eq!(outcome, expected);",
        "// the alarm is read only after every check of the call has passed",
        "assert_eq!(alarm_read.get(), shape_ok);",
        "// and whatever is accepted came with a real reason",
        "if let Ok(reason) = outcome {",
        "    assert!(reason != Reason::Quiet);",
        "}"
      ]
    },
    "proof-observer": {
      "id": "proof-observer",
      "file": "contracts/observer/src/proofs.rs",
      "from": 6,
      "to": 18,
      "lang": "rust",
      "lines": [
        "/// `fell` never panics, and only a fall of more than the tolerance counts.",
        "#[kani::proof]",
        "#[kani::solver(kissat)]",
        "fn the_loss_test_never_overflows_and_a_rise_never_counts() {",
        "    let (high, latest): (i128, i128) = (kani::any(), kani::any());",
        "    let fallen = fell(high, latest);",
        "    if latest >= high {",
        "        assert!(!fallen);",
        "    }",
        "    if fallen {",
        "        assert!(high > 0 && latest >= 0 && latest < high);",
        "    }",
        "}"
      ]
    },
    "urgency": {
      "id": "urgency",
      "file": "packages/sender/src/alarms.ts",
      "from": 6,
      "to": 18,
      "lang": "ts",
      "lines": [
        "/**",
        " * 3 and 4 are the rescue (the window before an attacker can borrow is about 12 ledgers at alarm 3 and about 2 after it), so they go",
        " * first and with nothing in front of them. 6 may be a stale record after an auction fill, so the reserves are observed and the alarm",
        " * read again before anything leaves. 2 and 7 are detection (notes/25): the same exit, without hurry. Any other number the policy might",
        " * give is acted on as normal: the exit call itself is the policy's verdict, so a surprise never makes the bot do less than ask.",
        " */",
        "export function urgencyOf(alarm: number): Urgency {",
        "  if (!Number.isInteger(alarm) || alarm < 0) throw new RangeError(`An alarm is a whole number from 0, not ${String(alarm)}.`);",
        "  if (alarm === 0) return 'quiet';",
        "  if (alarm === 3 || alarm === 4) return 'urgent';",
        "  if (alarm === 6) return 'observe-first';",
        "  return 'normal';",
        "}"
      ]
    },
    "size-exit": {
      "id": "size-exit",
      "file": "packages/chain/src/exit.ts",
      "from": 9,
      "to": 17,
      "lang": "ts",
      "lines": [
        "/**",
        " * How much to ask for: the position, but never more than what can really be withdrawn (Blend refuses a withdrawal that leaves a",
        " * reserve above its maximum utilization) less a small margin. A partial exit is a normal outcome, not a failure.",
        " */",
        "export function sizeExit(input: { position: bigint; withdrawable: bigint }): bigint {",
        "  const room = input.withdrawable > EXIT_MARGIN ? input.withdrawable - EXIT_MARGIN : 0n;",
        "  const position = input.position > 0n ? input.position : 0n;",
        "  return position < room ? position : room;",
        "}"
      ]
    },
    "budget-defaults": {
      "id": "budget-defaults",
      "file": "packages/sender/src/budget.ts",
      "from": 16,
      "to": 16,
      "lang": "ts",
      "lines": [
        "export const DEFAULT_LIMITS: BudgetLimits = { hour: 20 * XLM, day: 100 * XLM, perWalletPerHour: 12 };"
      ]
    },
    "csp": {
      "id": "csp",
      "file": "packages/chain/src/headers.ts",
      "from": 26,
      "to": 49,
      "lang": "ts",
      "lines": [
        "/**",
        " * The content security policy for one request. A development build adds what the dev server needs (eval for React's debugging,",
        " * its websocket) and leaves out the upgrade of insecure requests, which would break plain http on localhost.",
        " */",
        "export function buildCsp(options: { nonce: string; development: boolean }): string {",
        "  const { nonce, development } = options;",
        "  if (!isNonce(nonce)) throw new Error('The nonce is missing or too short.');",
        "  const directives: string[] = [",
        "    \"default-src 'none'\",",
        "    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? \" 'unsafe-eval'\" : ''}`,",
        "    `style-src 'self' 'nonce-${nonce}'`,",
        "    \"img-src 'self' data:\",",
        "    \"font-src 'self'\",",
        "    `connect-src 'self' ${CONNECT_ALLOW_LIST.join(' ')}${development ? ' ws://localhost:*' : ''}`,",
        "    \"manifest-src 'self'\",",
        "    \"base-uri 'none'\",",
        "    \"form-action 'self'\",",
        "    \"frame-ancestors 'none'\",",
        "    \"object-src 'none'\",",
        "    \"worker-src 'none'\",",
        "  ];",
        "  if (!development) directives.push('upgrade-insecure-requests');",
        "  return directives.join('; ');",
        "}"
      ]
    },
    "host-rule": {
      "id": "host-rule",
      "file": "packages/chain/src/host.ts",
      "from": 21,
      "to": 24,
      "lang": "ts",
      "lines": [
        "/** The canonical host: https, this hostname exactly (no case folding, no trailing dot, no look-alike), no port. */",
        "export function isCanonicalHost(location: HostLocation): boolean {",
        "  return location.protocol === 'https:' && location.hostname === CANONICAL_HOST && location.port === '';",
        "}"
      ]
    },
    "workflow": {
      "id": "workflow",
      "file": ".github/workflows/live-check.yml",
      "from": 7,
      "to": 13,
      "lang": "yaml",
      "lines": [
        "on:",
        "  schedule:",
        "    - cron: '*/15 * * * *'",
        "  workflow_dispatch:",
        "",
        "permissions:",
        "  contents: read"
      ]
    },
    "decision-gates": {
      "id": "decision-gates",
      "file": "contracts/exit-policy/src/decision.rs",
      "from": 72,
      "to": 91,
      "lang": "rust",
      "lines": [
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
      ]
    }
  },
  "constants": {
    "QUEUE_LIMIT": {
      "name": "QUEUE_LIMIT",
      "file": "contracts/exit-policy/src/alarm.rs",
      "line": 15,
      "value": 3000000
    },
    "REFERENCE_MAX_AGE_SECS": {
      "name": "REFERENCE_MAX_AGE_SECS",
      "file": "contracts/exit-policy/src/alarm.rs",
      "line": 17,
      "value": 900
    },
    "REFERENCE_MAX_SKEW_SECS": {
      "name": "REFERENCE_MAX_SKEW_SECS",
      "file": "contracts/exit-policy/src/alarm.rs",
      "line": 20,
      "value": 60
    },
    "POOL_PRICE_MAX_AGE_SECS": {
      "name": "POOL_PRICE_MAX_AGE_SECS",
      "file": "contracts/exit-policy/src/alarm.rs",
      "line": 24,
      "value": 86400
    },
    "BAD_DEBT_MAX_AGE_LEDGERS": {
      "name": "BAD_DEBT_MAX_AGE_LEDGERS",
      "file": "contracts/exit-policy/src/alarm.rs",
      "line": 29,
      "value": 2520
    },
    "RECENT_LOSS_LEDGERS": {
      "name": "RECENT_LOSS_LEDGERS",
      "file": "contracts/exit-policy/src/alarm.rs",
      "line": 32,
      "value": 17280
    },
    "DEBT_MATERIAL_BPS": {
      "name": "DEBT_MATERIAL_BPS",
      "file": "contracts/exit-policy/src/alarm.rs",
      "line": 35,
      "value": 1
    },
    "DEFAULT_LINE": {
      "name": "DEFAULT_LINE",
      "file": "contracts/exit-policy/src/alarm.rs",
      "line": 38,
      "value": 3
    },
    "HEADROOM_TOKENS": {
      "name": "HEADROOM_TOKENS",
      "file": "contracts/exit-policy/src/alarm.rs",
      "line": 42,
      "value": 100
    },
    "MAX_RESERVES": {
      "name": "MAX_RESERVES",
      "file": "contracts/exit-policy/src/lib.rs",
      "line": 38,
      "value": 16
    },
    "MAX_GUARDED": {
      "name": "MAX_GUARDED",
      "file": "contracts/exit-policy/src/lib.rs",
      "line": 40,
      "value": 4
    },
    "MAX_REFERENCES": {
      "name": "MAX_REFERENCES",
      "file": "contracts/exit-policy/src/lib.rs",
      "line": 42,
      "value": 4
    },
    "TTL_THRESHOLD_DAYS": {
      "name": "TTL_THRESHOLD_DAYS",
      "file": "contracts/exit-policy/src/lib.rs",
      "line": 45,
      "value": 15
    },
    "TTL_EXTEND_DAYS": {
      "name": "TTL_EXTEND_DAYS",
      "file": "contracts/exit-policy/src/lib.rs",
      "line": 46,
      "value": 45
    },
    "LOSS_TOLERANCE_BPS": {
      "name": "LOSS_TOLERANCE_BPS",
      "file": "contracts/observer/src/lib.rs",
      "line": 44,
      "value": 1
    },
    "MAX_OTHER_RESERVES": {
      "name": "MAX_OTHER_RESERVES",
      "file": "contracts/observer/src/lib.rs",
      "line": 56,
      "value": 8
    }
  },
  "proofs": {
    "exitPolicy": [
      {
        "name": "band_never_overflows",
        "line": 46
      },
      {
        "name": "outside_never_overflows",
        "line": 51
      },
      {
        "name": "limits_and_distances_never_overflow",
        "line": 57
      },
      {
        "name": "cover_test_never_overflows",
        "line": 64
      },
      {
        "name": "the_cover_floor_is_the_edge_of_the_quiet_range",
        "line": 73
      },
      {
        "name": "factors_outside_zero_to_one_have_no_band",
        "line": 85
      },
      {
        "name": "the_upper_line_is_never_wider_than_the_bad_debt_limit",
        "line": 100
      },
      {
        "name": "the_lower_line_is_never_wider_than_the_bad_debt_limit",
        "line": 111
      },
      {
        "name": "the_cover_comes_first_and_then_the_loss",
        "line": 367
      },
      {
        "name": "the_pool_record_is_read_once_after_the_loss_and_only_for_material_debt",
        "line": 423
      },
      {
        "name": "widening_to_the_pool_never_turns_a_true_alarm_quiet",
        "line": 463
      },
      {
        "name": "the_prices_are_read_in_order_and_stop_at_the_first_alarm",
        "line": 482
      },
      {
        "name": "the_references_are_read_after_their_prices_and_their_decimals_only_when_about_to_fire",
        "line": 520
      },
      {
        "name": "readings_that_are_missing_or_old_alone_never_raise_an_alarm",
        "line": 574
      },
      {
        "name": "a_loss_counts_for_an_armed_wallet_exactly_when_it_came_at_or_after_the_arming",
        "line": 642
      },
      {
        "name": "arming_counts_exactly_the_recent_losses",
        "line": 651
      },
      {
        "name": "the_debt_test_never_overflows",
        "line": 664
      },
      {
        "name": "debt_is_material_exactly_above_one_basis_point_of_the_supply",
        "line": 673
      },
      {
        "name": "the_backstop_threshold_never_overflows",
        "line": 684
      },
      {
        "name": "freshness_never_overflows",
        "line": 692
      },
      {
        "name": "the_pool_price_age_rule_is_blends_limit_plus_the_skew",
        "line": 705
      },
      {
        "name": "only_a_plain_withdrawal_to_the_owner_while_the_alarm_is_on_gets_through",
        "line": 739
      }
    ],
    "observer": [
      {
        "name": "the_loss_test_never_overflows_and_a_rise_never_counts",
        "line": 9
      },
      {
        "name": "negative_inputs_to_the_conversions_are_refused",
        "line": 21
      },
      {
        "name": "the_conversions_never_overflow",
        "line": 31
      }
    ],
    "exitPolicyFile": "contracts/exit-policy/src/proofs.rs",
    "observerFile": "contracts/observer/src/proofs.rs"
  },
  "rustTests": {
    "exitPolicy": {
      "run": 210,
      "ignored": 0
    },
    "batchHelper": {
      "run": 33,
      "ignored": 1
    },
    "observer": {
      "run": 28,
      "ignored": 0
    },
    "practiceMarket": {
      "run": 12,
      "ignored": 0
    }
  },
  "tsTests": {
    "chain": 227,
    "wallet": 100,
    "sender": 86
  },
  "contracts": [
    {
      "key": "exitPolicy",
      "name": "Exit rule",
      "dir": "contracts/exit-policy",
      "wasmHash": "1520f20a6d45f334bff8d6186136f5519e9db4ec9ce59b5243c45c6988518d6a",
      "wasmBytes": 38343,
      "deployedAtLedger": 6180543,
      "stack1": "CCDTFNIEHNBDW3JYXZ54SZHSVGHMZVVWM57VQRJPZOGF6M6DS4BBWPED",
      "stack2": "CAMHFJCRDRKMXRLCKCPQ2IUMIGBYXQNDLWZWWUGEBVWEHUYPDFYYRTH5"
    },
    {
      "key": "observer",
      "name": "Observer",
      "dir": "contracts/observer",
      "wasmHash": "9370a6e331bf6af3df25b374c3684791dd86a729b2b0888e0090ec8889dc56fb",
      "wasmBytes": 12220,
      "deployedAtLedger": 6180540,
      "stack1": "CAEFT3ME6XIORGVEGOLCUYIOCZ2TKXSIUE2HL5FQIIFDXCXGSL2LD3ZD",
      "stack2": "CC4TLECGKXEHPSQBGUVAZ3ZAVTMPUMZLGNIX4JVMVXA5CNVD3DHTOVGU"
    },
    {
      "key": "batchHelper",
      "name": "Batch helper",
      "dir": "contracts/batch-helper",
      "wasmHash": "ca05fb23b1f5265fac0dde5fe5adf7414413fc6fb673a422c8b189c3cd402707",
      "wasmBytes": 3828,
      "deployedAtLedger": 6180545,
      "stack1": "CBF7OLUYEVAAEITT6R3MZD4EINDZ22WY7VN4D3HSV2LZPNCQPYJN52E4"
    },
    {
      "key": "practiceMarket",
      "name": "Practice market",
      "dir": "contracts/practice-market",
      "wasmHash": "2bffab8e8d94a5e7bc7f96666947fa6d35717ee3682daa524901971dcafaf17f",
      "wasmBytes": 8562,
      "deployedAtLedger": 6174941,
      "stack1": "CA6XDZWWOX5RAMVU6NUHL3N2D4EEXUZPQDDWCSVNOEZH6XVGJ7MWOSPX"
    }
  ],
  "byHash": [
    {
      "name": "Blend factory",
      "origin": "Blend v2.1",
      "wasmHash": "31328050548831f63d2b72e37bcfd0bb7371b7907135755dbe09ed434d755ca9",
      "stack1": "CBZXXYZKUENGUY3BZMA57Z4IZSV2DFT32NDXIHCGCG76677HPWSJ73PS",
      "stack2": "CCJIONLVZXQJCKPBP2LJ32I7EC36XFLJDVTVCUQNXYW52SEWQREPBUQ2"
    },
    {
      "name": "Blend backstop",
      "origin": "Blend v2.1",
      "wasmHash": "c1f4502a757e25c611f5a159bc1ab0eef64085adac6c68123dca66e87faffbc2",
      "stack1": "CBGSFY6NR5TSCQJH5EGVMCFTHLZBCAO7YPIW426WSD46V3TESPA3U6DI",
      "stack2": "CAX5Q5SMHLT264TJ3BEAPCIU7XMQ53RZBHLN7XRVK25VW5DFVTYZFLSD"
    },
    {
      "name": "Blend pool",
      "origin": "Blend v2.1, deployed by our setup scripts",
      "wasmHash": "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e",
      "stack1": "CDHBLO2BSYTP2E43RNG5ZJBU4KSS7YUZMUWGP6S4FSUS5CYRUWMS2W5Z",
      "stack2": "CAZ73SIAPU3O5Y4TYLLRBBJFYUPFBS5BTFSYTZKGYKNZNEHMKUPD5SGH",
      "note": "one pool per run on Stack 2"
    },
    {
      "name": "Price adapter",
      "origin": "the bytecode of a live mainnet pool's adapter, read only, installed for the practice pools",
      "wasmHash": "41df04894bf2d8291492326f7a6ab9c90a90cc9828e31990ce8aeeab42680bfd",
      "stack1": "CDBS43E7WC4FG6A3DA2HCIFN5H7SLRQPATKHI3TFZZK3TFNP2RA6HM3Z",
      "stack2": "CAKOD26IKENPXUTM2V63V76UG7NG2XNGPRMOZQJBYHJZSEKKHFW5O6ES"
    },
    {
      "name": "Smart account",
      "origin": "OpenZeppelin, one per wallet",
      "wasmHash": "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
      "note": "per wallet"
    },
    {
      "name": "Passkey verifier",
      "origin": "OpenZeppelin",
      "wasmHash": "",
      "stack1": "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
      "stack2": "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F"
    }
  ],
  "toolchain": {
    "stellarCli": "30.0.1",
    "rustc": "1.100.1",
    "node": "v26.14.0",
    "stellarSdk": "17.5.0"
  },
  "manifestKeys": [
    "network",
    "passphrase",
    "contracts",
    "practice",
    "blend",
    "stack2",
    "practiceControls"
  ],
  "apiRoutes": [
    "/api/board",
    "/api/health",
    "/api/practice/drip",
    "/api/practice/jump",
    "/api/practice/pull",
    "/api/practice/replace",
    "/api/practice/restore"
  ],
  "sender": {
    "capDefault": 100,
    "capMax": 400,
    "hourXlm": 20,
    "dayXlm": 100,
    "perWalletPerHour": 12,
    "floorXlm": 100,
    "concurrency": 16,
    "sourcesMax": 8,
    "onceMaxLedgers": 20,
    "livenessSec": 300,
    "friendbotUrl": "https://friendbot.stellar.org",
    "envNames": [
      "BOT_CONCURRENCY",
      "BOT_DAY_XLM",
      "BOT_EXTRA_WALLETS",
      "BOT_FLOOR_XLM",
      "BOT_HOUR_XLM",
      "BOT_KEEPER_EVERY_SEC",
      "BOT_KEEPER_FIRST_SEC",
      "BOT_KEEPER_RETRY_SEC",
      "BOT_KEEPER_TIMEOUT_SEC",
      "BOT_LIVENESS_SEC",
      "BOT_MAX_WALLETS",
      "BOT_PRIORITY_WALLETS",
      "BOT_SECRETS_DIR",
      "BOT_SOURCES",
      "BOT_STACKS_FILE",
      "BOT_STATE_DIR",
      "BOT_WALLET_PER_HOUR",
      "FRIENDBOT_URL",
      "KEEPER_STATE_DIR"
    ]
  },
  "live": {
    "livenessLedgers": 120,
    "keeperLedgers": 1400,
    "marketRounds": 16,
    "marketPercent": 10,
    "graceSeconds": 90,
    "minDays": 30,
    "keeperPeriodSec": 3600
  },
  "proveTimeoutSecs": 600,
  "ceilings": {
    "exit": 2000000,
    "arming": 21500000,
    "observation": 2000000,
    "exitAfterVerdict": 200000000
  }
} as DevSource;
