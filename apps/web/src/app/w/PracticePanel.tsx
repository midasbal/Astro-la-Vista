'use client';

// The practice controls: get practice funds, move the practice price, put it back. Everything here is practice (testnet practice money
// and a practice market); a practice account of the site signs these calls, not the visitor's wallet, and the site's server judges every
// limit from the chain. The state shown is read from the chain by this page, as everything else is.
import { useCallback, useEffect, useRef, useState } from 'react';
import { armedStateOf, practiceNext } from '@astro/wallet';
import { ALARM_3_SHORT, PRACTICE_LIMITS, exitCauseText, judgeJump, ledgersText, judgeRestore, readExits, readMoveFacts } from '@astro/chain';
import type { MoveFacts, Said } from '@astro/chain';
import { appConfig } from '../../lib/config.ts';
import { CoverPanel } from './CoverPanel.tsx';
import { post } from './practiceCalls.ts';
import { makeChain, stack1, stackIds, txUrl } from '../../lib/client.ts';
import type { StackId } from '../../lib/client.ts';

type Facts = MoveFacts & { price: bigint | undefined; reference: bigint | undefined; displaced: bigint };
/** Prices carry 14 decimals. */
const priceOf = (value: bigint | undefined): string => (value === undefined ? 'not read' : (Number(value) / 1e14).toFixed(5));

export interface PracticePanelProps {
  /** The wallet that gets practice funds, and whose exit is watched. */
  address?: string;
  /** Which stack the funds are for (lumens on Stack 1, practice USDC on Stack 2). */
  stack: StackId;
  /** The wallet's alarm on Stack 1 right now, as the page read it (to note the ledger it first turned on). */
  alarm?: number;
  /** Called after every state read while the price is moved, so a page can refresh what it shows. */
  onWatch?: () => void;
  /** Called after practice funds were sent to the wallet, so the page can read the wallet again and show them. */
  onFunded?: () => void;
  /** Where the wallet stands on this stack, as the page read it, for the words at the foot of the panel (undefined: not read yet). */
  wallet?: { armed: boolean; hasSupplied: boolean };
}

/** The sentence at the foot of a practice panel, from the wallet's state. */
export function NextStep({ stackName, action, wallet, address, stack, onWatch }: { stackName: string; action: 'pull the cover' | 'move the price'; wallet: PracticePanelProps['wallet']; address: string; stack: string; onWatch: boolean }) {
  const next = practiceNext(armedStateOf(wallet), stackName, action, onWatch ? 'status' : 'wallet');
  return (
    <p>
      {next.before}
      {next.link !== undefined && (
        <>
          {' '}
          <a href={`/s/${address}?stack=${stack}`}>{next.link}</a>
        </>
      )}
      {next.after}
    </p>
  );
}

/** The practice controls of Stack 1: the price of the practice market. Stack 2 has its own, the second cover (CoverPanel). */
export function PracticePanel(props: PracticePanelProps) {
  return props.stack === 'stack2' && appConfig.practiceControls?.cover2 !== undefined ? <CoverPanel {...props} /> : <PricePanel {...props} />;
}

function PricePanel({ address, stack, alarm, onWatch, onFunded, wallet }: PracticePanelProps) {
  const controls = appConfig.practiceControls;
  const [facts, setFacts] = useState<Facts | undefined>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState<(Said & { title: string }) | undefined>();
  const [exits, setExits] = useState<{ ledger: number; reason: number }[]>([]);
  const [alarmSeen, setAlarmSeen] = useState<{ jump: number | undefined; ledger: number } | undefined>();
  const watch = useRef(onWatch);
  watch.current = onWatch;

  const read = useCallback(async () => {
    if (controls === undefined) return;
    try {
      const chain = makeChain();
      const found = await readMoveFacts(chain, stack1(), controls.jumper);
      setFacts(found);
      setProblem('');
      const policy = stack1().policy;
      if (address !== undefined && policy !== undefined && found.lastJumpLedger !== undefined) setExits(await readExits(chain, policy, address, found.lastJumpLedger).catch(() => []));
      if (found.moved) watch.current?.();
    } catch {
      setProblem('The practice state could not be read just now. It is not known, not assumed.');
    }
  }, [controls, address]);

  useEffect(() => {
    void read();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void read();
    }, 8000);
    return () => clearInterval(timer);
  }, [read]);

  // the ledger at which this page first saw the alarm on for this jump
  useEffect(() => {
    if (facts === undefined || alarm === undefined || alarm === 0 || !facts.moved) return;
    setAlarmSeen((seen) => (seen !== undefined && seen.jump === facts.lastJumpLedger ? seen : { jump: facts.lastJumpLedger, ledger: facts.latest }));
  }, [alarm, facts]);

  if (controls === undefined) return null;

  const act = async (title: string, path: string, body?: unknown) => {
    setBusy(title);
    setSaid(undefined);
    const answer = await post(path, body);
    setSaid({ ...answer, title });
    setBusy('');
    void read();
    if (answer.ok && path.endsWith('/drip')) onFunded?.();
  };

  // a limit (used up for today, wait a little, already moved) is an answer, not an error; only a real failure is shown as an alert
  const failed = said !== undefined && !said.ok && !said.pending && (said.limit === undefined || ['failed', 'network', 'server', 'off', 'input', 'wallet'].includes(said.limit));
  const jumpVerdict = facts ? judgeJump(facts) : undefined;
  const restoreVerdict = facts ? judgeRestore(facts) : undefined;
  const ids = stackIds();
  const dripWhat = stack === 'stack1' ? `${Number(PRACTICE_LIMITS.drip.xlm / 10_000_000n)} test lumens` : `${Number(PRACTICE_LIMITS.drip.pusdc / 10_000_000n)} practice USDC`;
  const seenAlarm = alarmSeen !== undefined && facts?.lastJumpLedger !== undefined && alarmSeen.jump === facts.lastJumpLedger ? alarmSeen.ledger : undefined;
  const exitAfterJump = facts?.lastJumpLedger === undefined ? undefined : exits.find((exit) => exit.ledger >= (facts.lastJumpLedger as number));

  return (
    <section aria-label="Practice controls">
      <h2>Practice controls</h2>
      <p>
        <strong>Practice only.</strong> These use testnet practice money and our practice price market. A practice account of the site signs them, not your wallet. Limits are read from the chain, so
        they hold for everyone at once.
      </p>
      <p>
        The practice price follows the real XLM price (from Reflector) in small steps and pauses while a visitor's move stands. A real move of the XLM price can therefore set off alarm 4 for wallets armed at
        the Cautious or Standard level.
      </p>
      {problem !== '' && <p role="status">{problem}</p>}
      {facts !== undefined && (
        <ul>
          <li>Practice price (last closed one-minute round): {priceOf(facts.price)}. Real XLM price (Reflector): {priceOf(facts.reference)}. Read at ledger {facts.latest}. After a move or a restore the price shows the new value within about two minutes.</li>
          <li>
            The practice price is {facts.moved ? <strong>moved</strong> : 'not moved'}
            {facts.moved && facts.lastJumpLedger !== undefined ? ` (moved ${ledgersText(Math.max(0, facts.latest - facts.lastJumpLedger))} ago by a visitor of this site)` : ''}.
          </li>
          <li>
            Move the price: {jumpVerdict?.ok ? 'allowed now' : jumpVerdict?.text}
          </li>
          <li>
            Put the price back: {restoreVerdict?.ok ? 'allowed now' : restoreVerdict?.text}
          </li>
        </ul>
      )}
      {facts?.moved && address !== undefined && onWatch !== undefined && (
        <ul aria-label="What happened since the move">
          <li>Moved in ledger {facts.lastJumpLedger ?? 'unknown'}.</li>
          <li>Alarm: {alarm === undefined ? 'this wallet is not armed on Stack 1, so there is no alarm to watch' : alarm === 0 ? 'quiet so far' : `on (alarm ${alarm})${seenAlarm !== undefined ? `, first seen by this page at ledger ${seenAlarm}` : ''}`}.</li>
          <li>Exit of this wallet: {exitAfterJump !== undefined ? `${exitCauseText(exitAfterJump.ledger, exitAfterJump.reason).replace(/\.$/, '')}${facts.lastJumpLedger !== undefined ? ` (${ledgersText(exitAfterJump.ledger - facts.lastJumpLedger)} after the move)` : ''}` : 'not yet'}.</li>
        </ul>
      )}
      <p>{ALARM_3_SHORT}</p>
      <p id="jump-warning">
        <strong>Moving the practice price sets off the alarm for every wallet armed in the shared Stack 1 practice pool, other people's included, and our bot will exit them all.</strong>
      </p>
      <p>
        <button disabled={busy !== '' || address === undefined || !ids.includes(stack)} onClick={() => void act('Practice funds', '/api/practice/drip', { wallet: address, stack })}>
          Get practice funds
        </button>
        <button aria-describedby="jump-warning" disabled={busy !== '' || jumpVerdict?.ok === false} onClick={() => void act('Move the practice price', '/api/practice/jump')}>
          Move the practice price
        </button>
        <button disabled={busy !== '' || restoreVerdict?.ok === false} onClick={() => void act('Put the price back', '/api/practice/restore')}>
          Put the price back
        </button>
      </p>
      <p>
        Practice funds: {address === undefined ? 'sign in to a wallet first' : `${dripWhat} to your wallet on this stack, only while it holds little, at most ${PRACTICE_LIMITS.drip.perWalletPerDay} times a day`}. The price move buys practice
        tokens with {Number(PRACTICE_LIMITS.jumpQusd / 10_000_000n)} practice QUSD; putting it back sells them again, {PRACTICE_LIMITS.restoreAfter} ledgers after the move at the earliest.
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
      {address !== undefined && stack === 'stack1' && <NextStep stackName="Stack 1" action="move the price" wallet={wallet} address={address} stack="stack1" onWatch={onWatch !== undefined} />}
    </section>
  );
}
