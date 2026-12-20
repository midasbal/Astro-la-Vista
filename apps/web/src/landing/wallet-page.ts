// The wallet page's words and small decisions (/wallet): what the page is, the one sentence that says where the wallet stands, what to do next, what each action does
// before it is confirmed, why a button is not available, and why a practice move sets off the alarms it sets off. Pure: nothing here touches the page or the network.
// Every sentence is checked against the code it describes; the places are named beside each one and pinned by scripts/test/wallet-page.test.ts.
import { COVER_LIMITS, PRACTICE_LIMITS, STACK_LABELS, waitText } from '@astro/chain';
import { LEVELS, parseAmount } from '@astro/wallet';
import { amountText, tidy as tidyZeros } from '../lib/numbers.ts';
import type { StatView, Tone } from './app-types.ts';
import type { MarkedHeading } from './trust.ts';

const heading = (before: string, mark: string, after: string): MarkedHeading => ({ before, mark, after, text: `${before}${mark}${after}` });

export type StackKey = 'stack1' | 'stack2';
export const stackName = (id: StackKey): string => (id === 'stack1' ? 'Stack 1' : 'Stack 2');

/** One term for the coin of the network, used everywhere on the wallet page; the other name is explained once, in the opening. */
export const COIN = 'XLM';

export const WALLET_PAGE = {
  label: 'Your wallet',
  heading: heading('Your wallet, on ', 'test money', '.'),
  lead: `A wallet that opens with a passkey instead of a seed phrase, on Stellar's test network. Everything here is practice money, and the one thing it shows you is how an exit rule gets your savings out of a pool before an attacker can use it.`,
  small: `${COIN} is the network's coin, also called lumens; test ${COIN} is free and worth nothing. The network fees are paid by the fee account: a temporary account this browser keeps, funded with free test ${COIN}. It holds none of yours.`,
  host: (host: string): string => `Wallets and passkeys are switched off on ${host}. You can read this page, but to create a wallet or sign in, open the official site.`,
  checkingHost: 'Checking where this page is open.',
} as const;

/** The line before "Create a wallet" (finding a): where the passkey may be kept and what it needs. */
export const CREATE_PASSKEY_LINE =
  'Creating a wallet makes a passkey. Your device may ask where to keep it: in your password manager, or on another device by scanning a code (a QR code) with its camera. A passkey needs a screen lock on the device (a PIN, a pattern, a fingerprint or a face).';

/** For a visitor on Windows without Windows Hello: the passkey window asks for a USB security key, and the visitor thinks it is the only way. */
export const WINDOWS_HINT = {
  title: 'On Windows, and the window asks for a USB security key?',
  text: [
    'You do not need a security key. Windows asks for one when Windows Hello is not set up on the computer.',
    'In the window, choose another way if it is offered: this device, or a phone or tablet (scan the code with its camera). If your password manager offers to save the passkey, that works too.',
    'Or set up a PIN for Windows Hello (Settings, Accounts, Sign-in options, PIN) and press the button again.',
  ],
} as const;

export const START = {
  create: { label: 'Create a wallet', text: 'Makes a new wallet and a new passkey for it on this device. It takes one passkey prompt, then a few seconds while the wallet is made on the network.' },
  signIn: { label: 'Sign in with a passkey', text: 'Opens a wallet you already made on this site. Pick its passkey when the device asks; the wallet is found from the passkey alone, and nothing is stored in this browser.' },
  finish: { label: 'Finish creating the wallet', text: 'A passkey was made but its wallet was not finished. No new passkey is needed to finish it.' },
} as const;

/** Said when a passkey cannot be used here or did not work: what needs no wallet and no passkey. The links are to pages of this site. */
export const NO_WALLET_WAYS = {
  lead: 'No passkey here, or it did not work? These need no wallet:',
  links: [
    { text: 'the recorded rescue', href: '/rescue' },
    { text: 'the live board', href: '/live' },
    { text: 'the page that checks any wallet', href: '/check' },
  ],
} as const;

export const SECTIONS = {
  wallet: { id: 'wallet', label: 'Step 1', title: 'Make or sign in to your wallet', lead: 'One passkey is all a wallet needs. There is no seed phrase to write down and nothing to install.' },
  fund: { id: 'fund', label: 'Step 2', title: 'Add test money', lead: 'A new wallet is empty. The fee account sends it free test XLM, because the test network faucet cannot fund a wallet address directly.' },
  pool: { id: 'pool', label: 'Step 3', title: 'Choose a pool', lead: 'The pool is where your savings are lent out. Each pool has its own state for your wallet, and this page follows the one you choose.' },
  protect: { id: 'protect', label: 'Step 4', title: 'Turn on protection', lead: 'Supply money to the pool and put an exit rule on your wallet: if an exit alarm goes on, anyone can move your funds out of the pool, only back into your own wallet.' },
  try: { id: 'try', label: 'Step 5', title: 'Try an alarm', lead: 'Practice controls: set off an alarm on purpose and watch the wallet get out. They act on our practice market, never on a real one.' },
  manage: { id: 'manage', label: 'Whenever you like', title: 'Manage your wallet', lead: 'Take money out, remove the exit rule, or send test XLM. Each of these needs only your passkey.' },
  recent: { id: 'recent', label: 'History', title: 'Recent', lead: 'What you did on this page, newest first.' },
} as const;

// ---- where the wallet stands

export interface Standing {
  stack: StackKey;
  /** XLM in the wallet (the coin that pays for nothing here, but funds the wallet), undefined while it is not read. */
  xlm: bigint | undefined;
  held: readonly { symbol: string; balance: bigint }[];
  supplied: readonly { symbol: string; value: bigint }[];
  rule: { rule: number; level: number; guarded: readonly unknown[] | number; alarm: number } | undefined;
}

export type Stage = 'reading' | 'fund' | 'practice-funds' | 'arm' | 'try' | 'alarm' | 'fill' | 'unarmed-position';

export interface Guide {
  stage: Stage;
  tone: Tone;
  /** The sentence in large type. */
  headline: string;
  /** What to do now, and where. */
  next: string;
  link?: { label: string; href: string };
}

export const levelName = (id: number): string => LEVELS.find((l) => l.id === id)?.name ?? `level ${id}`;
const sum = (parts: readonly { symbol: string; value: bigint }[]): string => parts.map((p) => `${amountText(p.value)} ${p.symbol}`).join(' and ');
const holdsAnything = (s: Standing): boolean => s.held.some((a) => a.balance > 0n);

/** The one sentence about the wallet on the chosen stack, and the one next step. `undefined` (not read yet) says that it is being read, never a guess. */
export function guide(s: Standing | undefined): Guide {
  if (s === undefined) return { stage: 'reading', tone: 'unread', headline: 'Reading your wallet.', next: 'This takes a few seconds. Nothing here is a guess: it is read from the network.' };
  const name = stackName(s.stack);
  const armed = s.rule !== undefined;
  const has = s.supplied.length > 0;
  if (armed && s.rule !== undefined && s.rule.alarm !== 0) {
    return { stage: 'alarm', tone: 'alarm', headline: `An alarm is on for your wallet on ${name}.`, next: 'Our exit bot, or anyone, can now move your money out of the pool and back into your wallet. Watch it happen on the status page.', link: { label: 'Open the status page', href: '#status' } };
  }
  if (armed && has) return { stage: 'try', tone: 'quiet', headline: `Protected on ${name}: ${sum(s.supplied)} supplied, ${levelName((s.rule as { level: number }).level)} exit rule, alarm quiet.`, next: 'Try an alarm: move the practice price and watch your wallet get out.', link: { label: 'Go to Try an alarm', href: `#${SECTIONS.try.id}` } };
  if (armed) return { stage: 'fill', tone: 'none', headline: `Armed on ${name}, but nothing is supplied there.`, next: 'The exit rule has nothing to watch over yet. Supply more under Turn on protection.', link: { label: 'Go to Turn on protection', href: `#${SECTIONS.protect.id}` } };
  if (has) return { stage: 'unarmed-position', tone: 'none', headline: `Not protected on ${name}: ${sum(s.supplied)} supplied, no exit rule.`, next: 'Arm an exit rule, or take the money out. Supply and arm needs something to supply: the wallet holds the rest.', link: { label: 'Go to Turn on protection', href: `#${SECTIONS.protect.id}` } };
  if (s.xlm !== undefined && s.xlm <= 0n && !holdsAnything(s)) return { stage: 'fund', tone: 'none', headline: 'Your wallet is empty.', next: 'Put test money in it first.', link: { label: 'Go to Add test money', href: `#${SECTIONS.fund.id}` } };
  if (!holdsAnything(s)) return { stage: 'practice-funds', tone: 'none', headline: `Your wallet holds nothing that ${name} takes yet.`, next: s.stack === 'stack2' ? 'Get practice USDC for this pool first.' : 'Put test XLM in the wallet first.', link: { label: s.stack === 'stack2' ? 'Get practice funds' : 'Go to Put test money in your wallet', href: s.stack === 'stack2' ? `#${SECTIONS.pool.id}` : `#${SECTIONS.fund.id}` } };
  return { stage: 'arm', tone: 'none', headline: `Not protected on ${name} yet.`, next: 'Supply some of what the wallet holds and arm an exit rule, in one signature.', link: { label: 'Go to Turn on protection', href: `#${SECTIONS.protect.id}` } };
}

/** The four figures at the top, for the chosen stack. */
export function standingStats(s: Standing): StatView[] {
  const armed = s.rule !== undefined;
  const alarm = s.rule?.alarm ?? 0;
  return [
    { id: 'xlm', label: `${COIN} in the wallet`, value: s.xlm === undefined ? 'Not read' : amountText(s.xlm), unit: s.xlm === undefined ? '' : COIN, state: s.xlm === undefined ? 'unread' : 'none', text: 'Held by the wallet itself' },
    { id: 'supplied', label: `Supplied on ${stackName(s.stack)}`, value: s.supplied.length === 0 ? '0' : s.supplied.map((p) => amountText(p.value)).join(' + '), unit: s.supplied.map((p) => p.symbol).join(' + '), state: s.supplied.length === 0 ? 'none' : 'quiet', text: s.supplied.length === 0 ? 'Nothing is lent out from here' : 'Lent to the pool, earning' },
    { id: 'rule', label: 'Exit rule', value: armed ? levelName((s.rule as { level: number }).level) : 'Not armed', state: armed ? 'quiet' : 'none', text: armed ? 'Watching the pool for you' : 'Nothing watches this pool for you' },
    { id: 'alarm', label: 'Alarm', value: !armed ? 'None' : alarm === 0 ? 'Quiet' : `Alarm ${alarm}`, state: !armed ? 'none' : alarm === 0 ? 'quiet' : 'alarm', text: !armed ? 'There is no exit rule to raise one' : alarm === 0 ? 'Only you can move your position' : 'Anyone may now exit your position into your wallet' },
  ];
}

// ---- what each action does, before it is confirmed

/** The facts under every action's title. The fee is never a number here: it is read from the network when the action is checked, and then said in the same words every time. */
export interface Brief {
  /** One plain sentence. */
  what: string;
  /** The rest of what it does, shown only under "What happens". */
  more?: string;
  prompts: string;
  undo: string;
  /** Whether the action needs a "Are you sure" step before it is checked (the two that take protection away or move everything). */
  confirm?: { title: string; text: string; yes: string; no: string };
}

export const FEE_BEFORE = 'Shown once it is checked, before anything is signed, with the limit it can never pass. The fee account pays it, in free test XLM.';

/** The line every folded "What happens" starts with: what the two buttons do. */
export const WHAT_YOU_SEE = 'You press the first button and the page reads the network and shows the fee; nothing is signed yet. Then you press Confirm with passkey, and your device asks for your passkey.';

export const BRIEFS: Readonly<Record<string, Brief>> = {
  fund: { what: `The fee account sends 100 test ${COIN} to your wallet.`, more: 'The fee account is a temporary account this browser keeps. The test network\'s faucet cannot fund a wallet address directly, so this is the way in.', prompts: 'None: the fee account signs, not you.', undo: `Test ${COIN} is worth nothing. You can send it on with Send ${COIN}, under Manage.` },
  arm: {
    what: 'Supplies the amount you choose to the pool and puts an exit rule on your wallet, in one passkey prompt.',
    more: 'Before that, each reserve the rule will watch is recorded in a transaction of its own, paid by the fee account, with no passkey.',
    prompts: '1 passkey prompt.',
    undo: 'Yes. Withdraw takes the money back and Disarm removes the exit rule, each with your passkey.',
  },
  more: {
    what: 'Supplies more to the pool, then replaces your exit rule with a new one so that it covers the new money.',
    more: 'The new rule is taken from today\'s prices (a rule never changes its limits after it is armed). Between the two prompts your money is watched by the old rule.',
    prompts: '2 passkey prompts: one to supply, one to put the new exit rule on.',
    undo: 'Yes. Withdraw takes money back out.',
  },
  rearm: { what: 'Replaces your exit rule with a new one, in one passkey prompt.', more: 'Its price limits are taken from today\'s prices. It is not possible while an alarm is on.', prompts: '1 passkey prompt.', undo: 'You can re-arm again, or disarm, at any time.' },
  disarm: {
    what: 'Removes the exit rule of this pool. Your passkey still signs for this wallet: that cannot be removed from this page.',
    prompts: '1 passkey prompt.',
    undo: 'Yes. Your money stays supplied, and you can arm again with Supply and arm.',
    confirm: {
      title: 'Disarm this pool?',
      text: 'Without an exit rule, nobody can take your money out of this pool for you if an alarm goes on: our exit bot cannot, and neither can anyone else. Your money stays supplied, and only your passkey can move it.',
      yes: 'Yes, check the disarm',
      no: 'No, keep the exit rule',
    },
  },
  exit: {
    what: 'Takes everything you have supplied in this pool back into your wallet.',
    more: 'Most positions come out in one go. When the pool lets out only part, it says why, and one more passkey prompt takes the rest. It does not remove your exit rule: Disarm stays separate.',
    prompts: '1 passkey prompt; one more only if the pool lets out just part of it.',
    undo: 'The money goes back to your wallet, not away. You can supply it again.',
    confirm: {
      title: 'Take everything out now?',
      text: 'This moves everything you have supplied in this pool back into your wallet and stops it earning. You can do it any time with your passkey. A stranger can move your funds only while an alarm is on, and only back into your wallet.',
      yes: 'Yes, check the first prompt',
      no: 'No, leave it supplied',
    },
  },
  withdraw: { what: 'Takes the amount you choose out of the pool into your wallet.', more: 'Blend lets out only what keeps the pool under its limit, so a part of a large position may stay for now.', prompts: '1 passkey prompt.', undo: 'Yes. You can supply it again.' },
  pay: { what: `Sends test ${COIN} from your wallet to an address you choose. Leave the address empty to send it back to the fee account.`, prompts: '1 passkey prompt.', undo: 'No: a payment cannot be taken back. It is test money.' },
};

/** What the practice buttons do and cost: the site's own practice account signs and pays, and the limits are the ones the site's routes judge (PRACTICE_LIMITS, COVER_LIMITS). */
export const PRACTICE_BRIEFS = {
  funds: (stack: StackKey): Brief => ({
    what: `Sends ${amountText(stack === 'stack1' ? PRACTICE_LIMITS.drip.xlm : PRACTICE_LIMITS.drip.pusdc)} ${stack === 'stack1' ? `test ${COIN}` : 'practice USDC'} to your wallet, only while it holds little, at most ${PRACTICE_LIMITS.drip.perWalletPerDay} times a day.`,
    prompts: 'None: a practice account of the site signs.',
    undo: 'Practice money is worth nothing, and there is nothing to undo.',
  }),
  move: {
    what: `Buys practice tokens with ${Number(PRACTICE_LIMITS.jumpQusd / 10_000_000n)} practice QUSD on our practice market, which moves the practice price a long way.`,
    prompts: 'None: a practice account of the site signs, and it pays the network fee, not you.',
    undo: `Yes: Put the price back, from ${PRACTICE_LIMITS.restoreAfter} ledgers (${waitText(PRACTICE_LIMITS.restoreAfter)}) after the move.`,
  },
  pull: {
    what: 'Pulls the second cover: a practice account of ours that provides half of this pool\'s safety fund asks to withdraw it.',
    prompts: 'None: a practice account of the site signs, and it pays the network fee, not you.',
    undo: `Yes: Put the cover back, from ${COVER_LIMITS.replaceAfter} ledgers (${waitText(COVER_LIMITS.replaceAfter)}) after the pull. Our service also puts it back by itself after ${COVER_LIMITS.maxStanding} ledgers.`,
  },
} as const;

// ---- why a button is not available

/** The reason an amount cannot be used yet, or undefined when it can. `held` is what the wallet holds of that asset, undefined when it is not read. */
export function amountProblem(text: string, held: bigint | undefined, symbol: string): string | undefined {
  if (text.trim() === '') return 'Type an amount first.';
  let value: bigint;
  try {
    value = parseAmount(text);
  } catch {
    return 'Type the amount as a plain number, such as 1 or 0.5 (at most 7 decimals).';
  }
  if (value <= 0n) return 'The amount must be more than 0.';
  if (held !== undefined && value > held) return `You typed ${text.trim()} ${symbol}, but the wallet holds ${amountText(held)} ${symbol}.`;
  return undefined;
}

export const WHY = {
  busy: 'Another action is working. This is available again when it finishes.',
  needCheck: 'Available once the check has finished and shown the fee.',
  reading: 'The wallet is still being read. This is available in a few seconds.',
  noPasskey: 'Sign in or create a wallet first.',
  moveToStack: (what: string, stack: StackKey): string => `${what} works on ${stackName(stack)}. Choose ${stackName(stack)} above, then this is available.`,
  nothingHeld: (stack: StackKey): string => (stack === 'stack2' ? 'The wallet holds no practice USDC yet. Get practice funds above, then this is available.' : `The wallet holds nothing this pool takes. Add test money first, then this is available.`),
  nothingSupplied: 'Nothing is supplied in this pool, so there is nothing to take out.',
  alarmOn: (alarm: number): string => `An alarm is on (alarm ${alarm}). This is not possible while an alarm is on; it is available again once the alarm is quiet.`,
} as const;

// ---- why a practice move sets off the alarms it sets off (findings e and f)

/** Checked against contracts/practice-market/src/lib.rs (one price per round, none for a round that has not closed, a round without trades repeats the last) and contracts/exit-policy/src/alarm.rs (alarm 3: no usable price; alarm 4: a price outside the band). */
export const MOVE_ALARMS_WHY = {
  title: 'Why moving the price sets off alarms 3 and 4',
  text: [
    'Moving the price is one large trade on our practice market. The market publishes one price per one-minute round, and a round only has a price once it has closed; a read of a round that is still open gets no price.',
    'A watched price that cannot be read counts as danger on purpose: that is alarm 3. Once the round with the move has closed, the price it shows is far outside the limits your exit rule was armed with: that is alarm 4. Either one lets the exit bot move your money back to your wallet.',
  ],
} as const;

export const SETTLING = {
  title: 'Why the alarm can change a few times after you put the price back',
  text: 'Putting the price back is another trade, and its round has to close before the feed shows the restored price. While that is waiting you may see the alarm change (for example 4, then 3) before it goes quiet. It clears by itself, in about two minutes: nothing has to be done.',
} as const;

/** The countdown line for a button that waits on a number of ledgers, from the real rule: "free in about 40 seconds (8 ledgers)". */
export const freeIn = (ledgers: number): string => `${ledgers} ledger${ledgers === 1 ? '' : 's'}, ${waitText(ledgers)}`;

/** The stack names a visitor sees in a switch, from the fixed labels. */
export const stackLabel = (id: StackKey): string => STACK_LABELS[id];

// ---- the foot of the practice controls: what to do next, from where the wallet stands

export type ArmedKind = 'unknown' | 'not-armed' | 'armed-with-position' | 'armed-empty';

export interface NextWords {
  before: string;
  link?: { label: string; href: string };
  after: string;
}

/**
 * The sentence at the foot of a practice panel, on the wallet page and on the status page, worded from the wallet's state on that stack: it says what to do next, never what is
 * already done, and it never points at the page the visitor is already on ("on your wallet page" on the wallet page was finding k).
 */
export function practiceNextWords(state: ArmedKind, stack: string, action: 'pull the cover' | 'move the price', where: 'wallet' | 'status'): NextWords {
  const watch = where === 'wallet' ? "in the wallet's state at the top of this page" : 'above';
  const fix = where === 'wallet' ? { label: 'under Turn on protection', href: `#${SECTIONS.protect.id}` } : { label: 'on your wallet page', href: '/wallet' };
  switch (state) {
    case 'armed-with-position':
      return { before: `Your wallet is armed on ${stack} with something supplied. You can ${action} now and watch the alarm and the exit ${watch}.`, after: '' };
    case 'armed-empty':
      return { before: `Your wallet is armed on ${stack}, but nothing is supplied there, so a rescue would have nothing to take out. Supply more first (`, link: fix, after: `), then ${action}.` };
    case 'not-armed':
      return { before: `Your wallet is not armed on ${stack} yet. Supply and arm it first (`, link: fix, after: `), then ${action} and watch the alarm and the exit.` };
    case 'unknown':
      return { before: `Once your wallet has been read on ${stack}, this says what to do next.`, after: '' };
  }
}

/** What to do after a practice request did not work, from the way it did not (the answer's own words say what happened). */
export function practiceFailureNext(limit: string | undefined): string {
  switch (limit) {
    case 'network':
      return 'Check the connection and try again.';
    case 'server':
    case 'failed':
    case 'busy':
    case 'rate':
      return 'Wait a minute and try again. Nothing was changed on your wallet.';
    case 'blocked':
      return 'The site\'s firewall stopped the request. Wait a minute and try again.';
    case 'off':
      return 'These practice controls are switched off on this site for now.';
    case 'input':
    case 'wallet':
      return 'Check that you are signed in to a wallet made on this site, then try again.';
    default:
      return 'The button says when it is available again.';
  }
}

// ---- the practice buttons' reasons, with the real waiting time (finding d)

type Verdict = { ok: true } | { ok: false; limit: string; text: string; freeInLedgers?: number };

/** Why "Put the price back" cannot be used now, from the chain's own judgement (`judgeRestore`), with how long it is for in ledgers and in seconds. undefined: it can be used. */
export function restoreBlocked(verdict: Verdict | undefined, since: number | undefined): string | undefined {
  if (verdict === undefined) return WHY.reading;
  if (verdict.ok) return undefined;
  if (verdict.limit === 'after a move' && verdict.freeInLedgers !== undefined && since !== undefined) {
    return `The price was moved ${since} ledger${since === 1 ? '' : 's'} ago, and it can be put back ${PRACTICE_LIMITS.restoreAfter} ledgers after the move, so that the alarm and the exit can be seen first. Available in ${freeIn(verdict.freeInLedgers)}.`;
  }
  return verdict.text;
}

/** Why "Move the practice price" cannot be used now, with the wait when there is one. */
export function jumpBlocked(verdict: Verdict | undefined): string | undefined {
  if (verdict === undefined) return WHY.reading;
  if (verdict.ok) return undefined;
  if (verdict.freeInLedgers !== undefined && verdict.freeInLedgers > 0 && !verdict.text.includes('free in')) return `${verdict.text} Available in ${freeIn(verdict.freeInLedgers)}.`;
  return verdict.text;
}

// ---- withdrawals and Exit now, in the numbers the rest of the page uses (finding i)

export const WHY_ROUNDS = 'Blend lets out only what keeps the pool under its limit, so the rest takes another round, with another passkey prompt.';

/** What a withdrawal is about to take out, in one sentence: "Taking out all 10 XLM." Only a partial one says why it is partial. */
export function withdrawWords(plan: { amount: bigint; position: bigint; symbol: string; partial: boolean }): string {
  return plan.partial ? `Taking out ${amountText(plan.amount)} of ${amountText(plan.position)} ${plan.symbol}. A part of a large position may stay for now: ${WHY_ROUNDS.replace('so the rest takes another round, with another passkey prompt.', 'and the rest can be taken out later.')}` : `Taking out all ${amountText(plan.position)} ${plan.symbol}.`;
}

/**
 * The sentence for one round of Exit now. It talks about rounds only when more than one is really needed, and then says why: the first round of a position that comes out whole is just
 * "Taking out all 10 XLM." `took` is what the round before took out.
 */
export function exitRoundWords(plan: { amount: bigint; position: bigint; symbol: string; partial: boolean }, round: number, took?: { amount: bigint; symbol: string }): string {
  const back = took === undefined ? '' : `${amountText(took.amount)} ${took.symbol} is back in your wallet. `;
  if (!plan.partial && round === 1) return `Taking out all ${amountText(plan.position)} ${plan.symbol}.`;
  if (!plan.partial) return `${back}One more passkey prompt takes the rest: all ${amountText(plan.position)} ${plan.symbol}.`;
  return `${back}Round ${round}: taking out ${amountText(plan.amount)} of ${amountText(plan.position)} ${plan.symbol}. ${WHY_ROUNDS}`;
}

/** The last words of Exit now, when the pool says it is done or stuck: the package's own sentence with its padded zeros taken out. */
export const exitEndWords = (line: string): string => tidyZeros(line);
