import { FAQ, faqCount, indexText } from '../landing/faq.ts';
import { FaqController } from './FaqController.tsx';
import { Marked } from './Trust.tsx';

/**
 * The FAQ: a count chip beside the label, the heading with its one key word on the block, one sentence, and the questions as an accordion. Each question is a native
 * details element with its summary, so it opens and closes with the keyboard and a screen reader and without a script, and every answer is in the page whether or not it
 * is open. The controller (client side) only adds the smooth height and opacity, the plus that turns into a minus, and the reveal on entry.
 */
export function Faq() {
  return (
    <section className="faq" id="faq" aria-labelledby="faq-title">
      <div className="faq-inner">
        <p className="faq-label">
          <span className="faq-chip" aria-hidden="true">
            {faqCount()}
          </span>
          {FAQ.label}
        </p>
        <div className="faq-grid">
          <div className="faq-head">
            <h2 id="faq-title">
              <Marked parts={FAQ.headingParts} />
            </h2>
            <p className="faq-intro">{FAQ.intro}</p>
          </div>
          <div className="faq-list">
            {FAQ.items.map((item, i) => (
              <details className="faq-item" key={item.id} id={`faq-${item.id}`} data-faq-item="">
                <summary className="faq-summary">
                  <span className="faq-index" aria-hidden="true">
                    {indexText(i)}
                  </span>
                  <span className="faq-q">{item.question}</span>
                  <span className="faq-icon" aria-hidden="true" />
                </summary>
                <div className="faq-body">
                  <div className="faq-body-in">
                    <p className="faq-a">{item.answer}</p>
                    {item.wry !== undefined && <p className="faq-wry">{item.wry}</p>}
                  </div>
                </div>
              </details>
            ))}
          </div>
        </div>
      </div>
      <FaqController />
    </section>
  );
}
