import { CLOSING } from '../landing/closing.ts';
import { ClosingController } from './ClosingController.tsx';
import { Marked } from './Trust.tsx';

/**
 * The closing section: a heading with one key word on the block, one sentence, the watcher (our bot's figure, drawn in squares, decorative) above the main button, a quiet
 * link, and a ring of ledger squares in orbit round all of it (an empty decorative box that the script fills). Without a script it is the heading, the sentence, the
 * button and the link, complete and still.
 */
export function Closing() {
  return (
    <section className="closing" id="closing" aria-labelledby="closing-title">
      <div className="closing-orbit" aria-hidden="true" data-closing-orbit="" />
      <div className="closing-inner">
        <p className="closing-label" data-closing-part="">
          {CLOSING.label}
        </p>
        <h2 className="closing-heading" id="closing-title">
          <Marked parts={CLOSING.headingParts} />
        </h2>
        <p className="closing-sentence" data-closing-part="">
          {CLOSING.sentence}
        </p>
        <div className="closing-watcher" aria-hidden="true" data-closing-watcher="" data-closing-part="">
          <span className="watcher-head">
            <span className="watcher-eye">
              <span className="watcher-pupil" />
            </span>
            <span className="watcher-eye">
              <span className="watcher-pupil" />
            </span>
            <span className="watcher-antenna">
              <span className="watcher-window" />
            </span>
          </span>
          <span className="watcher-body" />
        </div>
        <p className="closing-actions" data-closing-part="">
          <a className="button primary" href={CLOSING.primary.href} data-magnetic="">
            <span className="button-label" data-magnetic-label="">
              {CLOSING.primary.text}
            </span>
          </a>
          <a className="quiet-link" href={CLOSING.quiet.href}>
            {CLOSING.quiet.text}
          </a>
        </p>
      </div>
      <ClosingController />
    </section>
  );
}
