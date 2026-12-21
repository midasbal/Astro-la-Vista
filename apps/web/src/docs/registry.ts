// The docs: every page in the order of the sidebar, the groups, and the helpers the pages and the search use. The pages are built from the committed rescue record, so they are
// made by `buildDocs(record)`; the web app calls `docs()` once (docs-data.ts) and the tests build them from the file.
import type { PublicReplay } from '@astro/chain/replay';
import { buildFigures } from './figures.ts';
import type { Figures } from './figures.ts';
import { alarms, practice, rescue } from './pages/alarms.ts';
import { fees, passkeys, safety, whatsNext } from './pages/more.ts';
import { introduction, protection, quickstart } from './pages/start.ts';
import { architecture, contracts } from './pages/dev-build.ts';
import { exitRuleInCode, verification } from './pages/dev-rule.ts';
import { runSender, security } from './pages/dev-run.ts';
import type { DocsPage, SearchEntry } from './types.ts';
import { plainText } from './inline.ts';
import { DEV } from './dev-source.ts';

export const GROUPS = { user: 'User Docs', developer: 'Developer Docs' } as const;

export function buildDocs(record: PublicReplay): { pages: DocsPage[]; figures: Figures } {
  const figures = buildFigures(record);
  const pages = [
    introduction(figures), quickstart(), protection(figures), alarms(figures), rescue(figures), practice(), passkeys(), fees(), safety(figures), whatsNext(),
    architecture(), contracts(), exitRuleInCode(), verification(), runSender(), security(),
  ];
  return { pages, figures };
}

export const findPage = (pages: readonly DocsPage[], slug: string): DocsPage | undefined => pages.find((p) => p.slug === slug);
export const pathOf = (slug: string): string => (slug === 'introduction' ? '/docs' : `/docs/${slug}`);

export function neighbours(pages: readonly DocsPage[], slug: string): { prev: DocsPage | undefined; next: DocsPage | undefined } {
  const at = pages.findIndex((p) => p.slug === slug);
  return { prev: at > 0 ? pages[at - 1] : undefined, next: at >= 0 ? pages[at + 1] : undefined };
}

/** The text of a block, as words without markup, for the search. */
function blockText(block: DocsPage['sections'][number]['blocks'][number]): string {
  switch (block.kind) {
    case 'p':
      return plainText(block.text);
    case 'list':
      return block.items.map(plainText).join(' ');
    case 'steps':
      return block.items.map((i) => `${i.title} ${plainText(i.text)}`).join(' ');
    case 'callout':
      return `${block.title} ${plainText(block.text)}`;
    case 'stats':
      return block.items.map((i) => `${i.label} ${i.value} ${i.unit ?? ''} ${i.note ?? ''}`).join(' ');
    case 'code':
      return `${block.label} ${block.code}`;
    case 'records':
      return block.items.map((i) => `${i.title} ${i.tag ?? ''} ${plainText(i.text ?? '')} ${(i.fields ?? []).map((x) => `${x.label} ${plainText(x.value)}`).join(' ')}`).join(' ');
    case 'cards':
      return block.items.map((i) => `${i.title} ${i.text}`).join(' ');
    case 'source':
      return `${plainText(block.note ?? '')} ${DEV.excerpts[block.id]?.file ?? ''} ${(DEV.excerpts[block.id]?.lines ?? []).join(' ').replace(/[*\][()]+/g, ' ')}`;
    case 'diagram':
      return block.caption;
    case 'tracks':
      return block.items.map((t) => `${t.title} ${t.lead} ${t.points.map((p) => `${p.title} ${p.text}`).join(' ')}`).join(' ');
  }
}

/** The search index: one entry for each page (its title, lead and description) and one for each of its sections (the section's title and words). */
export function searchIndex(pages: readonly DocsPage[]): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const page of pages) {
    out.push({ path: page.path, page: page.nav, heading: page.heading.text, text: `${page.lead} ${page.description}` });
    for (const section of page.sections) out.push({ path: `${page.path}#${section.id}`, page: page.nav, heading: section.title, text: section.blocks.map(blockText).join(' ').replace(/\s+/g, ' ').trim() });
  }
  return out;
}
