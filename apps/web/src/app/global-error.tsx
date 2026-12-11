'use client';

export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <main>
          <h1>Something went wrong</h1>
          <p>The page failed to load. Nothing was sent to any chain.</p>
          <button onClick={reset}>Try again</button>
        </main>
      </body>
    </html>
  );
}
