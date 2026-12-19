// The landing's FAQ: the questions a careful visitor or a judge asks, each with a straight answer first and at most one dry line after it. The words live here so that
// the page, its checks and its tests read the same text. Every claim is one the code, the contracts or the committed record shows (the evidence for each answer is in the
// round's notes, outside the repo). The tone: the answer comes first, in one or two plain sentences; the dry line, when there is one, is about us or the situation, never
// about the visitor, other projects, real people or anyone's losses. No figure is typed here (a test checks): a number would have to come from the record. The word
// "audited" is not used, because nothing here has been.
import { phase } from './trust-math.ts';
import { indexText } from './trust.ts';
import type { MarkedHeading } from './trust.ts';

export interface FaqItem {
  readonly id: string;
  readonly question: string;
  /** the straight answer: one or two plain sentences */
  readonly answer: string;
  /** the dry line, at most one */
  readonly wry?: string;
}

export interface Faq {
  readonly label: string;
  readonly headingParts: MarkedHeading;
  readonly intro: string;
  readonly items: readonly FaqItem[];
}

const heading = (before: string, mark: string, after: string): MarkedHeading => ({ before, mark, after, text: `${before}${mark}${after}` });

export const FAQ: Faq = {
  label: 'FAQ',
  headingParts: heading('Fair ', 'questions', '.'),
  intro: 'Straight answers to the ones a careful visitor asks first, with the brochure kept out of it.',
  items: [
    {
      id: 'money',
      question: 'Is this real money?',
      answer: 'No. Everything here runs on the Stellar test network, with play money, in practice pools made for it.',
      wry: 'Real contracts, play money: the right way round for a first outing.',
    },
    {
      id: 'take',
      question: 'Can you, or anyone, take my money?',
      answer: 'No. Only your passkey signs for your wallet, and an armed rule, which not even we can change, allows one move: your own supply, back to your own wallet.',
      wry: 'We looked for a back door: the rule has no admin and no upgrade function to hide one in.',
    },
    {
      id: 'bot',
      question: 'What if your bot is down?',
      answer: 'Anyone can send the exit, and whoever sends it pays its fee. If nobody does, nothing moves, and that is on the list of things you are trusting.',
      wry: 'Our bot is only the first to try, which is why the strip above shows what it left on the record rather than a promise.',
    },
    {
      id: 'borrow',
      question: 'What happens after a borrow?',
      answer: 'A rescue works only while the pool still has cash. Once a borrow takes it, a withdrawal can take no more than what is left, armed or not.',
      wry: 'The rule can send your money home; it cannot make the pool find cash that has already been lent out.',
    },
    {
      id: 'false-alarm',
      question: 'What does a false alarm cost?',
      answer: 'Your supply comes back to your own wallet, and whoever sends that move pays its fee; in the recorded rescue, that was our bot. To be protected again you supply and arm again with your passkey, which costs a network fee and the time your money spent outside the pool.',
      wry: 'A smoke alarm over toast is a nuisance too, and still beats the alternative.',
    },
    {
      id: 'cost',
      question: 'What does it cost to use?',
      answer: 'Nothing from us: the contracts take no fee and have nowhere to send one. The network charges its own, and arming is the dear part, because most of that fee is the network\'s charge for storing what arming writes.',
      wry: 'On the test network that is play money, so the bill is educational.',
    },
    {
      id: 'passkey',
      question: 'What if I lose my passkey?',
      answer: 'There is no seed phrase, no backup key and no reset, because none was built, and we cannot sign for you. Your wallet is found from your passkey alone, so a passkey that your phone or password manager syncs can sign in on a new device, and one kept on a lost device takes the wallet with it.',
      wry: 'We would rather say that now than let you find out later.',
    },
    {
      id: 'review',
      question: 'Has anyone reviewed the code?',
      answer: 'No outside reviewer has gone over it yet. Machine-checked proofs cover the exit rule\'s decision, which single call it lets through, and tests cover the rest.',
      wry: 'Proofs where they fit, tests everywhere else, and no stamp we did not earn.',
    },
    {
      id: 'why',
      question: 'Why Stellar and Blend?',
      answer: 'Stellar\'s smart accounts take a passkey signature and let a wallet carry a rule about what may be sent without it, which is the whole mechanism here. Blend is the lending protocol on Stellar, and its pools hold the supply and the prices the alarms read.',
      wry: 'Both were already there, which saved us inventing a blockchain.',
    },
    {
      id: 'mainnet',
      question: 'Is this live on mainnet?',
      answer: 'No. It runs on the test network only, and nothing of ours is deployed on mainnet.',
      wry: 'When that changes, this answer will too.',
    },
  ],
};

/** The number the chip shows: how many questions there are, counted. */
export const faqCount = (faq: Faq = FAQ): number => faq.items.length;
export { indexText };

/** How far (in px) an item rises as it settles in. */
export const FAQ_RISE = 14;
/**
 * The reveal of one item by the scroll progress of its own box (0 as its top enters the window, 1 once it has settled). Items lower in the list have their tops
 * lower in the window, so they settle one after another as the page is scrolled; a function of position alone, so scrolling back undoes it exactly.
 */
export const itemState = (ownProgress: number): number => phase(ownProgress, 0, 0.55);

/** One item's state in the accordion. `opening` and `closing` are the short times in which the height and opacity move. */
export type ItemState = 'closed' | 'opening' | 'open' | 'closing';

/** What a click on a question does from each state: an item that is open or opening closes, one that is closed or closing opens. */
export const afterClick = (state: ItemState): ItemState => (state === 'open' || state === 'opening' ? 'closing' : 'opening');

/** How long an open or close takes at most before the script gives up waiting for the transition to end (a browser that never fires it still ends up right). */
export const FAQ_SETTLE_MS = 700;
