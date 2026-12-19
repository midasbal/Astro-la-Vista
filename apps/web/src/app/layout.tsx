import type { ReactNode } from 'react';
import { Wordmark } from '../components/Wordmark.tsx';
import { fontClasses } from './fonts.ts';
import './tokens.css';
import './base.css';

export const metadata = { title: 'Astro la Vista', description: 'A testnet passkey wallet on Stellar whose lending position is pulled out by a public bot when the pool raises an alarm.' };

// Every page is rendered per request so that the content security policy can carry a fresh nonce.
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontClasses}>
      <body>
        <header className="site-header">
          <a href="/" className="brand">
            <Wordmark size="header" />
          </a>
          <nav aria-label="Main">
            <a href="/w">Wallet</a>
            <a href="/gate">Passkey gate</a>
            <a href="/replay">Replay</a>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
