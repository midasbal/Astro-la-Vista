'use client';

import { useState } from 'react';
import { StrangerWallet, STRANGER_TEXT, askNetworkAsStranger } from '@astro/wallet';
import type { PoolStatus, StrangerAnswer } from '@astro/wallet';
import { makeChain, poolRead } from '../../../lib/client.ts';
import type { StackId } from '../../../lib/client.ts';

/**
 * One button: the network is asked, as an address that belongs to no one, whether this wallet's whole exit would go through. Nothing is signed or
 * sent. Beside the answer, the newest exit the policy recorded for this wallet (the bot's, when it came), and how fast the bot was in the recorded rescue.
 */
export function StrangerAsk({ address, stack, status, lastExit, reaction }: { address: string; stack: StackId; status: PoolStatus; lastExit: string | undefined; reaction: string | undefined }) {
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<StrangerAnswer | undefined>();
  const ask = async () => {
    setAsking(true);
    setAnswer(undefined);
    try {
      const chain = makeChain();
      const spec = await StrangerWallet.loadSpec(chain);
      setAnswer(await askNetworkAsStranger(poolRead(chain, stack), address, status, spec));
    } catch (error) {
      setAnswer({ kind: 'unknown', text: `Unknown. The network could not be asked: ${error instanceof Error ? (error.message.split('\n')[0] ?? 'an error') : 'an error'}. Nothing was sent.` });
    } finally {
      setAsking(false);
    }
  };
  return (
    <section>
      <h4>{STRANGER_TEXT.heading}</h4>
      <p>{STRANGER_TEXT.about}</p>
      <p>
        <button type="button" onClick={() => void ask()} disabled={asking}>
          {asking ? STRANGER_TEXT.asking : STRANGER_TEXT.button}
        </button>
      </p>
      {answer !== undefined && <p role="status">{answer.text}</p>}
      {lastExit !== undefined && <p>The newest exit the policy recorded for this wallet: {lastExit}</p>}
      <p>
        {STRANGER_TEXT.botNote}
        {reaction !== undefined ? ` ${reaction}` : ''}
      </p>
    </section>
  );
}
