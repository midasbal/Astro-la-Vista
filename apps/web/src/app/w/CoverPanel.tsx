'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ALARM_2_NOTE, COVER_LIMITS, PRACTICE_LIMITS, coverTargetOf, judgePull, judgeReplace, ledgersText, readCoverFacts, standingFor, waitText } from '@astro/chain';
import type { CoverFacts, Said } from '@astro/chain';
import { appConfig } from '../../lib/config.ts';
import { makeChain, stackOf, txUrl } from '../../lib/client.ts';
import { NextStep, type PracticePanelProps } from './PracticePanel.tsx';
import { post } from './practiceCalls.ts';

/**
 * The practice controls of Stack 2: pull the second cover (a visitor-made alarm 2 on the default run) and put it back. Every number shown
 * is read from the chain; the limits are the ones the routes and the service use (COVER_LIMITS).
 */
export function CoverPanel({ address, stack, onWatch, onFunded, wallet }: PracticePanelProps) {
  const cover2 = appConfig.practiceControls?.cover2;
  const [facts, setFacts] = useState<CoverFacts | undefined>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState<(Said & { title: string }) | undefined>();

  const watch = useRef(onWatch);
  watch.current = onWatch;

  const read = useCallback(async () => {
    const target = cover2 === undefined ? undefined : coverTargetOf(stackOf('stack2'), cover2);
    if (target === undefined) return;
    try {
      const found = await readCoverFacts(makeChain(), target, { pulls: false });
      setFacts(found);
      setProblem('');
      // while the cover is pulled the page that shows the wallet's alarm and exit is refreshed with every read
      if (found.queued > 0n) watch.current?.();
    } catch {
      setProblem('The state of the cover could not be read just now. It is not known, not assumed.');
    }
  }, [cover2]);

  useEffect(() => {
    void read();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void read();
    }, 8000);
    return () => clearInterval(timer);
  }, [read]);

  if (cover2 === undefined) return null;

  const act = async (title: string, path: string, body?: unknown) => {
    setBusy(title);
    setSaid(undefined);
    const answer = await post(path, body);
    setSaid({ ...answer, title });
    setBusy('');
    void read();
    if (answer.ok && path.endsWith('/drip')) onFunded?.();
    // the alarm and the exit show the change a few ledgers later; the page looks again now and with the next reads
    watch.current?.();
  };

  const failed = said !== undefined && !said.ok && !said.pending && (said.limit === undefined || ['failed', 'network', 'server', 'off', 'input', 'wallet'].includes(said.limit));
  const pullVerdict = facts ? judgePull(facts) : undefined;
  const replaceVerdict = facts ? judgeReplace(facts) : undefined;
  const queued = facts !== undefined && facts.queued > 0n;
  const stood = facts === undefined ? undefined : standingFor(facts);
  const byItself = stood === undefined || facts === undefined ? undefined : Math.max(0, COVER_LIMITS.maxStanding - stood);
  const dripWhat = `${Number(PRACTICE_LIMITS.drip.pusdc / 10_000_000n)} practice USDC`;

  return (
    <section aria-label="Practice controls">
      <h2>Practice controls</h2>
      <p>
        <strong>Practice only.</strong> These use testnet practice money. A practice account of the site signs them, not your wallet. Limits are read from the chain, so they hold for everyone at once.
      </p>
      {problem !== '' && <p role="status">{problem}</p>}
      {facts !== undefined && (
        <ul>
          <li>
            The second cover (a practice account that backs the Stack 2 pool with half of its backstop) is{' '}
            {queued ? (
              <strong>pulled</strong>
            ) : (
              'in place'
            )}
            {queued && stood !== undefined ? ` (since ledger ${facts.lastChange}, ${ledgersText(stood)} ago)` : ''}. Read at ledger {facts.latest}. Queued share of the backstop: {(Number(facts.queuedPct) / 1e5).toFixed(1)} percent, alarm 2 starts at{' '}
            {Number(COVER_LIMITS.queueLimit) / 1e5} percent.
          </li>
          <li>Pull the cover: {pullVerdict?.ok ? 'allowed now' : pullVerdict?.text}</li>
          <li>
            Put the cover back: {replaceVerdict?.ok ? 'allowed now' : replaceVerdict?.text}
            {queued && byItself !== undefined ? ` Our service puts it back by itself ${COVER_LIMITS.maxStanding} ledgers after the pull${byItself > 0 ? `, in ${waitText(byItself)}` : ', which is now due'}.` : ''}
          </li>
        </ul>
      )}
      <p>{ALARM_2_NOTE}</p>
      <p id="pull-warning">
        <strong>Pulling the cover sets off alarm 2 for every wallet armed on the Stack 2 practice pool (run {stackOf('stack2').run ?? 4}), other people&apos;s included, and our bot will exit them all.</strong> Wallets armed on the other
        runs are not affected. While the cover is pulled nobody can arm a wallet on this pool, because the policy refuses to arm while an alarm is on.
      </p>
      <p>
        <button disabled={busy !== '' || address === undefined || stack !== 'stack2'} onClick={() => void act('Practice funds', '/api/practice/drip', { wallet: address, stack })}>
          Get practice funds
        </button>
        <button aria-describedby="pull-warning" disabled={busy !== '' || pullVerdict?.ok === false} onClick={() => void act('Pull the cover', '/api/practice/pull')}>
          Pull the cover
        </button>
        <button disabled={busy !== '' || replaceVerdict?.ok === false} onClick={() => void act('Put the cover back', '/api/practice/replace')}>
          Put the cover back
        </button>
      </p>
      <p>
        Practice funds: {address === undefined ? 'sign in to a wallet first' : `${dripWhat} to your wallet on this stack, only while it holds little, at most ${PRACTICE_LIMITS.drip.perWalletPerDay} times a day`}. The cover can be pulled again {COVER_LIMITS.pullAfter} ledgers
        after it was put back, at most {COVER_LIMITS.pullsPerDay} times a day for everyone, and put back {COVER_LIMITS.replaceAfter} ledgers after the pull. A queue never stands longer than {COVER_LIMITS.maxStanding} ledgers ({waitText(COVER_LIMITS.maxStanding)}):
        our service puts the cover back by itself.
      </p>
      {busy !== '' && <p role="status">{busy}: sending, this takes a few seconds...</p>}
      {said !== undefined && (
        <p role={failed ? 'alert' : 'status'} className={failed ? 'alert' : undefined}>
          {said.what}
          {said.hash !== undefined && (
            <>
              {' '}
              (<a href={txUrl(said.hash)} rel="noopener noreferrer" target="_blank">transaction {said.hash.slice(0, 8)}</a>)
            </>
          )}
          {!said.ok && said.limit !== undefined && ` [limit: ${said.limit}]`}
        </p>
      )}
      {address !== undefined && <NextStep stackName="Stack 2" action="pull the cover" wallet={wallet} address={address} stack="stack2" onWatch={onWatch !== undefined} />}
    </section>
  );
}
