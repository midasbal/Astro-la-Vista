import type { ReactNode } from 'react';
import type { MarkedHeading } from '../../landing/trust.ts';
import { Marked } from '../Trust.tsx';

/**
 * The shared parts of the app pages (every page except the landing): the opening, the section, the state mark, the notice, the facts list and the entry. They carry no
 * data and no script, so a page can use them from the server or from the browser. The rules for using them are written in notes/78 and pinned by scripts/test/appkit.test.ts; the
 * styles are in app/app.css and use only the site's tokens.
 */
export type Tone = 'quiet' | 'alarm' | 'unread' | 'back' | 'none';

/** The small square that says a state. The state is always also said in words next to it: the square is the colour, not the message. */
export function Mark({ tone }: { tone: Tone }) {
  return <i className="ap-mark" data-tone={tone} aria-hidden="true" />;
}

/** The page's opening: the small label with its crimson square, the heading in the display face with at most one key word on the block, a plain lead and, if needed, small print. */
export function Opening({ label, heading, lead, small }: { label: string; heading: MarkedHeading; lead: string; small?: string }) {
  return (
    <header className="ap-open">
      <p className="ap-label">{label}</p>
      <h1 className="ap-title">
        <Marked parts={heading} />
      </h1>
      <p className="ap-lead">{lead}</p>
      {small !== undefined && <p className="ap-small">{small}</p>}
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
export function Entry({ tone, title, tag, text, fields, children }: { tone: Tone; title: string; tag?: string; text?: ReactNode; fields: readonly { label: string; value: ReactNode; mono?: boolean }[]; children?: ReactNode }) {
  return (
    <li className="ap-entry" data-tone={tone}>
      <div className="ap-entry-head">
        <Mark tone={tone} />
        <h4 className="ap-entry-title">{title}</h4>
        {tag !== undefined && <span className="ap-row-tag">{tag}</span>}
      </div>
      {text !== undefined && <p className="ap-entry-text">{text}</p>}
      <Facts rows={fields} />
      {children}
    </li>
  );
}
