'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { NETWORK } from '../site/network.ts';

/**
 * The network indicator: "Test network" is the one that is on, "Mainnet" is shown locked. It is a status and not a switch, so nothing can be selected: pressing the locked
 * item (click, tap, Enter or Space) opens the short reason, and Escape or the Close button shuts it again and puts focus back on the item. The locked item is a button that is
 * marked unavailable (aria-disabled) so that a keyboard and a screen reader reach it and read why; it is never really disabled, because a disabled button cannot be focused.
 * `where` only decides how the reason is laid out: a small panel under the header, or in the flow of the menu and the page.
 */
export function NetworkStatus({ where }: { where: 'header' | 'sheet' | 'page' }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const why = `${id}-why`;
  const note = `${id}-note`;

  useEffect(() => {
    if (!open) return undefined;
    // capture phase: with the menu sheet open, Escape shuts the reason first and the sheet only on the next press
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    const onPointer = (e: PointerEvent): void => {
      if (where === 'header' && root.current !== null && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onScroll = (): void => {
      if (where === 'header') setOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('scroll', onScroll);
    };
  }, [open, where]);

  return (
    <div className={`net net-${where}`} role="group" aria-label={NETWORK.group} ref={root}>
      <span className="net-item net-on">
        <i className="net-sq" aria-hidden="true" />
        {NETWORK.active.label}
        <span className="visually-hidden">, {NETWORK.active.hidden}</span>
      </span>
      <button type="button" className="net-item net-locked" ref={button} aria-disabled="true" aria-expanded={open} aria-controls={why} aria-describedby={note} onClick={() => setOpen((v) => !v)}>
        <i className="net-lock" aria-hidden="true" />
        {NETWORK.locked.label}
      </button>
      <span className="visually-hidden" id={note}>
        {NETWORK.locked.hidden}
      </span>
      <div className="net-why" id={why} hidden={!open}>
        <p>{NETWORK.why}</p>
        <p className="net-why-links">
          <a href={NETWORK.link.href}>{NETWORK.link.text}</a>
          <button type="button" className="net-close" onClick={() => { setOpen(false); button.current?.focus(); }}>
            {NETWORK.close}
          </button>
        </p>
      </div>
    </div>
  );
}
