import type { ReactNode } from 'react';
import { SiteFooter } from '../components/SiteFooter.tsx';
import { SiteHeader } from '../components/SiteHeader.tsx';
import { fontClasses } from './fonts.ts';
import './tokens.css';
import './base.css';
import './chrome.css';
import './mark.css';

export const metadata = { title: 'Astro la Vista', description: 'A testnet passkey wallet on Stellar whose lending position is pulled out by a public bot when the pool raises an alarm.' };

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
