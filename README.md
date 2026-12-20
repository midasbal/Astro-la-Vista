# Astro la Vista

**Out before the borrow.**

Astro la Vista is a **passkey savings wallet on Stellar that can leave a lending pool by itself when the pool shows signs of an attack**. Your savings earn in a Blend pool; an exit rule you arm watches the pool; the moment an exit alarm trips, anyone may send the one move the rule allows: your money back to your own wallet. Built for the Build Your Bridge hackathon, DeFi and Savings track, and live on Stellar's test network with play money.

[![live check](https://github.com/midasbal/Astro-la-Vista/actions/workflows/live-check.yml/badge.svg)](https://github.com/midasbal/Astro-la-Vista/actions/workflows/live-check.yml)
[![live app](https://img.shields.io/badge/live%20app-astro--la--vista.vercel.app-a42d39)](https://astro-la-vista.vercel.app)
[![network](https://img.shields.io/badge/Stellar-test%20network-2b1115)](https://astro-la-vista.vercel.app/live)
[![contracts](https://img.shields.io/badge/contracts-Soroban%20%2F%20Rust-381419)](contracts)
[![proofs](https://img.shields.io/badge/Kani%20proofs-22-9AB3A8)](contracts/exit-policy/src/proofs.rs)
[![license](https://img.shields.io/badge/license-MIT-EDE6DD)](LICENSE)

> [!IMPORTANT]
> **Test network only, play money only.** Nothing here runs on mainnet. The exit rule has no admin and no upgrade path, and no outside reviewer has gone over the code yet. Machine-checked proofs cover the rule's decision. Read [Limits and known risks](#limits-and-known-risks) before drawing conclusions.

**Quick links:** [Live app](https://astro-la-vista.vercel.app) · [Try the wallet](https://astro-la-vista.vercel.app/wallet) · [The recorded rescue](https://astro-la-vista.vercel.app/rescue) · [Verify it yourself](https://astro-la-vista.vercel.app/rescue#verify) · [Live board](https://astro-la-vista.vercel.app/live) · [Check any wallet](https://astro-la-vista.vercel.app/check) · [Passkey check](https://astro-la-vista.vercel.app/passkey-check) · [The whole rule in code](contracts/exit-policy/src/decision.rs#L72-L91)

---

## Contents

- [The problem](#the-problem)
- [The idea](#the-idea)
- [For reviewers](#for-reviewers)
- [Try it in three minutes](#try-it-in-three-minutes)
- [The recorded rescue](#the-recorded-rescue)
- [Exit alarms](#exit-alarms)
- [What you are trusting](#what-you-are-trusting)
- [Architecture](#architecture)
- [Verification](#verification)
- [Costs](#costs)
- [Devices tested](#devices-tested)
- [Run it yourself](#run-it-yourself)
- [Repo layout](#repo-layout)
- [Limits and known risks](#limits-and-known-risks)
- [What's next on mainnet](#whats-next-on-mainnet)
- [Hackathon notes](#hackathon-notes)
- [Team, license and credits](#team-license-and-credits)

---

## The problem

Lending pools lend out the savings deposited in them. When an attacker can push a pool into accepting a manipulated price, they can borrow against worthless collateral and walk away with the depositors' money. On a fast chain this takes very little time: in our recorded replay, the attacker borrowed **one ledger, about five seconds**, after the pool accepted the manipulated price. Nobody withdraws by hand in five seconds.

## The idea

Leave before the borrow, not after it. A depositor arms an **exit rule** on their own wallet. The rule watches the pool through a set of **exit alarms**. While no alarm is on, only the owner can move the money. While an alarm is on, **anyone** may send exactly one move: withdraw this wallet's own supply from the pool **back into this wallet**. Nobody can send the money anywhere else, so the move is safe to leave open to strangers, and our bot simply tries to be first.

```mermaid
flowchart LR
    A["Your passkey wallet"] -->|"supply"| B["Blend lending pool"]
    A -->|"arm"| R["Exit rule"]
    R -->|"watches"| B
    B -->|"an exit alarm trips"| X{"Alarm on?"}
    X -->|"yes"| E["Anyone may send the one allowed move"]
    E -->|"withdraw only to the wallet"| A
    X -->|"no"| O["Only the owner can move the money"]
```

---

## For reviewers

Every key claim, and where to check it.

| Claim | Where it is proven |
|---|---|
| The rule allows exactly one call while an alarm is on: withdraw this wallet's supply back to this wallet | [`contracts/exit-policy/src/decision.rs` lines 72 to 91](contracts/exit-policy/src/decision.rs#L72-L91), also shown on the [landing page](https://astro-la-vista.vercel.app/#trust) |
| The rule's decision is machine-checked | [`contracts/exit-policy/src/proofs.rs`](contracts/exit-policy/src/proofs.rs): 22 Kani proof harnesses for the decision and the alarm arithmetic |
| The exit worked once, recorded on chain | [`apps/web/src/replay/published.json`](apps/web/src/replay/published.json), the [recorded rescue](https://astro-la-vista.vercel.app/rescue), and `node scripts/verify-replay.ts`, which re-reads every exit from Horizon |
| Anyone can send the exit, not only our bot | The stranger check on any wallet's [status page](https://astro-la-vista.vercel.app/check), and the open sender in [`packages/sender`](packages/sender) |
| Our services are alive right now | The [live board](https://astro-la-vista.vercel.app/live) and the [live check workflow](.github/workflows/live-check.yml), which runs against the test network every 15 minutes |
| What is deployed matches the source | [`deployments/testnet.json`](deployments/testnet.json) holds every contract id and wasm hash; see [Verification](#verification) |

---

## Try it in three minutes

1. Open **[astro-la-vista.vercel.app/wallet](https://astro-la-vista.vercel.app/wallet)** and make a wallet with a passkey (your fingerprint, face or device PIN; nothing to write down).
2. Add free test money, choose a pool, and turn on protection: supply and arm in one step.
3. Use the practice controls to set off an alarm in our practice pool, and watch our bot move your money back to your wallet, usually within a few ledgers.
4. Look your wallet up on **[/check](https://astro-la-vista.vercel.app/check)**: anyone can read it, no sign-in needed.

> [!TIP]
> **No passkey on this device?** The [recorded rescue](https://astro-la-vista.vercel.app/rescue), the [live board](https://astro-la-vista.vercel.app/live) and [any wallet's status](https://astro-la-vista.vercel.app/check) need no wallet at all. The [passkey check](https://astro-la-vista.vercel.app/passkey-check) tells you whether your browser can make one.

---

## The recorded rescue

A staged replay on the test network, in our own Blend instance with our own practice tokens: an attacker pumps the collateral price on a thin market, the pool accepts the manipulated price, and the attacker borrows against it. Three wallets were armed; one was not.

```mermaid
sequenceDiagram
    participant P as Practice price
    participant Pool as Blend pool
    participant Bot as Our exit bot
    participant AB as Armed wallets A and B
    participant U as Unarmed wallet
    participant Att as Attacker
    Note over P: Attacker pumps the collateral price
    Bot->>AB: Exit alarm on: withdraw back to each wallet (ledger 6312126)
    P->>Pool: Pool accepts the manipulated price (ledger 6312137)
    Att->>Pool: Borrows 158,080.03 against it (ledger 6312138)
    Note over U: Still supplied: loses 8,645.95
```

| Ledger | What happened |
|---|---|
| 6311538 | Armed wallet C exits on an early alarm, before the attack. A check wallet from an earlier run on the same price adapter exits too. |
| 6312126 | Our bot moves **Armed wallets A and B** out of the pool, back into each wallet. Transactions: [A](https://stellar.expert/explorer/testnet/tx/5c19f4418a8cda5b96d3e6ed8d7d99e17cbf0f020b1af9ae0ac18c2d40d27a5c), [B](https://stellar.expert/explorer/testnet/tx/5f0603b224f6e7455f9021c9d25baaae5b13c7af0d258f6aa57e1a268307d98a) |
| 6312137 | The pool accepts the manipulated price. |
| 6312138 | The attacker borrows **158,080.03** practice USDC (PUSDC). |

**Outcome.** The window between the pool accepting the price and the borrow was **one ledger, about five seconds**. The armed wallets were out **11 ledgers before** the pool accepted that price. The **unarmed wallet lost 8,645.95 PUSDC**.

**Check it yourself.**

- On the site: [astro-la-vista.vercel.app/rescue#verify](https://astro-la-vista.vercel.app/rescue#verify) re-reads each exit from Horizon in your browser.
- From the repo: `node scripts/verify-replay.ts` does the same from your machine. It prints the record's own keys: W is Armed wallet A, W2 is Armed wallet B, W3 is Armed wallet C, U is the unarmed wallet.

> [!NOTE]
> The test network's RPC keeps about seven days of history, so the live board stops listing these exits after that. Horizon and the explorer keep them, and the committed record stays. If the test network is ever reset, the committed record and its transaction ids remain the evidence.

---

## Exit alarms

Alarm 0 means no alarm: the rule refuses every stranger. Alarms 2 to 7 all allow the exit. They differ in **when** they can trip.

| Alarm | What it reads | Kind |
|---|---|---|
| 3 | A price the pool needs is missing or too old | Early: can trip before a borrow |
| 4 | The pool's price has left the limits taken when this wallet armed | Early |
| 5 | The pool's price against an independent feed (Reflector) | Early |
| 2 | The pool's backstop cover is leaving or has shrunk a lot | Late |
| 6 | Bad debt in the pool | Late |
| 7 | The pool's cash and debt against what this wallet armed with | Late |

> [!WARNING]
> **Late alarms can come too late.** Alarms 2, 6 and 7 read the pool's cash and debt. The rule still allows the exit then, but by that point the pool may have no cash left to pay it. The early alarms are the ones that can get you out before the borrow.

The exit rule takes its price limits and its list of watched reserves when it is armed and never changes them. Arming is refused while any alarm is on.

---

## What you are trusting

| You trust | You do not have to trust | Why |
|---|---|---|
| Your passkey and your device | Us | Only your passkey can sign for the wallet. The site never sees a private key. |
| The exit rule's code | Our bot | The rule allows only a withdrawal back to your own wallet, so whoever sends it cannot take anything. If our bot is down, anyone can send the exit, and you can use Exit now yourself. |
| OpenZeppelin's smart account and its passkey verifier | | The wallet is OpenZeppelin's smart account, deployed by its published hash. |
| Blend and the price feeds the pool uses | | The rule reads the pool and the feeds; it cannot make them honest, only react to them. |
| | That the practice pools are neutral | They are ours, on the test network, built to show the attack safely. They are labelled as such everywhere. |

---

## Architecture

```mermaid
flowchart TB
    subgraph Browser
        W["Passkey wallet: OpenZeppelin smart account and WebAuthn verifier"]
    end
    subgraph Stellar test network
        R["Exit rule contract"]
        S1["Stack 1: Blend's test instance with our practice market"]
        S2["Stack 2: our own Blend instance with practice tokens"]
        F["Reflector price feed"]
        O["Observer record of watched reserves"]
    end
    subgraph Services
        B["Exit bot and keeper on Railway"]
        V["Website on Vercel"]
        C["Live check, GitHub Actions"]
    end
    W -->|"supply, arm, exit now"| S1
    W -->|"supply, arm, exit now"| S2
    W --- R
    R -->|"reads"| S1
    R -->|"reads"| S2
    R -->|"reads"| F
    B -->|"sends the exit while an alarm is on"| R
    B -->|"records looks"| O
    V -->|"reads"| R
    C -->|"checks every 15 minutes"| B
```

- **Passkey wallet.** OpenZeppelin's smart account with a WebAuthn verifier. The passkey is bound to the site's domain and kept by your device or password manager.
- **Exit rule.** Our contract. It decides one thing: whether a call is the single allowed exit while an alarm is on.
- **Stack 1** is Blend's own test instance with our practice market, whose price follows Reflector. **Stack 2** is our own copy of Blend with practice tokens, where borrowing and an attack can be shown without touching anything real.
- **Exit bot and keeper.** The bot watches armed wallets and sends the exit first; the keeper keeps the records the alarms read fresh. Neither is trusted by the rule.
- **Website.** Next.js on Vercel, with a strict content security policy and no outside scripts, styles or fonts.
- **Live check.** A GitHub Actions workflow that runs against the test network every 15 minutes and fails if the rescue path breaks.

Every contract id and wasm hash is in [`deployments/testnet.json`](deployments/testnet.json).

---

## Verification

| What | How |
|---|---|
| The rule's decision and alarm arithmetic | Kani proofs in [`contracts/exit-policy/src/proofs.rs`](contracts/exit-policy/src/proofs.rs) |
| Contracts | The Rust tests in [`contracts`](contracts) |
| Everything else | `npm test` at the root runs the script and package suites; `npm run check` adds the typecheck |
| The recorded rescue | `node scripts/verify-replay.ts`, or [/rescue#verify](https://astro-la-vista.vercel.app/rescue#verify) |
| The live system | `node scripts/check-live.ts`, and the [live check workflow](.github/workflows/live-check.yml) |

---

## Costs

Measured on the test network in December 2026. Fees are paid in free test XLM by a temporary account the browser keeps; each action has a limit it can never exceed.

| Action | Typical fee | Limit |
|---|---|---|
| Supply and arm, Stack 1 | about 1.4 XLM (up to 1.84 for a new wallet) | 2.84 XLM |
| Supply and arm, Stack 2 | about 1.05 XLM (up to 1.35 for a new wallet) | 2.84 XLM |
| Supply more, step 1 | about 0.14 XLM | 0.2 XLM |
| Re-arm | about 0.66 XLM | 2.15 XLM |
| Disarm | about 0.1 XLM | 0.2 XLM |
| Exit now | about 0.1 XLM | 0.2 XLM |
| A wallet's first exit, sent by the bot | about 0.16 XLM | 0.26 XLM |

> [!NOTE]
> Arming stores data on chain, so its cost follows the network's storage price, which rises steeply once the network's stored state passes its target. The live check reports both on every run.

---

## Devices tested

| Device and browser | What passed |
|---|---|
| MacBook | The full path on both stacks, and signing in from the passkey alone |
| iPhone, Safari | Stack 2: create, fund, supply and arm, alarm 2 and the bot's exit, Supply more, Disarm, Exit now, sign in again |
| Android, Chrome (Samsung Galaxy A53) | Stack 1: the same path with alarm 3, and signing in from the passkey alone after clearing the site's data |
| Windows, Chrome | Signing in with a passkey synced through Google Password Manager from the Android, and the full path on Stack 2 |

---

## Run it yourself

> [!IMPORTANT]
> Requires **Node 26.14** or newer. Older Node versions fail at install.

```bash
git clone https://github.com/midasbal/Astro-la-Vista.git
cd Astro-la-Vista
npm ci
npm test            # script and package test suites
npm run check       # typecheck and tests
npm run build:web   # build the website
```

The verify and check scripts read the public test network and need network access. No secret is needed to read or verify anything.

---

## Repo layout

```text
apps/web/        the website: landing, wallet, check, rescue, live, passkey check
contracts/       the exit rule and helper contracts (Rust, Soroban)
packages/        shared chain readers, the wallet, and the open exit sender
scripts/         the bot, the keeper, setup, verify and check scripts, tests
deployments/     testnet.json: every contract id and wasm hash
.github/         the live check workflow
```

---

## Limits and known risks

- **One recorded event, on our own practice stack.** The rescue is real and on chain, but it is one staged event with a price jump we caused. There is no false-alarm rate yet, and a false alarm moves a wallet out of the pool and stops it earning.
- **The bot is ours.** It is the convenient sender, not a trusted one: the rule does not trust it, anyone can send the exit, and the owner can always use Exit now.
- **Test network only.** Play money, practice tokens, and pools we control.
- **Storage price.** If the network's stored state rises far above its target, arming can cost more than our limit and is refused until it falls.
- **History window.** The RPC keeps about seven days; Horizon, the explorer and the committed record keep the rest.
- **Test network resets** would clear the live state; the record stays in the repo.
- **Passkey reach.** Devices without a screen lock and some in-app browsers cannot make passkeys.
- **No outside review yet.**

---

## What's next on mainnet

Mainnet is locked on purpose. Before real money:

1. **An outside security review** of the exit rule and the wallet flow. None has been done yet.
2. **A way to deposit into a wallet like this.** A smart account has a contract address, which many exchanges and wallets cannot send to yet.
3. **A settled fee model**, so that arming and exits are paid for fairly and sustainably.
4. **A bot funded with real money**, and clear instructions so that anyone can run one, since the rule already lets anyone send the exit.
5. **A pool list that shows protection coverage**, so savers can see which pools the alarms can watch well.
6. **Notifications** when an alarm trips and when an exit has run.
7. **Integrations** with Blend's interface and with wallets, so protection is one switch where people already save.

---

## Hackathon notes

- Built for **Build Your Bridge**, run by Stellar Chile, Stellar Türkiye and Rise In, in the **DeFi and Savings** track.
- First commit: `a813392`, 2026-12-09.
- Used from others, not built here: OpenZeppelin's smart account and passkey verifier (deployed by their published hash), Blend v2.1, Reflector's price feed, and the libraries pinned in `package-lock.json` and `Cargo.lock`.
- No secret keys are kept in this repository.

---

## Team, license and credits

**Team**

- Taylan Bal ([@midasbal](https://github.com/midasbal))
- S. Berke Turgut ([@manukyancloud](https://github.com/manukyancloud))

**License:** [MIT](LICENSE)

**Credits:** Stellar and Soroban, Blend, Reflector, and OpenZeppelin's Stellar smart accounts.

*Not financial advice. A test network prototype.*
