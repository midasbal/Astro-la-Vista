import { LIVE } from '../landing/live.ts';
import { LiveController } from './LiveController.tsx';
import { LiveFeed } from './LiveFeed.tsx';
import { Marked } from './Trust.tsx';

/**
 * The live strip: the test network's own ledgers while the visitor watches, with the recorded looks at the pool and the exits marked where they fall. The heading and the sentence are plain text in the page; the strip itself (the row
 * of ledgers and the three facts) is read from /api/board by LiveFeed in the browser, and without a script it says so. The controller only moves the section in as
 * it is scrolled into view.
 */
export function Live() {
  return (
    <section className="live" id="live" aria-labelledby="live-title">
      <div className="live-inner">
        <p className="live-label">{LIVE.label}</p>
        <div className="live-head">
          <h2 id="live-title">
            <Marked parts={LIVE.headingParts} />
          </h2>
          <p className="live-intro">{LIVE.intro}</p>
        </div>
        <LiveFeed />
        <p className="live-actions" data-live-part="">
          <a className="quiet-link" href={LIVE.link.href}>
            {LIVE.link.text}
          </a>
        </p>
      </div>
      <LiveController />
    </section>
  );
}
