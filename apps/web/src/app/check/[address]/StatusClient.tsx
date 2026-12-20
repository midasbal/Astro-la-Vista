'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { UserError } from '@astro/chain';
import { EXIT_DUST, STRANGER_TEXT, readPoolStatus } from '@astro/wallet';
import type { PoolStatus } from '@astro/wallet';
import { STATUS_PAGE, pickStack } from '../../../landing/wallet-status.ts';
import type { StackKey } from '../../../landing/wallet-status.ts';
import { makeChain, poolRead, stackIds } from '../../../lib/client.ts';
import { readLastExitWithTx } from '../../../lib/last-exit.ts';
import type { LastExit } from '../../../lib/last-exit.ts';
import { NoticeProvider } from '../../../components/app/Notices.tsx';
import { PracticePanel } from '../../wallet/PracticePanel.tsx';
import { StatusView } from './StatusView.tsx';
import type { ReadProblem, RecordedWallet } from './StatusView.tsx';
import { StrangerAsk } from './StrangerAsk.tsx';

/** What a failed read says: our own words for a refusal we know (an address that is not our wallet), the plain generic ones for anything else. Never an error code. */
export function problemOf(error: unknown): ReadProblem {
  if (error instanceof UserError) return { headline: error.message, next: 'Only wallets made on this site can be read here. Check the address and try again.' };
  return { headline: 'This wallet could not be read just now.', next: STATUS_PAGE.readFailed };
}

/**
 * The public status of a wallet, read on every stack the site serves at once (website readers only, in parallel). It shows the stack where the wallet is armed, else the one where it
 * holds money, unless the link named a stack. Every number is read from the policy, the pool or the backstop when the page opens; nothing is worked out here but the words.
 */
export function StatusClient({ address, named, reaction, recorded }: { address: string; named?: StackKey; reaction?: string; recorded?: RecordedWallet }) {
  const ids = stackIds() as StackKey[];
  const [statuses, setStatuses] = useState<Partial<Record<StackKey, PoolStatus>>>({});
  const [failures, setFailures] = useState<Partial<Record<StackKey, unknown>>>({});
  const [loaded, setLoaded] = useState(false);
  const [reading, setReading] = useState(true);
  const [readAt, setReadAt] = useState<number | undefined>();
  const [manual, setManual] = useState<StackKey | undefined>();
  const [problem, setProblem] = useState<ReadProblem | undefined>();
  const [lastExit, setLastExit] = useState<LastExit | undefined>();
  // only the newest read may write to the screen (Refresh pressed twice, or a read that comes back late, makes an older one stale)
  const newest = useRef(0);

  const load = useCallback(async () => {
    const mine = ++newest.current;
    setReading(true);
    const chain = makeChain();
    const settled = await Promise.allSettled(ids.map((id) => readPoolStatus(poolRead(chain, id), address)));
    if (mine !== newest.current) return;
    const got: Partial<Record<StackKey, PoolStatus>> = {};
    const lost: Partial<Record<StackKey, unknown>> = {};
    settled.forEach((result, i) => {
      const id = ids[i] as StackKey;
      if (result.status === 'fulfilled') got[id] = result.value;
      else lost[id] = result.reason;
    });
    if (Object.keys(got).length > 0) {
      // the last good reading of a stack that now failed stays on screen, with the failure said beside it
      setStatuses((before) => ({ ...before, ...got }));
      setProblem(undefined);
    } else {
      const first = Object.values(lost).find((reason) => reason instanceof UserError) ?? Object.values(lost)[0];
      setProblem(problemOf(first));
    }
    setFailures(lost);
    setLoaded(true);
    setReadAt(Date.now());
    setReading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address]);

  useEffect(() => {
    void load();
  }, [load]);

  const reads = ids.map((id) => ({ id, ...(statuses[id] !== undefined ? { status: statuses[id] as PoolStatus } : {}) }));
  const picked = pickStack(reads, EXIT_DUST, manual ?? named);
  const status = picked.id === undefined ? undefined : statuses[picked.id];
  const armedLedger = status?.armed?.armedLedger;
  const armed = status?.armed !== undefined;
  const chosen = picked.id;

  // the newest exit the policy recorded for this wallet on the shown stack, with its transaction (read apart, so the page does not wait for it)
  useEffect(() => {
    setLastExit(undefined);
    if (chosen === undefined || !armed) return;
    let live = true;
    readLastExitWithTx(poolRead(makeChain(), chosen), address, armedLedger).then(
      (exit) => live && setLastExit(exit),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [address, chosen, armed, armedLedger, status?.ledger]);

  const choose = (id: StackKey) => {
    setManual(id);
    window.history.replaceState(null, '', `?stack=${id}`);
  };

  const failed = ids.filter((id) => failures[id] !== undefined && !(Object.keys(failures).length === ids.length && picked.id === undefined));
  return (
    <NoticeProvider>
    <StatusView
      address={address}
      ids={ids}
      loaded={loaded}
      reading={reading}
      readAt={readAt}
      status={status}
      picked={picked}
      failed={failed}
      problem={problem}
      lastExit={lastExit}
      recorded={recorded}
      reaction={reaction}
      botNote={STRANGER_TEXT.botNote}
      onRefresh={() => void load()}
      onChoose={choose}
      stranger={status !== undefined && status.armed !== undefined ? <StrangerAsk address={address} stack={status.stack} status={status} /> : null}
      practice={
        <PracticePanel
          address={address}
          stack={status?.stack ?? 'stack1'}
          {...(status?.stack === 'stack1' && status.alarm !== undefined ? { alarm: status.alarm } : {})}
          {...(status !== undefined && status.wallet.exists ? { wallet: { armed: status.armed !== undefined, hasSupplied: status.position !== undefined && status.position.value >= EXIT_DUST } } : {})}
          where="status"
          recent
          onWatch={() => void load()}
          onFunded={() => void load()}
        />
      }
    />
    </NoticeProvider>
  );
}
