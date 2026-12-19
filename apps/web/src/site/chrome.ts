// The words and the links of the site's header and footer, written once. Every link goes to a page of this site that exists, to a section of the landing page that exists
// (its id is checked against the served page by scripts/check-site.ts), or to a public site as a plain link.

export interface NavLink {
  readonly label: string;
  readonly href: string;
  /** the paths on which this link is the current page */
  readonly current: readonly string[];
}

export const HEADER_LINKS: readonly NavLink[] = [
  { label: 'Home', href: '/', current: ['/'] },
  { label: 'App', href: '/w', current: ['/w'] },
  { label: 'The rescue', href: '/replay', current: ['/replay'] },
  { label: 'Check a wallet', href: '/s', current: ['/s'] },
];
export const HEADER_CTA = { label: 'Enter the app', href: '/w' } as const;
export const SKIP_LABEL = 'Skip to main content';

/** True when `pathname` is the page the link is for: an exact match for the home page, a match of the path or anything under it for the rest. */
export function isCurrent(link: NavLink, pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return link.current.some((c) => (c === '/' ? path === '/' : path === c || path.startsWith(`${c}/`)));
}

export interface FooterLink {
  readonly label: string;
  readonly href: string;
  /** a link to another site: a plain link with rel noopener noreferrer, no tracking */
  readonly external?: boolean;
}
export interface FooterColumn {
  readonly label: string;
  readonly links: readonly FooterLink[];
  /** names shown as plain text with a small square, not linked */
  readonly plain?: readonly string[];
}

/**
 * The public repository of the project. Left out of the footer until it is set: the address is not recorded anywhere in the project's files and a link that
 * leads nowhere would be worse than none.
 */
export const REPOSITORY_URL: string | undefined = undefined;

export const FOOTER = {
  statement: 'Your exit is waiting.',
  sentence: 'A passkey wallet that pulls your savings out of a lending pool by itself, on the test network and with play money.',
  cta: { label: 'Enter the app', href: '/w' },
  columns: [
    {
      label: 'Product',
      links: [
        { label: 'Enter the app', href: '/w' },
        { label: 'Check a wallet', href: '/s' },
        { label: 'The recorded rescue', href: '/replay' },
        { label: 'The live strip', href: '/#live' },
      ],
    },
    {
      label: 'Learn',
      links: [
        { label: 'How it works', href: '/#how' },
        { label: 'What you are trusting', href: '/#trust' },
        { label: 'Questions', href: '/#faq' },
        { label: 'Passkey check', href: '/gate' },
      ],
    },
    {
      label: 'Build',
      links: [
        { label: 'Verify the replay', href: '/replay#verify' },
        ...(REPOSITORY_URL === undefined ? [] : [{ label: 'Repository on GitHub', href: REPOSITORY_URL, external: true }]),
      ],
    },
    {
      label: 'Network',
      links: [],
      plain: ['Stellar test network', 'Blend', 'Reflector', 'OpenZeppelin smart accounts'],
    },
  ] as readonly FooterColumn[],
  fine: '\u00a9 2026 Astro la Vista \u00b7 Testnet prototype built for Build Your Bridge (December 2026) \u00b7 Not financial advice',
} as const;

/** Every internal href the header, the menu and the footer use. */
export function chromeHrefs(): string[] {
  return [...HEADER_LINKS.map((l) => l.href), HEADER_CTA.href, FOOTER.cta.href, ...FOOTER.columns.flatMap((c) => c.links.map((l) => l.href))];
}
