import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SITE_NAME, siteBase } from '../lib/meta.ts';
import { SiteFooter } from '../components/SiteFooter.tsx';
import { SiteHeader } from '../components/SiteHeader.tsx';
import { fontClasses } from './fonts.ts';
import './tokens.css';
import './base.css';
import './chrome.css';
import './mark.css';

export const metadata: Metadata = {
  metadataBase: siteBase(),
  title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
  description: "A passkey wallet on Stellar's test network whose lending position is pulled out by a public bot when the pool raises an alarm.",
  applicationName: SITE_NAME,
};

// Every page is rendered per request so that the content security policy can carry a fresh nonce.
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontClasses}>
      <body>
        <SiteHeader />
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
