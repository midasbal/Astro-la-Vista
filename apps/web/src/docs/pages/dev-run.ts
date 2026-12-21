// Developer Docs: running an exit sender, and the security model. The options, the variable names and the limits are checked against the script and the package by docs-developer.test.ts;
// the numbers come from the generated source (dev-source.ts); the content security policy is made here by the very function the server uses.
import { CANONICAL_HOST, CONNECT_ALLOW_LIST, DEPLOYER_ADDRESS, STATIC_HEADERS, buildCsp } from '@astro/chain';
import { DEV } from '../dev-source.ts';
import { feeRows, xlmText } from '../figures.ts';
import type { DocsPage } from '../types.ts';
import { heading } from './util.ts';
import { REPOSITORY_URL } from '../../site/chrome.ts';
import { DERIVED, DEV_LABEL, fileLink, num } from './dev-util.ts';

/** The options of scripts/open-sender.ts with what each does. The test checks that every option of the script is here and every option here is in the script. */
export const SENDER_OPTIONS: readonly { flag: string; takes?: string; text: string }[] = [
  { flag: '--stack', takes: '1 or 2', text: 'Which practice stack to serve. The default is 1.' },
  { flag: '--wallet', takes: 'ADDRESS or ADDRESS:RULE', text: 'Serve this wallet; repeat for more. With no `--from-events`, only these are served. The rule number defaults to 1.' },
  { flag: '--from-events', text: 'Find armed wallets from the policy\'s `armed` events on the public chain. This is the default when no `--wallet` is given.' },
  { flag: '--key', takes: 'FILE', text: 'A secret key file that pays the fees. The file must not be readable by anyone but its owner. Without it, temporary paying accounts are made and funded by the test network\'s faucet.' },
  { flag: '--sources', takes: 'N', text: 'How many temporary paying accounts, from 1 to 8. One exit is in flight per paying account. Not combined with `--key`.' },
  { flag: '--dry-run', text: 'Prepare and simulate every exit, show what would be sent, and send nothing. The observation for alarm 6 is not sent either.' },
  { flag: '--once', text: 'Read the alarms at each new ledger until every wallet in alarm has been handled, print the result and stop. Without it the sender keeps going until it is stopped.' },
];

/** The variables the open sender reads, names only. The test checks each is read by the package and that the script overrides the others. */
export const SENDER_ENV: readonly { name: string; text: string; shown: string }[] = [
  { name: 'STELLAR_RPC_URLS', text: 'Comma separated RPC endpoints, the first is the primary and a read that cannot reach one goes to the next.', shown: 'the public test network endpoint' },
  { name: 'STELLAR_RPC_URL', text: 'One RPC endpoint, used when the list is not set.', shown: 'the public test network endpoint' },
  { name: 'FRIENDBOT_URL', text: 'The faucet that funds temporary paying accounts.', shown: DEV.sender.friendbotUrl },
  { name: 'BOT_MAX_WALLETS', text: `How many wallets are served per stack; the order of the cap protects the wallets that were seen first. At most ${num(DEV.sender.capMax)}.`, shown: num(DEV.sender.capDefault) },
  { name: 'BOT_HOUR_XLM', text: 'The most the sender may pay in a rolling hour, in lumens, at the usual storage price.', shown: num(DEV.sender.hourXlm) },
  { name: 'BOT_DAY_XLM', text: 'The most it may pay in a rolling day, in lumens, at the usual storage price.', shown: num(DEV.sender.dayXlm) },
  { name: 'BOT_WALLET_PER_HOUR', text: 'The most sends for one wallet in a rolling hour.', shown: num(DEV.sender.perWalletPerHour) },
  { name: 'BOT_FLOOR_XLM', text: 'A paying account below this balance, in lumens, is set aside.', shown: num(DEV.sender.floorXlm) },
];

export function runSender(): DocsPage {
  const rows = feeRows();
  const first = rows.find((r) => r.id === 'exit-first');
  const later = rows.find((r) => r.id === 'exit-later');
  return {
    slug: 'run-an-exit-sender',
    path: '/docs/run-an-exit-sender',
    group: 'developer',
    nav: 'Run an exit sender',
    label: DEV_LABEL,
    heading: heading('Run your own ', 'exit sender', '.'),
    lead: 'The rule lets anyone send an exit, so you can run the sender yourself on the test network, with the open sender of this repository, and no key of ours.',
    description: 'How to run an exit sender on the test network: requirements, commands and options, the variable names, what it watches and how it decides, what it costs and how to stop it.',
    sections: [
      {
        id: 'why',
        title: 'Why anyone can run one',
        blocks: [
          { kind: 'p', text: 'An exit only moves a wallet\'s own supply back to the wallet, so whoever sends it cannot take anything. Our bot is the convenient sender, not a trusted one. The open sender is the same code path without our keys and without our servers: it finds armed wallets from the public chain, reads their alarms, and when one is in alarm it sends that wallet\'s exit and pays the network fee from its own account.' },
          { kind: 'p', text: `The code is ${fileLink('scripts/open-sender.ts')} on top of ${fileLink('packages/sender')}, the same package the bot service uses. It works on the practice stacks of the test network only.` },
          { kind: 'callout', tone: 'note', title: 'Read this before you run it for real', text: 'The pages of the docs were written from the code and its tests. A real run sends transactions to the test network and, with temporary paying accounts, asks the public faucet for test lumens. Start with `--dry-run --once`, which sends nothing.' },
        ],
      },
      {
        id: 'needs',
        title: 'What you need',
        blocks: [
          {
            kind: 'list',
            items: [
              'A clone of the repository, `npm ci`, and Node 26 (the `engines` field of `package.json`).',
              'Network access to the public test network. No key is needed.',
              'Optionally an account of your own that pays the fees, as a key file (`--key`). Otherwise the sender makes temporary paying accounts and has the faucet fund them.',
            ],
          },
          { kind: 'code', label: 'Set up', code: `git clone ${REPOSITORY_URL}.git\ncd Astro-la-Vista\nnpm ci` },
        ],
      },
      {
        id: 'commands',
        title: 'Commands and options',
        blocks: [
          { kind: 'code', label: 'See what an exit would do, sending nothing', code: 'node scripts/open-sender.ts --stack 2 --dry-run --once' },
          { kind: 'code', label: 'Serve one wallet until every alarm is handled', code: 'node scripts/open-sender.ts --stack 2 --wallet CWALLETADDRESS:1 --once' },
          { kind: 'code', label: 'Keep going on Stack 1, until you stop it', code: 'node scripts/open-sender.ts --stack 1' },
          {
            kind: 'records',
            items: SENDER_OPTIONS.map((o) => ({ title: o.takes === undefined ? o.flag : `${o.flag} ${o.takes}`, tone: 'none' as const, text: o.text })),
          },
          { kind: 'p', text: 'An option the script does not define is refused with a message, and a wallet that is not written as an address, or an address, a colon and a rule number, is refused before anything starts.' },
        ],
      },
      {
        id: 'config',
        title: 'Settings from the environment',
        blocks: [
          { kind: 'p', text: 'Names only; none is required, and no secret is read from the environment. The paying accounts\' keys are made in memory, or read from the `--key` file.' },
          { kind: 'records', items: SENDER_ENV.map((e) => ({ title: e.name, tone: 'none' as const, text: e.text, fields: [{ label: 'Default', value: e.shown }] })) },
          { kind: 'p', text: `The script sets its own state folder (a temporary one, with nothing kept after the run), the number of paying accounts from \`--sources\`, and ${num(DEV.sender.concurrency)} wallets read at once; the other \`BOT_\` variables of ${fileLink('packages/sender/src/config.ts')} belong to the hosted service.` },
        ],
      },
      {
        id: 'loop',
        title: 'What it watches and how it decides',
        blocks: [
          { kind: 'diagram', id: 'sender-loop', caption: 'One pass of the sender, at every new ledger. A wallet is handled by one task at a time.' },
          {
            kind: 'steps',
            items: [
              { title: 'Find the wallets', text: `From the policy's \`armed\` events on the public chain (the RPC node keeps about seven days of events, so name an older wallet with \`--wallet\`) and from the wallets you named. Before a wallet is served, three things are checked: it runs the standard account code, the policy says it is armed on a pool being served, and its alarm reads. At most ${num(DEV.sender.capDefault)} wallets are served by default, the oldest first.` },
              { title: 'Read the alarms', text: 'At every new ledger, the alarm of every wallet that is due, a bounded number at once. A failed read is tried again with a growing pause. A wallet with nothing to exit is read again after a while.' },
              { title: 'Decide how fast', text: 'The sender never works an alarm out itself; it only decides how fast to act on the number the policy gave. Alarms 3 and 4 are the rescue and go first. Alarm 6 may be a stale record left by an auction fill, so the reserves are observed and the alarm is read again before anything leaves. Any other number is acted on as normal.' },
              { title: 'Size the exit', text: 'The position, but never more than the pool lets out (Blend refuses a withdrawal that would leave a reserve over its limit) less a margin of a few stroops. If the whole position fits, it asks for all of it, so no dust is left. A partial exit is a normal outcome; amounts are tried largest first.' },
              { title: 'Simulate, check the fee, check the budget', text: 'Every exit is simulated first. A fee over the ordinary ceiling is sent only with a ticket, which is given only when the policy\'s own verdict for exactly this exit is 0. The budget has to allow it.' },
              { title: 'Send, journal, settle', text: 'The transaction is signed by one paying account and its hash is written before it is submitted, so a restart knows what was in the air. The wallet is left alone until the transaction is known.' },
            ],
          },
          { kind: 'source', id: 'urgency' },
          { kind: 'source', id: 'size-exit' },
        ],
      },
      {
        id: 'costs',
        title: 'What it costs',
        blocks: [
          {
            kind: 'stats',
            items: [
              { label: "A wallet's first exit", value: first === undefined ? '' : xlmText(first.fee), unit: 'XLM', note: 'the model at the reference storage price' },
              { label: "A wallet's later exits", value: later === undefined ? '' : xlmText(later.fee), unit: 'XLM', note: 'the same model' },
              { label: 'Ordinary exit ceiling', value: DERIVED.exitCeilingXlm, unit: 'XLM', note: 'a dearer exit needs a verdict of 0' },
            ],
          },
          { kind: 'p', text: `The fee is paid by the sender's account, not the wallet. Every transaction is held to its ceiling by the chain library, and the sender adds totals on top of that: by default ${num(DEV.sender.hourXlm)} lumens in a rolling hour, ${num(DEV.sender.dayXlm)} in a day and ${num(DEV.sender.perWalletPerHour)} sends per wallet in an hour, counted at the usual storage price. When the network's storage price rises, every exit costs more, so these limits grow with the price and the number of exits they allow does not change. A paying account under ${num(DEV.sender.floorXlm)} lumens is set aside.` },
          { kind: 'source', id: 'budget-defaults' },
          { kind: 'p', text: 'See [Fees](/docs/fees) for what the storage price does to every flow.' },
        ],
      },
      {
        id: 'stop',
        title: 'Stopping it',
        blocks: [
          { kind: 'p', text: `Press Ctrl-C, or send the process a terminate signal: the sender stops reading, lets what is in flight finish and exits. With \`--once\` it stops by itself when every wallet in alarm has been handled, or after ${num(DEV.sender.onceMaxLedgers)} ledgers of trying, and prints one line for each wallet.` },
        ],
      },
      {
        id: 'limits',
        title: 'What it does not do',
        blocks: [
          {
            kind: 'list',
            items: [
              'It does not run on mainnet: it reads the practice stacks named in the deployment record.',
              'It has no configuration file and no web interface; the options above are all there is.',
              'It does not find a wallet whose arming is older than the node\'s event history unless you name it.',
              'It is not our bot: ours also keeps reserves observed, writes a liveness record and serves more than one run. See [Architecture](/docs/architecture).',
            ],
          },
        ],
      },
    ],
    related: ['architecture', 'security-model', 'fees'],
  };
}

/** What each directive of the content security policy is for, by name. The test checks that these are exactly the directives `buildCsp` makes. */
export const CSP_WHY: Readonly<Record<string, string>> = {
  'default-src': 'Nothing is allowed unless a directive below says so.',
  'script-src': 'Our own scripts, and scripts that carry the nonce of this response; `strict-dynamic` lets those load the rest. No inline script without the nonce, and no `eval` in a production build.',
  'style-src': 'Our own styles, and styles with the nonce. The site never writes a style attribute in its markup; styles set from script go through the browser\'s style object.',
  'img-src': 'Our own images and inline `data:` images. No image from another site.',
  'font-src': 'Our own fonts only. No font service.',
  'connect-src': 'Where the page may talk to: itself and the three public test network endpoints named above, nothing else.',
  'manifest-src': 'Our own web app manifest.',
  'base-uri': 'No `<base>` element, so a injected tag cannot change where relative links go.',
  'form-action': 'Forms may only post to the site itself.',
  'frame-ancestors': 'Nobody may put the site in a frame.',
  'object-src': 'No plug-ins.',
  'worker-src': 'No workers.',
  'upgrade-insecure-requests': 'A plain http request for a resource is upgraded to https (left out of a development build).',
};

/** What each static header is for, by name. The test checks that these are exactly the headers the site sends. */
export const HEADER_WHY: Readonly<Record<string, string>> = {
  'Permissions-Policy': 'Passkeys may be made and used only by the site itself; camera, microphone, location, payment and the other device features are off.',
  'Referrer-Policy': 'No page address is sent to another site.',
  'X-Content-Type-Options': 'The browser does not guess a file\'s type.',
  'X-Frame-Options': 'The older form of the frame rule, for browsers that do not read `frame-ancestors`.',
  'Cross-Origin-Opener-Policy': 'A window opened from another site gets no handle on ours.',
  'Strict-Transport-Security': 'The browser uses https for this site from the first visit on.',
};

/** The policy as the server would make it, with the nonce shown as a placeholder. */
export function cspDirectives(): { name: string; value: string }[] {
  const nonce = 'AAAAAAAAAAAAAAAAAAAAAA==';
  return buildCsp({ nonce, development: false })
    .split('; ')
    .map((d) => {
      const at = d.indexOf(' ');
      const name = at < 0 ? d : d.slice(0, at);
      const rest = at < 0 ? '' : d.slice(at + 1);
      return { name, value: rest.split(nonce).join('NONCE') };
    });
}

export function security(): DocsPage {
  return {
    slug: 'security-model',
    path: '/docs/security-model',
    group: 'developer',
    nav: 'Security model',
    label: DEV_LABEL,
    heading: heading('What could ', 'go wrong', ', and what stops it.'),
    lead: 'The content security policy and why, the passkey\'s domain binding, where keys do and do not live, what the bot can and cannot do, the threats in plain terms, and what none of it covers.',
    description: 'The security model of Astro la Vista: the content security policy, passkey domain binding, keys, the bot\'s limits, a threat table in plain words, and what has not been reviewed.',
    sections: [
      {
        id: 'csp',
        title: 'The content security policy',
        blocks: [
          { kind: 'p', text: `Every page is rendered per request so that its policy can carry a fresh nonce. The policy is made by one function, ${fileLink('packages/chain/src/headers.ts', 'buildCsp')}, which the server (${fileLink('apps/web/src/proxy.ts', 'proxy.ts')}) and the checker (\`check-site\`) both use, so what is served is compared with what the function makes. The policy below is that function's own output, with the nonce shown as NONCE.` },
          { kind: 'records', items: cspDirectives().map((d) => ({ title: d.name, tone: 'none' as const, text: CSP_WHY[d.name] ?? '', ...(d.value !== '' ? { fields: [{ label: 'Value', value: `\`${d.value}\`` }] } : {}) })) },
          { kind: 'source', id: 'csp' },
          { kind: 'p', text: 'In a production build the policy never allows `unsafe-inline` or `unsafe-eval`; `check-site` fails if it does. The built bundle is scanned too (`check-bundle`): no key-shaped string, no soft signer, and no spelling of the development host.' },
          { kind: 'p', text: 'The other headers are sent with every response and are named in the same file:' },
          { kind: 'records', items: STATIC_HEADERS.map((h) => ({ title: h.key, tone: 'none' as const, text: HEADER_WHY[h.key] ?? '' })) },
        ],
      },
      {
        id: 'passkey',
        title: 'The passkey is bound to the domain',
        blocks: [
          { kind: 'p', text: `A passkey works only on the host it was made on. The app creates or uses one only on the canonical host, \`${CANONICAL_HOST}\`, or on localhost in a development build. In a production build the development host is replaced by a constant and the string is dropped, so a shipped bundle cannot accept it; \`check-bundle\` looks for it.` },
          { kind: 'source', id: 'host-rule' },
          { kind: 'p', text: 'The wallet code refuses to ask for a passkey with a relying-party id that differs from the host rule, and it checks the id the authenticator signed against the host before it trusts an assertion ("the passkey domain does not match"). A look-alike site cannot use a passkey made on ours, and cannot be put in a frame on ours.' },
        ],
      },
      {
        id: 'keys',
        title: 'Keys',
        blocks: [
          {
            kind: 'records',
            items: [
              { title: 'In the repository: none', tone: 'quiet', text: '`sh scripts/check-repo` fails on a secret-shaped string, a private key block, an assigned secret, a cloud key, a dash character or tool attribution in any file that would be committed. `.env.example` holds names only, and every variable is optional.' },
              { title: 'In the browser: a fee account that holds nothing of value', tone: 'quiet', text: 'A fresh key made in the browser, funded by the faucet, kept in local storage and reused until its balance is low. It is only ever the transaction source and the sender of one small funding transfer, and its `approve` refuses everything that would use its authority for anything more. It holds test lumens, which are worth nothing.' },
              { title: 'The public deployer', tone: 'quiet', text: `A wallet's address is a function of the deployer's address and the credential id. The deployer is a public, deterministic key, its seed the hash of a published text, so anyone can compute it. It signs deployments only and holds nothing; its address is \`${DEPLOYER_ADDRESS}\`. Check 4 of the live check fails if it ever gains a signer or a flag.` },
              { title: 'In the hosted service: paying accounts', tone: 'none', text: 'The bot\'s paying accounts and the practice controls are testnet accounts whose secrets are held by the hosting services as files or variables, never in the repository and never in a page. They can pay fees and move practice markets; they cannot sign for a wallet.' },
            ],
          },
        ],
      },
      {
        id: 'bot',
        title: 'What the bot can and cannot do',
        blocks: [
          {
            kind: 'records',
            items: [
              { title: 'It can', tone: 'quiet', text: 'Send the one transaction the rule allows, an exit, from its own paying accounts and at its own cost; observe reserves; write a liveness record. All of that is public.' },
              { title: 'It cannot move your money anywhere else', tone: 'back', text: 'Whatever a sender sends, the rule accepts only a withdrawal of the wallet\'s own supply to the wallet, with the wallet as every party.' },
              { title: 'It cannot sign for a wallet', tone: 'back', text: 'It holds no key of any wallet. The wallet\'s only signer for its own rule is your passkey.' },
              { title: 'It cannot exit a wallet when nothing is wrong', tone: 'back', text: 'In a quiet alarm the rule refuses with `NoAlarm`, whoever sends it.' },
              { title: 'It cannot spend without limit', tone: 'back', text: `Each transaction is held to its ceiling (an exit to ${DERIVED.exitCeilingXlm} lumens, and to ${DERIVED.afterVerdictXlm} only with the policy's verdict of 0 for that exact exit), and the budget caps the hour, the day and each wallet.` },
            ],
          },
        ],
      },
      {
        id: 'threats',
        title: 'Threats in plain terms',
        blocks: [
          { kind: 'p', text: 'What an attacker could try, what stops it, and what is left.' },
          {
            kind: 'records',
            items: [
              { title: 'Take money through the exit path', tone: 'none', text: 'Stopped by the rule: only a withdrawal of supply, all parties the wallet, to the wallet; proved for every input of the decision. Left: the choice of the moment and the amount (a partial exit) belongs to whoever sends.' },
              { title: 'Make an exit happen when nothing is wrong', tone: 'none', text: 'The rule refuses in a quiet alarm. Left: an alarm can be real and still be a false alarm, and the record has one. It moves a wallet out of the pool and stops it earning; it loses nothing.' },
              { title: 'Make the bot pay for nothing', tone: 'none', text: `Arming many wallets to trip alarms is limited by the cap on wallets served (${num(DEV.sender.capDefault)} by default, in the order they were seen), the budget per hour, day and wallet, and the fee ceilings. Left: the bot can fall behind, and anyone else can still send the exit.` },
              { title: 'Arm a wallet into a trap', tone: 'none', text: 'The batch helper can make only the fixed calls the wallet signed; `install` checks the rule, the pool and the supply, and refuses to arm while an alarm is on.' },
              { title: 'Feed a false price', tone: 'none', text: 'The rule compares the pool\'s price with the price it recorded at arming and, on Stack 1, with an independent feed; no price at all is alarm 3. Left: both sources wrong together, in a way the band does not catch, and Stack 2, which has no independent feed.' },
              { title: 'Write false records to the observer', tone: 'none', text: 'A caller cannot choose a value: it comes from the pool, which the pinned factory must have deployed. Old bad debt is ignored. Left: a pool nobody observes stays silent on alarms 6 and 7.' },
              { title: 'A look-alike site', tone: 'none', text: 'It cannot use a passkey made on ours, and the policy forbids framing ours. Left: a person can still be fooled into approving something on a site that is not ours.' },
              { title: 'Script injection', tone: 'none', text: 'The policy allows only our scripts and the nonce of one response, no inline styles, and no outside host. Left: a flaw in code we serve ourselves.' },
              { title: 'Take over the public deployer', tone: 'none', text: 'It holds nothing and signs deployments only; the live check watches its configuration. If it had to be replaced, wallets made under the old one keep signing in.' },
            ],
          },
        ],
      },
      {
        id: 'not-covered',
        title: 'What is not covered',
        blocks: [
          {
            kind: 'list',
            items: [
              '**No outside review.** Nobody outside the team has read the code. The proofs and tests are ours.',
              '**The proofs have a scope.** The decision and the alarm arithmetic, not Blend, the smart account or the readers of the chain. See [Verification](/docs/verification).',
              '**Blend and OpenZeppelin\'s account are not ours.** The rule can only react to what the pool and its feeds show.',
              '**One recorded event on our own stack.** It is a staged event with a price move we caused, not a track record, and there is no false alarm rate.',
              '**Test network only.** Play money, practice tokens and pools we control. Nothing here is ready for mainnet. See [What\'s next](/docs/whats-next).',
            ],
          },
          { kind: 'callout', tone: 'important', title: 'If you find something', text: 'Open an issue on the repository. A flaw in the rule or in the site is worth more to us than a kind word.' },
        ],
      },
    ],
    related: ['architecture', 'verification', 'safety-and-risks'],
  };
}

export { CONNECT_ALLOW_LIST };
