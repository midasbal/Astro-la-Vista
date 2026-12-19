import { FOOTER, commitOf } from '../site/chrome.ts';
import { FooterLive } from './FooterLive.tsx';
import { appConfig } from '../lib/config.ts';
import { Wordmark } from './Wordmark.tsx';

/**
 * The site's footer, on every page: a closing statement with a live line (the test network's newest ledger and the bot's last recorded look), four columns of links (only to pages and sections that exist), a fine rule, one line of
 * small print with the build's short commit (a link to it, when the build has one), and the wordmark across the bottom edge (decorative). One full-bleed colour field.
 */
export function SiteFooter() {
  const commit = commitOf(appConfig.build.commit);
  return (
    <footer className="site-footer">
      <div className="foot-inner">
        <div className="foot-top">
          <div className="foot-lead">
            <p className="foot-statement">{FOOTER.statement}</p>
            <p className="foot-sentence">{FOOTER.sentence}</p>
            <FooterLive />
          </div>
          <nav className="foot-cols" aria-label="Footer">
            {FOOTER.columns.map((col) => (
              <div className="foot-col" key={col.label}>
                <p className="foot-label" id={`foot-${col.label.toLowerCase()}`}>
                  {col.label}
                </p>
                <ul aria-labelledby={`foot-${col.label.toLowerCase()}`}>
                  {col.links.map((link) => (
                    <li key={link.href}>
                      <a href={link.href} {...(link.external === true ? { rel: 'noopener noreferrer', target: '_blank' } : {})}>
                        {link.label}
                      </a>
                    </li>
                  ))}
                  {(col.plain ?? []).map((name) => (
                    <li key={name} className="foot-plain">
                      {name}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <hr className="foot-rule" />
        <div className="foot-base">
          <p className="foot-fine">{FOOTER.fine}</p>
          <p className="foot-build">
            Test network
            {commit !== undefined && (
              <>
                <span className="foot-sep" aria-hidden="true" />
                <a className="foot-commit" href={commit.url} rel="noopener noreferrer" target="_blank">
                  build {commit.short}
                </a>
              </>
            )}
          </p>
        </div>
      </div>
      <div className="foot-mark" aria-hidden="true" data-top-dock="">
        <Wordmark size="giant" />
      </div>
    </footer>
  );
}
