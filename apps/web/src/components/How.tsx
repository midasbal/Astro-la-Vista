import { HOW } from '../landing/how.ts';
import { indexText } from '../landing/trust.ts';
import { HowController } from './HowController.tsx';
import { Scene } from './HowScenes.tsx';
import { Marked } from './Trust.tsx';

/**
 * "How it works": the visitor's path in four steps, each with a small looping scene made of squares. It is ordinary text in reading order and complete without
 * script (the scenes then show their last frame); the controller (client side) only moves it in as it is scrolled into view and runs a scene's loop while that
 * scene is on screen.
 */
export function How() {
  return (
    <section className="how" id="how" aria-labelledby="how-title">
      <div className="how-inner">
        <p className="how-label">{HOW.label}</p>
        <div className="how-head">
          <h2 id="how-title">
            <Marked parts={HOW.headingParts} />
          </h2>
          <p className="how-intro">{HOW.intro}</p>
        </div>
        <ol className="how-steps" data-how-steps="">
          {HOW.steps.map((step, i) => (
            <li key={step.id} className="how-step" data-how-step="" data-scene={step.id}>
              <div className="how-art" data-how-art="" data-scene={step.id} aria-hidden="true">
                <Scene id={step.id} />
              </div>
              <div className="how-head-row">
                <span className="how-index" data-how-index="">
                  {indexText(i)}
                </span>
                <i className="how-rule" data-how-rule="" aria-hidden="true" />
              </div>
              <h3 data-how-title="">{step.title}</h3>
              <p data-how-text="">{step.text}</p>
            </li>
          ))}
        </ol>
        <p className="how-actions" data-how-actions="">
          <a className="button primary" href={HOW.primary.href}>
            {HOW.primary.text}
          </a>
          <a className="quiet-link" href={HOW.quiet.href}>
            {HOW.quiet.text}
          </a>
        </p>
      </div>
      <HowController />
    </section>
  );
}
