'use client';

import { useEffect, useRef, useState } from 'react';

/** Copies the code beside it. The label says what happened; a failed copy says so and leaves the text selectable. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (): void => {
    const done = (next: 'copied' | 'failed'): void => {
      setState(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('idle'), 2000);
    };
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (clipboard === undefined) return done('failed');
    clipboard.writeText(text).then(() => done('copied'), () => done('failed'));
  };
  return (
    <button type="button" className="dc-copy" onClick={copy} aria-label={`Copy: ${label}`}>
      <span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : 'Copy'}</span>
    </button>
  );
}
