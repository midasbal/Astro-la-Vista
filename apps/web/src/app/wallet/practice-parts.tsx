'use client';

import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import type { Said } from '@astro/chain';
import { useNotify } from '../../components/app/Notices.tsx';
import { PRACTICE_BRIEFS, practiceFailureNext, stackName } from '../../landing/wallet-page.ts';
import type { Brief, StackKey } from '../../landing/wallet-page.ts';
import { Facts } from '../../components/app/kit.tsx';
import { ActionButtons } from './parts.tsx';
import { useWalletApi } from './wallet-api.tsx';

/** What a practice request answers, said as notices: working while it is sent, then the answer in its own plain words with its transaction. */
export function usePracticeCall(after: (ok: boolean) => void) {
  const { notify } = useNotify();
  const post = useWalletApi().practice.post;
  const [busy, setBusy] = useState('');
  const run = useCallback(
    async (id: string, name: string, path: string, body: unknown, next?: string): Promise<Said> => {
      setBusy(id);
      notify({ id, action: name, state: 'working', text: `Sending ${name.toLowerCase()} to the site. A practice account signs and pays; this takes a few seconds.`, waiting: 'the network' });
      const answer = await post(path, body);
      setBusy('');
      if (answer.ok) notify({ id, action: name, state: 'done', text: answer.what, ...(next !== undefined ? { next } : {}), ...(answer.hash !== undefined ? { tx: answer.hash } : {}) });
      else notify({ id, action: name, state: 'failed', text: answer.what, next: practiceFailureNext(answer.limit) });
      after(answer.ok);
      return answer;
    },
    [notify, after, post],
  );
  return { busy, run };
}

/** One practice action: what it does, what it costs the visitor (nothing), whether it can be undone, and its button with the reason when it is not available. */
export function PracticeCard({ id, title, brief, label, blocked, onClick, anchor = true, working = false, children }: { id: string; anchor?: boolean; title: string; brief: Brief; label: string; blocked?: string | undefined; onClick: () => void; working?: boolean; children?: ReactNode }) {
  return (
    <div className="ap-action" {...(anchor ? { id } : {})}>
      <h3 className="ap-sub">{title}</h3>
      <p className="ap-sub-text">{brief.what}</p>
      {children}
      <ActionButtons specs={[{ key: id, label, onClick, blocked, primary: true, working }]} />
      <details className="wp-fold">
        <summary>What happens</summary>
        <div className="wp-fold-body">
          {brief.more !== undefined && <p className="ap-small">{brief.more}</p>}
          <Facts
            rows={[
              { label: 'Passkey prompts', value: brief.prompts },
              { label: 'Can it be undone?', value: brief.undo },
            ]}
          />
        </div>
      </details>
    </div>
  );
}

/** Get practice funds: shared by the practice controls and by the pool section of the wallet page (a Stack 2 wallet with no practice USDC finds it where it looks for its assets). */
export function PracticeFunds({ address, stack, after, busyElsewhere, anchor = true }: { address: string | undefined; stack: StackKey; after: () => void; busyElsewhere?: boolean; anchor?: boolean }) {
  const call = usePracticeCall(useCallback((ok: boolean) => ok && after(), [after]));
  const brief = PRACTICE_BRIEFS.funds(stack);
  const blocked = address === undefined ? 'Sign in to a wallet first: practice funds go to your wallet.' : call.busy !== '' ? 'Practice funds are on their way. This is available again when they arrive.' : busyElsewhere === true ? 'Another action is working. This is available again when it finishes.' : undefined;
  return (
    <PracticeCard
      id="practice-funds"
      anchor={anchor}
      title={`Get practice funds on ${stackName(stack)}`}
      brief={brief}
      label="Get practice funds"
      working={call.busy === 'practice-funds'}
      blocked={blocked}
      onClick={() => void call.run('practice-funds', 'Practice funds', '/api/practice/drip', { wallet: address, stack }, 'They show in your wallet in a few seconds.')}
    />
  );
}
