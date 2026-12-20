// The network indicator: a status, not a switch. The site runs on the test network and says so; mainnet is shown as locked, with its reasons. Nothing here is
// selectable, and nothing promises a date. The same words are used in the header, the phone menu and the wallet page's opening (components/NetworkStatus.tsx).

export const NETWORK = {
  /** the label of the group, read out by a screen reader */
  group: 'Network',
  active: { label: 'Test network', hidden: 'active' },
  locked: {
    label: 'Mainnet',
    /** read after the name by a screen reader: the item is not available, and why in one line */
    hidden: 'unavailable, locked. It needs an outside security review, a way to deposit, and a settled fee model.',
  },
  /** what opens when the locked item is pressed */
  why: 'Mainnet is locked. Before real money: an outside security review (none has been done yet), a way to deposit into a wallet like this, and a settled fee model.',
  link: { text: 'What the questions page says about mainnet', href: '/#faq-mainnet' },
  close: 'Close',
} as const;
