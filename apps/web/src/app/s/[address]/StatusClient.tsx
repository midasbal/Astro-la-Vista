'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ALARM_2_NOTE, ALARM_3_NOTE, ALARM_6_NOTE, STACK_LABELS, fmt, unservedRunText } from '@astro/chain';
import { EXIT_DUST, backstopDetails, backstopSentence, readLastExit, readPoolStatus } from '@astro/wallet';
import type { PoolStatus } from '@astro/wallet';
import { explorerUrl, makeChain, poolRead, stackIds } from '../../../lib/client.ts';
import type { StackId } from '../../../lib/client.ts';
import { ledgerLine, priceText } from '../../../lib/format.ts';
import { StrangerAsk } from './StrangerAsk.tsx';
import { PracticePanel } from '../../w/PracticePanel.tsx';
import { StackSwitch } from '../../w/StackSwitch.tsx';
import { messageOf } from '../../w/useAction.ts';

const money = (stroops: bigint): string => fmt(stroops, 4);
const percent = (value: bigint): string => `${(Number(value) / 1e5).toFixed(2)} percent`;

/** The public status of a wallet on one stack. Every number is read from the policy, the pool or the backstop when the page opens; nothing is worked out here. */
export function StatusClient({ address, initialStack, reaction }: { address: string; initialStack: StackId; reaction?: string }) {
  const ids = stackIds();
  const [stack, setStack] = useState<StackId>(ids.includes(initialStack) ? initialStack : 'stack1');
  const [status, setStatus] = useState<PoolStatus | undefined>();
  const [problem, setProblem] = useState('');
  const [reading, setReading] = useState(false);
  // what the read is at, in one plain line, while the first read of a stack is made
  const [stage, setStage] = useState('');
  // only the newest read may write to the screen (a switch of stack, or Refresh pressed twice, makes an older one stale)
  const newest = useRef(0);
  // the newest exit the policy recorded for this wallet, with the alarm it recorded (read apart, so the page does not wait for it)
  const [lastExit, setLastExit] = useState<string | undefined>();

  const load = useCallback(async () => {
    const mine = ++newest.current;
    setReading(true);
    setStage('Reading from the chain...');
    try {
      // the last good reading stays on screen while the next one is read, and after a failed one (with the failure said beside it)
      const read = poolRead(makeChain(), stack);
      const found = await readPoolStatus(read, address, { onStage: (line) => mine === newest.current && setStage(line) });
      if (mine !== newest.current) return;
      setStatus(found);
      setProblem('');
      if (found.armed === undefined) setLastExit(undefined);
      else void readLastExit(read, address, found.armed.armedLedger).then((exit) => mine === newest.current && setLastExit(exit?.text), () => undefined);
    } catch (error) {
      if (mine === newest.current) setProblem(messageOf(error));
    } finally {
      if (mine === newest.current) setReading(false);
    }
  }, [address, stack]);

  useEffect(() => {
    void load();
  }, [load]);

  const choose = (id: StackId) => {
    newest.current += 1;
    setStatus(undefined);
    setLastExit(undefined);
    setProblem('');
    setStack(id);
    window.history.replaceState(null, '', `?stack=${id}`);
  };

  const decimals = status?.armed?.decimals ?? 7;
  const tag = status?.priceNote !== undefined ? ' (practice price)' : '';
  const alarm = status?.alarm;
  return (
    <section>
      <StackSwitch ids={ids} value={stack} onChange={choose} disabled={reading && status === undefined} />
      <p>
        Address: <code>{address}</code> (<a href={explorerUrl(address)} rel="noopener noreferrer" target="_blank">open in explorer</a>) <button disabled={reading && status === undefined} onClick={() => void load()}>Refresh</button>{' '}
        <span aria-hidden="true" className="refreshing">{reading && status !== undefined ? 'refreshing' : '\u00a0'}</span>
      </p>
      {reading && status === undefined && <p role="status">{stage}</p>}
      {status !== undefined && <p role="status">{ledgerLine(status.ledger, status.consistent !== false)}</p>}
      {problem !== '' && (
        <p role="alert" className="alert">
          {problem}
        </p>
      )}
      {status !== undefined && !status.wallet.exists && <p>There is no wallet at this address.</p>}
      {status !== undefined && status.wallet.exists && (
        <>
          <h2>{STACK_LABELS[status.stack]}</h2>
          <h3>Alarm</h3>
          {alarm === undefined ? (
            <p aria-live="polite">
              <span aria-hidden="true">○</span>{' '}
              {status.unservedRun !== undefined ? unservedRunText(status.unservedRun) : 'Not armed on this pool. There is no exit rule here, so there is no alarm to read.'}
            </p>
          ) : (
            <p aria-live="polite">
              <span aria-hidden="true" className={alarm === 0 ? 'light quiet' : 'light on'}>●</span> {alarm === 0 ? 'Quiet' : `Alarm ${alarm} is on`}: {status.alarmText}
            </p>
          )}
          {alarm === 2 && <p>{ALARM_2_NOTE}</p>}
          {alarm === 3 && <p>{ALARM_3_NOTE}</p>}
          {alarm === 6 && <p>{ALARM_6_NOTE}</p>}
          {lastExit !== undefined && <p>{lastExit}</p>}
          <h3>Wallet</h3>
          <ul>
            <li>State: {status.wallet.state}</li>
            {status.run !== undefined && <li>Pool: run {status.run} of Stack 2</li>}
            <li>
              {status.symbol} held by the wallet: {money(status.wallet.balance)}
            </li>
            {status.armed !== undefined && (
              <li>
                Exit rule {status.armed.rule}, level {status.armed.levelName}. It guards the share rate of {status.armed.guarded.length} reserve{status.armed.guarded.length === 1 ? '' : 's'} you hold and watches the price of {status.watched.length} reserve{status.watched.length === 1 ? '' : 's'}, the ones listed below.
              </li>
            )}
          </ul>
          <h3>Position</h3>
          {status.position === undefined || status.position.value < EXIT_DUST ? (
            <p>Nothing is supplied in {status.symbol}.</p>
          ) : (
            <ul>
              <li>
                Supplied: {money(status.position.value)} {status.symbol}
              </li>
              <li>
                Can really be withdrawn now: {money(status.position.canWithdraw)} {status.symbol}
                {status.position.partial ? ' (less than the whole position: the pool lends out most of what is supplied, and Blend only lets out what keeps it under its limit)' : ' (all of it)'}
              </li>
            </ul>
          )}
          {status.watched.length > 0 && (
            <>
              <h3>Prices the rule watches</h3>
              <p>These are the pool's reserves that count as collateral, plus the one you supplied. A move in any of them can set the alarm off.</p>
              {status.priceNote !== undefined && <p>{status.priceNote}</p>}
              <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th>Anchor (when armed){tag}</th>
                    <th>Price now{tag}</th>
                    <th>Quiet between</th>
                    <th>Price age</th>
                  </tr>
                </thead>
                <tbody>
                  {status.watched.map((line) => (
                    <tr key={line.symbol}>
                      <td>{line.symbol}</td>
                      <td className="num">{priceText(line.anchor, decimals)}</td>
                      <td className="num">{line.oracleFailed ? 'the oracle did not answer' : priceText(line.price, decimals)}</td>
                      <td className="num">
                        {priceText(line.lower, decimals)} to {priceText(line.upper, decimals)}
                      </td>
                      <td className="num">{line.priceAgeSeconds === undefined ? 'none' : `${line.priceAgeSeconds} seconds`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </>
          )}
          <h3>The backstop</h3>
          <p>{backstopSentence(status.status?.threshold ?? status.backstop.threshold, status.status?.warning_line ?? status.backstop.warningLine).text}</p>
          <details>
            <summary>Details</summary>
            <ul>
              <li>{backstopDetails(status.status?.threshold ?? status.backstop.threshold, status.status?.warning_line ?? status.backstop.warningLine)}</li>
              {status.status !== undefined && (
                <>
                  <li>After the pool's bad debt is auctioned it would read {money(status.status.threshold_after)}.</li>
                  <li>
                    Share of the cover queued to leave: {percent(status.status.queued_pct)} (alarm 2 at {percent(status.status.queue_limit)}).
                  </li>
                </>
              )}
            </ul>
          </details>
          {status.verdict !== undefined && (
            <>
              <h3>Could a stranger exit this wallet now?</h3>
              <p>
                The policy says {status.verdict.code === 0 ? 'yes' : 'no'} (answer {status.verdict.code}): {status.verdict.text}
              </p>
            </>
          )}
          {status.armed !== undefined && <StrangerAsk address={address} stack={stack} status={status} lastExit={lastExit} reaction={reaction} />}
          <p>
            <a href="/w">Your wallet</a>
          </p>
        </>
      )}
      <PracticePanel
        address={address}
        stack={stack}
        {...(stack === 'stack1' && alarm !== undefined ? { alarm } : {})}
        {...(status !== undefined && status.wallet.exists ? { wallet: { armed: status.armed !== undefined, hasSupplied: status.position !== undefined && status.position.value >= EXIT_DUST } } : {})}
        onWatch={() => void load()}
        onFunded={() => void load()}
      />
    </section>
  );
}
