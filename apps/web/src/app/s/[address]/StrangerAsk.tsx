'use client';

import { useEffect, useState } from 'react';
import { StrangerWallet, STRANGER_TEXT, answerIsCurrent, askKey, askNetworkAsStranger, noAnswer } from '@astro/wallet';
import type { AskedAnswer, PoolStatus } from '@astro/wallet';
import { makeChain, poolRead } from '../../../lib/client.ts';
import type { StackId } from '../../../lib/client.ts';

/**
 * One button: the network is asked, as an address that belongs to no one, whether this wallet's whole exit would go through. Nothing is signed or
 * sent. Beside the answer, the newest exit the policy recorded for this wallet (the bot's, when it came), and how fast the bot was in the recorded rescue.
 */
export function StrangerAsk({ address, stack, status, lastExit, reaction }: { address: string; stack: StackId; status: PoolStatus; lastExit: string | undefined; reaction: string | undefined }) {
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<AskedAnswer | undefined>();
  // an answer is about the state it was asked on: when the status now reads differently (the alarm came on, the bot exited), it is cleared
  useEffect(() => {
    setAnswer((current) => (current !== undefined && !answerIsCurrent(current, status) ? undefined : current));
  }, [status]);
  const ask = async () => {
    setAsking(true);
    setAnswer(undefined);
    // what the answer is about, taken now: the status can change while the network is being asked
    const about = { key: askKey(status), ledger: status.ledger };
    try {
      const chain = makeChain();
      const spec = await StrangerWallet.loadSpec(chain);
      setAnswer({ ...(await askNetworkAsStranger(poolRead(chain, stack), address, status, spec)), ...about });
    } catch (error) {
      setAnswer({ ...noAnswer(error instanceof Error ? (error.message.split('\n')[0] ?? 'an error') : 'an error'), ...about });
    } finally {
      setAsking(false);
    }
  };
  return (
    <section>
      <h4>{STRANGER_TEXT.heading}</h4>
      <p>{STRANGER_TEXT.about}</p>
      <p>
        <button type="button" className="primary" onClick={() => void ask()} disabled={asking}>
          {asking ? STRANGER_TEXT.asking : STRANGER_TEXT.button}
        </button>
      </p>
      {answer !== undefined && answerIsCurrent(answer, status) && (
        <p role="status">
          {answer.text}{answer.ledger !== undefined ? ` (Asked on the status read at ledger ${answer.ledger}.)` : ''}
        </p>
      )}
      {lastExit !== undefined && <p>The newest exit the policy recorded for this wallet: {lastExit}</p>}
      <p>
        {STRANGER_TEXT.botNote}
        {reaction !== undefined ? ` ${reaction}` : ''}
      </p>
    </section>
  );
}
