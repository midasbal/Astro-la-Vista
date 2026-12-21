// Developer Docs: the exit rule in code, and verification. Code is shown by excerpt id (docs/dev-source.ts, made from the sources); numbers come from DEV.
import { ALARMS, POLICY_ERRORS } from '@astro/chain';
import { DEV } from '../dev-source.ts';
import type { DocsPage, RecordItem } from '../types.ts';
import { heading } from './util.ts';
import { DERIVED, DEV_LABEL, constLink, excerptLink, fileLink, linesLink, num, value } from './dev-util.ts';

/** Where in the sources each policy error is raised, in a few words. Docs-developer.test.ts checks that each name is raised in the source it names. */
export const ERROR_SITES: Readonly<Record<number, { where: string; file: 'decision.rs' | 'lib.rs' | 'chain.rs' }>> = {
  1: { where: 'the decision, after every check of the call has passed and the alarm reads quiet', file: 'decision.rs' },
  2: { where: 'the decision, when the call is not a plain withdrawal from the armed pool', file: 'decision.rs' },
  3: { where: 'the decision, when a party of the call is not the wallet', file: 'decision.rs' },
  4: { where: '`load_checked`, when no arming is stored for this wallet and rule', file: 'lib.rs' },
  5: { where: '`install`, when the rule does not match calls to one pool, or has signers or an expiry', file: 'lib.rs' },
  6: { where: '`install`, when a watched asset has no fresh price or the oracle does not say its decimals', file: 'lib.rs' },
  7: { where: '`install`, when the factory did not deploy the pool', file: 'lib.rs' },
  8: { where: '`install` and the constructor, for a level that is not known, too many reserves, an asset the pool does not list, no room for a band, or an observer that trusts other addresses', file: 'lib.rs' },
  9: { where: '`install`, when the wallet holds no plain supply of the asset it names', file: 'lib.rs' },
  10: { where: '`install`, when an alarm is already on, or the pool recorded a loss within the last day', file: 'lib.rs' },
};

const CENTRAL = 'only_a_plain_withdrawal_to_the_owner_while_the_alarm_is_on_gets_through';

export function exitRuleInCode(): DocsPage {
  const c = (name: string) => value(name);
  const alarmRecords: RecordItem[] = [
    {
      title: `Alarm 2: ${ALARMS[2]?.name}`,
      tag: 'Late',
      tone: 'alarm',
      text: ALARMS[2]?.text ?? '',
      fields: [
        { label: 'Scope', value: 'The pool, against a figure the wallet recorded at arming.' },
        { label: 'Reads', value: "The backstop's queued share of withdrawals and its token balance." },
        { label: 'Fires when', value: `The queue is at or above ${num(DERIVED.queuePercent)} percent (${constLink('QUEUE_LIMIT')}), or the tokens are under half of what they were at arming. A zero anchor skips the second test.` },
        { label: 'Code', value: excerptLink('cover-leaving', 'cover_leaving') },
      ],
    },
    {
      title: `Alarm 3: ${ALARMS[3]?.name}`,
      tag: 'Early',
      tone: 'alarm',
      text: ALARMS[3]?.text ?? '',
      fields: [
        { label: 'Scope', value: 'Each watched asset of the wallet, priced by the pool\'s own oracle.' },
        { label: 'Reads', value: 'The pool\'s price of the asset now, with its timestamp.' },
        { label: 'Fires when', value: `There is no price, it is not a usable number, it is older than Blend's own limit of ${c('POOL_PRICE_MAX_AGE_SECS')} seconds (${constLink('POOL_PRICE_MAX_AGE_SECS')}), or it is stamped more than ${c('REFERENCE_MAX_SKEW_SECS')} seconds in the future. A price nobody can use counts as danger.` },
        { label: 'Code', value: excerptLink('asset-reason', 'asset_reason') },
      ],
    },
    {
      title: `Alarm 4: ${ALARMS[4]?.name}`,
      tag: 'Early',
      tone: 'alarm',
      text: ALARMS[4]?.text ?? '',
      fields: [
        { label: 'Scope', value: 'Each watched asset of the wallet, against the price and band recorded when it armed.' },
        { label: 'Reads', value: 'The same price as alarm 3, the anchor and the band from the armed record.' },
        { label: 'Fires when', value: 'The price is strictly above `anchor x (1 + up)` or strictly below `anchor x (1 - down)`. The band comes from the pool\'s risk factors and the level the wallet chose.' },
        { label: 'Code', value: `${excerptLink('outside', 'outside')}, ${excerptLink('band', 'band')}` },
      ],
    },
    {
      title: `Alarm 5: ${ALARMS[5]?.name}`,
      tag: 'Early',
      tone: 'alarm',
      text: ALARMS[5]?.text ?? '',
      fields: [
        { label: 'Scope', value: 'Each watched asset that an independent feed listed at arming. Stack 1 has such a feed, Stack 2 has none.' },
        { label: 'Reads', value: 'The reference price and its timestamp, and its decimals again, only when about to fire.' },
        { label: 'Fires when', value: `The pool's price is above the reference price raised by the band's upper width, the reference is fresh (at most ${c('REFERENCE_MAX_AGE_SECS')} seconds old, ${constLink('REFERENCE_MAX_AGE_SECS')}), and the feed still reports the decimals recorded at arming. No limit, no alarm.` },
        { label: 'Code', value: excerptLink('diverges', 'diverges') },
      ],
    },
    {
      title: `Alarm 6: ${ALARMS[6]?.name}`,
      tag: 'Late',
      tone: 'alarm',
      text: ALARMS[6]?.text ?? '',
      fields: [
        { label: 'Scope', value: 'The pool\'s guarded reserves (at most four, fixed at arming) and the pool-wide record of the backstop\'s debt.' },
        { label: 'Reads', value: 'The observer\'s records; the backstop\'s tokens, BLND and USDC and the token price.' },
        { label: 'Fires when', value: `A guarded reserve holds bad debt worth more than ${c('DEBT_MATERIAL_BPS')} basis point of its supply, the record is at most ${c('BAD_DEBT_MAX_AGE_LEDGERS')} ledgers old, and Blend's own auction for the debt would leave the backstop's threshold under ${c('DEFAULT_LINE')} x ${c('HEADROOM_TOKENS')}^5. Blend defaults the debt onto suppliers when that threshold is under ${c('DEFAULT_LINE')}; it grows with the fifth power of the backstop's size, so the alarm comes when the backstop would be within a factor of ${c('HEADROOM_TOKENS')} of that size.` },
        { label: 'Code', value: excerptLink('headed', 'headed_to_suppliers') },
      ],
    },
    {
      title: `Alarm 7: ${ALARMS[7]?.name}`,
      tag: 'Late',
      tone: 'alarm',
      text: ALARMS[7]?.text ?? '',
      fields: [
        { label: 'Scope', value: 'The wallet\'s guarded reserves, from the ledger it armed.' },
        { label: 'Reads', value: 'The observer\'s record of each guarded reserve: the ledger of its last loss.' },
        { label: 'Fires when', value: `A loss was observed at or after the ledger of the arming, for ever after. When arming, a loss observed within the last ${c('RECENT_LOSS_LEDGERS')} ledgers counts instead (${constLink('RECENT_LOSS_LEDGERS')}).` },
        { label: 'Code', value: excerptLink('share-loss', 'share_loss') },
      ],
    },
  ];
  return {
    slug: 'the-exit-rule-in-code',
    path: '/docs/the-exit-rule-in-code',
    group: 'developer',
    nav: 'The exit rule in code',
    label: DEV_LABEL,
    heading: heading('The exit rule, ', 'line by line', '.'),
    lead: 'The decision that lets one call through, the order and arithmetic of the six alarms, what arming records and why it is refused while an alarm is on, and every error the wallet can meet.',
    description: 'The exit rule in Rust: the decision lines, the alarm computations with their inputs and constants, what arming records, why arming is refused in alarm, and every policy error in plain words.',
    sections: [
      {
        id: 'decision',
        title: 'The decision',
        blocks: [
          { kind: 'p', text: `${fileLink('contracts/exit-policy/src/decision.rs', 'decision.rs')} holds \`decide\`, a pure function of plain facts: it reads nothing from the chain. The contract gathers the facts from the account's authorization and from the chain, \`decide\` judges them, and both \`enforce\` and the read-only \`exit_verdict\` go through the same two steps, so the view cannot disagree with what an exit would do. The checks run in a fixed order, so a call is always refused for the same reason.` },
          { kind: 'source', id: 'decision-gates', note: 'These are the lines the landing page shows as "The whole rule", read from the contract by a test.' },
          {
            kind: 'steps',
            items: [
              { title: 'The call is a `submit` on the armed pool with four arguments', text: 'Otherwise `NotExit`. Anything but a contract call is `NotExit` too.' },
              { title: 'Every party is the wallet', text: '`submit` takes `from`, `spender` and `to`. A party that is another address is `WrongTarget`; one that is not an address at all is `NotExit`.' },
              { title: 'Every request is a withdrawal of supply, for more than nothing', text: 'Blend request type 1, never a borrow, a deposit or a withdrawal of collateral, and at least one request. Withdrawing non-collateral supply cannot move the wallet toward liquidation, so whoever picks the amount cannot hurt it.' },
              { title: 'Only then is the alarm read', text: 'A quiet alarm is `NoAlarm`; any other reason is the answer, and it is final.' },
            ],
          },
          { kind: 'source', id: 'decide-tail' },
          { kind: 'p', text: 'The contract calls it from `judge`, which `enforce` and `exit_verdict` share, and `enforce` also renews the arming\'s lifetime on use and publishes an `exit` event with the reason.' },
          { kind: 'source', id: 'judge' },
          { kind: 'source', id: 'enforce' },
        ],
      },
      {
        id: 'alarms',
        title: 'The alarm computations',
        blocks: [
          { kind: 'p', text: 'The alarm is read in a fixed order and nothing is read after the first alarm, so an exit never depends on a feed that is read after the danger has already been seen. The order is not the numbering: the cover comes first, then the recorded losses, then each watched asset, its price against its band and then against its reference.' },
          { kind: 'diagram', id: 'alarm-inputs', caption: 'What `evaluate` reads, in the order it reads it. The first alarm found is the answer; the rest of the list is not read.' },
          { kind: 'source', id: 'evaluate' },
          { kind: 'p', text: 'Each alarm in turn, with its inputs, its scope, whether it comes before or after a borrow, and the function that computes it. The plain meanings are the ones the site shows; the numbers are the policy\'s own.' },
          { kind: 'records', items: alarmRecords },
          { kind: 'p', text: 'Alarm 3 is the one that decides whether a price is usable at all, for each asset the wallet watches:' },
          { kind: 'source', id: 'asset-reason' },
          {
            kind: 'stats',
            items: [
              { label: 'Cover queue limit', value: num(DERIVED.queuePercent), unit: 'percent', note: 'Alarm 2: Blend puts a pool on ice at this line.' },
              { label: 'Reference price age', value: c('REFERENCE_MAX_AGE_SECS'), unit: 'seconds', note: 'Alarm 5: older reference prices are dropped.' },
              { label: 'Pool price age', value: c('POOL_PRICE_MAX_AGE_SECS'), unit: 'seconds', note: 'Alarm 3: Blend\'s own limit.' },
              { label: 'Bad debt record age', value: c('BAD_DEBT_MAX_AGE_LEDGERS'), unit: 'ledgers', note: 'Alarm 6: bad debt can clear, so an old record says nothing.' },
              { label: 'Recent loss window', value: c('RECENT_LOSS_LEDGERS'), unit: 'ledgers', note: 'Arming: a loss this recent refuses the arming.' },
            ],
          },
          { kind: 'p', text: '**The band.** Alarm 4 compares a price with the price recorded at arming. The band comes from the pool\'s own risk factors: collateral priced above `1 / (c x l) - 1`, or below `1 - c x l`, is where inflated collateral starts to create bad debt. `c` is the collateral factor of the priced asset and `l` the liability factor of the asset supplied. Both widths round so that the band is never wider than the limits it comes from, and Cautious is half of Standard.' },
          { kind: 'source', id: 'band' },
          { kind: 'source', id: 'outside' },
          { kind: 'p', text: '**The cover.** Alarm 2 is the queue and the token balance:' },
          { kind: 'source', id: 'cover-leaving' },
          { kind: 'p', text: '**The reference.** Alarm 5 raises the reference price by the band\'s upper width and compares in the pool\'s decimals:' },
          { kind: 'source', id: 'diverges' },
          { kind: 'p', text: '**Losses and debt.** Alarm 7 is a recorded fall of a share rate since the arming. Alarm 6 adds up the recent debt, widens it to the whole pool, and asks whether Blend\'s auction for it would leave the backstop close to the line at which Blend defaults it onto suppliers:' },
          { kind: 'source', id: 'share-loss' },
          { kind: 'source', id: 'headed' },
          { kind: 'callout', tone: 'note', title: 'Alarm numbers are not error numbers', text: 'The policy\'s `alarm` view returns alarm numbers. The error numbers below are a different list: 6 is an alarm (bad debt) and also the error `NoPrice`. Read the one the call gave you in its own table.' },
        ],
      },
      {
        id: 'arming',
        title: 'Arming and its fixed record',
        blocks: [
          { kind: 'p', text: `\`install\` runs when the account adds the policy to a rule. It checks, in this order, and then writes one record that is never changed afterwards. The pool is not on the call stack while arming, so it can be read here. Pools with more than ${c('MAX_RESERVES')} reserves are refused, which bounds the cost of arming and of every check.` },
          {
            kind: 'steps',
            items: [
              { title: 'The rule fits', text: 'It matches calls to one contract, the pool named, and has no signers and no expiry. Otherwise `BadRule`.' },
              { title: 'The pool is real', text: 'The pinned factory deployed it, else `NotPool`. Its oracle must say its decimals, and every watched asset needs a fresh price, else `NoPrice`.' },
              { title: 'The wallet really holds the supply', text: 'It must hold plain supply (request type 0) of the asset it names, else `NotSupplied`.' },
              { title: 'Bands and anchors', text: 'For each reserve with a collateral factor, and for the supplied asset, the band comes from its collateral factor and the most cautious liability factor among everything the wallet holds, so naming a reserve it holds only a crumb of cannot widen the band. The anchor is the pool\'s fresh price now.' },
              { title: 'References', text: `An independent feed counts for an asset only if it lists that very contract. A policy has at most ${c('MAX_REFERENCES')} feeds.` },
              { title: 'Guarded reserves', text: `The share rate is watched for the supplied asset and for other reserves the wallet holds now, at most ${c('MAX_GUARDED')} in all. The backstop's token balance is recorded as the cover's anchor.` },
              { title: 'The observer is told to look', text: 'The observer records each guarded reserve now, so a loss already there is dated before this arming and cannot be taken for one after it.' },
            ],
          },
          { kind: 'p', text: 'What is recorded, exactly:' },
          { kind: 'source', id: 'armed-struct' },
          { kind: 'source', id: 'watch-struct' },
        ],
      },
      {
        id: 'refused',
        title: 'Why arming is refused while an alarm is on',
        blocks: [
          { kind: 'p', text: 'A wallet armed into an alarm would start with an exit that anyone could use, and a rule that cannot be told from a trap. So after the record is built, `install` reads the alarm exactly as an exit would, with the prices just read as the anchors, and refuses with `AlarmOn` unless it is quiet.' },
          { kind: 'source', id: 'arming-refused', note: 'The basis for this read has `arming` set, so a loss to suppliers observed within the last day also counts, and the cover and the independent feed are included.' },
          { kind: 'p', text: `The "last day" is ${c('RECENT_LOSS_LEDGERS')} ledgers. Older losses do not refuse an arming, because only wallets armed before a loss are warned by it.` },
        ],
      },
      {
        id: 'errors',
        title: 'Every error the wallet can meet',
        blocks: [
          { kind: 'p', text: `The policy's errors are numbered in ${fileLink('contracts/exit-policy/src/types.rs', 'types.rs')}. The plain meaning below is the one the site shows (${fileLink('packages/chain/src/reasons.ts', 'reasons.ts')}); a test fails if the table and the contract disagree. When the policy refuses a transaction in its check, the wallet says "The policy refused: " and the meaning, and "Nothing was signed."` },
          {
            kind: 'records',
            items: Object.entries(POLICY_ERRORS).map(([n, reason]) => ({
              title: `Error ${n}: ${reason.name}`,
              tone: 'none' as const,
              text: reason.text,
              fields: [{ label: 'Raised by', value: ERROR_SITES[Number(n)]?.where ?? '' }],
            })),
          },
        ],
      },
    ],
    related: ['architecture', 'verification', 'exit-alarms'],
  };
}

export function verification(): DocsPage {
  const exit = DEV.proofs.exitPolicy;
  const observer = DEV.proofs.observer;
  const rust = DEV.rustTests;
  const rustTotal = rust.exitPolicy.run + rust.batchHelper.run + rust.observer.run + rust.practiceMarket.run;
  const ts = DEV.tsTests;
  const live = DEV.live;
  const centralLine = exit.find((h) => h.name === CENTRAL)?.line ?? 0;
  return {
    slug: 'verification',
    path: '/docs/verification',
    group: 'developer',
    nav: 'Verification',
    label: DEV_LABEL,
    heading: heading('What was ', 'checked', ', and how to check it again.'),
    lead: 'The Kani proofs and what they cover, the test suites with their commands and counts, the scripts that compare the repository with the chain, the live check, and the one workflow.',
    description: 'How Astro la Vista is verified: Kani proofs and their scope, test suites with commands and counts, verify-wasm, verify-replay, check-live and the workflow, and what is not covered.',
    sections: [
      {
        id: 'proofs',
        title: 'The Kani proofs',
        blocks: [
          {
            kind: 'stats',
            items: [
              { label: 'Exit rule harnesses', value: num(exit.length), tone: 'back', note: 'in proofs.rs of the exit rule' },
              { label: 'Observer harnesses', value: num(observer.length), tone: 'back', note: 'in proofs.rs of the observer' },
              { label: 'In all', value: num(exit.length + observer.length), tone: 'back', note: 'each one tries every input within its bounds' },
            ],
          },
          { kind: 'p', text: `[Kani](https://model-checking.github.io/kani/) is a model checker: it tries every input within a harness's bounds, not a sample. The harnesses are about the decision and the alarm arithmetic over plain data: nothing overflows or panics, the band is never wider than the limits it comes from, the cover test is exactly at its edge, the alarms are read in order and stop at the first, missing or old readings alone never raise an alarm, a loss counts exactly when it came at or after the arming, and the central one: only a plain withdrawal to the owner, while the alarm is on, gets through.` },
          { kind: 'source', id: 'proof-central', note: `The end of ${linesLink(DEV.proofs.exitPolicyFile, centralLine, centralLine, 'the central harness')}: the outcome of \`decide\` equals what the shape of the call and the alarm say, the alarm is read only after every check of the call passed, and an accepted call came with a real reason.` },
          { kind: 'source', id: 'proof-observer' },
          { kind: 'p', text: 'The harnesses of the exit rule:' },
          { kind: 'list', items: exit.map((h) => linesLink(DEV.proofs.exitPolicyFile, h.line, h.line, h.name)) },
          { kind: 'p', text: 'The harnesses of the observer:' },
          { kind: 'list', items: observer.map((h) => linesLink(DEV.proofs.observerFile, h.line, h.line, h.name)) },
          { kind: 'code', label: 'Run them', code: 'sh scripts/prove\nsh scripts/prove the_cover_floor_is_the_edge_of_the_quiet_range' },
          { kind: 'p', text: `Kani is a separate tool: \`cargo install --locked kani-verifier\` and then \`cargo kani setup\`. Each harness is stopped after \`PROVE_TIMEOUT\` seconds (${num(DEV.proveTimeoutSecs)} by default) and then reported as not finished, which is not a proof. Build output goes to \`target/kani\`, outside the normal build.` },
          { kind: 'callout', tone: 'warning', title: 'What the proofs do not cover', text: 'Reading the chain, the smart account, Blend and the translation of an authorization into the decision\'s facts are not proved; the tests against the real account wasm cover them. Two calculations, the auction lot and the backstop\'s threshold after an auction, have no harness and rest on tests.' },
        ],
      },
      {
        id: 'tests',
        title: 'The test suites',
        blocks: [
          { kind: 'p', text: 'The counts are made by counting the test attributes and calls in the sources when this page is built from them; a test compares them with the sources. The runner\'s own count can differ by a few tests that are made in loops.' },
          {
            kind: 'records',
            items: [
              { title: 'Contracts', tag: `${num(rustTotal)} tests`, tone: 'back', text: `Unit tests in Rust against test stubs and the real smart account wasm. Exit rule ${num(rust.exitPolicy.run)}, batch helper ${num(rust.batchHelper.run)}${rust.batchHelper.ignored > 0 ? ` (and ${num(rust.batchHelper.ignored)} that is ignored by default)` : ''}, observer ${num(rust.observer.run)}, practice market ${num(rust.practiceMarket.run)}.`, fields: [{ label: 'Command', value: '`cargo test`' }] },
              { title: 'Packages', tag: `${num(ts.chain + ts.wallet + ts.sender)} tests`, tone: 'back', text: `The chain library ${num(ts.chain)}, the wallet ${num(ts.wallet)}, the sender ${num(ts.sender)}.`, fields: [{ label: 'Command', value: '`npm run test:packages`' }] },
              { title: 'Scripts and site', tone: 'back', text: 'The site, the checks and the scripts, including the service-path test that holds the code path of the bot.', fields: [{ label: 'Command', value: '`npm run test:scripts`' }] },
              { title: 'Types', tone: 'back', text: 'The scripts, the three packages and the site.', fields: [{ label: 'Command', value: '`npm run typecheck`' }] },
            ],
          },
          { kind: 'code', label: 'All of the TypeScript checks', code: 'npm ci\nnpm run check' },
        ],
      },
      {
        id: 'wasm',
        title: 'verify-wasm: the build matches the chain',
        blocks: [
          { kind: 'p', text: `${fileLink('scripts/verify-wasm.ts')} rebuilds the contracts with the Stellar CLI and checks that the wasm just built hashes to the deployment record's value, that the deployed instance runs that same hash, and that every contract's address is the one its code, constructor arguments and deployer give. It also checks that the smart account wasm used in the tests is the deployed one and, for Stack 2, that every Blend contract runs Blend's published hash and that the factory, backstop, pools and policy refer to each other and to nothing of Stack 1.` },
          { kind: 'code', label: 'Rebuild and compare', code: 'node scripts/verify-wasm.ts\nnode scripts/verify-wasm.ts --clean\nnode scripts/verify-wasm.ts --no-build' },
          { kind: 'p', text: '`--clean` removes the build folder first, `--no-build` skips the rebuild and compares whatever wasm is in `target` (the script says so), and `--manifest <path>` reads another record. It needs the Stellar CLI and reads the public network; it needs no key.' },
        ],
      },
      {
        id: 'replay',
        title: 'verify-replay: the recorded rescue',
        blocks: [
          { kind: 'p', text: `${fileLink('scripts/verify-replay.ts')} reads the committed record and, for each exit transaction, asks Horizon, the test network's public history service, whether it succeeded, whether it is in the ledger the record says, whether its source is one of the bot's paying accounts, and whether the ledgers between the alarm and the exit are the ones the record shows. It sends only GET requests. It takes no arguments and refuses any.` },
          { kind: 'code', label: 'Check the recorded exits', code: 'node scripts/verify-replay.ts' },
          { kind: 'p', text: 'The exit code is 0 when every transaction checks out, 1 when one differs from the record (the first is named), and 2 when Horizon could not be read. What it cannot check: our model\'s comparison of the practice market with the chain is our own computation. The same check runs in the browser at [the rescue page](/rescue#verify).' },
        ],
      },
      {
        id: 'live',
        title: 'check-live: is it working right now',
        blocks: [
          { kind: 'p', text: `${fileLink('scripts/check-live.ts')} reads the public chain and says whether the bot and the keeper are doing their jobs. It needs no key, writes nothing, and exits non-zero when a check fails and also when it could not read what a check needs: it never reports OK on something it could not see. A first failed read is retried once; a line that starts \`WARN\` passed.` },
          {
            kind: 'records',
            items: [
              { title: '1. Bot alive', tone: 'quiet', text: `The observer's record of one practice reserve, which the bot writes every ${num(DERIVED.livenessMinutes)} minutes, is at most ${num(live.livenessLedgers)} ledgers old. Anyone can write that record, so it is a sign of life; check 8 is the proof that the bot acts.` },
              { title: '2. Keeper', tone: 'quiet', text: `Every reserve of every pool we watch was observed in the last ${num(live.keeperLedgers)} ledgers. The relation to the keeper's schedule (hourly) and to the contract's own limit is derived in ${fileLink('packages/chain/src/keeper-timing.ts', 'keeper-timing.ts')}.` },
              { title: '3. Practice market', tone: 'quiet', text: `The practice price is not stuck away from the reference price: ${num(live.marketRounds)} rounds in a row all ${num(live.marketPercent)} percent or more apart fails. A smaller gap passes with a warning.` },
              { title: '4. Deployer', tone: 'quiet', text: 'The public deployer account, which signs every new wallet, exists and is exactly as the faucet made it: master weight 1, no other signer, thresholds 0, no flags.' },
              { title: '5. Cover', tone: 'quiet', text: 'A queue on the second cover of Stack 2 has not stood longer than the service\'s own limit plus a margin. No queue is the normal state.' },
              { title: '6. Entries', tone: 'quiet', text: `Every contract entry our stacks depend on exists and has at least ${num(live.minDays)} days left.` },
              { title: '7. Visitor path', tone: 'quiet', text: 'A visitor\'s supply and arm, an observation and a payment are simulated for a probe wallet of ours on each stack, sending nothing, and each fee is held to its ceiling at the network\'s storage price. It fails when a simulation fails or a fee would be refused, and warns as a fee approaches its ceiling or the network\'s stored state approaches its target.' },
              { title: '8. Rescues', tone: 'quiet', text: `No armed wallet with something to take out has stayed in alarm 3 or 4 for ${num(live.graceSeconds)} seconds, which is what the bot would have exited. A wallet with a position on a run that is not served fails at once, named.` },
            ],
          },
          { kind: 'code', label: 'Run it', code: 'node scripts/check-live.ts' },
        ],
      },
      {
        id: 'site',
        title: 'The site and the repository',
        blocks: [
          {
            kind: 'records',
            items: [
              { title: 'check-site', tone: 'none', text: 'Fetches the pages and routes of a running site and checks the headers, the content security policy with its nonce, the markup of every page, the docs pages and their search index, and the bundles it loads.', fields: [{ label: 'Command', value: '`node scripts/check-site.ts <url>`' }, { label: 'Option', value: '`--development` for a development server' }] },
              { title: 'check-bundle', tone: 'none', text: 'Scans a local production build for the localhost host, key-shaped strings, a soft signer, and stray host spellings.', fields: [{ label: 'Command', value: '`node scripts/check-bundle.ts`' }] },
              { title: 'check-repo', tone: 'none', text: 'Fails on a dash character, text that attributes the work to an AI tool, or a secret-shaped string, in any file that would be committed.', fields: [{ label: 'Command', value: '`sh scripts/check-repo`' }, { label: 'Option', value: '`--list` prints the files it would check and checks nothing' }] },
            ],
          },
        ],
      },
      {
        id: 'ci',
        title: 'The workflow',
        blocks: [
          { kind: 'p', text: `The repository has one workflow, ${fileLink('.github/workflows/live-check.yml')}. It runs the live check every ${num(15)} minutes, needs no secret, and can only read the repository; a failed run is the alert. A scheduled workflow can run late.` },
          { kind: 'source', id: 'workflow' },
          { kind: 'callout', tone: 'warning', title: 'What there is no workflow for', text: 'There is no workflow that runs the tests or the proofs when code is pushed. They are run by hand, with the commands above, by us and by whoever clones the repository.' },
        ],
      },
    ],
    related: ['the-exit-rule-in-code', 'contracts-and-deployments', 'security-model'],
  };
}
