// The 404 page's words: one heading, one plain line, the ways on. Pure.
import type { MarkedHeading } from './trust.ts';

export const NOT_FOUND = {
  label: 'Error 404',
  heading: { before: 'There is no ', mark: 'page', after: ' here.', text: 'There is no page here.' } as MarkedHeading,
  lead: 'The address may have a typo, or the page may have moved. These are the places that do exist.',
  /** the ways on, each a page of the site */
  ways: [
    { label: 'Home', href: '/' },
    { label: 'Enter the app', href: '/wallet' },
    { label: 'Check a wallet', href: '/check' },
    { label: 'The recorded rescue', href: '/rescue' },
  ],
} as const;
