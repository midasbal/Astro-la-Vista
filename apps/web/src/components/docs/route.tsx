// One docs page as a route: the route files under app/docs hold one line each, so every page has an address of its own and an address that is no page is the router's plain 404.
import type { Metadata } from 'next';
import { DOCS } from '../../docs/docs-data.ts';
import { findPage } from '../../docs/registry.ts';
import { pageMeta } from '../../lib/meta.ts';
import { DocsPage } from './DocsPage.tsx';

function pageOf(slug: string) {
  const page = findPage(DOCS.pages, slug);
  if (page === undefined) throw new Error(`The docs have no page "${slug}".`);
  return page;
}

export function docsMetadata(slug: string): Metadata {
  const page = pageOf(slug);
  return pageMeta({ title: page.slug === 'introduction' ? 'Docs' : `${page.nav} · Docs`, description: page.description, path: page.path });
}

export function DocsRoute({ slug }: { slug: string }) {
  return <DocsPage page={pageOf(slug)} pages={DOCS.pages} figures={DOCS.figures} />;
}
