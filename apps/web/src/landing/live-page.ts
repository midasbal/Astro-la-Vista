// The words of the /live page, written once: the page and its client part lay them out and scripts/check-site.ts reads them back from the served page. The words of the readings
// themselves (the board's conditions, the looks, the health lines) stay where they were: the board's route, landing/live.ts and landing/live-board.ts.
import type { MarkedHeading } from './trust.ts';

export const LIVE_PAGE = {
  label: 'Live',
  headingParts: { before: 'The ', mark: 'live', after: ' board.', text: 'The live board.' } satisfies MarkedHeading,
  heading: 'The live board.',
  lead: 'What the chain says about each pool right now, and how our services look from it, read from the test network while you are here.',
  small: 'A mark here is a recorded look at the pool, written by the bot, the keeper or a visitor. It shows that someone looked, not proof that the bot is running.',
  now: { label: 'Right now', title: 'right-now' },
  pools: {
    id: 'pools',
    label: 'Pools',
    title: 'What each pool says',
    lead: 'Read from the chain a moment ago, not from a record of ours. Where a reading does not come back, it says so; where a record is too old or missing, it says the condition is not judged.',
    poolWide: "These conditions are pool-wide. Alarms 4 and 7 depend on when a wallet armed (its price limits and its share of the pool at that moment), so they are shown per wallet on its status page, not here. A wallet's own alarm can be on while these are quiet.",
    failed: 'The board: could not be read, the board did not come back. Wait a minute and try again; it also reads again on its own.',
  },
  exits: {
    id: 'exits',
    label: 'Exits',
    title: 'The bot and the exits',
    botLook: "The bot's recorded look is under Right now and under Our services.",
    unread: 'Recent exits: could not be read, the events did not come back. Wait a minute and try again; they also read again on their own.',
    none: 'No exits in the last 7 days the network keeps. The recorded rescue stays on',
    botDown: 'If our bot is down, the rule does not change: it never trusted the bot. Anyone can send the exit while an alarm is on, and the wallet\'s owner can use Exit now on the wallet page.',
    distance: 'The chain records an exit and the alarm it was under, not the ledger at which the alarm first became readable, so the distance from the alarm is shown for the recorded rescue only.',
  },
  services: { id: 'services', label: 'Services', title: 'Our services', lead: 'A few plain lines about our own services, read from the chain. A failed read says unknown, never fine.', failed: 'Health: unknown (the health check could not be reached). Wait a minute and try again.' },
  about: { id: 'about', label: 'Reference', title: 'This page', lead: 'Which host it is on, and the build.' },
  reading: 'Reading the chain.',
  hostWait: 'Checking the host.',
  closing: { label: 'The recorded rescue', links: [{ text: 'Watch the recorded rescue', href: '/rescue' }, { text: 'Try it yourself', href: '/wallet' }, { text: 'Check a wallet', href: '/check' }] },
} as const;

/** The network's name as a visitor reads it: the configuration says "testnet", the page says "Test network". */
export const networkName = (name: string): string => (name === 'testnet' ? 'Test network' : name === 'mainnet' ? 'Mainnet' : name);
