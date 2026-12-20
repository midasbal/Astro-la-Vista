'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { CANONICAL_HOST, canonicalUrl, hostMode, rpIdFor, type HostMode } from '@astro/chain/host';
import type { HealthReport } from '@astro/chain';
import { Entry, Facts, Mark, Notice, Row, Section } from '../../components/app/kit.tsx';
import { boardLook, healthLook, ledgerText } from '../../landing/live.ts';
import { HEALTH_STATE, HEALTH_WORD, exitRecord, poolState, stackName, summarise } from '../../landing/live-board.ts';
import type { Board, BoardRead, HealthRead } from '../../landing/live-board.ts';
import { LIVE_PAGE } from '../../landing/live-page.ts';
import { txUrl } from '../../lib/client.ts';

/** Reads a route now and every 30 seconds. `undefined` until the first answer, `'failed'` when the last ask did not come back (a good answer is never replaced by a guess). */
function useFeed<T>(url: '/api/board' | '/api/health'): T | 'failed' | undefined {
  const [value, setValue] = useState<T | 'failed' | undefined>();
  useEffect(() => {
    let live = true;
    const load = (): void => {
      fetch(url, { cache: 'no-store' })
        .then((response) => (response.ok ? (response.json() as Promise<T>) : Promise.reject(new Error('bad answer'))))
        .then((body) => live && setValue(body))
        .catch(() => live && setValue('failed'));
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [url]);
  return value;
}

/** What this page is on and whether wallets may be made here. On any other host a read-only notice goes first. */
function useHost(): { host: string; mode: HostMode; rpId: string | undefined } | undefined {
  const [info, setInfo] = useState<{ host: string; mode: HostMode; rpId: string | undefined } | undefined>();
  useEffect(() => {
    setInfo({ host: window.location.host, mode: hostMode(window.location), rpId: rpIdFor(window.location) });
  }, []);
  return info;
}

const tag = (n: number): string => `Alarm ${n}`;

function Waiting({ children }: { children: ReactNode }) {
  return <p className="ap-status">{children}</p>;
}

/** The first thing on the page: one plain sentence on whether anything is wrong, and four figures, each with its mark and its words. */
function Summary({ board }: { board: BoardRead }) {
  const summary = summarise(board);
  return (
    <section className="ap-summary" aria-labelledby="now-title">
      <p className="ap-label" id="now-title">
        {LIVE_PAGE.now.label}
      </p>
      <p className="ap-verdict" data-tone={summary.verdict.state} aria-live="polite">
        <Mark tone={summary.verdict.state} />
        <span>{summary.verdict.text}</span>
      </p>
      <dl className="ap-stats">
        {summary.stats.map((stat) => (
          <div className="ap-stat" data-tone={stat.state} key={stat.id}>
            <dt>{stat.label}</dt>
            <dd>
              <span className={/^[\d,]+$/.test(stat.value) ? 'ap-figure' : 'ap-figure ap-figure-word'} key={stat.value}>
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
    </section>
  );
}

function Pools({ board }: { board: BoardRead }) {
  const words = LIVE_PAGE.pools;
  return (
    <Section id={words.id} label={words.label} title={words.title} lead={words.lead}>
      {board === undefined && <Waiting>{LIVE_PAGE.reading}</Waiting>}
      {board === 'failed' && (
        <Notice tone="error">
          <p>{words.failed}</p>
        </Notice>
      )}
      {board !== undefined && board !== 'failed' && (
        <>
          {board.ledger !== undefined && <p className="ap-small">Read at ledger {ledgerText(board.ledger)}.</p>}
          <div className="ap-pools">
            {board.stacks.map((stack) => {
              const state = poolState(stack.conditions);
              return (
                <article className="ap-pool" key={stack.id} data-tone={state.state}>
                  <header className="ap-pool-head">
                    <h3>{stackName(stack.id)}</h3>
                    <p className="ap-pool-state">
                      <Mark tone={state.state} />
                      <span>{state.word}</span>
                    </p>
                  </header>
                  <ul className="ap-rows">
                    {stack.conditions.map((c) => (
                      <Row key={c.id} tone={c.state === 'on' ? 'alarm' : c.state === 'unknown' ? 'unread' : c.state === 'na' ? 'none' : 'quiet'} label={tag(c.alarm)} tag={c.tag}>
                        {c.text}
                      </Row>
                    ))}
                  </ul>
                  {stack.reflector !== undefined && (
                    <>
                      <Facts
                        rows={[
                          { label: 'Price the pool accepts', value: stack.reflector.poolPrice, mono: true },
                          { label: 'Independent price', value: `${stack.reflector.feedPrice}, from ${stack.reflector.feed}`, mono: true },
                        ]}
                      />
                      <p className="ap-small">The pool&apos;s price is {stack.reflector.apart} the independent one.</p>
                    </>
                  )}
                </article>
              );
            })}
          </div>
          <p className="ap-small ap-note">{words.poolWide}</p>
        </>
      )}
    </Section>
  );
}

function Exits({ board }: { board: BoardRead }) {
  const words = LIVE_PAGE.exits;
  const ready = board !== undefined && board !== 'failed' ? board : undefined;
  return (
    <Section id={words.id} label={words.label} title={words.title}>
      {board === undefined && <Waiting>{LIVE_PAGE.reading}</Waiting>}
      {board === 'failed' && (
        <Notice tone="error">
          <p>{LIVE_PAGE.pools.failed}</p>
        </Notice>
      )}
      {ready !== undefined && <ExitBody board={ready} />}
    </Section>
  );
}

function ExitBody({ board }: { board: Board }) {
  const words = LIVE_PAGE.exits;
  const look = boardLook(board.bot);
  return (
    <>
      <ul className="ap-rows">
        <Row tone={board.bot.state === 'ok' ? 'quiet' : board.bot.state === 'bad' ? 'alarm' : 'unread'} label="Exit bot" tag={look.word}>
          {look.text}
        </Row>
        {board.armed !== undefined && (
          <Row tone="none" label="Armed">
            {board.armed.text}
          </Row>
        )}
      </ul>
      {board.exits === undefined ? (
        <Notice tone="warning">
          <p>{words.unread}</p>
        </Notice>
      ) : (
        <>
          <p className="ap-exits-lead">{board.exits.text}</p>
          {board.exits.items.length > 0 ? (
            <ol className="ap-entries">
              {board.exits.items.map((exit) => {
                const r = exitRecord(exit);
                return (
                  <Entry
                    key={r.key}
                    tone="back"
                    title={`${r.stack}, ${r.alarm.toLowerCase()}`}
                    tag="exit"
                    text={r.text}
                    fields={[
                      { label: 'Ledger', value: r.ledger, mono: true },
                      { label: 'Wallet', value: <span title={r.address} aria-label={`${r.who}, ${r.address}`}>{r.who !== 'A wallet' && <span className="ap-who">{r.who}</span>}<span className="ap-addr">{r.short}</span></span> },
                      { label: 'Sent by', value: r.by },
                      ...(r.tx !== undefined ? [{ label: 'Record', value: <a href={txUrl(r.tx)} rel="noopener noreferrer" target="_blank">transaction</a> }] : []),
                    ]}
                  />
                );
              })}
            </ol>
          ) : (
            <p className="ap-status">
              {words.none} <a href="/replay">replay page</a>.
            </p>
          )}
          <p className="ap-small ap-note">{words.distance}</p>
        </>
      )}
      {board.problems.length > 0 && (
        <details className="ap-details">
          <summary>What could not be read</summary>
          <ul>
            {board.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function Services({ health }: { health: HealthRead }) {
  const words = LIVE_PAGE.services;
  return (
    <Section id={words.id} label={words.label} title={words.title} lead={words.lead}>
      {health === undefined && <Waiting>{LIVE_PAGE.reading}</Waiting>}
      {health === 'failed' && (
        <Notice tone="warning">
          <p>{words.failed}</p>
        </Notice>
      )}
      {health !== undefined && health !== 'failed' && (
        <>
          {health.ledger !== undefined && <p className="ap-small">Read at ledger {health.ledger}</p>}
          <ul className="ap-rows">
            {(health as HealthReport).items.map((item) => {
              // the bot's line says only what the record shows (a recorded look, written by the bot, the keeper or a visitor), not that the bot runs
              const shown = item.name === 'bot' ? healthLook(item) : { text: item.text, word: HEALTH_WORD[item.status] };
              return (
                <Row key={item.name} tone={HEALTH_STATE[item.status]} tag={shown.word}>
                  {shown.text}
                </Row>
              );
            })}
          </ul>
        </>
      )}
    </Section>
  );
}

function About({ build }: { build: { commit: string; builtAt: string; network: string } }) {
  const host = useHost();
  const words = LIVE_PAGE.about;
  return (
    <Section id={words.id} label={words.label} title={words.title} lead={words.lead}>
      {host === undefined ? (
        <Waiting>{LIVE_PAGE.hostWait}</Waiting>
      ) : (
        <Facts
          rows={[
            { label: 'This page is on', value: host.host, mono: true },
            { label: 'Official host', value: CANONICAL_HOST, mono: true },
            { label: 'Mode', value: host.mode, mono: true },
            { label: 'May create wallets here', value: host.rpId !== undefined ? `yes (passkey domain ${host.rpId})` : 'no' },
          ]}
        />
      )}
      <Facts
        rows={[
          { label: 'Commit', value: build.commit, mono: true },
          { label: 'Built at', value: build.builtAt, mono: true },
          { label: 'Network', value: build.network, mono: true },
        ]}
      />
    </Section>
  );
}

/** The whole page below its opening: the host notice (when it is not the official host), the summary, the pools, the exits, the services and the reference. */
export function LiveBoard({ framing, build }: { framing?: string; build: { commit: string; builtAt: string; network: string } }) {
  const board = useFeed<Board>('/api/board');
  const health = useFeed<HealthReport>('/api/health');
  const host = useHost();
  return (
    <>
      {host !== undefined && host.mode === 'other' && (
        <Notice tone="readonly" alert>
          <p>
            Read only. This is not the official host, so passkeys and wallets are switched off here. Use <a href={canonicalUrl()}>{canonicalUrl()}</a>.
          </p>
        </Notice>
      )}
      <Summary board={board} />
      <Pools board={board} />
      <Exits board={board} />
      <Services health={health} />
      <About build={build} />
      <section className="ap-closing" aria-labelledby="closing-label">
        <p className="ap-label" id="closing-label">
          {LIVE_PAGE.closing.label}
        </p>
        {framing !== undefined && <p className="ap-frame">{framing}</p>}
        <nav className="ap-links" aria-label="Related pages">
          {LIVE_PAGE.closing.links.map((link) => (
            <a key={link.href} href={link.href}>
              {link.text}
            </a>
          ))}
        </nav>
      </section>
    </>
  );
}
