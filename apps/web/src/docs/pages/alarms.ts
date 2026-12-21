// The exit alarms, the recorded rescue and the practice pools.
import { COVER_LIMITS, PRACTICE_LIMITS } from '@astro/chain';
import { MOVE_ALARMS_WHY } from '../../landing/wallet-page.ts';
import { EARLY_ALARMS, LATE_ALARMS, POLICY, bandExample, hoursOfLedgers, practiceFacts } from '../figures.ts';
import type { Figures } from '../figures.ts';
import type { DocsPage, RecordItem } from '../types.ts';
import { heading, ledgers, num } from './util.ts';

const list = (numbers: readonly number[]): string => (numbers.length < 2 ? numbers.join('') : `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`);

export function alarms(f: Figures): DocsPage {
  const r = f.rescue;
  const band = bandExample();
  const seen = (n: number): string => (r.seen.includes(n) ? 'Seen in the recording.' : 'Not seen in the recording.');
  const items: RecordItem[] = [
    {
      title: 'Alarm 3: no price',
      tag: 'Early',
      tone: 'alarm',
      text: 'A price the pool needs for a watched asset is missing or unusable. A missing price counts as danger on purpose: a pool that cannot price its collateral cannot tell what a borrow is safe against.',
      fields: [
        { label: 'What it reads', value: `The pool's price of each asset your wallet watches. A price older than ${hoursOfLedgers((POLICY.poolPriceMaxAgeSecs / 5))} counts as missing.` },
        { label: 'Per wallet or per pool', value: "The reading is the pool's. The list of watched assets is the one your wallet recorded when it armed." },
        { label: 'In the recording', value: seen(3) },
      ],
    },
    {
      title: 'Alarm 4: outside the limits',
      tag: 'Early',
      tone: 'alarm',
      text: "The pool's price of a watched asset has left the limits recorded when your wallet armed.",
      fields: [
        { label: 'What it reads', value: `The pool's price against a band around the price recorded at arming. The band comes from the pool's own risk factors. For factors of ${POLICY.exampleFactors.collateral} and ${POLICY.exampleFactors.liability} it is up ${band.standard.up} or down ${band.standard.down} at the standard width, and half of that (up ${band.cautious.up}, down ${band.cautious.down}) at the cautious width.` },
        { label: 'Per wallet or per pool', value: 'Per wallet: the price and the width are recorded at arming.' },
        { label: 'In the recording', value: seen(4) },
      ],
    },
    {
      title: 'Alarm 5: above the feed',
      tag: 'Early',
      tone: 'alarm',
      text: "The pool's price is above what an independent price feed supports.",
      fields: [
        { label: 'What it reads', value: `The pool's price against an independent feed (Reflector). It fires only upward, and only with a reference no more than ${POLICY.referenceMaxAgeSecs / 60} minutes old.` },
        { label: 'Per wallet or per pool', value: 'Per wallet, like alarm 4. It exists only where the rule was deployed with a reference feed: Stack 1 has one, Stack 2 does not.' },
        { label: 'In the recording', value: `${seen(5)} The recording ran on Stack 2, where the rule has no reference feed.` },
      ],
    },
    {
      title: 'Alarm 2: cover leaving',
      tag: 'Late',
      tone: 'quiet',
      text: "The pool's backstop, its first-loss insurance cover, is leaving or has shrunk a lot.",
      fields: [
        { label: 'What it reads', value: `${POLICY.queueLimitPercent} percent or more of the backstop queued to leave, or its size fallen below half of what it was when your wallet armed.` },
        { label: 'Per wallet or per pool', value: 'A pool reading, compared with the size your wallet recorded.' },
        { label: 'In the recording', value: `${seen(2)} It came on at ledger ${r.bad.alarm2}, after the backstop had defaulted.` },
      ],
    },
    {
      title: 'Alarm 6: bad debt',
      tag: 'Late',
      tone: 'quiet',
      text: "The backstop holds bad debt that Blend's own auction would leave close to the line where Blend defaults it onto suppliers.",
      fields: [
        { label: 'What it reads', value: `The observer's record of bad debt in a guarded reserve, once it is more than ${POLICY.debtMaterialBps} basis point of that reserve's supply. A record older than ${num(POLICY.badDebtMaxAgeLedgers)} ledgers (${hoursOfLedgers(POLICY.badDebtMaxAgeLedgers)}) is ignored.` },
        { label: 'Per wallet or per pool', value: 'Pool-wide, from a record that anyone may write to the observer.' },
        { label: 'In the recording', value: `${seen(6)} The keeper read it at ledger ${r.bad.alarm6}.` },
      ],
    },
    {
      title: 'Alarm 7: share loss',
      tag: 'Late',
      tone: 'quiet',
      text: "A guarded reserve's share rate fell after your wallet armed: suppliers have already lost money.",
      fields: [
        { label: 'What it reads', value: "The observer's record of a fall in the share rate of a reserve your wallet guards, at or after the ledger it armed." },
        { label: 'Per wallet or per pool', value: `Per wallet: only losses after its own arming count. A loss recorded in the last ${num(POLICY.recentLossLedgers)} ledgers (${hoursOfLedgers(POLICY.recentLossLedgers)}) also stops a new wallet from arming against that pool.` },
        { label: 'In the recording', value: `${seen(7)} The replay stopped where the model and the chain parted, before the step that would have shown it.` },
      ],
    },
  ];
  return {
    slug: 'exit-alarms',
    path: '/docs/exit-alarms',
    group: 'user',
    nav: 'Exit alarms',
    label: 'User docs',
    heading: heading('Six alarms, ', 'two', ' kinds.'),
    lead: 'Alarm 0 means quiet. Alarms 2 to 7 each allow the exit. They differ in what they read, and therefore in when they can come.',
    description: 'The six exit alarms: three early ones that read prices and can trip before a borrow, three late ones that read cash, cover and debt, and what each reads.',
    sections: [
      {
        id: 'two-kinds',
        title: 'Early and late',
        blocks: [
          { kind: 'p', text: `**Early alarms** (${list(EARLY_ALARMS)}) read prices. They can trip before anyone has borrowed, which is when leaving still gets you everything. **Late alarms** (${list(LATE_ALARMS)}) read the pool's cash, its cover and its debt. They can come after the cash is gone.` },
          { kind: 'diagram', id: 'alarm-map', caption: 'Where each alarm sits relative to the borrow. Early alarms come from a manipulated price; late ones from what the borrow leaves behind.' },
          { kind: 'callout', tone: 'warning', title: 'A late alarm can come too late', text: 'The rule still lets the exit through then, but the pool may have no cash left to pay it. A wallet shown as protected is one that has the exit, not one in a safe pool.' },
        ],
      },
      { id: 'the-six', title: 'What each alarm reads', blocks: [{ kind: 'records', items }] },
      {
        id: 'the-limits',
        title: 'How the limits are set',
        blocks: [
          { kind: 'p', text: `The band of alarm 4 is not a number we picked. It follows the pool's own risk factors for the asset: the price may fall by 1 minus the product of the two factors, or rise by one over that product, minus 1. For factors of ${POLICY.exampleFactors.collateral} and ${POLICY.exampleFactors.liability} that is down ${band.standard.down} and up ${band.standard.up}; the cautious width halves both. The rule takes it when you arm and never changes it.` },
          { kind: 'stats', items: [{ label: 'Standard band, up', value: band.standard.up, tone: 'none' }, { label: 'Standard band, down', value: band.standard.down, tone: 'none' }, { label: 'Backstop queue limit', value: `${POLICY.queueLimitPercent}%`, tone: 'none', note: 'of the backstop queued to leave' }, { label: 'Reference feed, at most', value: String(POLICY.referenceMaxAgeSecs / 60), unit: 'minutes old', tone: 'none' }] },
        ],
      },
      {
        id: 'order',
        title: 'The order they are read in',
        blocks: [
          { kind: 'p', text: 'The rule reads the cover first, then the recorded losses of each guarded reserve, then each watched asset: its price against its band, then against its reference. It stops at the first alarm. So an exit does not depend on a feed that would be read after the danger has already been seen.' },
          { kind: 'p', text: 'The observer, a separate contract anyone may call, records reserves, losses and bad debt, because the pool cannot be read while an exit is on the call stack.' },
        ],
      },
    ],
    related: ['the-recorded-rescue', 'how-protection-works', 'practice-pools'],
  };
}

export function rescue(f: Figures): DocsPage {
  const r = f.rescue;
  const sym = r.symbol;
  return {
    slug: 'the-recorded-rescue',
    path: '/docs/the-recorded-rescue',
    group: 'user',
    nav: 'The recorded rescue',
    label: 'User docs',
    heading: heading('Out ', String(r.lead), ' ledgers before the borrow.'),
    lead: `One staged attack on a practice pool of ours, on the test network. Armed wallets A and B were out ${ledgers(r.lead)} before the pool accepted the manipulated price. The unarmed wallet lost ${r.unarmedLost} ${sym}.`,
    description: 'The recorded rescue in plain words: a staged attack on a practice pool, the ledger by ledger timeline, who got out, who lost, and how to check it yourself.',
    sections: [
      {
        id: 'story',
        title: 'What happened',
        blocks: [
          { kind: 'p', text: `On ${r.date} we staged an attack on a practice pool of ours (Stack 2, run ${r.run}): an attacker pumps the price of a thin market, the pool accepts the manipulated price, and the attacker borrows against it. Four wallets of ours had money in the pool. Three were armed with the exit rule. One was not.` },
          { kind: 'steps', items: [
            { title: `The attacker pumps the market (ledger ${r.pump})`, text: 'The practice market the pool prices from is thin on purpose, so a large swap moves its price a long way.' },
            { title: `The bot reads alarm 3 (ledger ${r.alarmSeen}) and exits Armed wallets A and B (ledger ${r.exitLedger})`, text: 'A price is missing while the pumped round is open, so alarm 3 comes on. The bot sends the exit for both armed wallets. Their supply goes back into their own wallets.' },
            { title: `The pool accepts the pumped price (ledger ${r.accepted})`, text: `This is ${ledgers(r.lead)} after the exit. From here the pool believes the pumped price, and alarm 4 comes on as well.` },
            { title: `The attacker borrows ${r.borrowed} ${sym} (ledger ${r.borrow})`, text: `${ledgers(r.windowLedgers)}, about ${r.windowSeconds} seconds, after the pool accepted the price. This is the window.` },
            { title: 'The unarmed wallet is left in the pool', text: `It takes out what the pool still allows, and later the rest. Of the ${r.unarmedSupplied} ${sym} it put in, it got ${r.unarmedBack} back.` },
          ] },
        ],
      },
      {
        id: 'timeline',
        title: 'The timeline, ledger by ledger',
        blocks: [
          { kind: 'diagram', id: 'rescue-ruler', caption: `One square is one ledger, about ${f.rescue.windowSeconds} seconds. Green is the lead, crimson the one ledger window.` },
          { kind: 'diagram', id: 'rescue-outcomes', caption: `What each wallet ended with, in practice USDC (${sym}), from the record.` },
        ],
      },
      {
        id: 'false-alarm',
        title: "Armed wallet C's false alarm",
        blocks: [
          { kind: 'p', text: `Earlier in the same run, at ledger ${r.falseAlarm.ledger}, the bot also exited Armed wallet C. That was a **false alarm**: while a quiet borrower's collateral price fell, the pool briefly had no usable price, so alarm 3 came on for about 12 ledgers. C got back its ${r.falseAlarm.back} ${sym}, ${r.falseAlarm.gainStroops} stroops more than it put in, and nothing was lost.` },
          { kind: 'callout', tone: 'note', title: 'What a false alarm costs', text: 'A false alarm takes a wallet out of the pool and stops it earning until it is supplied again. We have one in the record and no rate: it is one event, not a measurement.' },
        ],
      },
      {
        id: 'later',
        title: 'What came after',
        blocks: [
          { kind: 'p', text: `The attacker was liquidated, and the keeper read alarm 6 (bad debt headed to suppliers) at ledger ${r.bad.alarm6}. The backstop then defaulted, and at ledger ${r.bad.alarm2} the keeper read alarm 2: the cover was gone. The alarms that came on in this recording were ${list(r.seen)}. ${r.notSeen.length === 2 ? `Alarms ${list(r.notSeen)} did not: alarm 5 needs an independent feed, which this stack's rule is deployed without, and the replay stopped before the step that would have shown alarm 7.` : ''}` },
        ],
      },
      {
        id: 'verify',
        title: 'Check it yourself',
        blocks: [
          { kind: 'p', text: 'Every exit in the record is a transaction on the test network. You can re-read each one from the public history:' },
          { kind: 'list', items: ['In the browser: [the verify block on the rescue page](/rescue#verify) reads each exit from Horizon, the network\'s history service.', 'From the repository: `node scripts/verify-replay.ts` does the same from your machine. It takes no arguments, needs no key and sends nothing.', 'The whole record, step by step with every transaction, is on [the rescue page](/rescue).'] },
          { kind: 'code', label: 'From a clone of the repository', code: 'node scripts/verify-replay.ts' },
          { kind: 'callout', tone: 'note', title: 'How long it can be re-read', text: "The test network's RPC node keeps about seven days of history, so the live board stops listing these exits after that. Horizon and the explorer keep the transactions, and the committed record stays in the repository. If the test network is ever reset, the record and its transaction ids are the evidence." },
          { kind: 'callout', tone: 'warning', title: 'What it does not show', text: 'It ran on our own practice stack with a price move we caused. It shows the order of events and what the exit rule did in them. It does not show that depositors in any other pool would have been saved.' },
        ],
      },
    ],
    related: ['exit-alarms', 'practice-pools', 'safety-and-risks'],
  };
}

export function practice(): DocsPage {
  const p = practiceFacts();
  return {
    slug: 'practice-pools',
    path: '/docs/practice-pools',
    group: 'user',
    nav: 'Practice pools',
    label: 'User docs',
    heading: heading('Two ', 'practice', ' pools.'),
    lead: 'The test network has no attackers on call, so we built two practice setups where an alarm can be set off on purpose. Both are labelled as practice wherever you meet them.',
    description: 'The two practice setups, Stack 1 and Stack 2: what is ours and what is Blend\'s, the practice controls with their waits, and how they are labelled.',
    sections: [
      {
        id: 'stacks',
        title: 'Stack 1 and Stack 2',
        blocks: [
          { kind: 'diagram', id: 'stacks', caption: 'What is Blend\'s and what is ours in each stack.' },
          {
            kind: 'records',
            items: [
              { title: 'Stack 1', tag: "Blend's test instance", tone: 'quiet', text: "Blend's own v2.1 test instance, with a practice pool and a small practice market of ours. The market's price follows the real XLM price in small steps, so a real move can bring on alarm 4. Alarm 5 reads the independent feed (Reflector) as its reference.", fields: [{ label: 'Practice control', value: 'Move the practice price, then Put the price back' }, { label: 'Alarm 5', value: 'The rule is deployed with a reference feed' }] },
              { title: 'Stack 2', tag: 'Our own Blend', tone: 'quiet', text: 'Our own copy of Blend v2.1, with practice tokens (PBLND, PUSDC, PCOL and QUSD) and one pool for each run. It is where borrowing and an attack can be staged without touching anything shared. The recorded rescue ran here.', fields: [{ label: 'Practice control', value: 'Pull the cover, then Put the cover back' }, { label: 'Alarm 5', value: 'The rule is deployed without a reference feed' }] },
            ],
          },
          { kind: 'p', text: 'The exit rule is the same code on both stacks, one wasm hash. Only the contracts it is set up with differ. The addresses are in [the repository](https://github.com/midasbal/Astro-la-Vista) under `deployments/testnet.json`.' },
        ],
      },
      {
        id: 'controls',
        title: 'The practice controls and their waits',
        blocks: [
          { kind: 'p', text: `${MOVE_ALARMS_WHY.text[0]} ${MOVE_ALARMS_WHY.text[1]}` },
          {
            kind: 'stats',
            items: [
              { label: 'Put the price back, after', value: String(p.restoreAfter), unit: 'ledgers', note: `about ${p.restoreAfter * p.ledgerSeconds} seconds after a move`, tone: 'none' },
              { label: 'Move again, after', value: String(p.jumpAfter), unit: 'ledgers', note: 'after a restore', tone: 'none' },
              { label: 'Put the cover back, after', value: String(p.replaceAfter), unit: 'ledgers', note: `Our service also puts it back after ${p.maxStanding} ledgers`, tone: 'none' },
              { label: 'Cover pulled', value: `${p.pullPercent}%`, note: `of all backstop shares queued, over the ${POLICY_QUEUE}% limit`, tone: 'none' },
            ],
          },
          { kind: 'list', items: [`Site wide, there are at most ${num(PRACTICE_LIMITS.jumpsPerDay)} price moves and ${num(COVER_LIMITS.pullsPerDay)} cover pulls a day, so one script cannot keep an alarm on all day.`, 'The alarm can change a few times after you put the price back (for example 4, then 3) before it goes quiet. It clears by itself, in about two minutes.', 'Practice money is worth nothing. The practice controls never act on a real market.'] },
        ],
      },
      {
        id: 'labels',
        title: 'How practice is labelled',
        blocks: [
          { kind: 'list', items: ['The words Test network sit in the header, the menu and the wallet page, with Mainnet shown as locked.', 'Practice tokens are named as practice (PUSDC is practice USDC) wherever an amount appears.', 'Practice controls say that they act on our practice market or cover, and say who signs and pays: a practice account of the site, never you.'] },
        ],
      },
    ],
    related: ['quickstart', 'exit-alarms', 'the-recorded-rescue'],
  };
}
const POLICY_QUEUE = Number(COVER_LIMITS.queueLimit) / 100_000;
