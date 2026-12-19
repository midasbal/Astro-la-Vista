'use client';

import { useState } from 'react';
import { VERIFY_TEXT, horizonFetcher, summaryOf, verifyReplay } from '@astro/chain/replay-check';
import type { ExitVerdict } from '@astro/chain/replay-check';
import type { PublicReplay } from '@astro/chain/replay';

// How a result is drawn: all checks passed is calm, a difference is an alarm, a check that could not be made is "could not be read", and a check that does not apply is neutral.
const DRAW = { ok: 'quiet', mismatch: 'alarm', unchecked: 'unread', none: 'none' } as const;
const MARK = { ok: 'ok', mismatch: 'DIFFERS', unchecked: 'could not check', none: 'not applicable' } as const;

/** The "check it yourself" block: one button that reads every exit transaction of the replay from Horizon and ticks what it can see. */
export function VerifyReplay({ replay, botSources }: { replay: PublicReplay; botSources: string[] }) {
  const [running, setRunning] = useState(false);
  const [verdicts, setVerdicts] = useState<ExitVerdict[] | undefined>();
  const run = async () => {
    setRunning(true);
    try {
      setVerdicts(await verifyReplay(replay, botSources, horizonFetcher(window.fetch.bind(window))));
    } finally {
      setRunning(false);
    }
  };
  return (
    <section id="verify">
      <h2>{VERIFY_TEXT.heading}</h2>
      <p>{VERIFY_TEXT.intro}</p>
      <p>{VERIFY_TEXT.checks}</p>
      <p>{VERIFY_TEXT.cannot}</p>
      <p>{VERIFY_TEXT.retention}</p>
      <p>
        <button type="button" className="primary" onClick={() => void run()} disabled={running}>
          {running ? VERIFY_TEXT.working : VERIFY_TEXT.button}
        </button>
      </p>
      {verdicts !== undefined && (
        <>
          <p role="status">{summaryOf(verdicts)}</p>
          <ul>
            {verdicts.map((verdict) => (
              <li key={verdict.tx} data-state={DRAW[verdict.state]}>
                {verdict.wallet}, transaction {verdict.tx.slice(0, 8)}: {verdict.state === 'ok' ? 'all checks passed' : verdict.state === 'mismatch' ? 'something differs from the record' : 'could not check'}
                <ul>
                  {verdict.lines.map((line) => (
                    <li key={line.name} data-state={DRAW[line.state]}>
                      {line.text} ({MARK[line.state]})
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      )}
      <p>{VERIFY_TEXT.command}</p>
    </section>
  );
}
