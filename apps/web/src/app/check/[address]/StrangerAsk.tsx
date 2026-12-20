'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { StrangerWallet, STRANGER_TEXT, answerIsCurrent, askKey, askNetworkAsStranger, noAnswer } from '@astro/wallet';
import type { AskedAnswer, PoolStatus } from '@astro/wallet';
import { Mark } from '../../../components/app/kit.tsx';
import { makeChain, poolRead } from '../../../lib/client.ts';
import type { StackId } from '../../../lib/client.ts';

/** The words the answer is shown under, by what it says. */
const KIND_WORD: Record<AskedAnswer['kind'], string> = { accepted: 'would be accepted', refused: 'would be refused', nothing: 'nothing to ask', unknown: 'no answer', partial: 'partly answered' };

/** What a stranger check shows: its words, the button, and the answer once there is one. A view only; StrangerAsk asks the network. */
export function StrangerView({ asking, answer, onAsk, ledgerNote, children }: { asking: boolean; answer: AskedAnswer | undefined; onAsk: () => void; ledgerNote?: string | undefined; children?: ReactNode }) {
  return (
    <div className="ap-stranger">
      <p className="ap-stranger-about">{STRANGER_TEXT.about}</p>
      <p className="ap-stranger-action">
        <button type="button" className="primary" onClick={onAsk} disabled={asking}>
          {asking ? STRANGER_TEXT.asking : STRANGER_TEXT.button}
        </button>
      </p>
      <div aria-live="polite">
        {answer !== undefined && (
          <div className="ap-answer" data-tone={answer.kind === 'accepted' ? 'alarm' : answer.kind === 'refused' ? 'quiet' : 'unread'}>
            <p className="ap-answer-head">
              <Mark tone={answer.kind === 'accepted' ? 'alarm' : answer.kind === 'refused' ? 'quiet' : 'unread'} />
              <span>{KIND_WORD[answer.kind]}</span>
            </p>
            <p>{answer.text}</p>
            {ledgerNote !== undefined && <p className="ap-small">{ledgerNote}</p>}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

/**
 * One button: the network is asked, as an address that belongs to no one, whether this wallet's whole exit would go through. Nothing is signed or sent. An answer is about
 * the state it was asked on: when the status now reads differently (the alarm came on, the bot exited), it is cleared.
 */
export function StrangerAsk({ address, stack, status, children }: { address: string; stack: StackId; status: PoolStatus; children?: ReactNode }) {
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<AskedAnswer | undefined>();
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
  const shown = answer !== undefined && answerIsCurrent(answer, status) ? answer : undefined;
  return (
    <StrangerView asking={asking} answer={shown} onAsk={() => void ask()} ledgerNote={shown?.ledger !== undefined ? `Asked on the status read at ledger ${shown.ledger}.` : undefined}>
      {children}
    </StrangerView>
  );
}
