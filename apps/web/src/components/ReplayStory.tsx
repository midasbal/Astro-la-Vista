import { layoutScene, staticState } from '../landing/replay-math.ts';
import type { Layout } from '../landing/replay-math.ts';
import type { Story } from '../landing/story.ts';
import { ReplayController } from './ReplayController.tsx';

/** The size the timeline is drawn at in the served page (and with no script): the script redraws it at the size it is shown at. */
const WIDTH = 420;
const HEIGHT = 240;
const r = (n: number): number => Math.round(n * 100) / 100;

/** The timeline as the server draws it: the whole row of ledgers, every label and every bar, nothing dimmed. */
function Timeline({ story, layout }: { story: Story; layout: Layout }) {
  const tl = story.timeline;
  return (
    <svg className="timeline" viewBox={`0 0 ${layout.width} ${layout.height}`} preserveAspectRatio="xMidYMid meet" focusable="false" data-timeline="">
      <g data-row="" opacity={r(layout.rowOpacity)}>
        {layout.squares.map((box, i) => {
          const ledger = tl.first + i;
          const kind = ledger === tl.windowLedger ? ' is-window' : ledger === tl.alarmLedger ? ' is-alarm' : '';
          return <rect key={ledger} className={`tl-sq${kind}`} data-sq="" x={r(box.x)} y={r(box.y)} width={r(box.size)} height={r(box.size)} opacity={r(box.opacity)} />;
        })}
        {tl.markers.map((m, i) => {
          const box = layout.labels[i];
          if (box === undefined) return null;
          return (
            <g key={m.id} data-label="" opacity={r(box.opacity)}>
              <line className="tl-leader" data-leader="" x1={r(box.leaderX)} x2={r(box.leaderX)} y1={r(box.leaderTop)} y2={r(box.leaderBottom)} />
              <text className={`tl-name${m.accent ? ' is-accent' : ''}`} data-name="" x={r(box.x)} y={r(box.y + layout.fontSize)} textAnchor="middle" fontSize={layout.fontSize}>
                {m.name}
              </text>
              <text className="tl-num" data-num="" x={r(box.x)} y={r(box.y + layout.fontSize * 2.3)} textAnchor="middle" fontSize={layout.fontSize}>
                {m.number}
              </text>
            </g>
          );
        })}
      </g>
      {tl.spans.map((sp, i) => {
        const box = layout.spans[i];
        if (box === undefined) return null;
        return (
          <g key={sp.id} data-span="" opacity={r(box.opacity)}>
            <line className="tl-span" data-span-line="" x1={r(box.x1)} x2={r(box.x2)} y1={r(box.lineY)} y2={r(box.lineY)} />
            <text className="tl-name" data-span-text="" x={r(box.textX)} y={r(box.textY)} textAnchor="middle" fontSize={layout.fontSize}>
              {sp.text}
            </text>
          </g>
        );
      })}
      {tl.kept.map((bar, row) => {
        const box = layout.bars[row];
        if (box === undefined) return null;
        return (
          <g key={bar.name} data-bar="" opacity={r(box.opacity)}>
            <text className="tl-name" data-bar-name="" x={r(box.labelX)} y={r(box.labelY)} fontSize={layout.fontSize}>
              {bar.name}
            </text>
            {box.squares.map((sq, i) => (
              <rect key={i} className={i < bar.filled ? 'kp-full' : 'kp-empty'} data-kp="" x={r(sq.x)} y={r(sq.y)} width={r(sq.size)} height={r(sq.size)} />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * The landing's replay section: six steps of the recorded rescue as text, and a timeline of the attack's ledgers drawn from squares beside or above it.
 * The steps are real text in the page, in order, at all times; the picture is for the eye only and holds no fact the text does not. The controller
 * (client side) may pin the section and move the picture with the scroll; without it, with reduced motion, or on a screen it does not fit, the section
 * is the six steps in a list and the whole timeline drawn once, labels and all.
 */
export function ReplayStory({ story }: { story: Story }) {
  const layout = layoutScene(story.timeline, staticState(story.timeline, story.steps.length), WIDTH, HEIGHT);
  const last = story.steps.length - 1;
  return (
    <section className="story" aria-labelledby="story-label">
      <div className="replay-scene" id="replay-scene" data-replay="off">
        <div className="replay-stage">
          <div className="replay-grid">
            <header className="story-head">
              <h2 className="story-label" id="story-label">
                {story.label}
              </h2>
              <p className="story-sub">{story.sub}</p>
              <p className="story-ticks" aria-hidden="true">
                {story.steps.map((step) => (
                  <i key={step.id} className="story-tick" data-tick="" />
                ))}
              </p>
            </header>
            <ol className="story-steps">
              {story.steps.map((step, i) => (
                <li key={step.id} className="story-step" data-step="">
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                  {i === last && (
                    <div className="story-end">
                      <p className="story-scope">{story.scope}</p>
                      <p className="story-links">
                        <a href={story.links.all.href}>{story.links.all.text}</a>
                        <a href={story.links.check.href} rel="noopener noreferrer" target="_blank">
                          {story.links.check.text}
                        </a>
                      </p>
                    </div>
                  )}
                </li>
              ))}
            </ol>
            <div className="story-visual" aria-hidden="true">
              <Timeline story={story} layout={layout} />
            </div>
          </div>
        </div>
        <ReplayController timeline={story.timeline} steps={story.steps.length} />
      </div>
    </section>
  );
}
