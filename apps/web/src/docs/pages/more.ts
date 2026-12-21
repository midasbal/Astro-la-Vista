// Passkeys and devices, fees, safety and risks, and what's next.
import { CREATE_PASSKEY_LINE, START, WINDOWS_HINT } from '../../landing/wallet-page.ts';
import { DEVICES, KANI, MEASURED_ON, STORAGE, feeRows, practiceFacts, xlmText } from '../figures.ts';
import type { Figures } from '../figures.ts';
import type { DocsPage } from '../types.ts';
import { heading, num } from './util.ts';

export function passkeys(): DocsPage {
  return {
    slug: 'passkeys-and-devices',
    path: '/docs/passkeys-and-devices',
    group: 'user',
    nav: 'Passkeys and devices',
    label: 'User docs',
    heading: heading('Your wallet is a ', 'passkey', '.'),
    lead: 'A passkey is what opens a wallet here: your device unlocks it with your screen lock, and nothing is written down.',
    description: 'What a passkey is, what a device needs to make one, how sync and the QR route work, what to do when Windows asks for a security key, and the devices we tested.',
    sections: [
      {
        id: 'what',
        title: 'What a passkey is',
        blocks: [
          { kind: 'p', text: 'A passkey is a pair of keys made by your device. The private half never leaves your device or your password manager; the wallet only ever sees the public half and a signature. Signing in means your device asks for your fingerprint, your face or your PIN, and signs one challenge.' },
          { kind: 'p', text: `${START.signIn.text} That is why there is no seed phrase and no password: the passkey is the wallet's only signer.` },
          { kind: 'callout', tone: 'important', title: 'Keep the passkey, keep the wallet', text: 'If the passkey is lost, nothing of ours can bring the wallet back. On the test network that costs play money. It is also why mainnet is not open yet.' },
        ],
      },
      {
        id: 'needs',
        title: 'What a device needs',
        blocks: [{ kind: 'list', items: ['A screen lock: a PIN, a pattern, a fingerprint or a face. A device without one cannot make a passkey.', 'A browser that supports passkeys. Some in-app browsers do not; open the page in the phone\'s own browser.', "The page's own address. A passkey is bound to the site's host name, so one made here does not work anywhere else, and the other way round."] }, { kind: 'p', text: 'The [passkey check](/passkey-check) tests all of this in about a minute. It makes a throwaway passkey, signs one random challenge, checks the signature in your browser and keeps nothing. Do not use a passkey made there for anything else.' }],
      },
      {
        id: 'where',
        title: 'Where the passkey lives',
        blocks: [
          { kind: 'p', text: CREATE_PASSKEY_LINE },
          { kind: 'records', items: [
            { title: 'In your password manager or your device account', tone: 'quiet', text: 'The passkey syncs, so a second device that uses the same account can sign in to the same wallet. We tried this from an Android phone to a Windows computer through Google Password Manager.' },
            { title: 'On another device, by the QR route', tone: 'quiet', text: 'The passkey window can offer a QR code. Scan it with the camera of the phone that holds the passkey and approve there.' },
          ] },
        ],
      },
      {
        id: 'windows',
        title: WINDOWS_HINT.title,
        blocks: [{ kind: 'list', items: WINDOWS_HINT.text }],
      },
      {
        id: 'tested',
        title: 'The devices we tried',
        blocks: [
          { kind: 'records', items: DEVICES.map((d) => ({ title: d.device, tone: 'back' as const, tag: 'Passed', text: d.passed })) },
          { kind: 'p', text: 'These were run by hand by the team on the live site. They are not automated tests, and each ran once. A device that is not on the list may work; we only say what we saw.' },
        ],
      },
    ],
    related: ['quickstart', 'safety-and-risks', 'how-protection-works'],
  };
}

export function fees(): DocsPage {
  const p = practiceFacts();
  const rows = feeRows();
  const by = (id: string) => rows.find((r) => r.id === id);
  const armNew = by('arm-new');
  const exitFirst = by('exit-first');
  return {
    slug: 'fees',
    path: '/docs/fees',
    group: 'user',
    nav: 'Fees',
    label: 'User docs',
    heading: heading('Every action has a ', 'limit', '.'),
    lead: 'What each action costs on the test network, the most it may ever cost, and who pays. The fees are paid in free test XLM, so nothing here costs real money.',
    description: 'The measured fee of every wallet action on the test network, the ceiling each one is held to, who pays and why the storage price matters.',
    sections: [
      {
        id: 'at-a-glance',
        title: 'At a glance',
        blocks: [
          { kind: 'stats', items: [
            { label: 'Supply and arm, a new wallet', value: armNew === undefined ? '' : xlmText(armNew.fee), unit: 'XLM', note: `of ${armNew === undefined ? '' : xlmText(armNew.ceiling, true)} allowed`, tone: 'none' },
            { label: "A wallet's first exit", value: exitFirst === undefined ? '' : xlmText(exitFirst.fee), unit: 'XLM', note: `of ${exitFirst === undefined ? '' : xlmText(exitFirst.ceiling, true)} allowed`, tone: 'none' },
            { label: 'Every other action', value: `${xlmText(by('observe')?.fee ?? 0)} to ${xlmText(by('pay-new')?.fee ?? 0)}`, unit: 'XLM', note: `of ${xlmText(by('deploy')?.ceiling ?? 0, true)} allowed`, tone: 'none' },
          ] },
          { kind: 'diagram', id: 'fee-bars', caption: `Each fee as a share of its limit, measured on ${MEASURED_ON}. The crimson line is ${STORAGE.warnShare} percent of a limit: our live check warns from there.` },
        ],
      },
      {
        id: 'table',
        title: 'The measured fees',
        blocks: [{ kind: 'records', items: rows.map((r) => ({ title: r.name, tag: `${xlmText(r.fee)} XLM`, tone: 'none' as const, fields: [{ label: 'Measured', value: r.how }, { label: 'Limit', value: `${xlmText(r.ceiling, true)} XLM${r.ceilingNote !== undefined ? `, ${r.ceilingNote}` : ''}` }] })) }],
      },
      {
        id: 'who-pays',
        title: 'Who pays',
        blocks: [
          { kind: 'p', text: "The network fees are paid by the **fee account**: a temporary account that your browser keeps, funded with free test XLM. It holds none of your money; your wallet's own funds are never used to pay a fee." },
          { kind: 'list', items: [`The practice buttons are signed and paid by a practice account of the site, not by you. The wallet page says so under each of them.`, `The exit bot pays for its own exits from its own accounts.`, `Free practice funds go to a wallet only while it holds little: ${num(p.dripXlm)} test XLM on Stack 1 and ${num(p.dripPusdc)} PUSDC on Stack 2, at most ${p.dripsPerWalletPerDay} times a day for one wallet.`] },
        ],
      },
      {
        id: 'ceilings',
        title: 'The ceilings',
        blocks: [
          { kind: 'p', text: 'Every action has a ceiling it can never exceed. A transaction that would cost more is refused before your passkey is asked for anything, and the live check fails if a measured fee comes close to its ceiling. The ceiling for an exit is higher only when the exit rule\'s own read-only verdict says that exact call would be allowed.' },
        ],
      },
      {
        id: 'storage',
        title: 'The storage price',
        blocks: [
          { kind: 'p', text: "Almost all of a fee is rent for the data a call writes, and the network's price for rent follows the size of its whole stored state. Above the network's target it climbs about " + `${num(STORAGE.steepFactor)} times as fast. The ceilings rise with the price, up to a fixed maximum (${STORAGE.visitorMaxXlm} XLM for a visitor's action, ${STORAGE.rescueMaxXlm} XLM for an exit).` },
          { kind: 'callout', tone: 'warning', title: 'If the network fills up', text: `A protocol limit on a transaction's fee field means arming a new wallet works up to about ${STORAGE.targetArmingPercent} percent of the target, and a wallet's first exit up to about ${STORAGE.targetRescuePercent} percent. Above that, arming is refused until the price falls. The live check reports both on every run.` },
        ],
      },
    ],
    related: ['quickstart', 'practice-pools', 'safety-and-risks'],
  };
}

export function safety(f: Figures): DocsPage {
  const r = f.rescue;
  return {
    slug: 'safety-and-risks',
    path: '/docs/safety-and-risks',
    group: 'user',
    nav: 'Safety and risks',
    label: 'User docs',
    heading: heading('What you are ', 'trusting', '.'),
    lead: 'Who you have to trust, who you do not, what we do not claim, and the limits of what we have shown, said plainly.',
    description: 'What you trust and what you do not have to, what Astro la Vista does not claim, and its limits and known risks: no outside review, one recorded event, test network only.',
    sections: [
      {
        id: 'trust',
        title: 'Who you trust, and who you do not have to',
        blocks: [{ kind: 'records', items: [
          { title: 'Your passkey and your device', tag: 'You trust', tone: 'none', text: "The wallet's signer is your passkey. Its private key stays in your device or password manager. The site only serves the page." },
          { title: "The exit rule's code", tag: 'You trust', tone: 'none', text: `It allows only a withdrawal back to the owner, so whoever sends it cannot take anything. It has no administrator and cannot be upgraded. Its decision is proved by ${KANI.rule} Kani harnesses.` },
          { title: "OpenZeppelin's smart account and passkey verifier", tag: 'You trust', tone: 'none', text: 'The wallet is their account, deployed by its published hash. We did not write or change it.' },
          { title: 'Blend, and the feeds and records the alarms read', tag: 'You trust', tone: 'none', text: 'The rule reads the pool and its feeds. It cannot make them honest, only react to them.' },
          { title: 'Our exit bot', tag: 'You need not', tone: 'quiet', text: 'It is a sender, not a signer. If it is down, anyone can send the exit and you can press Exit now.' },
          { title: 'Us', tag: 'You need not', tone: 'quiet', text: 'We hold no key to your wallet and cannot move your money. Our practice pools are ours, and labelled as such.' },
        ] }],
      },
      {
        id: 'not-claimed',
        title: 'What we do not claim',
        blocks: [{ kind: 'list', items: ['That the rule would have saved anyone in a real pool. One recorded event on our own stack is not a track record.', 'That it has a known false-alarm rate. It does not, and a false alarm moves a wallet out of the pool and stops it earning. The record contains one.', 'That it is audited. No outside review has been done.', 'That the exit always comes in time. Late alarms can come after the cash is gone.', 'That anything here is ready for mainnet.'] }],
      },
      {
        id: 'limits',
        title: 'Limits and known risks',
        blocks: [{ kind: 'records', items: [
          { title: 'One recorded event', tone: 'unread', text: `The rescue is real and on chain, but it is one staged event with a price move we caused. It showed alarms ${r.seen.join(', ')}; alarms ${r.notSeen.join(' and ')} did not show.` },
          { title: 'Late alarms', tone: 'unread', text: 'They allow the exit, but the pool may not be able to pay it in full.' },
          { title: 'Records the alarms depend on', tone: 'unread', text: 'Alarms 6 and 7 read the observer\'s records, written by our keeper or anyone who calls it. A bad debt record that is too old is ignored.' },
          { title: 'The proofs have a scope', tone: 'unread', text: `${KANI.total} Kani harnesses cover the rule's decision and the alarm arithmetic, not Blend, not the smart account and not the readers of the chain. Two calculations, the auction lot and the backstop threshold after an auction, have no harness and rest on tests.` },
          { title: 'One bot instance', tone: 'unread', text: 'It is the convenient sender, not a trusted one. If it stops, the live check fails and anyone can send the exit.' },
          { title: 'Storage price', tone: 'unread', text: 'If the network stores far more than its target, arming can cost more than any transaction can carry and is refused until it falls.' },
          { title: 'History window and resets', tone: 'unread', text: 'The RPC keeps about seven days. Horizon, the explorer and the committed record keep the rest. A test network reset would clear the live state.' },
          { title: 'Passkey reach', tone: 'unread', text: 'Devices without a screen lock, and some in-app browsers, cannot make passkeys.' },
          { title: 'No outside review yet', tone: 'alarm', text: 'The code has been tested and proved in the ways above, and nobody outside the team has read it.' },
        ] }],
      },
      {
        id: 'verify',
        title: 'Where to check',
        blocks: [{ kind: 'p', text: 'Every claim has a place to check it. The [recorded rescue](/docs/the-recorded-rescue) can be re-read from the public history, [the live board](/live) shows our services now, and the repository has a table that names the file and line behind each claim. A scan for secret keys covers the repository: none is kept in it.' }],
      },
    ],
    related: ['whats-next', 'exit-alarms', 'passkeys-and-devices'],
  };
}

export function whatsNext(): DocsPage {
  return {
    slug: 'whats-next',
    path: '/docs/whats-next',
    group: 'user',
    nav: "What's next",
    label: 'User docs',
    heading: heading('What comes ', 'next', '.'),
    lead: 'Mainnet is locked on purpose. This is what has to happen before real money, what we want to build after the hackathon, and ideas we have. No dates and no promises.',
    description: "What we plan after the hackathon: an outside review before real money, a bot anyone can run, a pool list that shows protection coverage, notifications, integrations and research ideas.",
    sections: [
      {
        id: 'path',
        title: 'From the test network to real money',
        blocks: [
          { kind: 'diagram', id: 'mainnet-path', caption: 'Three things stand between the test network and mainnet. None of them is done.' },
        ],
      },
      {
        id: 'plan',
        title: 'The plan, in four tracks',
        blocks: [{ kind: 'tracks', items: [
          { title: 'Before real money', lead: 'The gate. Nothing moves to mainnet until all three are done.', points: [
            { title: 'An outside security review', text: 'Of the exit rule and the wallet flow. None has been done yet.' },
            { title: 'A way to deposit', text: 'A smart account has a contract address, which many exchanges and wallets cannot send to yet. A wallet like this needs a path in.' },
            { title: 'A settled fee model', text: 'So that arming and exits are paid for fairly and sustainably, beyond free test XLM.' },
          ] },
          { title: 'Running without us', lead: 'The rule already lets anyone send the exit. The rest is making that practical.', points: [
            { title: 'A bot funded with real money', text: 'An exit bot with a real budget for network fees.' },
            { title: 'A guide for running one', text: 'So that anyone can run a sender, not only us.' },
          ] },
          { title: 'For savers', lead: 'Making protection something a person can see and rely on.', points: [
            { title: 'A pool list that shows protection coverage', text: 'So savers can see which pools the alarms can watch well.' },
            { title: 'Notifications', text: 'When an alarm trips and when an exit has run.' },
          ] },
          { title: 'Where people already save', lead: 'Protection should be one switch in the places people already use.', points: [
            { title: "Blend's interface", text: 'Arming an exit rule next to supplying.' },
            { title: 'Wallets', text: 'Passkey wallets that can carry an exit rule.' },
          ] },
        ] }],
      },
      {
        id: 'ideas',
        title: 'Ideas we have',
        blocks: [
          { kind: 'records', items: [
            { title: 'Measure false alarms over time', tone: 'unread', tag: 'Research', text: 'We have one false alarm in the record and no rate. Watching real pools, read only, for a long time would show how often each alarm trips and why.' },
            { title: 'Tune the limits from what is measured', tone: 'unread', tag: 'Research', text: 'The band comes from the pool\'s own risk factors. With measurements we could say whether it is too tight or too loose, pool by pool.' },
            { title: 'More independent feeds', tone: 'unread', tag: 'Idea', text: 'Alarm 5 reads one independent feed on one stack. More feeds, on every stack, would make it a stronger check on a manipulated price.' },
          ] },
          { kind: 'callout', tone: 'note', title: 'No dates, no partners', text: 'We do not name dates, and we do not name anyone we have not agreed anything with. This page says what we want, in the order we would do it.' },
        ],
      },
    ],
    related: ['safety-and-risks', 'how-protection-works', 'quickstart'],
  };
}
