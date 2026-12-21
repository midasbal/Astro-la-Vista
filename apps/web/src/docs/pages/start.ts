// The first three pages: the introduction, the quickstart and how protection works.
import { SECTIONS, START, WINDOWS_HINT, CREATE_PASSKEY_LINE, PRACTICE_BRIEFS } from '../../landing/wallet-page.ts';
import { KANI, practiceFacts } from '../figures.ts';
import type { Figures } from '../figures.ts';
import type { DocsPage } from '../types.ts';
import { heading, ledgers, num } from './util.ts';

export function introduction(f: Figures): DocsPage {
  const r = f.rescue;
  return {
    slug: 'introduction',
    path: '/docs',
    group: 'user',
    nav: 'Introduction',
    label: 'User docs',
    heading: heading('Astro la Vista in ', 'five', ' steps.'),
    lead: "A passkey savings wallet on Stellar's test network. When a lending pool shows signs of an attack, your savings can leave it by themselves, and only back to your own wallet.",
    description: 'What Astro la Vista is, in five plain steps: a passkey wallet whose exit rule lets anyone move your savings out of a lending pool, and only back to you.',
    sections: [
      {
        id: 'five-steps',
        title: 'The idea in five steps',
        blocks: [
          { kind: 'diagram', id: 'five-steps', caption: 'From a passkey to the exit: the five steps, with the one that only comes if an alarm trips marked in crimson.' },
          {
            kind: 'steps',
            items: [
              { title: 'You make a wallet with a passkey', text: 'Your device unlocks it with your screen lock. There is no seed phrase to write down and nothing to install.' },
              { title: 'You supply play money to a lending pool', text: 'The pool is a Blend pool, a pot that other people borrow from. Your supply earns while it sits there.' },
              { title: 'You arm an exit rule on your wallet', text: 'Supplying and arming happen in one signature, so there is no unprotected moment. Once armed, the rule is fixed.' },
              { title: 'If an exit alarm trips, anyone may send one move', text: 'The move is a withdrawal of your own supply, from the pool, into your own wallet. Nothing else is allowed, to anyone, and nothing at all while no alarm is on.' },
              { title: 'The exit bot sends it, or you do', text: 'Our bot reads every armed wallet at every ledger and sends the exit when an alarm is on. A stranger can send it too, and you can press Exit now yourself.' },
            ],
          },
          { kind: 'callout', tone: 'important', title: 'Test network, play money', text: 'Everything here runs on the Stellar test network with money that is worth nothing. Nothing of ours is deployed on mainnet, and [what has to happen first](/docs/whats-next) is on its own page.' },
        ],
      },
      {
        id: 'in-numbers',
        title: 'What the recording shows, in four numbers',
        blocks: [
          {
            kind: 'stats',
            items: [
              { label: 'The window', value: String(r.windowLedgers), unit: r.windowLedgers === 1 ? 'ledger' : 'ledgers', note: `about ${r.windowSeconds} seconds from the pool accepting a manipulated price to the attacker's borrow`, tone: 'none' },
              { label: 'The lead', value: String(r.lead), unit: 'ledgers', note: 'how long before the pool accepted that price the bot had the armed wallets out', tone: 'back' },
              { label: 'Lost by the unarmed wallet', value: r.unarmedLost, unit: r.symbol, note: `it put in ${r.unarmedSupplied} and got ${r.unarmedBack} back`, tone: 'alarm' },
              { label: 'Kani proofs', value: String(KANI.total), note: `${KANI.rule} for the exit rule, ${KANI.observer} for the observer`, tone: 'quiet' },
            ],
          },
          { kind: 'p', text: 'The first three come from one staged run on a practice pool of ours, on the test network. [The recorded rescue](/docs/the-recorded-rescue) tells it in order, and every exit in it can be re-read from the public history.' },
        ],
      },
      {
        id: 'who',
        title: 'Who the docs are for',
        blocks: [
          {
            kind: 'records',
            items: [
              { title: 'Savers', tone: 'quiet', text: 'You want to see what protection looks like and try it with play money. Start with the [quickstart](/docs/quickstart), then read [how protection works](/docs/how-protection-works).' },
              { title: 'Judges and reviewers', tone: 'back', text: 'You want to know what is claimed and where it is proved. Read [the recorded rescue](/docs/the-recorded-rescue) and [safety and risks](/docs/safety-and-risks); the [repository](https://github.com/midasbal/Astro-la-Vista) has a table of every claim with its source.' },
              { title: 'Builders', tone: 'none', text: 'The Developer Docs (contracts, the exit rule in code, running the bot) come next, on this same system. Until then the repository README has them.' },
            ],
          },
        ],
      },
    ],
    related: ['quickstart', 'how-protection-works', 'the-recorded-rescue'],
  };
}

export function quickstart(): DocsPage {
  const p = practiceFacts();
  return {
    slug: 'quickstart',
    path: '/docs/quickstart',
    group: 'user',
    nav: 'Quickstart',
    label: 'User docs',
    heading: heading('Try it in a ', 'few', ' minutes.'),
    lead: 'Make a wallet, add test money, choose a pool, turn on protection and set off an alarm. Five steps on the wallet page, each with what it shows you.',
    description: 'A step by step quickstart for the Astro la Vista wallet page: make a passkey wallet, add test money, choose a pool, turn on protection and try an alarm.',
    sections: [
      {
        id: 'before',
        title: 'Before you start',
        blocks: [
          { kind: 'list', items: ['A browser on a device with a screen lock (a PIN, a pattern, a fingerprint or a face). A passkey needs one.', 'About five minutes. Nothing is installed and nothing costs money.', 'Not sure the device can make a passkey? The [passkey check](/passkey-check) finds out in about a minute and keeps nothing.'] },
          { kind: 'callout', tone: 'note', title: 'No passkey on this device?', text: 'You can still see everything that matters. [The recorded rescue](/rescue), [the live board](/live) and [the status of any wallet](/check) need no wallet and no passkey.' },
        ],
      },
      {
        id: 'steps',
        title: 'The five steps on the wallet page',
        blocks: [
          {
            kind: 'steps',
            items: [
              { title: SECTIONS.wallet.title, text: `Open [the wallet page](/wallet) and press **${START.create.label}**. ${START.create.text} It shows your wallet's address and the words Test network. To come back later, press **${START.signIn.label}**: the wallet is found from the passkey alone.` },
              { title: SECTIONS.fund.title, text: `${SECTIONS.fund.lead} Press **Send 100 test XLM**. On Stack 2 the pool lends practice USDC, so press **Get practice funds** for ${num(p.dripPusdc)} PUSDC (at most ${p.dripsPerWalletPerDay} times a day). The page then shows what the wallet holds.` },
              { title: SECTIONS.pool.title, text: 'Pick Stack 1 or Stack 2 with the switch at the top. They are two practice setups; [practice pools](/docs/practice-pools) says what each is. The page follows the one you pick.' },
              { title: SECTIONS.protect.title, text: 'Choose an amount and press **Supply and arm**. One passkey prompt supplies the money and arms the exit rule together. The page then shows what is supplied, that the rule is armed, and that no alarm is on.' },
              { title: SECTIONS.try.title, text: `Press **Move the practice price** (Stack 1) or **Pull the cover** (Stack 2). Within a minute an exit alarm turns on for every wallet armed in that practice pool. Watch your wallet's state: the alarm number appears, the bot sends the exit, and your money is back in your wallet. Then press **Put the price back** (after ${ledgers(p.restoreAfter)}, ${p.restoreAfter * p.ledgerSeconds} seconds) or **Put the cover back** (after ${ledgers(p.replaceAfter)}), so the pool is quiet for the next visitor.` },
            ],
          },
        ],
      },
      {
        id: 'what-you-see',
        title: 'What each practice button does',
        blocks: [
          {
            kind: 'records',
            items: [
              { title: 'Move the practice price', tag: 'Stack 1', tone: 'alarm', text: PRACTICE_BRIEFS.move.what, fields: [{ label: 'Who signs', value: PRACTICE_BRIEFS.move.prompts }, { label: 'Undo', value: PRACTICE_BRIEFS.move.undo }] },
              { title: 'Pull the cover', tag: 'Stack 2', tone: 'alarm', text: PRACTICE_BRIEFS.pull.what, fields: [{ label: 'Who signs', value: PRACTICE_BRIEFS.pull.prompts }, { label: 'Undo', value: PRACTICE_BRIEFS.pull.undo }] },
            ],
          },
          { kind: 'p', text: 'Both act on our practice market or our practice cover and never on a real one. The site limits how often they can be used (see [practice pools](/docs/practice-pools)).' },
        ],
      },
      {
        id: 'after',
        title: 'Afterwards',
        blocks: [
          { kind: 'list', items: ['**Exit now** takes your supply out of the pool and back to your wallet whenever you like, using only your passkey.', '**Disarm** removes the exit rule. **Withdraw** takes money out. Each of these needs only your passkey.', "Look any wallet up on [the status page](/check): it says whether the wallet is armed, which alarm is on, and what the pool's state is. It needs no sign in."] },
        ],
      },
      {
        id: 'trouble',
        title: 'If a passkey will not work',
        blocks: [
          { kind: 'p', text: CREATE_PASSKEY_LINE },
          { kind: 'callout', tone: 'note', title: WINDOWS_HINT.title, text: WINDOWS_HINT.text.join(' ') },
        ],
      },
    ],
    related: ['passkeys-and-devices', 'how-protection-works', 'practice-pools'],
  };
}

export function protection(f: Figures): DocsPage {
  const r = f.rescue;
  return {
    slug: 'how-protection-works',
    path: '/docs/how-protection-works',
    group: 'user',
    nav: 'How protection works',
    label: 'User docs',
    heading: heading('One allowed ', 'move', '.'),
    lead: 'The exit rule on your wallet allows exactly one thing, and only while an exit alarm is on: take your own supply out of the pool and put it back in your wallet.',
    description: 'How the exit rule works: the one allowed move back to your own wallet, the exit alarms that switch it on, who can send it and why that is safe.',
    sections: [
      {
        id: 'the-rule',
        title: 'The exit rule',
        blocks: [
          { kind: 'p', text: 'Your wallet is a smart account: a contract that decides which calls it will sign for. Arming adds an **exit rule** to it, a small contract that watches the pool through a set of **exit alarms**. It has two states, and you can switch the diagram between them.' },
          { kind: 'diagram', id: 'mechanism', caption: 'The wallet, the pool and the exit rule. Switch the alarm to see what the rule lets through.' },
          { kind: 'p', text: 'With no alarm on, nobody but you can move the money. With an alarm on, one move is open to anyone, and only that one.' },
        ],
      },
      {
        id: 'the-move',
        title: 'The one allowed move',
        blocks: [
          { kind: 'p', text: 'The rule lets a call through only when every one of these holds. If one fails, the call is refused and nothing happens.' },
          { kind: 'list', items: ['The call is Blend\'s `submit` on the pool the wallet armed against.', 'All three parties named in it (from, spender and to) are your wallet. Any other address, and the call is refused.', 'Every request in it is a plain withdrawal of supply for more than nothing, and there is at least one. A borrow, a deposit or a withdrawal of collateral is refused.', 'An exit alarm is on, read from the pool right then.'] },
          { kind: 'p', text: 'That is the whole rule, and it is short enough to read: it is a few lines of the contract, with machine-checked proofs that it holds for every input.' },
        ],
      },
      {
        id: 'who-sends',
        title: 'Who can send it, and why that is safe',
        blocks: [
          { kind: 'p', text: 'Anyone. The move can only bring your supply to your wallet, so it does not matter who sends it: a stranger who sends it cannot keep anything, and a stranger who wants to harm you has nothing to send. That is why the rule can be left open without trusting anyone.' },
          {
            kind: 'records',
            items: [
              { title: 'Our exit bot', tone: 'quiet', text: `The convenient sender. It reads the alarm of every armed wallet at every ledger and sends the exit for the ones in alarm. In the recording it read the alarm at ledger ${r.alarmSeen} and had the exits in at ${r.exitLedger}.` },
              { title: 'Anyone else', tone: 'quiet', text: 'The open sender in the repository needs no key of ours: it finds armed wallets from the public chain events and sends the exit for the ones in alarm. A dry run sends nothing.' },
              { title: 'You', tone: 'back', text: 'Press **Exit now** on the wallet page. It needs only your passkey.' },
            ],
          },
          { kind: 'callout', tone: 'important', title: 'The rule never trusts the bot', text: 'If our bot stops, a failed run of the live check tells us, and the exit is still open to anyone. The bot is a sender, never a signer: it has no key to your wallet.' },
        ],
      },
      {
        id: 'arming',
        title: 'What arming records',
        blocks: [
          { kind: 'p', text: 'When you arm, the rule writes down what it will watch, and it never changes it afterwards:' },
          { kind: 'list', items: ['the price of each asset the pool needs, as a limit around it (the **band**, set from the pool\'s own risk factors),', "the size of the pool's backstop, its insurance cover,", 'the reserves your supply sits in, and the ledger you armed at.', 'Arming is refused while any alarm is already on, so a wallet cannot be armed into a pool that is already in trouble.'] },
          { kind: 'p', text: 'Supplying and arming happen in one signature, through a helper contract that holds nothing, so a wallet is never in the pool without its rule.' },
        ],
      },
      {
        id: 'what-it-is-not',
        title: 'What the rule is not',
        blocks: [
          { kind: 'callout', tone: 'warning', title: 'It cannot make a pool safe', text: `The rule reacts to what the pool shows. An early alarm can get you out before a borrow; a late alarm can come after the cash is gone, and then the exit is allowed but the pool may not be able to pay it in full. ${KANI.rule} Kani proofs cover the rule's decision and the alarm arithmetic. They do not cover Blend, the smart account or the readers of the chain.` },
          { kind: 'p', text: `In the recording the window between the pool accepting a manipulated price and the borrow was ${ledgers(r.windowLedgers)}, about ${r.windowSeconds} seconds. Nobody withdraws by hand in that time; that is the whole reason the exit is open to a bot.` },
        ],
      },
    ],
    related: ['exit-alarms', 'the-recorded-rescue', 'safety-and-risks'],
  };
}
