import type { ReactNode } from 'react';
import './globals.css';

export const metadata = { title: 'Astro la Vista', description: 'Skeleton: host check and passkey gate.' };

// Every page is rendered per request so that the content security policy can carry a fresh nonce.
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <nav>
          <a href="/">Home</a> | <a href="/w">Wallet</a> | <a href="/gate">Passkey gate</a>
        </nav>
        {children}
      </body>
    </html>
  );
}
