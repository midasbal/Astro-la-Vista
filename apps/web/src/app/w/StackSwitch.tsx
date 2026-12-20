'use client';

import { STACK_LABELS } from '@astro/chain';
import type { StackId } from '../../lib/client.ts';

const SAYS: Record<StackId, string> = {
  stack1: "Blend's own testnet pool, lending test XLM. The practice price follows the real XLM price.",
  stack2: 'Our own copy of Blend with practice tokens. A lab: it lets borrowing and an attack be shown without touching anything real.',
};

/** The stack switch: two choices, each with one line about what it is. Stack 1 is the default; Stack 2 is a lab. While an action is working the choice is held, and the line says so. */
export function StackSwitch({ ids, value, onChange, held }: { ids: StackId[]; value: StackId; onChange: (id: StackId) => void; held?: string | undefined }) {
  return (
    <fieldset className="ap-choices">
      <legend className="ap-field-label">Which pool</legend>
      <div className="ap-choice-row">
        {ids.map((id) => (
          <label key={id} className="ap-choice" data-on={value === id ? 'true' : 'false'}>
            <input type="radio" name="stack" checked={value === id} disabled={held !== undefined} onChange={() => onChange(id)} />
            <span className="ap-choice-name">{STACK_LABELS[id]}</span>
            <span className="ap-choice-text">{SAYS[id]}</span>
          </label>
        ))}
      </div>
      {held !== undefined && <p className="ap-why-line">{held}</p>}
    </fieldset>
  );
}
