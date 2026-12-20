'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { NETWORK } from '../site/network.ts';
import './network.css';

/**
 * The network chip: one small chip that says "Test network" with a small lock mark, and that opens, when it is hovered or has focus, into the two parts it stands for, "Test network" that is on and
 * "Mainnet" that is locked. A status and not a switch, so nothing can be selected: pressing the chip (click, tap, Enter or Space; on a touch screen the first press) opens the short reason, which
 * grows from the chip on the header's spring. Escape, a press outside it, or a scroll of the page (in the header) shuts it, and Escape puts focus back on the chip. The chip is one button that is marked
 * unavailable (aria-disabled) so that a keyboard and a screen reader reach it and read what it says and why; it is never really disabled, because a disabled button cannot be focused.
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
    <div className={`net net-${where}`} role="group" aria-label={NETWORK.group} data-open={open ? 'true' : 'false'} ref={root}>
      <button type="button" className="net-chip net-locked" ref={button} aria-disabled="true" aria-expanded={open} aria-controls={why} aria-describedby={note} onClick={() => setOpen((v) => !v)}>
        <span className="net-on">
          <i className="net-sq" aria-hidden="true" />
          {NETWORK.active.label}
          <span className="visually-hidden">, {NETWORK.active.hidden}. </span>
        </span>
        <i className="net-lock" aria-hidden="true" />
        <span className="net-more">
          <span className="net-more-in">{NETWORK.locked.label}</span>
        </span>
      </button>
      <span className="visually-hidden" id={note}>
        {NETWORK.locked.label} is {NETWORK.locked.hidden}
      </span>
      <div className="net-why" id={why} data-open={open ? 'true' : 'false'}>
        <p>{NETWORK.why}</p>
        <p className="net-why-links">
          <a href={NETWORK.link.href} tabIndex={open ? 0 : -1}>
            {NETWORK.link.text}
          </a>
          <button
            type="button"
            className="net-close"
            tabIndex={open ? 0 : -1}
            onClick={() => {
              setOpen(false);
              button.current?.focus();
            }}
          >
            {NETWORK.close}
          </button>
        </p>
      </div>
    </div>
  );
}
