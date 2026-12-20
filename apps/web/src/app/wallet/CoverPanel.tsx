'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ALARM_2_NOTE, COVER_LIMITS, coverTargetOf, judgePull, judgeReplace, ledgersText, readCoverFacts, standingFor, waitText } from '@astro/chain';
import type { CoverFacts } from '@astro/chain';
import { Facts, Notice } from '../../components/app/kit.tsx';
import { RecentList } from '../../components/app/Notices.tsx';
import { PRACTICE_BRIEFS, freeIn, WHY } from '../../landing/wallet-page.ts';
import { appConfig } from '../../lib/config.ts';
import { percentText } from '../../lib/numbers.ts';
import { makeChain, stackOf } from '../../lib/client.ts';
import { NextStep, type PracticePanelProps } from './PracticePanel.tsx';
import { PracticeCard, PracticeFunds, usePracticeCall } from './practice-parts.tsx';

/**
 * The practice controls of Stack 2: pull the second cover (a visitor-made alarm 2 on the default run) and put it back. Every number shown
 * is read from the chain; the limits are the ones the routes and the service use (COVER_LIMITS).
 */
export function CoverPanel({ address, stack, onWatch, onFunded, wallet, where = 'wallet', recent = false }: PracticePanelProps) {
  const cover2 = appConfig.practiceControls?.cover2;
  const [facts, setFacts] = useState<CoverFacts | undefined>();
  const [problem, setProblem] = useState('');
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
      setProblem('The state of the cover could not be read just now. It is not known, not assumed. Wait a minute and try again; it is also read again every few seconds.');
    }
  }, [cover2]);

  useEffect(() => {
    void read();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void read();
    }, 8000);
    return () => clearInterval(timer);
  }, [read]);

  const after = useCallback(
    (ok: boolean) => {
      void read();
      // the alarm and the exit show the change a few ledgers later; the page looks again now and with the next reads
      if (ok) watch.current?.();
    },
    [read],
  );
  const call = usePracticeCall(after);
  if (cover2 === undefined) return null;

  const pullVerdict = facts ? judgePull(facts) : undefined;
  const replaceVerdict = facts ? judgeReplace(facts) : undefined;
  const queued = facts !== undefined && facts.queued > 0n;
  const stood = facts === undefined ? undefined : standingFor(facts);
  const byItself = stood === undefined ? undefined : Math.max(0, COVER_LIMITS.maxStanding - stood);
  const working = call.busy !== '' ? 'A practice request is on its way. This is available again when it is answered.' : undefined;
  const needStack = stack !== 'stack2' ? 'These pull the Stack 2 cover. Choose Stack 2 above to use them.' : undefined;
  const waitFor = (v: typeof pullVerdict): string | undefined => (v === undefined ? WHY.reading : v.ok ? undefined : v.freeInLedgers !== undefined && v.freeInLedgers > 0 && !v.text.includes('free in') ? `${v.text} Available in ${freeIn(v.freeInLedgers)}.` : v.text);

  return (
    <>
      <Notice tone="warning">
        <p>
          <strong>Practice only.</strong> These use practice money on the test network. A practice account of the site signs them and pays their network fee, not your wallet and not you. Limits are read from the chain, so they hold for everyone at once.
        </p>
      </Notice>
      {problem !== '' && <p className="ap-small">{problem}</p>}
      {facts !== undefined && (
        <Facts
          rows={[
            { label: 'The second cover', value: `${queued ? 'Pulled' : 'In place'}${queued && stood !== undefined ? ` (since ledger ${facts.lastChange}, ${ledgersText(stood)} ago)` : ''}. It is a practice account that backs the Stack 2 pool with half of its backstop.` },
            { label: 'Queued share', value: `${percentText(facts.queuedPct)} of the backstop is queued to leave; alarm 2 starts at ${percentText(COVER_LIMITS.queueLimit)}.` },
            ...(queued && byItself !== undefined ? [{ label: 'Back by itself', value: `Our service puts it back ${COVER_LIMITS.maxStanding} ledgers after the pull${byItself > 0 ? `, in ${waitText(byItself)}` : ', which is now due'}.` }] : []),
            { label: 'Read', value: `At ledger ${facts.latest}, again every few seconds.` },
          ]}
        />
      )}
      <p className="ap-small">{ALARM_2_NOTE}</p>
      <PracticeFunds address={address} stack="stack2" after={() => onFunded?.()} />
      <PracticeCard
        id="practice-pull"
        title="Pull the cover"
        brief={PRACTICE_BRIEFS.pull}
        label="Pull the cover"
        blocked={needStack ?? working ?? waitFor(pullVerdict)}
        onClick={() => void call.run('practice-pull', 'Pull the cover', '/api/practice/pull', undefined, `Watch the alarm in your wallet's state. It can be put back from ${COVER_LIMITS.replaceAfter} ledgers (${waitText(COVER_LIMITS.replaceAfter)}) after the pull.`)}
      >
        <Notice tone="warning">
          <p>
            <strong>Pulling the cover sets off alarm 2 for every wallet armed on the Stack 2 practice pool (run {stackOf('stack2').run ?? 4}), other people&apos;s included, and our bot will exit them all.</strong> Wallets armed on the other runs are not affected. While the cover is pulled nobody can arm a wallet on this pool, because the policy refuses to arm while an alarm is on.
          </p>
        </Notice>
      </PracticeCard>
      <PracticeCard
        id="practice-replace"
        title="Put the cover back"
        brief={{ what: 'The practice account queues its cover back into the pool, which ends alarm 2.', prompts: PRACTICE_BRIEFS.pull.prompts, undo: `Yes: the cover can be pulled again ${COVER_LIMITS.pullAfter} ledgers after it was put back, at most ${COVER_LIMITS.pullsPerDay} times a day for everyone.` }}
        label="Put the cover back"
        blocked={needStack ?? working ?? waitFor(replaceVerdict)}
        onClick={() => void call.run('practice-replace', 'Put the cover back', '/api/practice/replace', undefined, 'The alarm clears once the pool reads the cover as in place again, within a minute or two.')}
      />
      {address !== undefined && <NextStep stackName="Stack 2" action="pull the cover" wallet={wallet} where={where} />}
      {address === undefined && <p className="ap-small">{WHY.noPasskey}</p>}
      <p className="ap-small">A queue never stands longer than {COVER_LIMITS.maxStanding} ledgers ({waitText(COVER_LIMITS.maxStanding)}): our service puts the cover back by itself.</p>
      {recent && <RecentList />}
    </>
  );
}
