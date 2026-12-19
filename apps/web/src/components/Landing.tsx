import { HERO } from '../landing/copy.ts';
import type { RevealCopy } from '../landing/facts.ts';
import type { Story } from '../landing/story.ts';
import { SceneController } from './SceneController.tsx';
import { StoryVisual } from './StoryVisual.tsx';

/** What the debug readout says until the script has filled it (it is rendered only for ?scene=debug; see notes/61 for how to remove it). */
const DEBUG_WAITING = 'scene debug (?scene=debug)\nthe script has not started: if the tab still says so, the page script did not run';

/** An empty mark at the end of a line, whose bottom edge sits on the text's baseline: the dissolve reads where to draw the outlines from it. */
const Baseline = () => <i className="baseline" aria-hidden="true" />;

/**
 * The landing scene: the hero, and the second section's heading. Both headings are ordinary text in the page, in the order they are read.
 * The controller (client side) may pin the scene and dissolve the first heading into the second as the visitor scrolls; without it, with reduced
 * motion, or on a screen it does not fit, the scene is two plain sections one after the other. When the record has no window to speak of there is no
 * second section and nothing to dissolve into.
 */
export function Landing({ reveal, story, debug = false }: { reveal: RevealCopy | undefined; story?: Story | undefined; debug?: boolean }) {
  return (
    <>
      <div className="scene" id="landing-scene" data-dissolve="off" {...(story !== undefined ? { 'data-story': '' } : {})}>
        <i className="scene-pin" data-pin="dissolve" aria-hidden="true" />
        {story !== undefined && <i className="scene-pin" data-pin="story" aria-hidden="true" />}
        <div className="scene-stage">
          <section className="hero">
            <div className="hero-inner">
              <p className="hero-label" data-fade="rest">
                {HERO.label}
              </p>
              <h1 data-dissolve-role="source">
                <span className="line">
                  {HERO.lineOne}
                  <Baseline />
                </span>{' '}
                <span className="line accent">
                  {HERO.lineTwo}
                  <Baseline />
                </span>
              </h1>
              <div className="hero-rest" data-fade="rest">
                <p className="hero-sentence">{HERO.sentence}</p>
                <p className="hero-actions">
                  <a className="button primary" href="/w" data-magnetic="">
                    <span className="button-label" data-magnetic-label="">
                      {HERO.primary}
                    </span>
                  </a>
                  <a className="quiet-link" href="/replay">
                    {HERO.quiet}
                  </a>
                </p>
                <p className="hero-note">{HERO.note}</p>
              </div>
            </div>
          </section>
          {reveal !== undefined && (
            <section className="reveal">
              <div className="reveal-inner">
                <h2 data-dissolve-role="target">
                  <span className="line">
                    {reveal.lineOne}
                    <Baseline />
                  </span>{' '}
                  <span className="line">
                    <span className="accent">{reveal.accent}</span> {reveal.lineTwo}
                    <Baseline />
                  </span>
                </h2>
                <p className="reveal-line reveal-late" data-story-intro="">
                  {reveal.line}
                </p>
                {story !== undefined && (
                  <>
                    <p className="story-label" data-story-label="">
                      {story.label}
                      <span className="story-sub">{story.sub}</span>
                    </p>
                    <ol className="story-steps">
                      {story.steps.map((step) => (
                        <li key={step.id} className="story-step" data-step="">
                          <h3>{step.title}</h3>
                          <p>{step.text}</p>
                        </li>
                      ))}
                    </ol>
                    <div className="story-end" data-story-end="">
                      <p className="story-scope">{story.scope}</p>
                      <p className="story-links">
                        <a href={story.links.all.href}>{story.links.all.text}</a>
                        <a href={story.links.check.href}>{story.links.check.text}</a>
                      </p>
                    </div>
                    <p className="story-progress" aria-hidden="true">
                      {story.steps.map((step) => (
                        <i key={step.id} className="story-tick" data-tick="" />
                      ))}
                      <span className="story-count" data-count="">
                        {`${String(1).padStart(2, '0')} / ${String(story.steps.length).padStart(2, '0')}`}
                      </span>
                    </p>
                    <div className="story-visual" aria-hidden="true">
                      <StoryVisual story={story} />
                      <canvas className="story-canvas" data-story-canvas="" aria-hidden="true" />
                    </div>
                  </>
                )}
              </div>
            </section>
          )}
          <canvas className="scene-canvas" aria-hidden="true" />
        </div>
        {reveal !== undefined && <SceneController {...(story !== undefined ? { story: { timeline: story.timeline, slots: story.slots } } : {})} />}
      </div>
    {debug && (
      <div className="scene-debug" id="scene-debug">
        <button type="button" className="scene-debug-tab" aria-expanded="false">
          debug (script not started)
        </button>
        <pre className="scene-debug-body" hidden>
          {DEBUG_WAITING}
        </pre>
      </div>
    )}
    </>
  );
}
