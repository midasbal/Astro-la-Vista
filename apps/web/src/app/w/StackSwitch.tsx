'use client';

import { STACK_LABELS } from '@astro/chain';
import type { StackId } from '../../lib/client.ts';

/** The stack switch, with its two fixed labels. Stack 1 is the default; Stack 2 is a lab. */
export function StackSwitch({ ids, value, onChange, disabled }: { ids: StackId[]; value: StackId; onChange: (id: StackId) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled}>
      <legend>Which pool</legend>
      {ids.map((id) => (
        <label key={id} className="choice">
          <input type="radio" name="stack" checked={value === id} onChange={() => onChange(id)} /> {STACK_LABELS[id]}
        </label>
      ))}
      {value === 'stack2' && <p>Stack 2 is a lab: our own copy of Blend with practice tokens, so that borrowing and an attack can be shown without touching anything real.</p>}
    </fieldset>
  );
}
