// Developer Docs: the architecture and the contracts. Every id, hash, size and count comes from the generated source (dev-source.ts, made from the deployment record and the repository);
// the words around them are the only thing typed here, and docs-developer.test.ts checks the claims that can be checked.
import { CONNECT_ALLOW_LIST, KNOWN } from '@astro/chain';
import { DEV } from '../dev-source.ts';
import type { DocsPage } from '../types.ts';
import { heading } from './util.ts';
import { DEV_LABEL, EXPLORER, contractLink, excerptLink, fileLink, num } from './dev-util.ts';

const OURS = DEV.contracts;
const contract = (key: string) => {
  const found = OURS.find((c) => c.key === key);
  if (found === undefined) throw new Error(`No contract ${key} in the deployment record.`);
  return found;
};

export function architecture(): DocsPage {
  const account = DEV.byHash.find((c) => c.name === 'Smart account');
  return {
    slug: 'architecture',
    path: '/docs/architecture',
    group: 'developer',
    nav: 'Architecture',
    label: DEV_LABEL,
    heading: heading('How it is ', 'built', ', and who trusts whom.'),
    lead: 'How the wallet, the exit rule, the observer, Blend, the price feeds, the bot and the site fit together, what runs where, and what each part has to trust.',
    description: 'The parts of Astro la Vista and how they talk: the passkey smart account, the exit rule, the observer, the batch helper, Blend, the price feeds, the services and the site.',
    sections: [
      {
        id: 'parts',
        title: 'The parts',
        blocks: [
          { kind: 'p', text: 'Everything on chain is a Soroban contract on the Stellar test network. Three of them are ours and carry the protection (the exit rule, the observer and the batch helper); the rest are other people\'s code, deployed by hash and never rebuilt here.' },
          { kind: 'diagram', id: 'architecture', caption: 'Your device, the test network and the services around it. A solid frame is code of ours; a dashed frame is code we did not write. A line is a read or a call, drawn in the list below it.' },
          {
            kind: 'records',
            items: [
              { title: 'Wallet code and the passkey', tag: 'Browser', tone: 'quiet', text: `${fileLink('packages/wallet')} runs in the browser. It makes the passkey, works out the wallet's address from the credential id, signs in, supplies and arms, and sends Exit now. The passkey is bound to the site's domain and kept by your device or password manager.` },
              { title: 'Smart account and passkey verifier', tag: 'Not ours', tone: 'none', text: `One account per wallet: OpenZeppelin's smart account, deployed by its published hash (\`${account?.wasmHash.slice(0, 12)}…\`), with its WebAuthn passkey verifier at ${contractLink(KNOWN.passkeyVerifier)}. Rule 0 is your passkey. The exit rule is a second rule on the same account, with no signers.` },
              { title: 'Exit rule', tag: 'Ours', tone: 'quiet', text: `${fileLink('contracts/exit-policy')}. Installed on the account's second rule, it is called by the account for every authorization that uses that rule, and it decides one thing: whether the call is the single allowed exit while an alarm is on. No administrator and no upgrade.` },
              { title: 'Observer', tag: 'Ours', tone: 'quiet', text: `${fileLink('contracts/observer')}. Records, for each reserve of a pool, its share rate, its losses and the debt the backstop holds. The rule cannot call the pool while the pool is on the call stack in an exit, so it reads these records. Anyone may call \`observe\`; every value comes from the pool itself.` },
              { title: 'Batch helper', tag: 'Ours', tone: 'quiet', text: `${fileLink('contracts/batch-helper')}. Lets a wallet supply and arm, or re-arm, under one authorization, so there is no moment with a supply and no rule. It holds nothing and can only make the fixed calls the wallet signed.` },
              { title: 'Blend', tag: 'Not ours', tone: 'none', text: "Stack 1 is Blend's own v2.1 test instance with a practice pool of ours. Stack 2 is our own copy of Blend's published v2.1 code with practice tokens and one pool per run, where borrowing and an attack can be staged without touching anything real. The backstop is Blend's first-loss cover behind a pool." },
              { title: 'Price feeds', tag: 'Read only', tone: 'none', text: `Each pool reads its prices from its own oracle, which the rule reads too. On Stack 1 that is a price adapter over ${fileLink('contracts/practice-market', 'our practice market')}, whose price follows the real XLM price in small steps. Alarm 5 compares the pool's price with an independent feed, Reflector's testnet feed of Stellar DEX prices (${contractLink(KNOWN.reflectorDexFeed)}), on Stack 1 only.` },
              { title: 'Exit bot and keeper', tag: 'Service', tone: 'quiet', text: `One always-on service built from the ${fileLink('Dockerfile')} (${fileLink('scripts/serve.ts')}, ${fileLink('packages/sender')}). The bot reads the alarm of every armed wallet at every ledger and sends the exit for those in alarm. The keeper records reserves on a schedule and keeps contract entries alive. The rule trusts neither.` },
              { title: 'Site and its routes', tag: 'Vercel', tone: 'quiet', text: `${fileLink('apps/web')}, Next.js 16, with a content security policy and no outside scripts, styles or fonts. Its routes under \`/api\` are ${DEV.apiRoutes.map((r) => `\`${r}\``).join(', ')}: reads of the live board and health, and the practice controls.` },
              { title: 'Live check', tag: 'CI', tone: 'quiet', text: `${fileLink('scripts/check-live.ts')}, run by ${fileLink('.github/workflows/live-check.yml')} every ${num(15)} minutes. Read only. See [Verification](/docs/verification).` },
            ],
          },
        ],
      },
      {
        id: 'flows',
        title: 'Three calls to follow',
        blocks: [
          { kind: 'p', text: '**Arming.** One signature, one function, two calls in a fixed order.' },
          {
            kind: 'steps',
            items: [
              { title: 'The wallet signs one authorization', text: 'It is for `supply_and_arm` on the batch helper, with the pool, the asset, the amount, the exit rule and the band level.' },
              { title: 'The helper supplies', text: 'It has the pool `submit` a plain supply from the wallet to the wallet. Nothing else is ever sent by the helper in the supply step.' },
              { title: 'The helper adds the rule', text: "It adds a rule to the wallet that matches calls to that pool, has no signers and no expiry, and carries the exit rule with its parameters." },
              { title: 'The account installs the policy', text: 'The account calls `install` on the exit rule. The rule reads the pool, the observer, the backstop and the reference feeds, records its anchors and bands, and is refused while any alarm is on. A refusal anywhere fails the whole transaction.' },
            ],
          },
          { kind: 'source', id: 'supply-and-arm', note: 'The helper\'s one function, as written: it has the wallet authorize the pool\'s own call, and adds the rule with the exit rule on it.' },
          { kind: 'p', text: '**Reading an alarm.** `alarm(account, rule)` and `exit_verdict(account, rule, contract, function, args)` on the exit rule change nothing, so anyone can call them by simulation. The bot, the status page and the live check all do.' },
          { kind: 'p', text: '**An exit.** Whoever sends it signs only the transaction, as its source.' },
          {
            kind: 'steps',
            items: [
              { title: 'A sender builds the call', text: 'A `submit` on the pool with the wallet as `from`, `spender` and `to`, and withdrawals of the wallet\'s own supply as the requests.' },
              { title: 'The account finds the rule', text: 'Its authorization check finds the rule that matches calls to the pool with no signers, and calls `enforce` on the exit rule.' },
              { title: 'The rule decides, then reads the alarm', text: 'It loads the armed record, runs the decision on the shape of the call, and reads the alarm only after every check of the call has passed.' },
              { title: 'Blend pays the wallet', text: 'If the rule accepts, Blend withdraws to the wallet. Nobody signed for the wallet, and the money cannot go anywhere else.' },
            ],
          },
        ],
      },
      {
        id: 'where',
        title: 'What runs where',
        blocks: [
          {
            kind: 'records',
            items: [
              { title: 'Your device', tone: 'quiet', text: 'The passkey, the wallet code of `packages/wallet` as the site served it, and a temporary fee account this browser keeps in local storage that holds test lumens worth nothing.' },
              { title: 'The hosting for the site', tone: 'quiet', text: 'Pages and the `/api` routes, rendered per request so that every response carries a fresh nonce in its content security policy. It holds no key of a wallet. The practice controls sign with practice accounts whose secrets are hosting variables, never in the repository.' },
              { title: 'The hosting for the service', tone: 'quiet', text: 'The exit bot and the keeper as one process from the Dockerfile, with a volume for its public wallet list and journal and its paying accounts\' keys. It reads the chain through the public RPC node and sends only exits, observations and its liveness record.' },
              { title: 'GitHub Actions', tone: 'quiet', text: 'The live check, which needs no secret and can only read the repository.' },
              { title: 'The public network', tone: 'none', text: `The contracts, and the three endpoints the page itself may reach: ${CONNECT_ALLOW_LIST.map((u) => `\`${u.replace('https://', '')}\``).join(', ')}. The first is the RPC node; the second is the test network's faucet, used for fee accounts; the third is its public history service, read by the replay check.` },
            ],
          },
        ],
      },
      {
        id: 'trust',
        title: 'What trusts what',
        blocks: [
          { kind: 'p', text: 'Read each row as "this part relies on that one, and this is what happens when it is wrong".' },
          {
            kind: 'records',
            items: [
              { title: 'The wallet trusts the exit rule\'s code', tone: 'quiet', text: 'The rule can only accept or refuse a call; it cannot move anything. If it were wrong it could allow an exit in quiet or refuse one in alarm. That is why its decision is small, proved and shown in full in [The exit rule in code](/docs/the-exit-rule-in-code).' },
              { title: 'The exit rule trusts four addresses, fixed at deployment', tone: 'none', text: 'The factory that vouches for pools, the backstop, the observer and up to four reference feeds, all arguments of its constructor and never changed. The observer must trust the same factory and backstop, or the constructor refuses. A pool the factory did not deploy is refused at arming.' },
              { title: 'The rule trusts neither the bot nor the keeper', tone: 'quiet', text: 'Anyone can send an exit and the owner can use Exit now. If the service stops, the live check fails and exits can still be sent by others.' },
              { title: 'Alarms 6 and 7 trust the observer\'s records', tone: 'alarm', text: 'The records are written by whoever calls `observe`, but a caller cannot choose a value: they come from the pool, which must be one the pinned factory deployed. A record older than the age limit is ignored for bad debt. A pool nobody observes stays silent on 6 and 7, so the keeper and the bot observe.' },
              { title: 'Everything trusts Blend and its prices', tone: 'alarm', text: 'The rule reads the pool and its feeds. It cannot make them honest, only react to them. Nothing here is proved about Blend.' },
              { title: 'The helper trusts nothing', tone: 'quiet', text: 'It has no storage, no administrator and no way to be repointed. It knows only its arguments, all of which the wallet signed.' },
            ],
          },
          { kind: 'callout', tone: 'important', title: 'Where the limits are', text: 'The proofs cover the rule\'s decision and its arithmetic, not the smart account, Blend or the readers of the chain. See [Verification](/docs/verification) for exactly what is covered, and [Security model](/docs/security-model) for the threats.' },
        ],
      },
    ],
    related: ['contracts-and-deployments', 'the-exit-rule-in-code', 'security-model'],
  };
}

export function contracts(): DocsPage {
  const ours = OURS.map((c) => ({
    title: c.name,
    tag: 'Ours',
    tone: 'quiet' as const,
    text: CONTRACT_TEXT[c.key] ?? '',
    fields: [
      { label: 'Source', value: fileLink(c.dir) },
      { label: 'Wasm hash', value: `\`${c.wasmHash}\`` },
      { label: 'Size', value: `${num(c.wasmBytes)} bytes, deployed at ledger ${c.deployedAtLedger}` },
      { label: c.stack2 === undefined ? 'Address' : 'Stack 1', value: contractLink(c.stack1) + (c.key === 'batchHelper' ? ' (both stacks use it)' : '') },
      ...(c.stack2 !== undefined ? [{ label: 'Stack 2', value: contractLink(c.stack2) }] : []),
    ],
  }));
  const byHash = DEV.byHash.map((c) => ({
    title: c.name,
    tag: 'By hash',
    tone: 'none' as const,
    text: `${c.origin}.${c.note !== undefined ? ` ${c.note.charAt(0).toUpperCase()}${c.note.slice(1)}.` : ''}`,
    fields: [
      ...(c.wasmHash !== '' ? [{ label: 'Wasm hash', value: `\`${c.wasmHash}\`` }] : []),
      ...(c.stack1 !== undefined ? [{ label: c.stack2 !== undefined && c.stack2 === c.stack1 ? 'Address, both stacks' : 'Stack 1', value: contractLink(c.stack1) }] : []),
      ...(c.stack2 !== undefined && c.stack2 !== c.stack1 ? [{ label: 'Stack 2', value: contractLink(c.stack2) }] : []),
    ],
  }));
  return {
    slug: 'contracts-and-deployments',
    path: '/docs/contracts-and-deployments',
    group: 'developer',
    nav: 'Contracts and deployments',
    label: DEV_LABEL,
    heading: heading('What is ', 'deployed', ', and from what.'),
    lead: 'Each contract with its source, what it does, its wasm hash and its address on both stacks; which are ours and which are Blend\'s or OpenZeppelin\'s; and the lines that say there is no administrator and no upgrade.',
    description: 'The contracts of Astro la Vista: source paths, wasm hashes, test network addresses with explorer links, what is ours and what is deployed by hash, and the no administrator, no upgrade lines.',
    sections: [
      {
        id: 'ours',
        title: 'Ours',
        blocks: [
          { kind: 'p', text: `Built from this repository. The ids and hashes below are read from ${fileLink('deployments/testnet.json')}, and \`node scripts/verify-wasm.ts\` rebuilds each contract and compares it with that file and with the chain. The exit rule on both stacks is the same code, so it has one hash; only its constructor arguments differ. Stack 2's rule is deployed without a reference feed.` },
          { kind: 'records', items: ours },
          { kind: 'p', text: `A fifth crate, ${fileLink('contracts/test-stubs', 'test-stubs')}, stands in for Blend and the price feeds in the unit tests and is never deployed.` },
        ],
      },
      {
        id: 'by-hash',
        title: 'Deployed by hash',
        blocks: [
          { kind: 'p', text: 'The published bytecode of someone else\'s contract, checked against its hash and never rebuilt here. `verify-wasm` also checks that every Blend contract of Stack 2 runs Blend\'s published hash.' },
          { kind: 'records', items: byHash },
        ],
      },
      {
        id: 'no-admin',
        title: 'No administrator, no upgrade',
        blocks: [
          { kind: 'p', text: 'Each of our three protecting contracts says so in its own module documentation, and a test fails if the lines below move or change.' },
          { kind: 'source', id: 'no-admin-policy' },
          { kind: 'source', id: 'no-admin-observer' },
          { kind: 'source', id: 'no-admin-helper' },
          { kind: 'p', text: 'The statement is checked against the code in two ways. No source file of any of our four contracts calls the host function that replaces a contract\'s code. And the exit rule\'s four fixed addresses are written once, in the constructor shown here, and read everywhere else.' },
          { kind: 'source', id: 'constructor' },
          { kind: 'callout', tone: 'note', title: 'The practice market', text: `The practice market is a practice contract of ours: it has no upgrade call either, but its module documentation makes no statement about administrators, so none is claimed. It sets no price by hand: its price comes from real swaps against its own balances.` },
        ],
      },
      {
        id: 'record',
        title: 'The deployment record',
        blocks: [
          { kind: 'p', text: `${fileLink('deployments/testnet.json')} is the one file the site, the bot and the checks read their addresses from. Its top-level parts are ${DEV.manifestKeys.map((k) => `\`${k}\``).join(', ')}. A build step turns it into the app configuration of the site, so the pages cannot name an address the record does not hold.` },
          { kind: 'p', text: `Each contract of ours also records the tools that built it: Stellar CLI ${DEV.toolchain.stellarCli}, Rust ${DEV.toolchain.rustc}, Node ${DEV.toolchain.node} and the JavaScript SDK ${DEV.toolchain.stellarSdk}. An address on Soroban is a function of the deploying account, a label, the code and the constructor arguments, so \`verify-wasm\` can recompute each one and show that a contract with the same code but other arguments is not the one in the record.` },
          { kind: 'p', text: `Explorer links go to [stellar.expert](${EXPLORER}/${contract('exitPolicy').stack1}), the public block explorer; they are for reading only.` },
        ],
      },
    ],
    related: ['architecture', 'the-exit-rule-in-code', 'verification'],
  };
}

const CONTRACT_TEXT: Record<string, string> = {
  exitPolicy: 'Decides whether a call is the one allowed exit while an alarm is on. Holds each wallet\'s fixed record of anchors, bands and guarded reserves, and exposes the alarm and the verdict as read-only views.',
  observer: 'Records each reserve\'s share rate, its losses and the debt the backstop holds, so the rule can read them during an exit. Anyone may call `observe`.',
  batchHelper: 'Lets a wallet supply and arm, or re-arm, under one authorization. It holds nothing and makes only the fixed calls the wallet signed.',
  practiceMarket: 'A deliberately thin two-token market for the practice pool. It answers a price feed\'s calls, and its price comes only from its own balances after real swaps.',
};

export { excerptLink };
