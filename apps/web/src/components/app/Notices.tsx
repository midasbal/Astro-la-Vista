'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { agoText, clockFraction, noNotices, notices, stateWord } from '../../landing/notices.ts';
import type { Notice, NoticeInput } from '../../landing/notices.ts';
import { MORPH_REST_FULL, morphAtRest, morphStep } from '../../site/header-math.ts';
import type { Morph } from '../../site/header-math.ts';
import { txUrl } from '../../lib/links.ts';
import { Mark } from './kit.tsx';
import './notices.css';

/**
 * The notification system of the app pages: the corner card. One notice per action, which a new step of that action updates in place. Where it lives: the lower right corner of the window from 40rem
 * up, along the foot of the window above the safe area below that; the back-to-top button rides above it (the --notice-h property), and the page keeps the button that was just pressed clear of it. A card is one
 * line by default, with a row of squares that fills while the action works (a sage square when it is done, a crimson one when it did not work) and "Details" for the rest, with the transaction. It enters and
 * leaves on the header's own spring (site/header-math.ts), instantly with reduced motion. Focus is never moved. A finished notice stays at least 8 seconds, held while it is hovered or focused; an error stays
 * until it is closed and opens its details by itself. Everything that finished is also listed in `RecentList`. Screen readers are told through two quiet live regions (polite, and assertive for an error).
 */
interface Api {
  notify: (notice: NoticeInput) => void;
  drop: (id: string) => void;
  recent: ReturnType<typeof notices>['recent'];
  clearRecent: () => void;
}

const NoticeContext = createContext<Api | undefined>(undefined);

/** Says something about an action (`notify`), or takes a working notice back (`drop`). Safe to call outside a provider (it then does nothing), so a shared panel can be used on a page without one. */
export function useNotify(): { notify: (notice: NoticeInput) => void; drop: (id: string) => void } {
  const api = useContext(NoticeContext);
  return useMemo(() => ({ notify: api?.notify ?? noop, drop: api?.drop ?? noop }), [api?.notify, api?.drop]);
}
const noop = (): void => undefined;


export function NoticeProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(notices, noNotices);
  const notify = useCallback((notice: NoticeInput) => dispatch({ type: 'show', notice, now: Date.now() }), []);
  const drop = useCallback((id: string) => dispatch({ type: 'drop', id }), []);
  const clearRecent = useCallback(() => dispatch({ type: 'clearRecent' }), []);

  // the clock: only while a finished notice is counting down, and never faster than a quarter of a second
  const counting = state.live.some((n) => n.state === 'done' && !n.held && !n.leaving);
  useEffect(() => {
    if (!counting) return undefined;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      dispatch({ type: 'tick', ms: now - last });
      last = now;
    }, 250);
    return () => clearInterval(timer);
  }, [counting]);

  const api = useMemo<Api>(() => ({ notify, drop, recent: state.recent, clearRecent }), [notify, drop, state.recent, clearRecent]);
  const dock = useRef<HTMLDivElement>(null);
  const lastPressed = useRef<HTMLElement | null>(null);

  // the button pressed last (not its text: the button itself) is remembered, so that a strip along the foot of a narrow window can be kept off it
  useEffect(() => {
    const remember = (event: Event): void => {
      const target = event.target instanceof Element ? event.target.closest('button, a, [role="button"]') : null;
      if (target instanceof HTMLElement && !target.closest('[data-notice-dock]')) lastPressed.current = target;
    };
    document.addEventListener('pointerdown', remember, { passive: true });
    document.addEventListener('keydown', remember, { passive: true });
    return () => {
      document.removeEventListener('pointerdown', remember);
      document.removeEventListener('keydown', remember);
    };
  }, []);

  // the room the cards take at the foot of the window, written for the page (the back-to-top button rides above it)
  const signature = state.live.map((n) => `${n.id}:${n.state}:${n.prompt?.n ?? 0}:${n.leaving ? 1 : 0}:${n.label ?? ''}`).join('|');
  useEffect(() => {
    const el = dock.current;
    const root = document.documentElement;
    if (el === null) return undefined;
    const measure = (): void => {
      const box = el.getBoundingClientRect();
      root.style.setProperty('--notice-h', state.live.length > 0 ? `${Math.ceil(box.height + 16)}px` : '0px');
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => {
      watch.disconnect();
      root.style.setProperty('--notice-h', '0px');
    };
  }, [state.live.length]);
  useEffect(() => {
    const el = dock.current;
    const pressed = lastPressed.current;
    if (el === null || pressed === null || state.live.length === 0) return undefined;
    // after the dock has its height: if it now lies over the button that was just pressed (or the buttons next to it), the page moves up by just enough
    const frame = requestAnimationFrame(() => {
      const dockBox = el.getBoundingClientRect();
      const top = dockBox.top;
      const box = pressed.getBoundingClientRect();
      // what the action says next to its buttons (its checked sentence, its result) must clear the dock as well as the button does
      const said = pressed.closest('.ap-action')?.querySelector('.ap-flow')?.getBoundingClientRect();
      const bottom = said !== undefined && said.height > 0 ? Math.max(box.bottom, said.bottom) : box.bottom;
      const across = box.left < dockBox.right && box.right > dockBox.left;
      if (across && bottom > top - 8 && box.top < top && box.top > 0) {
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollBy({ top: Math.min(Math.ceil(bottom - top + 24), Math.max(0, box.top - 96)), behavior: reduce ? 'auto' : 'smooth' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [signature, state.live.length]);

  const polite = state.live.filter((n) => n.state !== 'failed');
  const assertive = state.live.filter((n) => n.state === 'failed');
  const said = (list: Notice[]): string => list.map((n) => `${stateWord(n)}: ${n.action}. ${n.text}${n.next !== undefined ? ` ${n.next}` : ''}`).join(' ');

  return (
    <NoticeContext.Provider value={api}>
      {children}
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {said(polite)}
      </div>
      <div className="visually-hidden" role="alert" aria-live="assertive" aria-atomic="true">
        {said(assertive)}
      </div>
      <div className="ap-dock" data-notice-dock ref={dock} role="region" aria-label="Notifications" data-empty={state.live.length === 0 ? 'true' : 'false'}>
        {state.live.map((n) => (
          <NoticeCard
            key={`${n.id}#${n.run}`}
            notice={n}
            onHold={(held) => dispatch({ type: 'hold', id: n.id, held })}
            onDismiss={() => dispatch({ type: 'dismiss', id: n.id })}
            onGone={() => dispatch({ type: 'gone', id: n.id })}
          />
        ))}
      </div>
    </NoticeContext.Provider>
  );
}

/** One notice: its entrance and exit are the header's spring (--np is its position, 0 away and 1 shown). */
function NoticeCard({ notice, onHold, onDismiss, onGone }: { notice: Notice; onHold: (held: boolean) => void; onDismiss: () => void; onGone: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const spring = useRef<Morph>(MORPH_REST_FULL);
  const leaving = useRef(notice.leaving);
  leaving.current = notice.leaving;
  const gone = useRef(onGone);
  gone.current = onGone;

  useEffect(() => {
    const el = card.current;
    if (el === null) return undefined;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let last = 0;
    const put = (p: number): void => {
      el.style.setProperty('--np', p.toFixed(3));
    };
    const step = (time: number): void => {
      const target = leaving.current ? 0 : 1;
      if (reduce.matches) {
        spring.current = { p: target, v: 0 };
      } else {
        spring.current = morphStep(spring.current, target, last === 0 ? 16 : time - last);
      }
      last = time;
      put(spring.current.p);
      if (morphAtRest(spring.current, target)) {
        spring.current = { p: target, v: 0 };
        put(target);
        frame = 0;
        if (target === 0) gone.current();
        return;
      }
      frame = requestAnimationFrame(step);
    };
    put(spring.current.p);
    frame = requestAnimationFrame(step);
    // a notice that is asked to leave while the loop is at rest starts the loop again
    const restart = new MutationObserver(() => {
      if (frame === 0) {
        last = 0;
        frame = requestAnimationFrame(step);
      }
    });
    restart.observe(el, { attributes: true, attributeFilter: ['data-leaving'] });
    return () => {
      restart.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  const fraction = notice.state === 'done' ? clockFraction(notice) : 0;
  const [more, setMore] = useState(notice.state === 'failed');
  // an error opens its details by itself: what to do is the part that matters
  useEffect(() => {
    if (notice.state === 'failed') setMore(true);
  }, [notice.state]);
  const long = notice.text.length > 64;
  const hasDetail = long || notice.next !== undefined || notice.tx !== undefined || notice.ledger !== undefined || (notice.state === 'working' && notice.waiting !== undefined);
  const finished = notice.state !== 'working';
  const detail = `ncard-${notice.id}-${notice.run}-detail`;
  return (
    <div
      ref={card}
      className="ap-ncard"
      data-state={notice.state}
      data-wait={notice.state === 'working' && notice.label !== undefined ? 'you' : 'network'}
      data-leaving={notice.leaving ? 'true' : 'false'}
      data-held={notice.held ? 'true' : 'false'}
      data-more={more ? 'true' : 'false'}
      data-run={notice.run}
      onPointerEnter={(event) => event.pointerType === 'mouse' && onHold(true)}
      onPointerLeave={(event) => event.pointerType === 'mouse' && onHold(false)}
      onFocus={() => onHold(true)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && onHold(false)}
    >
      <div className="ap-ncard-marks" aria-hidden="true">
        {notice.state === 'working' ? (
          <>
            <i />
            <i />
            <i />
            <i />
            <i />
          </>
        ) : (
          <i />
        )}
      </div>
      <div className="ap-ncard-main">
        <p className="ap-ncard-head">
          <span className="ap-ncard-action">{notice.action}</span>
          <span className="ap-ncard-state">{stateWord(notice)}</span>
        </p>
        <p className="ap-ncard-text">{notice.text}</p>
        {hasDetail && more && (
          <div className="ap-ncard-detail" id={detail}>
            {notice.state === 'working' && notice.waiting !== undefined && <p className="ap-ncard-wait">Waiting for {notice.waiting}.</p>}
            {notice.next !== undefined && <p className="ap-ncard-next">{notice.next}</p>}
            {(notice.tx !== undefined || notice.ledger !== undefined) && (
              <p className="ap-ncard-meta">
                {notice.ledger !== undefined && <span>Ledger {notice.ledger}</span>}
                {notice.tx !== undefined && (
                  <a href={txUrl(notice.tx)} rel="noopener noreferrer" target="_blank">
                    Transaction {notice.tx.slice(0, 8)}
                  </a>
                )}
              </p>
            )}
          </div>
        )}
        {(hasDetail || finished) && (
          <p className="ap-ncard-ctl">
            {hasDetail && (
              <button type="button" aria-expanded={more} aria-controls={detail} onClick={() => setMore((v) => !v)}>
                {more ? 'Less' : 'Details'}
              </button>
            )}
            {finished && (
              <button type="button" onClick={onDismiss}>
                Close<span className="visually-hidden"> the notice: {notice.action}</span>
              </button>
            )}
          </p>
        )}
      </div>
      {notice.state === 'done' && <i className="ap-ncard-clock" ref={(el) => el?.style.setProperty('--left', fraction.toFixed(3))} />}
    </div>
  );
}

/** What finished on this page, newest first: the action, the result, the ledger and the transaction. A notice that has gone can still be read here. */
export function RecentList() {
  const api = useContext(NoticeContext);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const recent = api?.recent ?? [];
  if (recent.length === 0) return <p className="ap-small">Nothing yet. Each thing you do on this page is listed here when it finishes, with the ledger and the transaction, so you can read it again after its notice has gone.</p>;
  return (
    <>
      <ol className="ap-recent" aria-label="Recent actions">
        {recent.map((entry) => (
          <li className="ap-recent-item" key={entry.key} data-ok={entry.ok ? 'true' : 'false'}>
            <Mark tone={entry.ok ? 'quiet' : 'alarm'} />
            <span className="ap-recent-body">
              <span className="ap-recent-head">
                <span className="ap-recent-action">{entry.action}</span>
                <span className="ap-recent-result">{entry.ok ? 'Done' : 'Did not work'}</span>
                <span className="ap-recent-when">{agoText(entry.at, now)}</span>
              </span>
              <span className="ap-recent-text">{entry.text}</span>
              {(entry.ledger !== undefined || entry.tx !== undefined) && (
                <span className="ap-recent-meta">
                  {entry.ledger !== undefined && <span>Ledger {entry.ledger}</span>}
                  {entry.tx !== undefined && (
                    <a href={txUrl(entry.tx)} rel="noopener noreferrer" target="_blank">
                      Transaction {entry.tx.slice(0, 8)}
                    </a>
                  )}
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
      <button type="button" className="ap-switch" onClick={api?.clearRecent}>
        Clear this list
      </button>
    </>
  );
}
