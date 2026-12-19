'use client';

import { fontClasses } from './fonts.ts';
import './tokens.css';
import './base.css';

// This page replaces the whole layout, so it brings its own faces and styles.
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en" className={fontClasses}>
      <body>
        <main>
          <h1>Something went wrong</h1>
          <p>The page failed to load. Nothing was sent to any chain.</p>
          <button className="primary" onClick={reset}>Try again</button>
        </main>
      </body>
    </html>
  );
}
