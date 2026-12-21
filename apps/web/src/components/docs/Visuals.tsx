import { ALARM_NAMES } from '../../docs/alarm-names.ts';
import { EARLY_ALARMS, LATE_ALARMS, STORAGE, feeRows, xlmText } from '../../docs/figures.ts';
import type { Figures } from '../../docs/figures.ts';
import type { DiagramId } from '../../docs/types.ts';
import { Mechanism } from './Mechanism.tsx';

/**
 * The docs' drawings, in the site's own language: squares and lines, crimson only for the alarm, sage for quiet, green for money back. They are made of HTML and of SVG that
 * carries no text (the words are HTML, so they wrap and scale with the page); every number comes from the record or the configuration (docs/figures.ts). Each one sits in a
 * figure with a caption, and its facts are also said in words around it.
 */

function FiveSteps() {
  const steps = ['Wallet', 'Supply', 'Arm', 'Alarm', 'Exit'];
  return (
    <ol className="dg dg-five" aria-label="The five steps">
      {steps.map((name, i) => (
        <li key={name} data-kind={i === 3 ? 'alarm' : i === 4 ? 'back' : 'quiet'}>
          <i className="dg-sq" aria-hidden="true">
            {i + 1}
          </i>
          <span>{name}</span>
        </li>
      ))}
    </ol>
  );
}

function AlarmMap() {
  const chip = (n: number, kind: 'early' | 'late') => (
    <li key={n} data-kind={kind}>
      <i className="dg-sq" aria-hidden="true">
        {n}
      </i>
      <span>{ALARM_NAMES[n]}</span>
    </li>
  );
  return (
    <div className="dg dg-map">
      <div className="dg-zone" data-zone="before">
        <p className="dg-zone-label">Before the borrow</p>
        <p className="dg-zone-text">Prices move first</p>
        <ul aria-label="Early alarms">{EARLY_ALARMS.map((n) => chip(n, 'early'))}</ul>
      </div>
      <div className="dg-borrow" aria-hidden="true">
        <i className="dg-sq" />
        <span>The borrow</span>
      </div>
      <div className="dg-zone" data-zone="after">
        <p className="dg-zone-label">After the borrow</p>
        <p className="dg-zone-text">Cash, cover and debt come later</p>
        <ul aria-label="Late alarms">{LATE_ALARMS.map((n) => chip(n, 'late'))}</ul>
      </div>
    </div>
  );
}

const CELL = 16;
function RescueRuler({ f }: { f: Figures }) {
  const r = f.rescue;
  const first = r.pump - 1;
  const last = Math.max(...r.marks.map((m) => m.ledger)) + 1;
  const count = last - first + 1;
  const col = (ledger: number): number => ledger - first;
  const kindOf = new Map(r.marks.map((m) => [m.ledger, m.kind]));
  const sorted = [...r.marks].sort((a, b) => a.ledger - b.ledger);
  return (
    <div className="dg dg-ruler">
      <svg className="dg-ruler-svg" viewBox={`0 0 ${count * CELL} 44`} role="img" aria-label={`${count} ledgers from ledger ${first} to ${last}, with the events of the rescue marked.`} focusable="false">
        {Array.from({ length: count }, (_, i) => {
          const ledger = first + i;
          return <rect key={ledger} className="dg-cell" data-kind={kindOf.get(ledger) ?? 'plain'} x={i * CELL + 2} y={4} width={CELL - 4} height={CELL - 4} />;
        })}
        <rect className="dg-lead" x={col(r.exitLedger) * CELL + 2} y={26} width={(col(r.accepted) - col(r.exitLedger)) * CELL} height={4} />
        <rect className="dg-window" x={col(r.accepted) * CELL + 2} y={26} width={(col(r.borrow) - col(r.accepted) + 1) * CELL - 4} height={4} />
      </svg>
      <dl className="dg-ruler-key">
        <div data-kind="lead">
          <dt>The lead</dt>
          <dd>
            {r.lead} ledgers, from the exit at {r.exitLedger} to the pool accepting the price at {r.accepted}
          </dd>
        </div>
        <div data-kind="window">
          <dt>The window</dt>
          <dd>
            {r.windowLedgers} {r.windowLedgers === 1 ? 'ledger' : 'ledgers'} (about {r.windowSeconds} seconds), from {r.accepted} to the borrow at {r.borrow}
          </dd>
        </div>
      </dl>
      <ol className="dg-ruler-list">
        {sorted.map((m) => (
          <li key={`${m.ledger}-${m.kind}`} data-kind={m.kind}>
            <i className="dg-sq" aria-hidden="true" />
            <span className="dg-ledger">{m.ledger}</span>
            <span>{m.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function RescueOutcomes({ f }: { f: Figures }) {
  const r = f.rescue;
  return (
    <ul className="dg dg-bars" aria-label="What each wallet ended with">
      {r.outcomes.map((o) => (
        <li key={o.name} data-kind={o.lost === '0' ? 'back' : 'alarm'}>
          <div className="dg-bar-head">
            <span className="dg-bar-name">{o.name}</span>
            <span className="dg-bar-note">{o.note}</span>
          </div>
          <svg className="dg-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <rect className="dg-bar-track" x="0" y="0" width="100" height="6" />
            <rect className="dg-bar-fill" x="0" y="0" width={o.share} height="6" />
          </svg>
          <p className="dg-bar-values">
            in {o.supplied} <span>back {o.returned}</span>
            {o.lost !== '0' && <strong> lost {o.lost}</strong>} {r.symbol}
          </p>
        </li>
      ))}
    </ul>
  );
}

function FeeBars() {
  const rows = feeRows();
  return (
    <ul className="dg dg-bars dg-fees" aria-label="Each fee as a share of its limit">
      {rows.map((row) => {
        const share = Math.min(100, (row.fee / row.ceiling) * 100);
        return (
          <li key={row.id} data-kind="quiet">
            <div className="dg-bar-head">
              <span className="dg-bar-name">{row.name}</span>
              <span className="dg-bar-note">{row.how.split(',')[0]}</span>
            </div>
            <svg className="dg-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false">
              <rect className="dg-bar-track" x="0" y="0" width="100" height="6" />
              <rect className="dg-bar-fill" x="0" y="0" width={share} height="6" />
              <rect className="dg-bar-warn" x={STORAGE.warnShare} y="0" width="0.8" height="6" />
            </svg>
            <p className="dg-bar-values">
              {xlmText(row.fee)} XLM <span>of {xlmText(row.ceiling, true)} allowed</span>
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function Stacks() {
  const layer = (own: boolean, name: string, text: string) => (
    <li data-own={own ? 'ours' : 'theirs'} key={name}>
      <span className="dg-layer-tag">{own ? 'Ours' : "Blend's"}</span>
      <span className="dg-layer-name">{name}</span>
      <span className="dg-layer-text">{text}</span>
    </li>
  );
  return (
    <div className="dg dg-stacks">
      <div className="dg-stack">
        <p className="dg-stack-title">Stack 1</p>
        <ul>
          {layer(true, 'The exit rule', 'deployed with a reference feed')}
          {layer(true, 'A practice pool and a practice market', 'the price follows the real XLM price in small steps')}
          {layer(false, "Blend's own v2.1 test instance", 'factory and backstop')}
        </ul>
      </div>
      <div className="dg-stack">
        <p className="dg-stack-title">Stack 2</p>
        <ul>
          {layer(true, 'The exit rule', 'deployed without a reference feed')}
          {layer(true, 'A pool for each run and practice tokens', 'PBLND, PUSDC, PCOL and QUSD')}
          {layer(false, "A copy of Blend's published v2.1 code", 'our own factory, backstop and pools')}
        </ul>
      </div>
    </div>
  );
}

function MainnetPath() {
  return (
    <div className="dg dg-path">
      <div className="dg-path-now">
        <i className="dg-sq" aria-hidden="true" />
        <p className="dg-node-title">Test network</p>
        <p className="dg-node-text">Here today. Play money.</p>
      </div>
      <i className="dg-link" aria-hidden="true" />
      <ol className="dg-path-gate" aria-label="What has to happen first">
        <li>
          <i className="dg-sq" aria-hidden="true" />
          An outside security review
        </li>
        <li>
          <i className="dg-sq" aria-hidden="true" />A way to deposit
        </li>
        <li>
          <i className="dg-sq" aria-hidden="true" />A settled fee model
        </li>
      </ol>
      <i className="dg-link" aria-hidden="true" />
      <div className="dg-path-main">
        <i className="dg-sq" aria-hidden="true" />
        <p className="dg-node-title">Mainnet</p>
        <p className="dg-node-text">Locked. Nothing of ours is deployed there.</p>
      </div>
    </div>
  );
}

export function Diagram({ id, caption, figures }: { id: DiagramId; caption: string; figures: Figures }) {
  const body =
    id === 'mechanism' ? <Mechanism /> : id === 'five-steps' ? <FiveSteps /> : id === 'alarm-map' ? <AlarmMap /> : id === 'rescue-ruler' ? <RescueRuler f={figures} /> : id === 'rescue-outcomes' ? <RescueOutcomes f={figures} /> : id === 'fee-bars' ? <FeeBars /> : id === 'stacks' ? <Stacks /> : <MainnetPath />;
  return (
    <figure className="dc-figure" data-diagram={id}>
      {body}
      <figcaption>{caption}</figcaption>
    </figure>
  );
}
