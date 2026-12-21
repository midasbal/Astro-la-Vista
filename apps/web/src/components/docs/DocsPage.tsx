import { BackToTop } from '../BackToTop.tsx';
import { Marked } from '../Trust.tsx';
import { COMING_DEVELOPER_DOCS, GROUPS, neighbours } from '../../docs/registry.ts';
import type { Figures } from '../../docs/figures.ts';
import type { DocsPage as Page } from '../../docs/types.ts';
import '../../app/app.css';
import '../../app/docs/docs.css';
import { Blocks } from './Blocks.tsx';
import { DocsController } from './DocsController.tsx';

/**
 * A docs page: the sidebar with its two groups, the page (label, one h1, lead, sections, related cards, previous and next), and the "On this page" rail. The sidebar is plain links:
 * with no script it is in the flow above the page. The controller (DocsController) adds the phone menu as a sheet, the search and the rail's highlight.
 */
export function DocsPage({ page, pages, figures }: { page: Page; pages: readonly Page[]; figures: Figures }) {
  const { prev, next } = neighbours(pages, page.slug);
  const related = page.related.flatMap((slug) => pages.filter((p) => p.slug === slug));
  return (
    <>
      <div className="docs" data-docs="">
        <div className="docs-bar">
          <button type="button" className="docs-menu-btn" aria-controls="docs-nav" aria-expanded="false" data-docs-menu="">
            <i aria-hidden="true" />
            Docs menu
          </button>
          <button type="button" className="docs-search-btn docs-search-compact" data-docs-search-open="">
            Search
          </button>
        </div>
        <aside className="docs-side" id="docs-nav" data-docs-side="" aria-label="Docs menu">
          <div className="docs-side-top">
            <button type="button" className="docs-close" data-docs-menu-close="">
              Close
            </button>
          </div>
          <button type="button" className="docs-search-btn" data-docs-search-open="" aria-keyshortcuts="Control+K Meta+K">
            <span>Search the docs</span>
            <kbd aria-hidden="true">Ctrl K</kbd>
          </button>
          <nav aria-label="Docs">
            <p className="docs-group" id="docs-group-user">
              {GROUPS.user}
            </p>
            <ul aria-labelledby="docs-group-user">
              {pages.map((p) => (
                <li key={p.slug}>
                  <a href={p.path} {...(p.slug === page.slug ? { 'aria-current': 'page' as const } : {})}>
                    {p.nav}
                  </a>
                </li>
              ))}
            </ul>
            <p className="docs-group" id="docs-group-dev">
              {GROUPS.developer} <span className="docs-soon">Coming</span>
            </p>
            <ul aria-labelledby="docs-group-dev" className="docs-coming">
              {COMING_DEVELOPER_DOCS.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </nav>
        </aside>
        <main id="main" className="docs-main">
          <header className="dc-open">
            <p className="ap-label">{page.label}</p>
            <h1 className="dc-title">
              <Marked parts={page.heading} />
            </h1>
            <p className="dc-lead">{page.lead}</p>
          </header>
          {page.sections.map((section) => (
            <section className="dc-section" id={section.id} aria-labelledby={`${section.id}-title`} key={section.id}>
              <h2 className="dc-h2" id={`${section.id}-title`}>
                {section.title}
                <a className="dc-anchor" href={`#${section.id}`} aria-label={`Link to this section: ${section.title}`}>
                  #
                </a>
              </h2>
              <Blocks blocks={section.blocks} figures={figures} />
            </section>
          ))}
          {related.length > 0 && (
            <section className="dc-section dc-related" aria-labelledby="related-title">
              <h2 className="dc-h2" id="related-title">
                Keep reading
              </h2>
              <Blocks blocks={[{ kind: 'cards', items: related.map((p) => ({ title: p.nav, text: p.description, href: p.path })) }]} figures={figures} />
            </section>
          )}
          <nav className="dc-pager" aria-label="Previous and next page">
            {prev !== undefined ? (
              <a href={prev.path} rel="prev" data-dir="prev">
                <span className="dc-pager-label">Previous</span>
                <span className="dc-pager-name">{prev.nav}</span>
              </a>
            ) : (
              <span />
            )}
            {next !== undefined ? (
              <a href={next.path} rel="next" data-dir="next">
                <span className="dc-pager-label">Next</span>
                <span className="dc-pager-name">{next.nav}</span>
              </a>
            ) : (
              <span />
            )}
          </nav>
        </main>
        <nav className="docs-toc" aria-label="On this page" data-docs-toc="">
          <p className="docs-toc-label">On this page</p>
          <ol>
            {page.sections.map((section) => (
              <li key={section.id}>
                <a href={`#${section.id}`} data-docs-toc-link={section.id}>
                  {section.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>
        <div className="docs-search" id="docs-search" data-docs-search="" hidden>
          <div className="docs-search-panel" role="dialog" aria-modal="true" aria-label="Search the docs">
            <div className="docs-search-head">
              <input type="search" className="docs-search-input" placeholder="Search the docs" aria-label="Search the docs" role="combobox" aria-expanded="false" aria-controls="docs-search-list" aria-autocomplete="list" autoComplete="off" spellCheck={false} data-docs-search-input="" />
              <button type="button" className="docs-close" data-docs-search-close="">
                Close
              </button>
            </div>
            <ul className="docs-search-list" id="docs-search-list" role="listbox" aria-label="Results" data-docs-search-list="" />
            <p className="docs-search-status" role="status" data-docs-search-status="">
              Type to search. Arrow keys choose, Enter opens, Escape closes.
            </p>
          </div>
        </div>
      </div>
      <DocsController />
      <BackToTop />
    </>
  );
}
