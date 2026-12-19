import { NOTE_PLACE, PARTS } from '../landing/trust.ts';
import type { PartId, Trust as TrustData } from '../landing/trust.ts';
import { TrustController } from './TrustController.tsx';

/** The order the notes stand in from the top of the card: the order their lines draw in. */
const rankOf = (trust: TrustData, index: number): number => {
  const place = NOTE_PLACE[trust.notes[index]?.id ?? 'passkey'];
  return PARTS.indexOf(place.part);
};

/**
 * "What you are trusting": a wallet card of the recorded rescue's wallet W, in the style of the status page, with four notes joined to its parts by thin
 * lines, and under it what the owner still relies on. It is ordinary text in reading order and complete without script; the controller (client side) only
 * moves it in as it is scrolled into view.
 */
export function Trust({ trust }: { trust: TrustData }) {
  const c = trust.card;
  const noteOf = (part: PartId): number => trust.notes.findIndex((n) => NOTE_PLACE[n.id].part === part);
  const tag = (part: PartId) => (
    <b className="trust-tag" data-trust-tag={noteOf(part)} aria-hidden="true">
      {noteOf(part) + 1}
    </b>
  );
  return (
    <section className="trust" id="trust" aria-labelledby="trust-title">
      <div className="trust-inner">
        <p className="trust-label">{trust.label}</p>
        <h2 id="trust-title">{trust.heading}</h2>
        <div className="trust-figure" data-trust-figure="">
          <div className="trust-cardwrap">
            <dl className="trust-card" data-trust-card="">
              <div className="trust-part" data-part="wallet">
                <dt>{c.walletLabel}</dt>
                <dd className="trust-name">{c.wallet}</dd>
                {tag('wallet')}
              </div>
              <div className="trust-part" data-part="supplied">
                <dt>{c.suppliedLabel}</dt>
                <dd className="trust-amount">
                  {c.amount}
                  {c.unit !== undefined && <span className="trust-unit"> {c.unit}</span>}
                </dd>
                {tag('supplied')}
              </div>
              <div className="trust-part" data-part="rule">
                <dt>{c.ruleLabel}</dt>
                <dd>
                  {c.rule}
                  <span className="trust-sub">{` \u00b7 ${c.level}`}</span>
                </dd>
                {tag('rule')}
              </div>
              <div className="trust-part" data-part="alarm">
                <dt>{c.alarmLabel}</dt>
                <dd>
                  <i className="trust-light" aria-hidden="true" />
                  {c.alarm}
                </dd>
                {tag('alarm')}
              </div>
            </dl>
            <p className="trust-caption">{c.caption}</p>
          </div>
          {trust.notes.map((note, i) => (
            <div key={note.id} className="trust-note" data-trust-note="" data-note={note.id} data-side={NOTE_PLACE[note.id].side} data-rank={rankOf(trust, i)}>
              <span className="trust-line" aria-hidden="true">
                <i className="trust-rule" data-trust-rule="" />
                <b className="trust-dot" data-trust-dot="">
                  {i + 1}
                </b>
              </span>
              <div className="trust-text" data-trust-text="">
                <h3>{note.title}</h3>
                <p>{note.text}</p>
              </div>
            </div>
          ))}
        </div>
        <div className="trust-still" data-trust-still="">
          <h3>{trust.still.title}</h3>
          <div className="trust-still-body">
            <ul>
              {trust.still.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="trust-check">
              <a href={trust.still.link.href}>{trust.still.link.text}</a>
            </p>
          </div>
        </div>
      </div>
      <TrustController />
    </section>
  );
}
