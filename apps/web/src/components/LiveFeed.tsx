'use client';

import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  BEAT_WAITING,
  COUNT_NARROW,
  COUNT_WIDE,
  LIVE,
  RPC_TIMEOUT_MS,
  WAITING,
  applyLedger,
  applyRead,
  beatCaption,
  botFact,
  ledgerText,
  newestExit,
  nextBoardDelay,
  nextDelay,
  parseLatest,
  poolFacts,
  reframe,
  rowOf,
  spanText,
} from '../landing/live.ts';
import type { BeatState, Fact, LiveState } from '../landing/live.ts';
import { appConfig } from '../lib/config.ts';
import { txUrl } from '../lib/client.ts';

/** A custom property set through the CSSOM (React writes style.setProperty): the only style this component gives an element. */
const vars = (v: Record<string, string | number>): CSSProperties => v as unknown as CSSProperties;
/** A sentence ends in a full stop (the board's words for a quiet pool have none). */
const stop = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The state square beside a fact: sage when quiet, crimson when an alarm or a stopped bot, a dashed outline when it could not be read. */
const Sq = ({ state }: { state: Fact['state'] }) => <i className="live-state" data-state={state} aria-hidden="true" />;

/** One digit of the big number. When it changes the old one rolls up and out and the new one rolls up and in (opacity and transform only; reduced motion: it just changes). */
function Digit({ d }: { d: string }) {
  const [shown, setShown] = useState({ cur: d, prev: '', n: 0 });
  if (d !== shown.cur) setShown({ cur: d, prev: shown.cur, n: shown.n + 1 });
  return (
    <span className="live-digit" aria-hidden="true">
      <span key={`c${shown.n}`} className="live-digit-in" data-roll={shown.n > 0 ? '' : undefined}>
        {shown.cur}
      </span>
      {shown.prev !== '' && (
        <span key={`p${shown.n}`} className="live-digit-out">
          {shown.prev}
        </span>
      )}
    </span>
  );
}

/** The ledger number, digit by digit so that only the digits that change roll. The text is also there, once, for a screen reader. */
function Ticker({ value }: { value: string }) {
  return (
    <p className="live-num">
      <span className="visually-hidden">{value}</span>
      {[...value].map((c, k) => (c === ',' ? <span key={`s${value.length - k}`} className="live-sep" aria-hidden="true">,</span> : <Digit key={`d${value.length - k}`} d={c} />))}
    </p>
  );
}

const ageOpacity = (rank: number): number => 0.2 + 0.8 * rank ** 1.4;

/**
 * The strip itself. Two reads, both only while the section is on screen and the tab is shown, and none before it is reached: the test network's own node for the newest
 * ledger every 5 seconds (the row), and /api/board every 20 seconds (the three facts, the bot's check-ins and the exits). After a failed ask the wait doubles up to half a
 * minute; the row stops where it is, says so with the last good ledger, and goes on from the next good read.
 */
export function LiveFeed() {
  const [board, setBoard] = useState<LiveState>(WAITING);
  const [beat, setBeat] = useState<BeatState>(BEAT_WAITING);
  const [count, setCount] = useState(COUNT_WIDE);
  const countRef = useRef(COUNT_WIDE);

  useEffect(() => {
    const section = document.getElementById('live');
    if (section === null) return undefined;
    const wide = window.matchMedia('(min-width: 40rem)');
    const fit = (): void => {
      const next = wide.matches ? COUNT_WIDE : COUNT_NARROW;
      if (next === countRef.current) return;
      countRef.current = next;
      setCount(next);
      setBeat((s) => reframe(s, next));
    };
    countRef.current = wide.matches ? COUNT_WIDE : COUNT_NARROW;
    setCount(countRef.current);
    wide.addEventListener('change', fit);

    let alive = true;
    let visible = false;
    let rpcTimer: ReturnType<typeof setTimeout> | undefined;
    let boardTimer: ReturnType<typeof setTimeout> | undefined;
    let rpcFailures = 0;
    let boardFailures = 0;
    let rpcAsked = 0;
    let boardAsked = 0;
    let rpcBusy = false;
    let boardBusy = false;

    /** getLatestLedger from the test network's public node (read only, documented), the next node on a failure; undefined if none answered in time. */
    const latest = async (): Promise<number | undefined> => {
      const abort = new AbortController();
      const cut = setTimeout(() => abort.abort(), RPC_TIMEOUT_MS);
      try {
        for (const url of appConfig.network.rpcs) {
          try {
            const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' }), cache: 'no-store', signal: abort.signal });
            const ledger = response.ok ? parseLatest((await response.json()) as unknown) : undefined;
            if (ledger !== undefined) return ledger;
          } catch {
            if (abort.signal.aborted) return undefined;
          }
        }
        return undefined;
      } finally {
        clearTimeout(cut);
      }
    };
    const askRpc = async (): Promise<void> => {
      if (rpcBusy) return;
      rpcBusy = true;
      rpcAsked = Date.now();
      const ledger = await latest();
      rpcBusy = false;
      rpcFailures = ledger === undefined ? rpcFailures + 1 : 0;
      if (alive) setBeat((s) => applyLedger(s, ledger, countRef.current));
    };
    const askBoard = async (): Promise<void> => {
      if (boardBusy) return;
      boardBusy = true;
      boardAsked = Date.now();
      const abort = new AbortController();
      const cut = setTimeout(() => abort.abort(), 15_000);
      let body: unknown = 'failed';
      try {
        const response = await fetch('/api/board', { cache: 'no-store', signal: abort.signal });
        body = response.ok ? ((await response.json()) as unknown) : 'failed';
      } catch {
        body = 'failed';
      }
      clearTimeout(cut);
      boardBusy = false;
      if (alive) {
        setBoard((s) => {
          const next = applyRead(s, body);
          boardFailures = next.failures;
          return next;
        });
      }
    };

    const active = (): boolean => visible && !document.hidden && alive;
    const scheduleRpc = (): void => {
      clearTimeout(rpcTimer);
      if (!active()) return;
      rpcTimer = setTimeout(() => void askRpc().then(scheduleRpc), rpcAsked === 0 ? 0 : Math.max(0, nextDelay(rpcFailures) - (Date.now() - rpcAsked)));
    };
    const scheduleBoard = (): void => {
      clearTimeout(boardTimer);
      if (!active()) return;
      boardTimer = setTimeout(() => void askBoard().then(scheduleBoard), boardAsked === 0 ? 0 : Math.max(0, nextBoardDelay(boardFailures) - (Date.now() - boardAsked)));
    };
    const update = (): void => {
      scheduleRpc();
      scheduleBoard();
      if (!active()) {
        clearTimeout(rpcTimer);
        clearTimeout(boardTimer);
      }
    };
    const watcher = new IntersectionObserver((entries) => {
      for (const entry of entries) visible = entry.isIntersecting;
      update();
    });
    watcher.observe(section);
    document.addEventListener('visibilitychange', update);
    return () => {
      alive = false;
      clearTimeout(rpcTimer);
      clearTimeout(boardTimer);
      watcher.disconnect();
      wide.removeEventListener('change', fit);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  const row = rowOf(beat, count, board.checkins, board.report?.exits?.items);
  const top = beatCaption(beat);
  const report = board.report;
  const boardStale = board.status === 'failed' && report !== undefined;
  const asOf = boardStale && report !== undefined ? ` As of ledger ${ledgerText(report.ledger)}.` : '';
  const waitText = board.status === 'failed' ? LIVE.neverRead : LIVE.waiting;
  const bot: Fact = report === undefined ? { state: 'unread', text: waitText } : botFact(report.bot);
  const pools = report === undefined ? [{ name: '', state: 'unread' as const, text: waitText }] : poolFacts(report.stacks);
  const exit = report === undefined ? { fact: { state: 'unread' as const, text: waitText } } : newestExit(report);

  return (
    <>
      <div className="live-panel" data-stale={top.stale ? '' : undefined}>
        <div className="live-top">
          {beat.newest !== undefined ? <Ticker value={ledgerText(beat.newest)} /> : <p className="live-wait">{top.caption}</p>}
          {beat.newest !== undefined && <p className="live-cap">{top.caption}</p>}
        </div>
        {/* no style until a ledger has been read: the server's markup must carry no style attribute (the policy would refuse it), so the first style is written in the browser */}
        <div className="live-row" aria-hidden="true" style={row === undefined ? undefined : vars({ '--count': count })}>
          <div className="live-track" style={row === undefined ? undefined : vars({ '--shift': row.shift })}>
            {row?.squares.map((s) => (
              <i key={`${beat.epoch}:${s.ledger}`} className="live-sq" data-newest={s.newest ? '' : undefined} data-kind={s.kind} style={vars({ '--i': s.i, '--o': ageOpacity(s.rank).toFixed(3), '--n': s.sweep })} />
            ))}
            {row?.pins.map((p) => (
              <span key={`${beat.epoch}:pin:${p.ledger}`} className="live-pin" data-kind={p.kind} data-end={p.x > 0.78 ? '' : undefined} style={vars({ '--i': p.i })}>
                <span className="live-pin-label">{p.label}</span>
              </span>
            ))}
          </div>
        </div>
        {row !== undefined && (
          <p className="live-ends" aria-hidden="true">
            <span>{spanText(count)} ago</span>
            <span>{LIVE.now}</span>
          </p>
        )}
        <p className="live-key">
          <span className="live-key-item">{LIVE.key.ledger}</span>{' '}
          <span className="live-key-item">
            <i className="live-swatch" data-kind="checkin" aria-hidden="true" /> Sage: {LIVE.key.checkin}.
          </span>{' '}
          <span className="live-key-item">
            <i className="live-swatch" data-kind="exit" aria-hidden="true" /> Crimson: {LIVE.key.exit}.
          </span>
        </p>
        <noscript>
          <p className="live-noscript">{LIVE.noScript}</p>
        </noscript>
      </div>
      <dl className="live-facts" data-stale={boardStale ? '' : undefined}>
        <div className="live-fact" data-live-part="">
          <dt>{LIVE.facts.bot}</dt>
          <dd>
            <Sq state={bot.state} />
            <span>
              {bot.text}
              {asOf}
            </span>
          </dd>
        </div>
        <div className="live-fact" data-live-part="">
          <dt>{LIVE.facts.pools}</dt>
          <dd>
            <ul className="live-list">
              {pools.map((p) => (
                <li key={p.name}>
                  <Sq state={p.state} />
                  <span>
                    {p.name !== '' && <b>{p.name}: </b>}
                    {stop(p.text)}
                    {asOf}
                  </span>
                </li>
              ))}
            </ul>
          </dd>
        </div>
        <div className="live-fact" data-live-part="">
          <dt>{LIVE.facts.exit}</dt>
          <dd>
            <Sq state={exit.fact.state} />
            <span>
              {exit.fact.text}
              {asOf}
              {exit.exit?.tx !== undefined && (
                <>
                  {' '}
                  <a href={txUrl(exit.exit.tx)} rel="noopener noreferrer" target="_blank">
                    Transaction
                  </a>
                </>
              )}
            </span>
          </dd>
        </div>
      </dl>
    </>
  );
}
