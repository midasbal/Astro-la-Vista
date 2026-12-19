// The words of the landing hero, written once. None of them holds a number: every figure on the page comes from the replay record (see facts.ts).
export const HERO = {
  label: 'Testnet · A passkey savings wallet on Stellar',
  lineOne: 'Out before',
  lineTwo: 'the borrow.',
  sentence:
    'Your savings sit in a Blend lending pool, a pot others borrow from. If an exit alarm trips, anyone may send one move, only back to your wallet.',
  /** In plain words, for a saver with no DeFi background: what it is and the bad thing it guards against, said as a hope with its limit (never "will save"). */
  plain: 'A smoke alarm for the pool: if an attack shows in time, your money can leave first. It may be late.',
  primary: 'Enter the app',
  quiet: 'Watch the recorded rescue',
  note: 'In the recorded rescue, our bot was out within seconds. Test network, play money; the rescue is a staged replay, recorded on chain.',
} as const;
