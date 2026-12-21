import { Entry, Stats } from '../app/kit.tsx';
import type { Block } from '../../docs/types.ts';
import type { Figures } from '../../docs/figures.ts';
import { CopyButton } from './CopyButton.tsx';
import { Inline } from './Inline.tsx';
import { Source } from './Source.tsx';
import { Diagram } from './Visuals.tsx';

/** One block of a docs page as elements. A text is data with the small markup of docs/inline.ts: never HTML, so nothing here can carry a script or a style. */
export function Blocks({ blocks, figures }: { blocks: readonly Block[]; figures: Figures }) {
  return (
    <>
      {blocks.map((block, i) => {
        switch (block.kind) {
          case 'p':
            return (
              <p className="dc-p" key={i}>
                <Inline text={block.text} />
              </p>
            );
          case 'list':
            return (
              <ul className="ap-list dc-list" key={i}>
                {block.items.map((item, j) => (
                  <li key={j}>
                    <Inline text={item} />
                  </li>
                ))}
              </ul>
            );
          case 'steps':
            return (
              <ol className="dc-steps" key={i}>
                {block.items.map((item, j) => (
                  <li key={j}>
                    <i className="dc-step-n" aria-hidden="true">
                      {j + 1}
                    </i>
                    <div>
                      <p className="dc-step-title">{item.title}</p>
                      <p className="dc-step-text">
                        <Inline text={item.text} />
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            );
          case 'callout':
            return (
              <div className="dc-callout" data-tone={block.tone} role="note" key={i}>
                <p className="dc-callout-title">
                  <i aria-hidden="true" />
                  {block.title}
                </p>
                <p className="dc-callout-text">
                  <Inline text={block.text} />
                </p>
              </div>
            );
          case 'stats':
            return (
              <Stats
                key={i}
                stats={block.items.map((s, j) => ({ id: `${i}-${j}`, label: s.label, value: s.value, ...(s.unit !== undefined ? { unit: s.unit } : {}), state: s.tone ?? 'none', text: s.note ?? '' }))}
              />
            );
          case 'code':
            return (
              <div className="dc-code" key={i}>
                <div className="dc-code-bar">
                  <span>{block.label}</span>
                  <CopyButton text={block.code} label={block.label} />
                </div>
                <pre tabIndex={0}>
                  <code>{block.code}</code>
                </pre>
              </div>
            );
          case 'records':
            return (
              <ol className="ap-entries dc-records" key={i}>
                {block.items.map((item) => (
                  <Entry
                    key={item.title}
                    tone={item.tone ?? 'none'}
                    title={item.title}
                    {...(item.tag !== undefined ? { tag: item.tag } : {})}
                    {...(item.text !== undefined ? { text: <Inline text={item.text} /> } : {})}
                    fields={(item.fields ?? []).map((field) => ({ label: field.label, value: <Inline text={field.value} /> }))}
                  />
                ))}
              </ol>
            );
          case 'cards':
            return (
              <nav className="dc-cards" aria-label="Related pages" key={i}>
                {block.items.map((card) => (
                  <a className="dc-card" href={card.href} key={card.href}>
                    <span className="dc-card-title">{card.title}</span>
                    <span className="dc-card-text">{card.text}</span>
                  </a>
                ))}
              </nav>
            );
          case 'source':
            return <Source key={i} id={block.id} note={block.note} />;
          case 'diagram':
            return <Diagram key={i} id={block.id} caption={block.caption} figures={figures} />;
          case 'tracks':
            return (
              <div className="dc-tracks" key={i}>
                {block.items.map((track, j) => (
                  <section className="dc-track" key={track.title} aria-label={track.title}>
                    <p className="dc-track-n" aria-hidden="true">
                      {String(j + 1).padStart(2, '0')}
                    </p>
                    <h3 className="dc-track-title">{track.title}</h3>
                    <p className="dc-track-lead">{track.lead}</p>
                    <ul>
                      {track.points.map((point) => (
                        <li key={point.title}>
                          <span className="dc-point-title">{point.title}</span>
                          <span className="dc-point-text">{point.text}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            );
        }
      })}
    </>
  );
}
