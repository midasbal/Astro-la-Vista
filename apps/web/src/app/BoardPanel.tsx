'use client';

import { useEffect, useState } from 'react';
import type { BoardReport } from '@astro/chain';
import { boardLook } from '../landing/live.ts';
import { txUrl } from '../lib/client.ts';

// How a reading is drawn: calm, alarm, could not be read (dashed), or does not apply. Money pulled back into a wallet is drawn in its own green.
const CONDITION_STATE = { quiet: 'quiet', on: 'alarm', unknown: 'unread', na: 'none' } as const;
const BOT_STATE = { ok: 'quiet', bad: 'alarm', unknown: 'unread' } as const;

/** The bot's line: what the record of the practice pool shows (a recent look, or none), never "the bot is fine". */
function BotLine({ bot }: { bot: BoardReport['bot'] }) {
  const look = boardLook(bot);
  return (
    <>
      {look.text} ({look.word})
    </>
  );
}

/**
 * The live board: what the chain says about each stack's pool right now, from /api/board. Pool-wide conditions only; the two that depend on when
 * a wallet armed are said to be on the wallet's own page. A reading that does not come back says so, and a record too old or missing says the condition is not judged. `framing` is the one sentence the recorded replay gives.
 */
export function BoardPanel({ framing }: { framing?: string }) {
  const [report, setReport] = useState<(BoardReport & { readAt?: string }) | 'failed' | undefined>();
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch('/api/board', { cache: 'no-store' })
        .then((response) => (response.ok ? (response.json() as Promise<BoardReport>) : Promise.reject(new Error('bad answer'))))
        .then((body) => live && setReport(body))
        .catch(() => live && setReport('failed'));
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  return (
    <section id="live-board">
      <h2>Live board</h2>
      <p>Read from the chain a moment ago, not from a record of ours. Where a reading does not come back, it says so; where a record is too old or missing, it says the condition is not judged.</p>
      {report === undefined && <p>Reading the chain.</p>}
      {report === 'failed' && <p>The board: could not be read, the board did not come back. It may read on the next refresh.</p>}
      {report !== undefined && report !== 'failed' && (
        <>
          {report.ledger !== undefined && <p>Read at ledger {report.ledger}.</p>}
          {report.stacks.map((stack) => (
            <section key={stack.id}>
              <h3>{stack.label}</h3>
              <ul>
                {stack.conditions.map((condition) => (
                  <li key={condition.id} data-state={CONDITION_STATE[condition.state]}>
                    Alarm {condition.alarm}. {condition.text} ({condition.tag})
                  </li>
                ))}
              </ul>
              {stack.reflector !== undefined && (
                <p>
                  Price the pool accepts: {stack.reflector.poolPrice}. Independent price: {stack.reflector.feedPrice}, from {stack.reflector.feed}. The pool's price is {stack.reflector.apart} the independent one.
                </p>
              )}
            </section>
          ))}
          <p>
            These conditions are pool-wide. Alarms 4 and 7 depend on when a wallet armed (its price limits and its share of the pool at that moment), so they are shown per wallet on its status page, not here. A wallet's own alarm can be on while these are quiet.
          </p>
          <h3>The exit bot</h3>
          <ul>
            <li data-state={BOT_STATE[report.bot.state]}>
              <BotLine bot={report.bot} />
            </li>
            {report.armed !== undefined && <li>{report.armed.text}</li>}
          </ul>
          {report.exits === undefined ? (
            <p>Recent exits: could not be read, the events did not come back. They may read on the next refresh.</p>
          ) : (
            <>
              <p>{report.exits.text}</p>
              {report.exits.items.length > 0 ? (
                <ul>
                  {report.exits.items.map((exit) => (
                    <li key={`${exit.stack}-${exit.ledger}-${exit.tx ?? ''}`} data-state="back">
                      {exit.stack === 'stack1' ? 'Stack 1' : 'Stack 2'}: {exit.text}{' '}
                      {exit.tx !== undefined && (
                        <a href={txUrl(exit.tx)} rel="noopener noreferrer" target="_blank">
                          transaction
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>
                  Nothing to list. The recorded rescue is on the <a href="/replay">replay page</a>.
                </p>
              )}
              <p>The chain records an exit and the alarm it was under, not the ledger at which the alarm first became readable, so the distance from the alarm is shown for the recorded rescue only.</p>
            </>
          )}
          {report.problems.length > 0 && (
            <details>
              <summary>What could not be read</summary>
              <ul>
                {report.problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {framing !== undefined && <p>{framing}</p>}
      <ul>
        <li>
          <a href="/replay">Watch the recorded rescue</a>
        </li>
        <li>
          <a href="/w">Try it yourself</a>
        </li>
        <li>
          <a href="/s">Check a wallet</a>
        </li>
      </ul>
    </section>
  );
}
