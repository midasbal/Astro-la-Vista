'use client';

import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { POLL_MS, LIVE, WAITING, applyRead, botFact, headline, ledgerText, newestExit, poolFacts, rowOf } from '../landing/live.ts';
import type { Fact, LiveState } from '../landing/live.ts';
import { txUrl } from '../lib/client.ts';

/** A sentence ends in a full stop (the board's words for a quiet pool have none). */
const stop = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);
const at = (x: number): CSSProperties => ({ '--x': x.toFixed(4) }) as CSSProperties;

/** The state square beside a fact: sage when quiet, crimson when an alarm or a stopped bot, a dashed outline when it could not be read. */
const Sq = ({ state }: { state: Fact['state'] }) => <i className="live-state" data-state={state} aria-hidden="true" />;

/**
 * The strip itself: it asks /api/board every 20 seconds (the board's own cache interval), only while the section is on screen and the tab is shown, and draws
 * what comes back. Each read that brings a new ledger adds one square; nothing is drawn between reads. A failed read is said in words, the last good read stays
 * with its ledger and is marked as old, and the facts never present an old number as current.
 */
export function LiveFeed() {
  const [state, setState] = useState<LiveState>(WAITING);

  useEffect(() => {
    const section = document.getElementById('live');
    if (section === null) return undefined;
    let alive = true;
    let visible = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    let lastAsk = 0;
    const ask = async (): Promise<void> => {
      if (asking) return;
      asking = true;
      lastAsk = Date.now();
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
      asking = false;
      if (alive) setState((s) => applyRead(s, body));
    };
    const active = (): boolean => visible && !document.hidden;
    const schedule = (): void => {
      clearTimeout(timer);
      if (!active() || !alive) return;
      timer = setTimeout(
        () => {
          void ask().then(schedule);
        },
        Math.max(0, POLL_MS - (Date.now() - lastAsk)),
      );
    };
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) visible = entry.isIntersecting;
        schedule();
        if (!active()) clearTimeout(timer);
      },
      { rootMargin: '200px 0px' },
    );
    watcher.observe(section);
    const onVisibility = (): void => {
      clearTimeout(timer);
      schedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      clearTimeout(timer);
      watcher.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const top = headline(state);
  const report = state.report;
  const row = rowOf(state.looks, report?.exits?.items);
  const asOf = top.stale && report !== undefined ? ` As of ledger ${ledgerText(report.ledger)}.` : '';
  const waitText = state.status === 'failed' ? LIVE.neverRead : LIVE.waiting;
  const bot: Fact = report === undefined ? { state: 'unread', text: waitText } : botFact(report.bot);
  const pools = report === undefined ? [{ name: '', state: 'unread' as const, text: waitText }] : poolFacts(report.stacks);
  const exit = report === undefined ? { fact: { state: 'unread' as const, text: waitText } } : newestExit(report);

  return (
    <>
      <div className="live-panel" data-live-part="" data-stale={top.stale ? '' : undefined}>
        <div className="live-top">
          {top.number !== undefined ? <p className="live-num">{top.number}</p> : <p className="live-wait">{top.caption}</p>}
          {top.number !== undefined && <p className="live-cap">{top.caption}</p>}
        </div>
        <div className="live-row" aria-hidden="true">
          <i className="live-axis" />
          {row?.exits.map((e) => (
            <span key={`exit-${e.ledger}`} className="live-exit" style={at(e.x)} data-end={e.x > 0.55 ? '' : undefined}>
              <i className="live-exit-sq" />
              <span className="live-exit-label">{e.label}</span>
            </span>
          ))}
          {row?.squares.map((s) => (
            <span key={`read-${s.ledger}`} className="live-read" style={at(s.x)} data-latest={s.latest ? '' : undefined}>
              <i className="live-sq" />
              {s.jump > 1 && !s.latest && <span className="live-jump">+{s.jump}</span>}
            </span>
          ))}
        </div>
        <p className="live-key">Each square is a ledger this page read. The space between two squares is ledgers it did not look at.</p>
        <noscript>
          <p className="live-noscript">{LIVE.noScript}</p>
        </noscript>
      </div>
      <dl className="live-facts" data-stale={top.stale ? '' : undefined}>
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
