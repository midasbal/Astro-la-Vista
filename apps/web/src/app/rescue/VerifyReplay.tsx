'use client';

import { useState } from 'react';
import { VERIFY_TEXT, horizonFetcher, summaryOf, verifyReplay } from '@astro/chain/replay-check';
import type { ExitVerdict } from '@astro/chain/replay-check';
import type { PublicReplay } from '@astro/chain/replay';
import { Entry, Row, Section } from '../../components/app/kit.tsx';
import type { Tone } from '../../components/app/kit.tsx';
import { KEY_MAP_LINE, walletName } from '../../lib/wallet-names.ts';

// How a result is drawn: all checks passed is calm, a difference is an alarm, a check that could not be made is "could not be read", and a check that does not apply is neutral.
const DRAW: Record<'ok' | 'mismatch' | 'unchecked' | 'none', Tone> = { ok: 'quiet', mismatch: 'alarm', unchecked: 'unread', none: 'none' };
const MARK = { ok: 'ok', mismatch: 'DIFFERS', unchecked: 'could not check', none: 'not applicable' } as const;
const VERDICT = { ok: 'all checks passed', mismatch: 'something differs from the record', unchecked: 'could not check' } as const;

/** The pieces of the sentence about the terminal command: the words before and after the command, and the command itself, which is set in the number face. */
export function commandParts(sentence: string): { before: string; command: string; after: string } | undefined {
  const found = /^(.*?)(node \S+)(.*)$/.exec(sentence);
  return found === null ? undefined : { before: found[1] ?? '', command: found[2] ?? '', after: found[3] ?? '' };
}

/** What the results of a check look like: a summary line and one record per exit transaction, each with its checks as rows. A view only; VerifyReplay runs the check. */
export function VerifyResults({ verdicts }: { verdicts: readonly ExitVerdict[] }) {
  return (
    <div className="ap-verify-results">
      <p className="ap-verify-summary" role="status">
        {summaryOf(verdicts)}
      </p>
      <ol className="ap-entries">
        {verdicts.map((verdict) => (
          <Entry key={verdict.tx} tone={DRAW[verdict.state]} title={`${walletName(verdict.wallet)}, transaction ${verdict.tx.slice(0, 8)}`} tag={VERDICT[verdict.state]} fields={[]}>
            <ul className="ap-rows">
              {verdict.lines.map((line) => (
                <Row key={line.name} tone={DRAW[line.state]} tag={MARK[line.state]}>
                  {line.text}
                </Row>
              ))}
            </ul>
          </Entry>
        ))}
      </ol>
    </div>
  );
}

/** The "check it yourself" block: one button that reads every exit transaction of the replay from Horizon and ticks what it can see, and the same check as a terminal command. */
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
  const parts = commandParts(VERIFY_TEXT.command);
  return (
    <Section id="verify" label="Verify" title={VERIFY_TEXT.heading} lead={VERIFY_TEXT.intro}>
      <p className="ap-verify-text">{VERIFY_TEXT.checks}</p>
      <p className="ap-verify-text">{VERIFY_TEXT.cannot}</p>
      <p className="ap-button-row">
        <button type="button" className="primary" onClick={() => void run()} disabled={running}>
          {running ? VERIFY_TEXT.working : VERIFY_TEXT.button}
        </button>
      </p>
      {verdicts !== undefined && <VerifyResults verdicts={verdicts} />}
      <h3 className="ap-sub">The same check in a terminal</h3>
      <p className="ap-verify-text">
        {parts !== undefined ? (
          <>
            {parts.before}
            <code>{parts.command}</code>
            {parts.after}
          </>
        ) : (
          VERIFY_TEXT.command
        )}
      </p>
      <p className="ap-small ap-note ap-keymap">{KEY_MAP_LINE}</p>
      <p className="ap-small ap-note">{VERIFY_TEXT.retention}</p>
    </Section>
  );
}
