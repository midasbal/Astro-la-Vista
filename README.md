<p align="center">
  <img src="assets/readme/banner.png" alt="Astro la Vista. Out before the borrow. A passkey savings wallet on Stellar that leaves a lending pool by itself when it shows signs of an attack, and only back to your own wallet. Supply, arm, alarm, exit. Stellar test network, play money." width="830">
</p>

**Astro la Vista is a passkey savings wallet on Stellar that leaves a lending pool by itself when the pool shows signs of an attack, and only ever back to your own wallet.** Your savings earn in a [Blend](https://blend.capital) pool. You arm an **exit rule** on your wallet. While no exit alarm is on, only you can move the money. While one is on, anyone may send exactly one move: withdraw this wallet's own supply back into this wallet. Nobody can send it anywhere else, so the move is safe to leave open to strangers, and our bot simply tries to be first.

Built for the **Build Your Bridge** hackathon (DeFi and Savings track), live on Stellar's **test network** with play money.

[![live check](https://github.com/midasbal/Astro-la-Vista/actions/workflows/live-check.yml/badge.svg)](https://github.com/midasbal/Astro-la-Vista/actions/workflows/live-check.yml)
[![live app](https://img.shields.io/badge/live%20app-astro--la--vista.vercel.app-a42d39?labelColor=2b1115)](https://astro-la-vista.vercel.app)
[![Stellar test network](https://img.shields.io/badge/Stellar-test%20network-9ab3a8?labelColor=2b1115)](https://astro-la-vista.vercel.app/live)
[![Soroban SDK 30.0.0](https://img.shields.io/badge/Soroban%20SDK-30.0.0-a42d39?labelColor=2b1115)](Cargo.toml)
[![Rust 1.100.1](https://img.shields.io/badge/Rust-1.100.1-a42d39?labelColor=2b1115)](rust-toolchain.toml)
[![TypeScript 7.0.2](https://img.shields.io/badge/TypeScript-7.0.2-a42d39?labelColor=2b1115)](package.json)
[![Node 26.14](https://img.shields.io/badge/Node-26.14-a42d39?labelColor=2b1115)](Dockerfile)
[![Kani proofs 25](https://img.shields.io/badge/Kani%20proofs-25-9ab3a8?labelColor=2b1115)](contracts/exit-policy/src/proofs.rs)
[![tests 1175 passing](https://img.shields.io/badge/tests-1175%20passing-9ab3a8?labelColor=2b1115)](#verification)
[![License MIT](https://img.shields.io/badge/license-MIT-ede6dd?labelColor=2b1115)](LICENSE)

**Status:** a working prototype on the Stellar test network. The contracts are deployed and checkable against this source, one rescue is recorded on chain, and a check against the live network runs every 15 minutes. Nothing runs on mainnet, and no outside reviewer has looked at the code yet.

> [!IMPORTANT]
> **Test network only, play money only.** The exit rule has no administrator and cannot be upgraded. No outside security review has been done. Machine-checked proofs cover the rule's decision and the alarm arithmetic, not everything around them. Read [Limits and known risks](#limits-and-known-risks) before drawing conclusions.

**Quick links:** [Live app](https://astro-la-vista.vercel.app) · [Make a wallet](https://astro-la-vista.vercel.app/wallet) · [The recorded rescue](https://astro-la-vista.vercel.app/rescue) · [Verify it yourself](https://astro-la-vista.vercel.app/rescue#verify) · [Live board](https://astro-la-vista.vercel.app/live) · [Check any wallet](https://astro-la-vista.vercel.app/check) · [Passkey check](https://astro-la-vista.vercel.app/passkey-check) · [The whole rule in code](contracts/exit-policy/src/decision.rs#L72-L91)

---

## Contents

- [The problem](#the-problem)
- [The idea](#the-idea)
- [For reviewers](#for-reviewers)
- [Try it in a few minutes](#try-it-in-a-few-minutes)
- [The recorded rescue](#the-recorded-rescue)
- [Exit alarms](#exit-alarms)
- [What you are trusting, and what we do not claim](#what-you-are-trusting-and-what-we-do-not-claim)
- [Architecture](#architecture)
- [Contracts and deployments](#contracts-and-deployments)
- [Verification](#verification)
- [Costs](#costs)
- [Screenshots](#screenshots)
- [Devices tested](#devices-tested)
- [Run it yourself](#run-it-yourself)
- [Repo layout](#repo-layout)
- [Limits and known risks](#limits-and-known-risks)
- [What's next on mainnet](#whats-next-on-mainnet)
- [Hackathon notes](#hackathon-notes)
- [Team, license and credits](#team-license-and-credits)

---

## The problem

A lending pool lends out the savings deposited in it. If an attacker can push a pool into accepting a manipulated price, they can borrow against collateral that is worth far less than the pool believes, take the cash, and leave bad debt that lands on the people who supplied the money.

On a fast chain this takes very little time. In our recorded rescue (a staged rerun of that pattern on a practice pool of our own), the attacker borrowed **one ledger, about five seconds,** after the pool accepted the manipulated price. Nobody withdraws by hand in five seconds. A saver who wants out has to be out before the borrow, and that means the decision cannot wait for the saver.

## The idea

Leave before the borrow, not after it. The wallet is a smart account that opens with a passkey. Arming adds an **exit rule** to it: a small contract that watches the pool through a set of **exit alarms** and allows one thing only.

![The one allowed move, only while an alarm is on. The wallet supplies to a Blend pool, arms the exit rule, the rule reads the pool, and while an alarm is on anyone may send a withdrawal that can only return the supply to the wallet.](assets/readme/mechanism.png)

1. **Supply.** You supply to a Blend pool with your passkey.
2. **Arm.** The exit rule records the price limits, the backstop's size and the reserves it will watch, and refuses to arm while any alarm is already on.
3. **Watch.** On every attempt to use it, the rule reads the pool, its backstop, an independent price feed and the observer's records.
4. **Exit.** While an alarm is on, anyone may send a `submit` on the armed pool that withdraws the wallet's own non-collateral supply to the wallet itself. Every other call, destination or pool is refused, and so is every move while no alarm is on.

Because the only allowed destination is the owner, it does not matter who sends the move. Our exit bot is the convenient sender, not a trusted one: the rule never trusts it, anyone can run an [open sender](#try-it-in-a-few-minutes), and the owner can always use **Exit now** from the wallet page.

```mermaid
sequenceDiagram
    participant S as Any account (our bot, a stranger, you)
    participant P as Blend pool
    participant W as Smart account (your wallet)
    participant R as Exit rule
    S->>P: submit(wallet, wallet, wallet, [withdraw, amount])
    P->>W: authorization for the wallet
    W->>R: enforce(the call)
    R->>P: read the pool, backstop, price feed, observer records
    alt an alarm is on and the call is a plain withdrawal to the wallet
        R-->>W: allowed, with the alarm number
        P-->>W: supply returned to the wallet
    else anything else
        R-->>W: refused with an error
    end
```

---

## For reviewers

Every key claim, and where to check it. Line numbers are in the files linked.

| Claim | Where it is proven |
|---|---|
| While an alarm is on, the rule allows exactly one call: withdraw this wallet's own supply from the armed pool back to this wallet. | [`decision.rs` lines 72 to 91](contracts/exit-policy/src/decision.rs#L72-L91) (the gates), [`enforce`](contracts/exit-policy/src/lib.rs#L234), also shown on the [landing page](https://astro-la-vista.vercel.app/#trust) |
| The decision and the alarm arithmetic are machine-checked. | 25 [Kani](https://model-checking.github.io/kani/) harnesses: 22 in [`exit-policy/src/proofs.rs`](contracts/exit-policy/src/proofs.rs), 3 in [`observer/src/proofs.rs`](contracts/observer/src/proofs.rs). The central one is [`only_a_plain_withdrawal_to_the_owner_while_the_alarm_is_on_gets_through`](contracts/exit-policy/src/proofs.rs#L739). Run them with `scripts/prove`. |
| The order in which the alarms are read, and that nothing is read after the first alarm. | [`alarm::evaluate`](contracts/exit-policy/src/alarm.rs#L525-L565) |
| The rule has no administrator and cannot be upgraded; neither can the observer or the batch helper. | Module docs in [`exit-policy/src/lib.rs`](contracts/exit-policy/src/lib.rs#L13), [`observer/src/lib.rs`](contracts/observer/src/lib.rs#L25) and [`batch-helper/src/lib.rs`](contracts/batch-helper/src/lib.rs#L9) |
| Supplying and arming happen in one signature, so there is no unprotected gap. | [`batch-helper` `supply_and_arm`](contracts/batch-helper/src/lib.rs#L87) |
| The exit worked once, on chain. | [`apps/web/src/replay/published.json`](apps/web/src/replay/published.json), the [rescue page](https://astro-la-vista.vercel.app/rescue), and `node scripts/verify-replay.ts`, which re-reads every exit from Horizon |
| Anyone can send the exit, not only our bot. | [`packages/sender`](packages/sender), [`scripts/open-sender.ts`](scripts/open-sender.ts), and the read-only [`exit_verdict`](contracts/exit-policy/src/lib.rs#L280) that any status page can ask |
| Fees can never exceed a ceiling. | [`FEE_CEILING`](packages/chain/src/chain.ts#L39), with the measured fees pinned in [`costs.test.ts`](packages/chain/test/costs.test.ts) |
| Our services are alive right now. | The [live board](https://astro-la-vista.vercel.app/live) and the [live check workflow](.github/workflows/live-check.yml), which reads the test network every 15 minutes |
| What is deployed matches this source. | [`deployments/testnet.json`](deployments/testnet.json) and `node scripts/verify-wasm.ts`, which rebuilds the contracts and compares hashes and addresses with the chain |
| No key is kept in the repository. | `sh scripts/check-repo` fails on a dash, a secret-shaped string or tool attribution; `.env.example` holds names only |

---

## Try it in a few minutes

1. Open **[astro-la-vista.vercel.app/wallet](https://astro-la-vista.vercel.app/wallet)** and make a wallet with a passkey (your fingerprint, face or device PIN; there is no seed phrase to write down).
2. **Add test money** (free test XLM, and practice USDC on Stack 2), **choose a pool**, and **turn on protection**: supply and arm happen in one signature.
3. Under **Try an alarm**, tap **Move the practice price** (Stack 1) or **Pull the cover** (Stack 2). Watch the alarm come on in your wallet's state and our bot send the exit, usually within a few ledgers. Then tap **Put the price back** or **Put the cover back**.
4. Look your wallet up on **[/check](https://astro-la-vista.vercel.app/check)**: anyone can read it, no sign-in needed.

> [!TIP]
> **No passkey on this device?** The [recorded rescue](https://astro-la-vista.vercel.app/rescue), the [live board](https://astro-la-vista.vercel.app/live) and [any wallet's status](https://astro-la-vista.vercel.app/check) need no wallet at all. The [passkey check](https://astro-la-vista.vercel.app/passkey-check) tells you in about a minute whether your browser can make one. Devices without a screen lock, and some in-app browsers, cannot.

To send an exit yourself, with no key of ours, run the open sender against the public test network. `--dry-run` prepares and simulates every exit and sends nothing:

```bash
node scripts/open-sender.ts --stack 2 --dry-run --once
```

---

## The recorded rescue

A staged replay on the test network, in our own Blend instance with our own practice tokens (Stack 2, run 6). The attacker pumps the price of a thin market, the pool accepts the manipulated price, and the attacker borrows against it. Three wallets were armed and one was not. The run is recorded in [`published.json`](apps/web/src/replay/published.json): it started on 18 December 2026 at 08:07 UTC and ran for about two and a half hours.

![The recorded rescue on one ledger axis. The attacker pumps the thin market at ledger 6312117. The bot sees alarm 3 at 6312125 and exits Armed wallets A and B at 6312126. The pool accepts the pumped price at 6312137, eleven ledgers later, and the attacker borrows 158,080.03 PUSDC at 6312138, one ledger after that. The unarmed wallet put in 10,000 PUSDC and got back 1,354.05.](assets/readme/rescue.png)

| Ledger | What happened | Transaction |
|---|---|---|
| 6311538 | Earlier in the run, Armed wallet C is exited by the bot on a **false alarm**: while a quiet borrower's collateral price fell, the pool briefly had no usable price (alarm 3). C got back its 10,000 PUSDC, 149 stroops more than it put in, and nothing was lost. | [`2a6b71fa…`](https://stellar.expert/explorer/testnet/tx/2a6b71fa4898b34ad5f93f2a70b81d852bfdfb9e8f24192151c4d0ec3eacbb02) |
| 6312117 | The attacker pumps our thin practice market. | [`39abeb0f…`](https://stellar.expert/explorer/testnet/tx/39abeb0f6deead0aebe1b66b5e53f73066dbd6828a120b03f3b09cde698a27e2) |
| 6312125 | The bot reads alarm 3 (no usable price) for the armed wallets. | none: a read |
| 6312126 | The bot exits **Armed wallets A and B**: their supply goes back into each wallet. | [A `5c19f441…`](https://stellar.expert/explorer/testnet/tx/5c19f4418a8cda5b96d3e6ed8d7d99e17cbf0f020b1af9ae0ac18c2d40d27a5c), [B `5f0603b2…`](https://stellar.expert/explorer/testnet/tx/5f0603b224f6e7455f9021c9d25baaae5b13c7af0d258f6aa57e1a268307d98a) |
| 6312137 | The pool accepts the pumped price. | none of ours: the pool's price adapter takes the new price |
| 6312138 | The attacker borrows **158,080.03** PUSDC against it. | [`abf3b53d…`](https://stellar.expert/explorer/testnet/tx/abf3b53d37a77a699e1f7c26ed6d6db8c50cd55679446bb348b811e57c21054d) |
| 6312140 | The unarmed wallet takes out the 323.23 PUSDC the pool still allows. | [`160bd28d…`](https://stellar.expert/explorer/testnet/tx/160bd28d7027c2422f35c0860158fb5ae732a757e61e4593a4a2f081b8cf71ee) |
| 6312565 | After the attacker's liquidation, the keeper reads alarm 6 (bad debt headed to suppliers). | none: a read |
| 6312958 | The bad debt auction is filled and Blend defaults the rest onto suppliers. | in the record |
| 6312969 | After the default, the keeper reads alarm 2 (the backstop's cover is gone). | none: a read |
| 6312974 | The unarmed wallet takes out what is left, 1,030.81 PUSDC. | [`20e65f17…`](https://stellar.expert/explorer/testnet/tx/20e65f17dc18c78c424babb0b9436147b91a72f38944f38407db9fdf309d1876) |

**Outcome.** The window between the pool accepting the price (ledger 6312137) and the borrow (6312138) was **one ledger, about five seconds**. The bot had Armed wallets A and B out **11 ledgers before** the pool accepted that price, 9 ledgers after the pump. The **unarmed wallet put in 10,000 PUSDC and got back 1,354.05: it lost 8,645.95 PUSDC**. Armed wallets A and B each got back 9,999.9999999 of their 10,000, one stroop less.

**Who is who.** The record's keys are W (Armed wallet A), W2 (Armed wallet B), W3 (Armed wallet C) and U (the unarmed wallet). `verify-replay` prints those keys.

**Check it yourself.**

- In the browser: [astro-la-vista.vercel.app/rescue#verify](https://astro-la-vista.vercel.app/rescue#verify) re-reads each exit from Horizon.
- From the repo: `node scripts/verify-replay.ts` does the same from your machine. For each exit it checks that the transaction succeeded, is in the ledger the record names, was paid by one of the bot's listed accounts, and that the ledgers between the alarm and the exit are the ones the record shows. It takes no arguments and sends nothing.

> [!NOTE]
> The test network's RPC node keeps about seven days of history, so the live board stops listing these exits after that. Horizon and the explorer keep the transactions, and the committed record stays in this repository. If the test network is ever reset, the record and its transaction ids remain the evidence, not the live state.

What the record does **not** show: the replay ran on our own practice stack with a price move we caused, so it shows the order of events and what the rule did in them. It does not show that depositors in any other pool would have been saved. Alarm 7 was never reached: the replay stopped where the model and the chain parted (Blend refused a deposit into a drained backstop that would have let alarm 7 show), and the record says so.

---

## Exit alarms

Alarm 0 means no alarm: the rule refuses every stranger. Alarms 2 to 7 all allow the exit. They differ in **what they read** and therefore in **when they can trip**: early alarms read prices and can trip before anyone has borrowed; late alarms read the pool's cash, backstop and debt and can come after the cash is gone.

![The six exit alarms in two groups. Early: alarm 3 no price, alarm 4 outside the limits, alarm 5 above the feed. Late: alarm 2 cover leaving, alarm 6 bad debt, alarm 7 share loss. A track shows where each was first seen in the recorded rescue: alarm 3 at ledger 6312125, alarm 4 at 6312137, alarm 6 at 6312565, alarm 2 at 6312969. Alarms 5 and 7 were not seen in that recording.](assets/readme/alarms.png)

| Alarm | Kind | What it reads | Per wallet or per pool |
|---|---|---|---|
| 3 No price | Early | A price the pool needs for a watched asset is missing or unusable. | The reading is the pool's; the watched assets are the ones this wallet recorded when it armed. |
| 4 Outside the limits | Early | The pool's price of a watched asset has left the band around the price recorded at arming. The band comes from the pool's own risk factors: for 0.9 and 0.9 it is up 23.45% or down 19.00% at the standard width, half of that at the cautious width. | Per wallet: the anchor price and the width are recorded at arming. |
| 5 Above the feed | Early | The pool's price is above what an independent feed (Reflector) supports. It fires only upward, only with a fresh reference, and only where the rule was deployed with a reference feed. | Per wallet, like alarm 4. Stack 1's rule has a feed; Stack 2's does not. |
| 2 Cover leaving | Late | The pool's backstop, its first-loss insurance: 30% or more of it queued to leave, or its size fallen below half of what it was at arming. | Pool reading, compared with the size this wallet recorded. |
| 6 Bad debt | Late | The backstop holds bad debt, material in size (over one basis point of a guarded reserve's supply), that Blend's own auction would leave close to the line where Blend defaults it onto suppliers. | Pool-wide, from the observer's record. |
| 7 Share loss | Late | A guarded reserve's share rate fell after this wallet armed: suppliers have already lost money. | Per wallet: counts losses recorded at or after its arming. |

> [!WARNING]
> **Late alarms can come too late.** Alarms 2, 6 and 7 read the cash, cover and debt of the pool. The rule still lets the exit through then, but by that point the pool may have no cash left to pay it. The early alarms are the ones that can get you out before the borrow. A wallet shown as protected is one that has the exit, not one in a safe pool.

The alarms are read in a fixed order (cover, then losses, then each watched asset's price against its band and its reference) and nothing is read after the first alarm, so an exit does not depend on a feed that is read after the danger has been seen. The rule takes its price limits and its list of watched reserves when it is armed and never changes them. The observer, a separate contract anyone may call, records reserves, losses and bad debt, because the pool cannot be read while an exit is on the call stack; a bad debt record older than 2,520 ledgers (about three and a half hours) is dropped.

---

## What you are trusting, and what we do not claim

| You trust | You do not have to trust | Why |
|---|---|---|
| Your passkey and your device | Us | The wallet's signer is your passkey; its private key stays in your device or password manager. The site only serves the page. |
| The exit rule's code | Our bot | The rule allows only a withdrawal back to the owner, so whoever sends it cannot take anything. If our bot is down, anyone can send the exit, and you can use **Exit now**. |
| OpenZeppelin's smart account and passkey verifier | | The wallet is OpenZeppelin's account, deployed by its published hash. We did not write or change it. |
| Blend, and the price feeds and keeper records the alarms read | | The rule reads the pool and its feeds. It cannot make them honest, only react to them. |
| | That our practice pools are neutral | They are ours, on the test network, built to show the attack safely, and labelled as practice everywhere. |

**What we do not claim.** That the rule would have saved anyone in a real pool: one recorded event on our own stack is not a track record. That it has a known false-alarm rate: it does not, and a false alarm moves a wallet out of the pool and stops it earning (the record contains one). That it is audited: no outside review has been done. That the exit always comes in time: late alarms can come after the cash is gone. That anything here is mainnet-ready.

---

## Architecture

![The parts of Astro la Vista. On your device the passkey signs through the wallet code, served by the Next.js site on Vercel. On the Stellar test network the smart account carries the exit rule, which reads the Blend pools of Stack 1 and Stack 2, the Reflector feed and the observer. Services: the exit bot sends the exit, the keeper records looks, and the live check reads the chain every 15 minutes.](assets/readme/architecture.png)

- **Passkey and wallet code.** [`packages/wallet`](packages/wallet) runs in the browser: it creates the wallet, signs in, supplies and arms, and sends **Exit now**. The passkey is bound to the site's domain and kept by your device or password manager.
- **Smart account.** One per wallet, OpenZeppelin's account with its WebAuthn passkey verifier, deployed by hash.
- **Exit rule** ([`contracts/exit-policy`](contracts/exit-policy)). Ours. It decides one thing: whether a call is the single allowed exit while an alarm is on. No administrator, no upgrade.
- **Observer** ([`contracts/observer`](contracts/observer)). Ours. Permissionless records of each reserve, its losses and the backstop's debt, which the rule reads during an exit.
- **Batch helper** ([`contracts/batch-helper`](contracts/batch-helper)). Ours. Lets a wallet supply and arm, or re-arm, with one authorization. It holds nothing and can only make the fixed calls the wallet signed.
- **Stack 1** is Blend's own v2.1 test instance with our practice market, whose price follows the real XLM price in small steps. **Stack 2** is our own copy of Blend v2.1 with practice tokens, one pool per run, where borrowing and an attack can be staged without touching anything real.
- **Reflector** is read only: Alarm 5 compares the pool's price with it.
- **Exit bot and keeper** ([`packages/sender`](packages/sender), [`scripts/serve.ts`](scripts/serve.ts)). One always-on service on Railway, built from the [`Dockerfile`](Dockerfile). The bot reads the alarm of every armed wallet at every ledger and sends the exit for those in alarm; the keeper runs hourly to record reserves and keep contract entries alive. The rule trusts neither.
- **Website** ([`apps/web`](apps/web)). Next.js 16 on Vercel, with a strict content security policy and no outside scripts, styles or fonts.
- **Live check** ([`scripts/check-live.ts`](scripts/check-live.ts), run by [`live-check.yml`](.github/workflows/live-check.yml) every 15 minutes). Read only. It fails when the bot has stopped, the keeper is late, the practice market is stuck, an armed wallet stayed in alarm 3 or 4 for 90 seconds, a visitor's supply and arm would be refused, or a fee approaches its ceiling.

---

## Contracts and deployments

All ids and wasm hashes are in [`deployments/testnet.json`](deployments/testnet.json). **Ours** means built from this repository; **by hash** means the published bytecode of someone else's contract, checked against its hash and never rebuilt here.

| Contract | Source | Wasm hash | Stack 1 | Stack 2 |
|---|---|---|---|---|
| Exit rule | ours, [`contracts/exit-policy`](contracts/exit-policy) | `1520f20a6d45…` | [`CCDTFNIE…WPED`](https://stellar.expert/explorer/testnet/contract/CCDTFNIEHNBDW3JYXZ54SZHSVGHMZVVWM57VQRJPZOGF6M6DS4BBWPED) | [`CAMHFJCR…RTH5`](https://stellar.expert/explorer/testnet/contract/CAMHFJCRDRKMXRLCKCPQ2IUMIGBYXQNDLWZWWUGEBVWEHUYPDFYYRTH5) |
| Observer | ours, [`contracts/observer`](contracts/observer) | `9370a6e331bf…` | [`CAEFT3ME…D3ZD`](https://stellar.expert/explorer/testnet/contract/CAEFT3ME6XIORGVEGOLCUYIOCZ2TKXSIUE2HL5FQIIFDXCXGSL2LD3ZD) | [`CC4TLECG…TOVGU`](https://stellar.expert/explorer/testnet/contract/CC4TLECGKXEHPSQBGUVAZ3ZAVTMPUMZLGNIX4JVMVXA5CNVD3DHTOVGU) |
| Batch helper | ours, [`contracts/batch-helper`](contracts/batch-helper) | `ca05fb23b1f5…` | [`CBF7OLUY…N52E4`](https://stellar.expert/explorer/testnet/contract/CBF7OLUYEVAAEITT6R3MZD4EINDZ22WY7VN4D3HSV2LZPNCQPYJN52E4) (shared by both stacks) | |
| Practice market | ours, [`contracts/practice-market`](contracts/practice-market) | `2bffab8e8d94…` | [`CA6XDZWW…MWOSPX`](https://stellar.expert/explorer/testnet/contract/CA6XDZWWOX5RAMVU6NUHL3N2D4EEXUZPQDDWCSVNOEZH6XVGJ7MWOSPX) | |
| Blend factory | by hash (Blend v2.1) | `313280505488…` | [`CBZXXYZK…73PS`](https://stellar.expert/explorer/testnet/contract/CBZXXYZKUENGUY3BZMA57Z4IZSV2DFT32NDXIHCGCG76677HPWSJ73PS) | [`CCJIONLV…BUQ2`](https://stellar.expert/explorer/testnet/contract/CCJIONLVZXQJCKPBP2LJ32I7EC36XFLJDVTVCUQNXYW52SEWQREPBUQ2) |
| Blend backstop | by hash (Blend v2.1) | `c1f4502a757e…` | [`CBGSFY6N…U6DI`](https://stellar.expert/explorer/testnet/contract/CBGSFY6NR5TSCQJH5EGVMCFTHLZBCAO7YPIW426WSD46V3TESPA3U6DI) | [`CAX5Q5SM…FLSD`](https://stellar.expert/explorer/testnet/contract/CAX5Q5SMHLT264TJ3BEAPCIU7XMQ53RZBHLN7XRVK25VW5DFVTYZFLSD) |
| Blend pool | by hash (Blend v2.1), deployed by our setup scripts | `a41fc53d6753…` | [`CDHBLO2B…2W5Z`](https://stellar.expert/explorer/testnet/contract/CDHBLO2BSYTP2E43RNG5ZJBU4KSS7YUZMUWGP6S4FSUS5CYRUWMS2W5Z) | one per run; run 6, the recorded rescue: [`CAMOFXS5…XFCM`](https://stellar.expert/explorer/testnet/contract/CAMOFXS5P5YVGG67NZKZ3HGBGAFRQLJ765WJSEWCOVLF2PAOYWYWXFCM) |
| Price adapter | by hash: the bytecode of a live mainnet pool's adapter, read only, installed for the practice pools | `41df04894bf2…` | [`CDBS43E7…HM3Z`](https://stellar.expert/explorer/testnet/contract/CDBS43E7WC4FG6A3DA2HCIFN5H7SLRQPATKHI3TFZZK3TFNP2RA6HM3Z) | [`CAKOD26I…O6ES`](https://stellar.expert/explorer/testnet/contract/CAKOD26IKENPXUTM2V63V76UG7NG2XNGPRMOZQJBYHJZSEKKHFW5O6ES) |
| Smart account | by hash (OpenZeppelin), one per wallet | `c514d35ea67e…` | per wallet | per wallet |
| Passkey verifier | by hash (OpenZeppelin) | | [`CC7EKIHQ…OM3F`](https://stellar.expert/explorer/testnet/contract/CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F) | same |

The exit rule on both stacks is the same code (one wasm hash); only its constructor arguments differ. Stack 2's rule is deployed without a reference feed. A test contract for the unit tests, [`contracts/test-stubs`](contracts/test-stubs), is never deployed.

---

## Verification

| What | How | Result recorded in this repository |
|---|---|---|
| The rule's decision and the alarm arithmetic | `scripts/prove` runs the Kani harnesses (needs `cargo install --locked kani-verifier && cargo kani setup`) | 25 harnesses: 22 in the exit rule, 3 in the observer |
| Contracts | `cargo test` | 283 passing, 1 ignored (exit rule 210, batch helper 33, observer 28, practice market 12) |
| Packages | `npm run test:packages` | 411 passing (chain 225, wallet 100, sender 86) |
| Scripts and site | `npm run test:scripts` | 481 passing, including the service-path test that holds the bot's code path |
| Types | `npm run typecheck` | clean for the scripts, the three packages and the site |
| The build matches the chain | `node scripts/verify-wasm.ts` | rebuilds the contracts, compares each hash with `deployments/testnet.json` and with the chain, and recomputes every address from its code, constructor arguments and operator; also checks Stack 2's Blend contracts run Blend's published hashes |
| The recorded rescue | `node scripts/verify-replay.ts`, or [/rescue#verify](https://astro-la-vista.vercel.app/rescue#verify) | each exit transaction against Horizon |
| The live system | `node scripts/check-live.ts`, and the [workflow](.github/workflows/live-check.yml) | read only; non-zero exit when a check fails or cannot be read |
| The deployed site | `node scripts/check-site.ts https://astro-la-vista.vercel.app` | headers, content security policy, pages and routes as expected |
| The built bundle | `node scripts/check-bundle.ts` after a local build | no localhost host, no key-shaped string, no stray host spelling |
| The repository | `sh scripts/check-repo` | no dash characters, no tool attribution, no secret-shaped strings |

The 1,175 in the tests badge is the sum of the Rust and TypeScript rows above (283 and 892), counted on 21 December 2026.

**What the proofs cover and what they do not.** They hold for every input of the pure decision and the band, cover, loss, debt and age arithmetic. They do not cover reading the chain, the smart account or Blend; those are covered by tests against the real account wasm. Two calculations, the auction lot and the backstop's threshold after an auction, have no harness and rest on tests.

---

## Costs

Fees are paid in free test XLM by a temporary fee account the browser keeps; it holds none of your money. Every action has a ceiling it can never exceed, and a transaction that would cost more is refused before the passkey is asked for anything.

![Measured fees as a share of each action's limit. Supply and arm costs 1.33 XLM for a new wallet on Stack 1, 1.07 for a used wallet, 0.80 on Stack 2, against 2.15 allowed. Every other action costs 0.0115 to 0.134 XLM against 0.20 allowed.](assets/readme/costs.png)

| Action | Measured fee | Limit | How it was measured |
|---|---|---|---|
| Supply and arm, a new wallet, Stack 1 | 1.33 XLM | 2.15 XLM | a real transaction |
| Supply and arm, a used wallet, Stack 1 | 1.07 XLM | 2.15 XLM | simulated |
| Supply and arm, Stack 2 | 0.80 XLM | 2.15 XLM | simulated |
| A wallet's first exit, by the bot | about 0.12 XLM | 0.20 XLM, 20 XLM once the rule's read-only verdict says the exit would be allowed | a fitted model at 5,820 stroops per kilobyte of rent |
| Pay to an address with no XLM yet | 0.134 XLM | 0.20 XLM | simulated |
| Deploy a wallet, fund a wallet | 0.074 XLM each | 0.20 XLM | real transactions |
| Withdraw, disarm | 0.072 XLM each | 0.20 XLM | simulated |
| Observation of the dearest reserve | 0.0115 XLM | 0.20 XLM | simulated |
| A wallet's later exits | about 0.0024 XLM | 0.20 XLM | from the fitted model |

Measured on the test network on 17 December 2026, at about 5,741 to 5,810 stroops per kilobyte of rent. The ceilings are `FEE_CEILING` in [`packages/chain/src/chain.ts`](packages/chain/src/chain.ts#L39), and [`costs.test.ts`](packages/chain/test/costs.test.ts) fails if a measured fee comes within 20 percent of its ceiling.

> [!NOTE]
> **Storage price.** Almost all of a fee is rent for the data a call writes, and the network's price for rent follows the size of its whole stored state. Above the network's target it climbs about 5,000 times as fast. The ceilings rise in proportion to the price up to a fixed maximum (420 XLM for a visitor's action, 200 XLM for an exit). A protocol limit on a transaction's fee field means arming a new wallet works up to about 101.35 percent of the target, and a wallet's first exit up to about 107.8 percent; above that, arming is refused until the price falls. The live check reports both on every run.

---

## Screenshots

Rendered from this repository's own production build, with the network blocked, so each page shows only what it can show without a chain: the landing, the rescue (built from the committed record), the wallet signed out and the passkey check. The wallet and passkey pages are cut above a notice that a local host shows ("wallets and passkeys are switched off on this host"), which the official site does not.

![The landing page on a desktop screen: Out before the borrow, a short explanation, and the buttons Enter the app and Watch the recorded rescue.](assets/readme/screen-landing.png)

![The recorded rescue page on a desktop screen: the heading, the lead, and the outcome sentence that Armed wallets A and B were out before the borrow and the unarmed wallet lost 8,645.95 practice USDC.](assets/readme/screen-rescue.png)

![The wallet page signed out, and the passkey check page, on a desktop screen.](assets/readme/screen-app.png)

![The landing page and the rescue page on a phone, with the header folded into a pill with a menu button.](assets/readme/screen-phone.png)

---

## Devices tested

| Device and browser | What passed |
|---|---|
| MacBook | The full path on both stacks, and signing in from the passkey alone |
| iPhone, Safari | Stack 2: create, fund, supply and arm, alarm 2 and the bot's exit, Supply more, Disarm, Exit now, sign in again |
| Android, Chrome (Samsung Galaxy A53) | Stack 1: the same path with alarm 3, and signing in from the passkey alone after clearing the site's data |
| Windows, Chrome | Signing in with a passkey synced through Google Password Manager from the Android, and the full path on Stack 2 |

These were run by hand by the team on the live site. They are not automated tests, and each ran once.

---

## Run it yourself

> [!IMPORTANT]
> **Node 26.x** (`engines` in [`package.json`](package.json); 26.14.0 is what the workflow and the bot's image pin). **Rust 1.100.1** is pinned by [`rust-toolchain.toml`](rust-toolchain.toml) with the `wasm32v1-none` target. Building and verifying contracts also needs the Stellar CLI (30.0.1 built the recorded deployments).

```bash
git clone https://github.com/midasbal/Astro-la-Vista.git
cd Astro-la-Vista
npm ci
npm run check        # typecheck, then the script and package test suites
npm run build:web    # the website (builds its app config first)
cargo test           # the contracts
```

These read the public test network and need network access; none needs a key:

```bash
node scripts/verify-replay.ts                                     # re-read the recorded exits from Horizon
node scripts/check-live.ts                                        # health of the bot, keeper and visitor path
node scripts/verify-wasm.ts                                       # rebuild, then compare with deployments/testnet.json and the chain
node scripts/open-sender.ts --stack 2 --dry-run --once            # what an exit would do, sending nothing
```

Environment names are in [`.env.example`](.env.example): every one is optional and the scripts default to the public test network endpoints. Secrets are never kept in the repository.

---

## Repo layout

```text
apps/web/             the website: landing, wallet, check, rescue, live, passkey check
  src/replay/           published.json, the recorded rescue
contracts/
  exit-policy/          the exit rule: decision.rs, alarm.rs, proofs.rs (Rust, Soroban)
  observer/             records of reserves, losses and bad debt
  batch-helper/         supply and arm, or re-arm, in one signature
  practice-market/      our thin practice market for Stack 1
  test-stubs/           stand-ins for unit tests, never deployed
packages/
  chain/                readers, flows, alarm and fee rules shared by the site and the services
  wallet/               the browser wallet and the stranger wallet
  sender/               the open exit sender: bot, journal, budget, loops
scripts/              the bot service, the keeper, setup, verify and check scripts, and their tests
deployments/          testnet.json: every contract id and wasm hash
assets/readme/        the images in this file
.github/workflows/    live-check.yml
Dockerfile            the exit bot and keeper as one service
```

---

## Limits and known risks

- **One recorded event, on our own practice stack.** The rescue is real and on chain, but it is one staged event with a price move we caused. There is no false-alarm rate, and a false alarm moves a wallet out of the pool and stops it earning. The record includes one.
- **Alarms 5 and 7 are not in the recording.** Alarm 5 needs an independent feed, which Stack 2's rule does not have. Alarm 7 did not show because the replay stopped where the model and the chain parted.
- **Late alarms can come after the cash is gone.** The exit is then allowed, but the pool may not be able to pay it in full.
- **Alarms 6 and 7 depend on the observer's records,** which are written by the keeper, our bot, or anyone who calls `observe`. A record older than 2,520 ledgers is ignored.
- **The proofs have a scope.** See [Verification](#verification): the decision and the alarm arithmetic, not Blend, not the smart account, not the chain readers.
- **The bot is ours, and one instance runs.** It is the convenient sender, not a trusted one: anyone can send the exit and the owner can use Exit now. If it stops, the live check fails and GitHub reports a failed run.
- **Test network only.** Play money, practice tokens, and pools we control. On Stack 1 the practice market follows the real XLM price through our own trader account; on a real pool the price would come from the pool's oracle.
- **Storage price.** If the network's stored state rises far above its target, arming can cost more than any transaction can carry and is refused until it falls.
- **History window and resets.** The RPC keeps about seven days; Horizon, the explorer and the committed record keep the rest. A test network reset would clear the live state.
- **Passkey reach.** Devices without a screen lock and some in-app browsers cannot make passkeys.
- **No outside review yet.** The code has been tested and proved in the ways above, and nobody outside the team has read it.

---

## What's next on mainnet

Mainnet is locked on purpose. Before real money:

1. **An outside security review** of the exit rule and the wallet flow. None has been done yet.
2. **A way to deposit into a wallet like this.** A smart account has a contract address, which many exchanges and wallets cannot send to yet.
3. **A settled fee model**, so that arming and exits are paid for fairly and sustainably.
4. **A bot funded with real money,** and clear instructions so that anyone can run one, since the rule already lets anyone send the exit.
5. **A pool list that shows protection coverage,** so savers can see which pools the alarms can watch well.
6. **Notifications** when an alarm trips and when an exit has run.
7. **Integrations** with Blend's interface and with wallets, so protection is one switch where people already save.

---

## Hackathon notes

- **Build Your Bridge**, organised by Stellar Chile, Stellar Türkiye and Rise In. Track: **DeFi and Savings**.
- First commit: `a813392`, 9 December 2026.
- **Used from others, not built here:** OpenZeppelin's smart account and passkey verifier and Blend v2.1 (both used as published bytecode, by hash), Reflector's price feed (read only), and the libraries pinned in `package-lock.json` and `Cargo.lock`, among them the Stellar JavaScript SDK (Apache-2.0), the Soroban SDK (Apache-2.0), Next.js and React (MIT) and TypeScript (Apache-2.0). Their own licences apply to them.
- **Fonts:** Anybody, Schibsted Grotesk and IBM Plex Mono, self-hosted and unchanged, and two italic letters of the wordmark traced from Instrument Serif, all under the SIL Open Font License 1.1 (licence texts in [`apps/web/src/fonts`](apps/web/src/fonts)).
- **No secret keys are in this repository.** `.env.example` lists names only and `scripts/check-repo` scans for secret-shaped strings.
- **License:** MIT.

---

## Team, license and credits

**Team**

- Taylan Bal ([@midasbal](https://github.com/midasbal))
- S. Berke Turgut ([@manukyancloud](https://github.com/manukyancloud))

**License:** [MIT](LICENSE)

**Credits:** Stellar and Soroban, Blend, Reflector, and OpenZeppelin's Stellar smart accounts.

*Not financial advice. A test network prototype.*
