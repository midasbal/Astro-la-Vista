'use client';

// The practice controls: get practice funds, move the practice price, put it back. Everything here is practice (testnet practice money
// and a practice market); a practice account of the site signs these calls, not the visitor's wallet, and the site's server judges every
// limit from the chain. The state shown is read from the chain by this page, as everything else is.
import { useCallback, useEffect, useRef, useState } from 'react';
import { armedStateOf } from '@astro/wallet';
import { PRACTICE_LIMITS, exitCauseText, judgeJump, judgeRestore, ledgersText, waitText } from '@astro/chain';
import { Facts, Notice } from '../../components/app/kit.tsx';
import { RecentList } from '../../components/app/Notices.tsx';
import { MOVE_ALARMS_WHY, PRACTICE_BRIEFS, SETTLING, WHY, jumpBlocked, practiceNextWords, restoreBlocked } from '../../landing/wallet-page.ts';
import { appConfig } from '../../lib/config.ts';
import { priceText } from '../../lib/numbers.ts';
import { CoverPanel } from './CoverPanel.tsx';
import { PracticeCard, PracticeFunds, usePracticeCall } from './practice-parts.tsx';
import type { StackId } from '../../lib/client.ts';
import { ledgersSince } from '../../landing/live-read.ts';
import { useNow, useSectionOpen } from './shell.tsx';
import { usePolled } from './usePolled.ts';
import { useWalletApi } from './wallet-api.tsx';
import type { PriceFacts } from './wallet-api.tsx';

/** Prices carry 14 decimals. */
const priceOf = (value: bigint | undefined): string => (value === undefined ? 'not read' : priceText(value, 14));

export interface PracticePanelProps {
  /** The wallet that gets practice funds, and whose exit is watched. */
  address?: string;
  /** Which stack the funds are for (XLM on Stack 1, practice USDC on Stack 2). */
  stack: StackId;
  /** The wallet's alarm on Stack 1 right now, as the page read it (to note the ledger it first turned on). */
  alarm?: number;
  /** Called after every state read while the price is moved, so a page can refresh what it shows. */
  onWatch?: () => void;
  /** Called after practice funds were sent to the wallet, so the page can read the wallet again and show them. */
  onFunded?: () => void;
  /** Where the wallet stands on this stack, as the page read it, for the words at the foot of the panel (undefined: not read yet). */
  wallet?: { armed: boolean; hasSupplied: boolean };
  /** Which page this is on: the wallet page or the status page (the words at the foot differ). */
  where?: 'wallet' | 'status';
  /** Lists what finished (the status page has no list of its own). */
  recent?: boolean;
}

/** The sentence at the foot of a practice panel, from the wallet's state. */
export function NextStep({ stackName, action, wallet, where }: { stackName: string; action: 'pull the cover' | 'move the price'; wallet: PracticePanelProps['wallet']; where: 'wallet' | 'status' }) {
  const next = practiceNextWords(armedStateOf(wallet), stackName, action, where);
  return (
    <p className="ap-small">
      {next.before}
      {next.link !== undefined && <a href={next.link.href}>{next.link.label}</a>}
      {next.after}
    </p>
  );
}

/** The practice controls of Stack 1: the price of the practice market. Stack 2 has its own, the second cover (CoverPanel). */
export function PracticePanel(props: PracticePanelProps) {
  return props.stack === 'stack2' && appConfig.practiceControls?.cover2 !== undefined ? <CoverPanel {...props} /> : <PricePanel {...props} />;
}

function PricePanel({ address, stack, alarm, onWatch, onFunded, wallet, where = 'wallet', recent = false }: PracticePanelProps) {
  const controls = appConfig.practiceControls;
  const api = useWalletApi().practice;
  const open = useSectionOpen('try');
  const [read1, setFacts] = useState<{ facts: PriceFacts; at: number } | undefined>();
  const now = useNow(1000);
  // between two reads the ledger is counted on from the last one, so that a wait counts down and a button unlocks by itself (the next read confirms it)
  const facts = read1 === undefined ? undefined : { ...read1.facts, latest: read1.facts.latest + ledgersSince(read1.at, now) };
  const [problem, setProblem] = useState('');
  const [exits, setExits] = useState<{ ledger: number; reason: number }[]>([]);
  const [alarmSeen, setAlarmSeen] = useState<{ jump: number | undefined; ledger: number } | undefined>();
  const watch = useRef(onWatch);
  watch.current = onWatch;

  const read = useCallback(async (): Promise<boolean> => {
    if (controls === undefined) return false;
    try {
      const found = await api.readMove(address);
      setFacts({ facts: found.facts, at: Date.now() });
      setProblem('');
      setExits(found.exits);
      // the status page has no watch of its own: while the price stands moved it is read again with every read; the wallet page watches by itself
      if (found.facts.moved && where === 'status') watch.current?.();
      return found.facts.moved;
    } catch (error) {
      setProblem('The practice state could not be read just now. It is not known, not assumed. The page tries again by itself, a little later each time.');
      throw error;
    }
  }, [controls, address, api, where]);

  // read when this section opens and while it is open, on the page's schedule; nothing is read while it is shut
  usePolled(read, open || where === 'status');

  // the ledger at which this page first saw the alarm on for this jump
  useEffect(() => {
    if (facts === undefined || alarm === undefined || alarm === 0 || !facts.moved) return;
    setAlarmSeen((seen) => (seen !== undefined && seen.jump === facts.lastJumpLedger ? seen : { jump: facts.lastJumpLedger, ledger: facts.latest }));
  }, [alarm, facts]);

  const after = useCallback(
    (ok: boolean) => {
      void read().catch(() => undefined);
      if (ok) watch.current?.();
    },
    [read],
  );
  const call = usePracticeCall(after);

  if (controls === undefined) return null;

  const jumpVerdict = facts ? judgeJump(facts) : undefined;
  const restoreVerdict = facts ? judgeRestore(facts) : undefined;
  const since = facts?.lastJumpLedger === undefined || facts === undefined ? undefined : Math.max(0, facts.latest - facts.lastJumpLedger);
  const seenAlarm = alarmSeen !== undefined && facts?.lastJumpLedger !== undefined && alarmSeen.jump === facts.lastJumpLedger ? alarmSeen.ledger : undefined;
  const exitAfterJump = facts?.lastJumpLedger === undefined ? undefined : exits.find((exit) => exit.ledger >= (facts.lastJumpLedger as number));
  const working = call.busy !== '' ? 'A practice request is on its way. This is available again when it is answered.' : undefined;
  const needStack = stack !== 'stack1' ? 'These move the Stack 1 practice price. Choose Stack 1 above to use them.' : undefined;

  return (
    <>
      <Notice tone="warning">
        <p>
          <strong>Practice only.</strong> These use practice money on the test network and our practice price market. A practice account of the site signs them and pays their network fee, not your wallet and not you. Limits are read from the chain, so they hold for everyone at once.
        </p>
      </Notice>
      {problem !== '' && <p className="ap-small">{problem}</p>}
      {facts !== undefined && (
        <Facts
          rows={[
            { label: 'Practice price now', value: `${priceOf(facts.price)} (the last closed one-minute round)`, mono: true },
            { label: 'Real XLM price', value: `${priceOf(facts.reference)} (Reflector). The practice price follows it in small steps and pauses while a visitor's move stands.`, mono: true },
            { label: 'Is it moved?', value: facts.moved ? `Yes${since !== undefined ? `, ${ledgersText(since)} ago, by a visitor of this site` : ''}` : 'No' },
            { label: 'Read', value: `Read by itself while this section is open. After a move or a restore the price shows the new value within about two minutes.` },
          ]}
        />
      )}
      {facts?.moved && address !== undefined && where === 'status' && (
        <Facts
          rows={[
            { label: 'Moved in ledger', value: String(facts.lastJumpLedger ?? 'unknown'), mono: true },
            { label: 'Alarm', value: alarm === undefined ? 'This wallet is not armed on Stack 1, so there is no alarm to watch.' : alarm === 0 ? 'Quiet so far.' : `On (alarm ${alarm})${seenAlarm !== undefined ? `, first seen by this page at ledger ${seenAlarm}` : ''}.` },
            { label: 'Exit of this wallet', value: exitAfterJump !== undefined ? `${exitCauseText(exitAfterJump.ledger, exitAfterJump.reason).replace(/\.$/, '')}${facts.lastJumpLedger !== undefined ? ` (${ledgersText(exitAfterJump.ledger - facts.lastJumpLedger)} after the move)` : ''}.` : 'Not yet.' },
          ]}
        />
      )}
      <PracticeFunds address={address} stack="stack1" after={() => onFunded?.()} />
      <PracticeCard
        id="practice-move"
        title="Move the practice price"
        brief={PRACTICE_BRIEFS.move}
        label="Move the practice price"
        blocked={needStack ?? working ?? jumpBlocked(jumpVerdict)}
        onClick={() => void call.run('practice-move', 'Move the price', '/api/practice/jump', undefined, `Watch the alarm in your wallet's state. It can be put back from ${PRACTICE_LIMITS.restoreAfter} ledgers (${waitText(PRACTICE_LIMITS.restoreAfter)}) after the move.`)}
      >
        <Notice tone="warning">
          <p>
            <strong>Moving the practice price sets off the alarm for every wallet armed in the shared Stack 1 practice pool, other people&apos;s included, and our bot will exit them all.</strong>
          </p>
        </Notice>
      </PracticeCard>
      <PracticeCard
        id="practice-restore"
        title="Put the price back"
        brief={{ what: 'Sells the practice tokens again, which puts the practice price back where it was.', prompts: PRACTICE_BRIEFS.move.prompts, undo: 'You can move it again, from 24 ledgers (about 2 minutes) after it is put back.' }}
        label="Put the price back"
        blocked={needStack ?? working ?? restoreBlocked(restoreVerdict, since)}
        onClick={() => void call.run('practice-restore', 'Put the price back', '/api/practice/restore', undefined, `The price shows the new value, and the alarm clears, within about two minutes. ${SETTLING.text.split('. ').slice(-1)[0]}`)}
      />
      <details className="ap-details">
        <summary>{MOVE_ALARMS_WHY.title}</summary>
        {MOVE_ALARMS_WHY.text.map((line) => (
          <p className="ap-small" key={line}>
            {line}
          </p>
        ))}
      </details>
      <details className="ap-details">
        <summary>{SETTLING.title}</summary>
        <p className="ap-small">{SETTLING.text}</p>
      </details>
      {address !== undefined && stack === 'stack1' && <NextStep stackName="Stack 1" action="move the price" wallet={wallet} where={where} />}
      {address === undefined && <p className="ap-small">{WHY.noPasskey}</p>}
      {recent && <RecentList />}
    </>
  );
}
