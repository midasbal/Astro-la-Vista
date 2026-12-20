// The page metadata of every page (notes/82): a distinct title and description, a canonical address, and the Open Graph and Twitter card tags with the link-preview image.
// The base address is the official host (the host rule's canonical host), so every tag points to our own origin. The image is a static file of ours (public/preview.png, 1200 by 630).
import type { Metadata } from 'next/dist/lib/metadata/types/metadata-interface.js';
import { canonicalUrl } from '@astro/chain/host';

export const SITE_NAME = 'Astro la Vista';
export const PREVIEW = { path: '/preview.png', width: 1200, height: 630, alt: 'Astro la Vista: out before the borrow. A passkey wallet on Stellar whose exit rule gets your savings out of a lending pool when an alarm trips.' } as const;

/** The origin every address in the tags is built on. */
export const siteBase = (): URL => new URL(canonicalUrl());

interface PageMeta {
  /** The page's own title; the site name is added by the layout's template (`absolute` leaves it as written, for the home page). */
  readonly title: string;
  readonly description: string;
  /** The page's path on the official host, such as "/w". Left out for a page that has no address of its own (the 404): then it has no canonical address and no url tag. */
  readonly path?: string;
  readonly absolute?: boolean;
  /** Keep the page out of search results (a page about one wallet, the 404). */
  readonly hidden?: boolean;
}

export function pageMeta({ title, description, path, absolute = false, hidden = false }: PageMeta): Metadata {
  const shown = absolute ? title : `${title} · ${SITE_NAME}`;
  return {
    title: absolute ? { absolute: title } : title,
    description,
    ...(path !== undefined ? { alternates: { canonical: path } } : {}),
    openGraph: {
      type: 'website',
      siteName: SITE_NAME,
      locale: 'en_US',
      title: shown,
      description,
      ...(path !== undefined ? { url: path } : {}),
      images: [{ url: PREVIEW.path, width: PREVIEW.width, height: PREVIEW.height, alt: PREVIEW.alt, type: 'image/png' }],
    },
    twitter: { card: 'summary_large_image', title: shown, description, images: [{ url: PREVIEW.path, alt: PREVIEW.alt }] },
    ...(hidden ? { robots: { index: false, follow: true } } : {}),
  };
}
