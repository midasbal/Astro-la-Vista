'use client';

import { useEffect, useState } from 'react';
import { FOOTER_WAITING, FRESH_BOARD_MS, FRESH_LEDGER_MS, footerDelay, footerLine, isFresh } from '../site/footer-live.ts';
import type { FooterRead } from '../site/footer-live.ts';
import { readBoard, readLatestLedger, shareBoard, shareLedger, sharedBoard, sharedLedger } from '../site/live-reads.ts';
import { isGoodRead } from '../landing/live.ts';

/**
 * The footer's live line: a small square (sage when the look is recent, a dark one with a paper outline when the bot may not be running, dashed when nothing could be read), the
 * newest ledger of the test network and the bot's last recorded look. Nothing is read until the footer is on screen; then it is read at once and every 20 seconds while the
 * footer is shown and the tab is visible, and not at all otherwise. What the live strip has already read (less than 8 seconds ago for the ledger, 15 for the board) is used
 * instead of asking again. The server's markup is the strip's own "Not read yet.": no number is ever shown that was not read in this browser.
 */
export function FooterLive() {
  const [read, setRead] = useState<FooterRead>(FOOTER_WAITING);
  useEffect(() => {
    const footer = document.querySelector('.site-footer');
    if (footer === null) return undefined;
    let alive = true;
    let visible = false;
    let busy = false;
    let failures = 0;
    let lastRead = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let held: FooterRead = FOOTER_WAITING;

    const once = async (): Promise<void> => {
      if (busy) return;
      busy = true;
      lastRead = Date.now();
      const now = Date.now();
      const sharedL = sharedLedger();
      const sharedB = sharedBoard();
      const [ledger, body] = await Promise.all([
        isFresh(sharedL?.at, now, FRESH_LEDGER_MS) && sharedL !== undefined ? Promise.resolve(sharedL.value) : readLatestLedger(),
        isFresh(sharedB?.at, now, FRESH_BOARD_MS) && sharedB !== undefined ? Promise.resolve(sharedB.body) : readBoard(),
      ]);
      shareLedger(ledger);
      shareBoard(body);
      busy = false;
      const good = isGoodRead(body);
      failures = ledger === undefined || !good ? failures + 1 : 0;
      held = {
        status: ledger !== undefined && good ? 'ok' : 'failed',
        ...(ledger !== undefined ? { ledger, ledgerOk: true } : held.ledger !== undefined ? { ledger: held.ledger, ledgerOk: false } : {}),
        ...(good ? { bot: body } : held.bot !== undefined ? { bot: held.bot } : {}),
      };
      // one update per read
      if (alive) setRead(held);
    };
    const active = (): boolean => visible && !document.hidden && alive;
    const schedule = (): void => {
      clearTimeout(timer);
      if (!active()) return;
      timer = setTimeout(() => void once().then(schedule), lastRead === 0 ? 0 : footerDelay(failures, Date.now() - lastRead));
    };
    const watcher = new IntersectionObserver((entries) => {
      for (const entry of entries) visible = entry.isIntersecting;
      schedule();
    });
    watcher.observe(footer);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      alive = false;
      clearTimeout(timer);
      watcher.disconnect();
      document.removeEventListener('visibilitychange', schedule);
    };
  }, []);

  const line = footerLine(read);
  return (
    <p className="foot-live" aria-live="polite" data-state={line.state}>
      <i className="foot-live-sq" aria-hidden="true" />
      <span className="foot-live-ledger">{line.ledger}</span>{' '}
      {line.look !== '' && (
        <span className="foot-live-look">
          <b className="foot-live-label">The last recorded look.</b> {line.look}
        </span>
      )}
    </p>
  );
}
