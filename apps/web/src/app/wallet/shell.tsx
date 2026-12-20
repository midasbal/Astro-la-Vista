'use client';

// The shape of the wallet page: a rail with the five steps and the live state (a bar under the header on a phone), and the sections, one open at a time. The model of which section is done, now or
// next, and which is open, is pure (landing/wallet-sections.ts); this file draws it, moves the page gently when it moves on, and keeps the live state in view wherever the visitor is.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Mark } from '../../components/app/kit.tsx';
import type { Tone } from '../../components/app/kit.tsx';
import { STEP_COUNT, STEP_IDS, STEP_WORDS, openReducer, scrollNeeded, stepNumber, tagOf } from '../../landing/wallet-sections.ts';
import type { SectionId, StepId, StepModel, StepState } from '../../landing/wallet-sections.ts';
import { SECTIONS } from '../../landing/wallet-page.ts';
import './wallet.css';

interface ShellApi {
  states: Record<StepId, StepState>;
  open: SectionId | undefined;
  toggle: (id: SectionId, from?: HTMLElement | null) => void;
  show: (id: SectionId) => void;
}
const ShellContext = createContext<ShellApi | undefined>(undefined);

/** Whether a section is open now (the practice panels read the network only while theirs is). */
export function useSectionOpen(id: SectionId): boolean {
  const api = useContext(ShellContext);
  // outside the shell (the status page) a panel is always on show
  return api === undefined ? true : api.open === id;
}

/** Opens a section from anywhere inside the shell (a link that points at it). */
export function useShow(): (id: SectionId) => void {
  const api = useContext(ShellContext);
  return api?.show ?? (() => undefined);
}

const SECTION_IDS = new Set<string>([...STEP_IDS, 'manage', 'recent']);

/** The numbers the live state shows: short, in words. */
export interface LiveView {
  wallet: string;
  walletFull?: string;
  pool: string;
  alarm: { tone: Tone; text: string; /** Two words for the bar of a phone. */ short: string };
  rule: string;
}

/**
 * Moves the page so that `el` is at `desired` pixels from the top of the window, eased, over the next half second or so, following the element while the sections above it open and shut. It stops
 * at once when the visitor scrolls, touches or presses a key. With reduced motion it is one move.
 */
function follow(el: HTMLElement, desired: number): void {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) {
    requestAnimationFrame(() => window.scrollBy({ top: el.getBoundingClientRect().top - desired, behavior: 'auto' }));
    return;
  }
  let frame = 0;
  let last = performance.now();
  const started = last;
  const stop = (): void => {
    cancelAnimationFrame(frame);
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.removeEventListener(type, stop);
  };
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.addEventListener(type, stop, { passive: true });
  const tick = (now: number): void => {
    const dt = Math.min(64, now - last);
    last = now;
    const gap = el.getBoundingClientRect().top - desired;
    window.scrollBy({ top: gap * (1 - Math.exp(-dt / 110)), behavior: 'auto' });
    if (now - started < 800 || Math.abs(gap) > 1) {
      if (now - started < 1600) frame = requestAnimationFrame(tick);
      else stop();
    } else stop();
  };
  frame = requestAnimationFrame(tick);
}

/** Where the content must start under what is stuck to the top of the window (the header pill, and on a phone the state bar too). */
function topOffset(rail: HTMLElement | null): number {
  if (rail === null) return 96;
  const box = rail.getBoundingClientRect();
  const horizontal = window.matchMedia('(max-width: 63.99rem)').matches;
  const stuck = parseFloat(getComputedStyle(rail).top) || 0;
  return horizontal ? stuck + box.height + 12 : stuck + 8;
}

export function WalletShell({ model, live, read, age, hold, children }: { model: StepModel; hold: boolean; live: LiveView; read: ReactNode; age: ReactNode; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const [state, dispatch] = useReducer(openReducer, { open: model.current, current: model.current });
  const rail = useRef<HTMLElement>(null);
  const anchor = useRef<number | undefined>(undefined);
  const lastOpen = useRef<SectionId | undefined>(state.open);

  // the page moves on to the next section by itself, but never while the visitor is in the middle of an action: it moves when that is over
  useEffect(() => {
    if (!hold) dispatch({ type: 'current', id: model.current });
  }, [model.current, hold]);

  // after a section opens, whether by a press or because the page moved on: the page follows it gently, keeping the pressed head where it was unless it would end up under the header or low in the window
  useLayoutEffect(() => {
    if (lastOpen.current === state.open) return;
    lastOpen.current = state.open;
    if (state.open === undefined) return;
    const head = document.getElementById(`${state.open}-head`);
    if (head === null) return;
    const offset = topOffset(rail.current);
    const before = anchor.current ?? head.getBoundingClientRect().top;
    anchor.current = undefined;
    follow(head, scrollNeeded(before, window.innerHeight, offset) ? offset + 8 : before);
  }, [state.open]);

  const toggle = useCallback((id: SectionId, from?: HTMLElement | null) => {
    anchor.current = from?.getBoundingClientRect().top;
    dispatch({ type: 'toggle', id });
  }, []);
  const show = useCallback((id: SectionId) => dispatch({ type: 'open', id }), []);
  const api = useMemo<ShellApi>(() => ({ states: model.states, open: state.open, toggle, show }), [model.states, state.open, toggle, show]);

  // a link to a section of this page (the words that say "Go to Turn on protection") opens it
  const onClick = (event: React.MouseEvent): void => {
    const link = (event.target as Element).closest('a[href^="#"]');
    if (link === null) return;
    const id = link.getAttribute('href')?.slice(1) ?? '';
    if (!SECTION_IDS.has(id)) return;
    event.preventDefault();
    dispatch({ type: 'open', id: id as SectionId });
  };

  const done = STEP_IDS.filter((id) => model.states[id] === 'done').length;
  return (
    <ShellContext.Provider value={api}>
      <div className="wp" onClick={onClick}>
        <aside className="wp-rail" aria-label="Your progress and your wallet's state" ref={rail}>
          <div className="wp-rail-bar">
            <ol className="wp-steps" aria-label={`Steps: ${done} of ${STEP_COUNT} done`}>
              {STEP_IDS.map((id) => (
                <li key={id} data-step={model.states[id]}>
                  <button type="button" onClick={() => show(id)} aria-label={`Step ${stepNumber(id)}, ${STEP_WORDS[id].title}: ${tagOf(model.states[id]).toLowerCase()}`} aria-current={model.states[id] === 'now' ? 'step' : undefined}>
                    <i className="wp-sq" aria-hidden="true" />
                    <span className="wp-step-name">{STEP_WORDS[id].short}</span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
          <div className="wp-state-fold" data-expanded={expanded ? 'true' : 'false'}>
            <button type="button" className="wp-state-toggle" aria-expanded={expanded} aria-controls="wp-state-body" onClick={() => setExpanded((v) => !v)}>
              <span className="wp-state-sum">
                <Mark tone={live.alarm.tone} />
                <span className="wp-state-alarm">{live.alarm.short}</span>
                <span className="wp-state-age">{age}</span>
              </span>
              <span className="wp-state-more">{expanded ? 'Less' : 'State'}</span>
            </button>
            <div className="wp-state-body" id="wp-state-body">
              <dl className="wp-state" aria-live="polite">
                <div>
                  <dt>Wallet</dt>
                  <dd title={live.walletFull}>{live.wallet}</dd>
                </div>
                <div>
                  <dt>Pool</dt>
                  <dd>{live.pool}</dd>
                </div>
                <div>
                  <dt>Alarm</dt>
                  <dd>
                    <Mark tone={live.alarm.tone} />
                    {live.alarm.text}
                  </dd>
                </div>
                <div>
                  <dt>Exit rule</dt>
                  <dd>{live.rule}</dd>
                </div>
              </dl>
              {read}
            </div>
          </div>
        </aside>
        <div className="wp-main">{children}</div>
      </div>
    </ShellContext.Provider>
  );
}

/** One section of the page. Only the one that is open shows its content; the head says its number, its title, a line about where it stands, and Done, Now or Next. */
export function StepSection({ id, summary, children }: { id: SectionId; summary?: ReactNode; children: ReactNode }) {
  const api = useContext(ShellContext);
  if (api === undefined) throw new Error('A section is used inside the wallet shell.');
  const isStep = (STEP_IDS as readonly string[]).includes(id);
  const state: StepState | undefined = isStep ? api.states[id as StepId] : undefined;
  const words = SECTIONS[id as keyof typeof SECTIONS];
  const open = api.open === id;
  const head = useRef<HTMLButtonElement>(null);
  return (
    <section className="wp-sec" id={id} data-step={state ?? 'free'} data-open={open ? 'true' : 'false'} aria-labelledby={`${id}-title`}>
      <h2 className="wp-sec-h" id={`${id}-head`}>
        <button type="button" className="wp-sec-btn" ref={head} aria-expanded={open} aria-controls={`${id}-body`} onClick={() => api.toggle(id, head.current)}>
          <i className="wp-sq" aria-hidden="true" />
          <span className="wp-sec-text">
            <span className="wp-sec-label">{isStep ? `Step ${stepNumber(id as StepId)} of ${STEP_COUNT}` : words.label}</span>
            <span className="wp-sec-title" id={`${id}-title`}>
              {words.title}
            </span>
            {summary !== undefined && <span className="wp-sec-sum">{summary}</span>}
          </span>
          <span className="wp-sec-tag">{state === undefined ? (open ? 'Open' : 'Open it') : tagOf(state)}</span>
        </button>
      </h2>
      <div className="wp-sec-panel" id={`${id}-body`} role="region" aria-labelledby={`${id}-title`} data-open={open ? 'true' : 'false'}>
        <div className="wp-sec-inner">
          <p className="ap-sub-text wp-sec-lead">{words.lead}</p>
          {children}
        </div>
      </div>
    </section>
  );
}

/** The page's footer-of-state: nothing but a handle for the loading state. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
