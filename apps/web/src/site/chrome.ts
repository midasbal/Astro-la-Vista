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
  { label: 'App', href: '/wallet', current: ['/wallet'] },
  { label: 'The rescue', href: '/rescue', current: ['/rescue'] },
  { label: 'Live', href: '/live', current: ['/live'] },
  { label: 'Check a wallet', href: '/check', current: ['/check'] },
];
export const HEADER_CTA = { label: 'Enter the app', href: '/wallet' } as const;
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

/** The public repository of the project (private until the submission, public after it). */
export const REPOSITORY_URL = 'https://github.com/midasbal/Astro-la-Vista';

/**
 * The link for a build: the repository's page for the commit the site was built from. The commit comes from the build (the checkout's own commit, else Vercel's or Railway's
 * variable: see scripts/make-app-config.ts), never from this file; a build with no commit ("local build (no commit id)") has no link and no hash.
 */
export function commitOf(build: string): { short: string; url: string } | undefined {
  return /^[0-9a-f]{7,40}$/i.test(build) ? { short: build.slice(0, 7), url: `${REPOSITORY_URL}/commit/${build}` } : undefined;
}

export const FOOTER = {
  statement: 'Your exit is waiting.',
  sentence: 'A passkey wallet whose exit rule lets anyone move your savings out of a lending pool and back to your wallet when an alarm trips, on the test network with play money.',
  columns: [
    {
      label: 'Product',
      links: [
        { label: 'Enter the app', href: '/wallet' },
        { label: 'Check a wallet', href: '/check' },
        { label: 'The recorded rescue', href: '/rescue' },
        { label: 'The live board', href: '/live' },
      ],
    },
    {
      label: 'Learn',
      links: [
        { label: 'How it works', href: '/#how' },
        { label: 'What you are trusting', href: '/#trust' },
        { label: 'Questions', href: '/#faq' },
        { label: 'Passkey check', href: '/passkey-check' },
        { label: 'Docs', href: '/docs' },
      ],
    },
    {
      label: 'Build',
      links: [
        { label: 'Verify the replay', href: '/rescue#verify' },
        { label: 'Repository on GitHub', href: REPOSITORY_URL, external: true },
      ],
    },
    {
      label: 'Network',
      links: [],
      plain: ['Stellar test network', 'Blend', 'Reflector', 'OpenZeppelin smart accounts'],
    },
  ] as readonly FooterColumn[],
  fine: '\u00a9 2026 Astro la Vista \u00b7 Test network prototype built for Build Your Bridge (December 2026) \u00b7 Not financial advice',
} as const;

/** Every internal href the header, the menu and the footer use. */
export function chromeHrefs(): string[] {
  return [...HEADER_LINKS.map((l) => l.href), HEADER_CTA.href, ...FOOTER.columns.flatMap((c) => c.links.map((l) => l.href))];
}
