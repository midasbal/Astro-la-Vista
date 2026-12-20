import { FOOTER, commitOf } from '../site/chrome.ts';
import { SEAM_HEIGHT, SEAM_TILE, seamSquares } from '../site/seam.ts';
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
    <>
    <div className="seam" aria-hidden="true">
      <svg className="seam-svg" width="100%" height={SEAM_HEIGHT} focusable="false">
        <defs>
          <pattern id="seam-tile" width={SEAM_TILE} height={SEAM_HEIGHT} patternUnits="userSpaceOnUse">
            {seamSquares().map((s) => (
              <rect key={`${s.x}-${s.y}`} className="seam-sq" x={s.x} y={s.y} width="20" height="20" />
            ))}
          </pattern>
        </defs>
        <rect width="100%" height={SEAM_HEIGHT} fill="url(#seam-tile)" />
      </svg>
    </div>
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
        <div className="foot-base" data-top-dock="">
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
      <div className="foot-mark" aria-hidden="true">
        <Wordmark size="giant" />
      </div>
    </footer>
    </>
  );
}
