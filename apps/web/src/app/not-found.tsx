import { BackToTop } from '../components/BackToTop.tsx';
import { Opening } from '../components/app/kit.tsx';
import { NOT_FOUND } from '../landing/not-found.ts';
import './app.css';
import { pageMeta } from '../lib/meta.ts';

export const metadata = pageMeta({ title: 'Page not found', description: 'There is no page at this address. The places that exist: home, the app, check a wallet, the recorded rescue.' });

/** A field of squares with one missing: the address that leads nowhere. Decoration only, hidden from screen readers. */
const FIELD = 14;
const GAP = 8;

export default function NotFound() {
  return (
    <>
      <main id="main" className="ap-page">
        <Opening label={NOT_FOUND.label} heading={NOT_FOUND.heading} lead={NOT_FOUND.lead} />
        <div className="ap-gapfield" aria-hidden="true">
          {Array.from({ length: FIELD }, (_, i) => (
            <i key={i} className="ap-gapsq" {...(i === GAP ? { 'data-gap': '' } : {})} />
          ))}
        </div>
        <nav className="ap-links" aria-label="Where to go">
          {NOT_FOUND.ways.map((way) => (
            <a key={way.href} href={way.href}>
              {way.label}
            </a>
          ))}
        </nav>
      </main>
      <BackToTop />
    </>
  );
}
