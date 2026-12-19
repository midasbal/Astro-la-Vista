import { NOTE_PLACE, PARTS, indexText } from '../landing/trust.ts';
import type { GlyphId, MarkedHeading, PartId, Trust as TrustData } from '../landing/trust.ts';
import { RulePanel } from './RulePanel.tsx';
import { TrustController } from './TrustController.tsx';

/** Where each note stands from the top of the card: the order its line draws in. */
const rankOf = (trust: TrustData, index: number): number => PARTS.indexOf(NOTE_PLACE[trust.notes[index]?.id ?? 'passkey'].part);

/**
 * A heading in which one word carries the solid colour band. The band is a box behind the word, through the body of its letters (a little above
 * the x-height and a little below the baseline), so that ascenders and descenders pass beyond it. A full stop or comma that ends the word is
 * inside the band, as part of the mark, not left standing outside it. The script only sets how much of the band is drawn.
 */
export function Marked({ parts }: { parts: MarkedHeading }) {
  const end = /^[.,;:!?]+/.exec(parts.after)?.[0] ?? '';
  return (
    <>
      {parts.before}
      <span className="mark" data-trust-mark="">
        <span className="mark-word">{parts.mark}</span>
        {end !== '' && <span className="mark-stop">{end}</span>}
      </span>
      {parts.after.slice(end.length)}
    </>
  );
}

/** Cells of a three by three grid, `on` filled, `hot` crimson, the rest outlined: each dependency's small mark, made of squares. */
const GLYPHS: Readonly<Record<GlyphId, { on: readonly number[]; hot: readonly number[]; shown: readonly number[] }>> = {
  // the pool's cash running down: three columns of squares, fewer filled each time
  cash: { on: [0, 3, 6, 4, 7, 8], hot: [], shown: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  // the pool: a block of four in a frame of outlines
  blend: { on: [4, 5, 7, 8], hot: [], shown: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  // two feeds side by side, one of them off
  feeds: { on: [0, 1, 2, 3, 4], hot: [5], shown: [0, 1, 2, 3, 4, 5] },
  // the code: eight outlines round one crimson square, the part nobody outside has read
  code: { on: [], hot: [4], shown: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  // the test network: a diagonal of play money
  network: { on: [0, 4, 8], hot: [], shown: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  // someone sending: a step of squares that moves out
  sender: { on: [6, 4], hot: [2], shown: [2, 4, 6] },
};
function Glyph({ id }: { id: GlyphId }) {
  const g = GLYPHS[id];
  return (
    <svg className="trust-glyph" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      {g.shown.map((cell) => (
        <rect key={cell} className={g.hot.includes(cell) ? 'hot' : g.on.includes(cell) ? 'on' : 'off'} x={4 + (cell % 3) * 15} y={4 + Math.floor(cell / 3) * 15} width={10} height={10} />
      ))}
    </svg>
  );
}

/**
 * "What you are trusting": a wallet card of the recorded rescue's wallet W, in the style of the status page, with four notes joined to its parts by thin
 * lines, and under it what the owner still relies on, as six cards. It is ordinary text in reading order and complete without script; the controller
 * (client side) only moves it in as it is scrolled into view.
 */
export function Trust({ trust }: { trust: TrustData }) {
  const c = trust.card;
  const noteOf = (part: PartId): number => trust.notes.findIndex((n) => NOTE_PLACE[n.id].part === part);
  const tag = (part: PartId) => {
    const i = noteOf(part);
    const id = trust.notes[i]?.id ?? 'passkey';
    return (
      <b className="trust-tag" data-trust-tag={i} data-side={NOTE_PLACE[id].side} aria-hidden="true">
        {indexText(i)}
      </b>
    );
  };
  return (
    <section className="trust" id="trust" aria-labelledby="trust-title">
      <div className="trust-inner">
        <p className="trust-label">{trust.label}</p>
        <h2 id="trust-title">
          <Marked parts={trust.headingParts} />
        </h2>
        <div className="trust-figure" data-trust-figure="">
          <div className="trust-cardwrap">
            <dl className="trust-card" data-trust-card="">
              <div className="trust-part" data-part="wallet" data-trust-part="">
                <dt>{c.walletLabel}</dt>
                <dd className="trust-name">{c.wallet}</dd>
                {tag('wallet')}
              </div>
              <div className="trust-part" data-part="supplied" data-trust-part="">
                <dt>{c.suppliedLabel}</dt>
                <dd className="trust-amount">
                  {c.amount}
                  {c.unit !== undefined && <span className="trust-unit"> {c.unit}</span>}
                </dd>
                {tag('supplied')}
              </div>
              <div className="trust-part" data-part="rule" data-trust-part="">
                <dt>{c.ruleLabel}</dt>
                <dd>
                  {c.rule}
                  <span className="trust-sub">{` \u00b7 ${c.level}`}</span>
                </dd>
                {tag('rule')}
              </div>
              <div className="trust-part" data-part="alarm" data-trust-part="">
                <dt>{c.alarmLabel}</dt>
                <dd className="trust-quiet">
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
              <div className="trust-text">
                <div className="trust-head">
                  <span className="trust-index" data-trust-index="" aria-hidden="true">
                    {indexText(i)}
                  </span>
                  <span className="trust-line" aria-hidden="true">
                    <i className="trust-rule" data-trust-rule="" />
                    <b className="trust-dot" data-trust-dot="" />
                  </span>
                  <h3 data-trust-title="">{note.title}</h3>
                </div>
                <p data-trust-body="">{note.text}</p>
              </div>
            </div>
          ))}
        </div>
        <RulePanel />
        <div className="trust-still" data-trust-still="" role="group" aria-labelledby="still-title">
          <div className="trust-still-head">
            <div>
              <p className="trust-label">{trust.still.label}</p>
              <h2 id="still-title">
                <Marked parts={trust.still.headingParts} />
              </h2>
            </div>
            <p className="trust-intro">{trust.still.intro}</p>
          </div>
          <ul className="trust-deps" data-trust-deps="">
            {trust.still.items.map((item, i) => (
              <li key={item.id} className="trust-dep" data-trust-dep="">
                <span className="trust-dep-index">{indexText(i)}</span>
                <Glyph id={item.id} />
                <h3>{item.title}</h3>
                <p>{item.text}</p>
              </li>
            ))}
          </ul>
          <div className="trust-check" data-trust-check="">
            <p>{trust.still.lead}</p>
            <a className="button primary" href={trust.still.link.href}>
              {trust.still.link.text}
            </a>
          </div>
        </div>
      </div>
      <TrustController />
    </section>
  );
}
