'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { HEADER_CTA, HEADER_LINKS, SKIP_LABEL, isCurrent } from '../site/chrome.ts';
import { startHeader } from '../site/header-scene.ts';
import { NetworkStatus } from './NetworkStatus.tsx';
import { Wordmark } from './Wordmark.tsx';

/**
 * The site's header. At the top of a page it is the full header: the wordmark, the links and the main button. Scrolling down turns it, in one continuous morph, into a
 * small floating pill (the same wordmark, scaled down, and the main button); scrolling back up brings the full header back; keyboard focus in the header opens it too, so that Tab reaches the links. On a narrow screen the pill is the header all the
 * time, with a menu button that opens a full-screen sheet of the links. Without a script it is the full header (wide) or the pill (narrow), complete and still.
 */
export function SiteHeader() {
  const pathname = usePathname();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => (ref.current === null ? undefined : startHeader(ref.current)), []);
  return (
    <>
      <a className="skip-link" href="#main">
        {SKIP_LABEL}
      </a>
      <header className="site-header" ref={ref}>
        <div className="hdr-bar">
          <a className="hdr-brand" href="/" {...(isCurrent(HEADER_LINKS[0]!, pathname) ? { 'aria-current': 'page' as const } : {})}>
            <Wordmark size="header" />
          </a>
          <nav className="hdr-nav" aria-label="Main">
            <ul>
              {HEADER_LINKS.map((link) => (
                <li key={link.href}>
                  <a href={link.href} {...(isCurrent(link, pathname) ? { 'aria-current': 'page' as const } : {})}>
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <div className="hdr-actions">
            <div className="hdr-net">
              <NetworkStatus where="header" />
            </div>
            <a className="button primary hdr-cta" href={HEADER_CTA.href}>
              {HEADER_CTA.label}
            </a>
            <button type="button" className="hdr-menu-btn" aria-label="Open menu" aria-expanded="false" aria-controls="menu-sheet" data-menu-open="">
              <span className="hdr-menu-bars" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>
      <div className="menu-sheet" id="menu-sheet" role="dialog" aria-modal="true" aria-label="Menu" tabIndex={-1} hidden>
        <div className="menu-top">
          <a className="menu-brand" href="/">
            <Wordmark size="header" />
          </a>
          <button type="button" className="menu-close" aria-label="Close menu" data-menu-close="">
            <span className="menu-x" aria-hidden="true" />
          </button>
        </div>
        <nav aria-label="Menu">
          <ul className="menu-list">
            {HEADER_LINKS.map((link) => (
              <li key={link.href}>
                <a href={link.href} {...(isCurrent(link, pathname) ? { 'aria-current': 'page' as const } : {})}>
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="menu-net">
          <NetworkStatus where="sheet" />
        </div>
        <a className="button primary menu-cta" href={HEADER_CTA.href}>
          {HEADER_CTA.label}
        </a>
      </div>
    </>
  );
}
