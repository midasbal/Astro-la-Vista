import type { ReactNode } from 'react';
import type { StatView, Tone } from '../../landing/app-types.ts';
import type { MarkedHeading } from '../../landing/trust.ts';
import { Marked } from '../Trust.tsx';

/**
 * The shared parts of the app pages (every page except the landing): the opening, the section, the state mark, the notice, the facts list and the entry. They carry no
 * data and no script, so a page can use them from the server or from the browser. The rules for using them are pinned by scripts/test/appkit.test.ts; the
 * styles are in app/app.css and use only the site's tokens.
 */
export type { Tone, StatView } from '../../landing/app-types.ts';

/** The small square that says a state. The state is always also said in words next to it: the square is the colour, not the message. */
export function Mark({ tone }: { tone: Tone }) {
  return <i className="ap-mark" data-tone={tone} aria-hidden="true" />;
}

/** The page's opening: the small label with its crimson square, the heading in the display face with at most one key word on the block, a plain lead and, if needed, small print. */
export function Opening({ label, heading, lead, small, extra }: { label: string; heading: MarkedHeading; lead: string; small?: string; extra?: ReactNode }) {
  return (
    <header className="ap-open">
      <p className="ap-label">{label}</p>
      <h1 className="ap-title">
        <Marked parts={heading} />
      </h1>
      <p className="ap-lead">{lead}</p>
      {small !== undefined && <p className="ap-small">{small}</p>}
      {extra}
    </header>
  );
}

/** A section of a page: the label and the title and an optional plain line on the left (above, on a phone), the content on the right. One rhythm between sections. */
export function Section({ id, label, title, lead, children }: { id: string; label: string; title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <section className="ap-section" id={id} aria-labelledby={`${id}-title`}>
      <header className="ap-section-head">
        <p className="ap-label">{label}</p>
        <h2 className="ap-section-title" id={`${id}-title`}>
          {title}
        </h2>
        {lead !== undefined && <p className="ap-section-lead">{lead}</p>}
      </header>
      <div className="ap-section-body">{children}</div>
    </section>
  );
}

/** A notice: read only, a warning or an error. An alert is said at once to a screen reader; the others are read in their place. */
export function Notice({ tone, alert = false, children }: { tone: 'warning' | 'error' | 'readonly'; alert?: boolean; children: ReactNode }) {
  return (
    <div className="ap-notice" data-notice={tone} {...(alert ? { role: 'alert' as const } : {})}>
      {children}
    </div>
  );
}

/** Labelled values as one list: the label small in the number face, the value beside it (below it on a phone). `mono` sets a value in the number face. */
export function Facts({ rows }: { rows: readonly { label: string; value: ReactNode; mono?: boolean }[] }) {
  return (
    <dl className="ap-facts">
      {rows.map((row) => (
        <div className="ap-fact" key={row.label}>
          <dt>{row.label}</dt>
          <dd {...(row.mono === true ? { 'data-mono': '' } : {})}>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A line of a state: a mark, a short label, the sentence and the state's word in the number face. */
export function Row({ tone, label, tag, children }: { tone: Tone; label?: string; tag?: string; children: ReactNode }) {
  return (
    <li className="ap-row" data-tone={tone}>
      <Mark tone={tone} />
      <span className="ap-row-body">
        {label !== undefined && <span className="ap-row-label">{label}</span>}
        <span className="ap-row-text">{children}</span>
      </span>
      {tag !== undefined && <span className="ap-row-tag">{tag}</span>}
    </li>
  );
}

/** One record of a list (an exit, a wallet): a heading line with its state, a sentence, and labelled values that stack on a phone. Never a squeezed table. */
export function Entry({ tone, title, tag, text, fields, children, level = 3 }: { tone: Tone; title: string; tag?: string; text?: ReactNode; fields: readonly { label: string; value: ReactNode; mono?: boolean }[]; children?: ReactNode; level?: 3 | 4 }) {
  const Heading = level === 3 ? 'h3' : 'h4';
  return (
    <li className="ap-entry" data-tone={tone}>
      <div className="ap-entry-head">
        <Mark tone={tone} />
        <Heading className="ap-entry-title">{title}</Heading>
        {tag !== undefined && <span className="ap-row-tag">{tag}</span>}
      </div>
      {text !== undefined && <p className="ap-entry-text">{text}</p>}
      <Facts rows={fields} />
      {children}
    </li>
  );
}

/** The sentence that answers the page's question, in large type, with its mark. `tight` leaves room for a line of plain words right under it. */
export function Verdict({ tone, tight = false, children }: { tone: Tone; tight?: boolean; children: ReactNode }) {
  return (
    <p className={tight ? 'ap-verdict ap-verdict-tight' : 'ap-verdict'} data-tone={tone} aria-live="polite">
      <Mark tone={tone} />
      <span>{children}</span>
    </p>
  );
}

/** The figures of a summary, on one oxblood surface: two on a phone's width up, four from a desktop's. */
export function Stats({ stats }: { stats: readonly StatView[] }) {
  return (
    <dl className="ap-stats">
      {stats.map((stat) => (
        <div className="ap-stat" data-tone={stat.state} key={stat.id}>
          <dt>{stat.label}</dt>
          <dd>
            <span className={/^[\d,.]+$/.test(stat.value) ? 'ap-figure' : stat.state === 'unread' ? 'ap-figure ap-figure-word' : 'ap-figure ap-figure-label'} key={stat.value}>
              {stat.value}
            </span>
            {stat.unit !== undefined && <span className="ap-unit">{stat.unit}</span>}
            {stat.text !== '' && (
              <span className="ap-stat-text">
                <Mark tone={stat.state} />
                <span>{stat.text}</span>
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A short list of plain sentences, each with a small square. */
export function Bullets({ items }: { items: readonly ReactNode[] }) {
  return (
    <ul className="ap-list">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}
