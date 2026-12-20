'use client';

// The page reads the network by itself, on the schedule written in landing/live-read.ts: a light watch about every 10 seconds while the page is visible and its tab focused, a full read when the
// watch sees a change, when the visitor comes back to the tab, and (called by the page) after every action. After a failed read it waits longer each time. One timer ticks every second and decides;
// nothing here reads more often than that file says.
import { useCallback, useEffect, useRef, useState } from 'react';
import { BASELINE_MS, mayWatch, readOnReturn, watchChanged, watchDelay, WATCH_MS } from '../../landing/live-read.ts';
import type { WatchSign } from '../../landing/live-read.ts';

export interface LiveRead {
  /** When the last read that worked finished (a watch or a full read). */
  at: number | undefined;
  failure: { count: number; retryAt: number } | undefined;
  /** Hidden or in the background: the page is not reading by itself. */
  paused: boolean;
  /** A full read now, for the visitor who asks. Resolves with whether it worked. */
  readNow: () => Promise<boolean>;
  /** The page tells the hook that a full read landed (its own, after an action): the schedule starts over and the next watch is the baseline. */
  landed: () => void;
}

export function useLiveRead({ enabled, busy, watch, full }: { enabled: boolean; busy: boolean; watch: () => Promise<WatchSign>; full: () => Promise<void> }): LiveRead {
  const [at, setAt] = useState<number | undefined>();
  const [failure, setFailure] = useState<{ count: number; retryAt: number } | undefined>();
  const [paused, setPaused] = useState(false);
  const mine = useRef({ watch, full, busy, enabled });
  mine.current = { watch, full, busy, enabled };
  const sign = useRef<WatchSign | undefined>(undefined);
  const failures = useRef(0);
  const due = useRef(Date.now() + WATCH_MS);
  const working = useRef(false);
  const lastFull = useRef<number | undefined>(undefined);

  const succeeded = (next: number = WATCH_MS): void => {
    failures.current = 0;
    setFailure(undefined);
    setAt(Date.now());
    due.current = Date.now() + next;
  };
  const failed = (): void => {
    failures.current += 1;
    const wait = watchDelay(failures.current);
    due.current = Date.now() + wait;
    setFailure({ count: failures.current, retryAt: due.current });
  };

  const again = useRef(false);
  const readNow = useCallback(async (): Promise<boolean> => {
    // a read is under way (a watch, say): this one waits for it, so that a full read asked for after an action is never lost
    if (working.current) {
      again.current = true;
      return true;
    }
    working.current = true;
    let ok = false;
    try {
      await mine.current.full();
      lastFull.current = Date.now();
      sign.current = undefined;
      succeeded(BASELINE_MS);
      ok = true;
    } catch {
      failed();
    } finally {
      working.current = false;
    }
    if (again.current) {
      again.current = false;
      return readNow();
    }
    return ok;
  }, []);

  const landed = useCallback(() => {
    lastFull.current = Date.now();
    sign.current = undefined;
    succeeded(BASELINE_MS);
  }, []);

  useEffect(() => {
    const gate = (): { visible: boolean; focused: boolean; busy: boolean } => ({ visible: document.visibilityState === 'visible', focused: document.hasFocus(), busy: mine.current.busy });
    const tick = async (): Promise<void> => {
      const g = gate();
      setPaused(!(g.visible && g.focused));
      if (!mine.current.enabled || working.current || !mayWatch(g) || Date.now() < due.current) return;
      working.current = true;
      try {
        const seen = await mine.current.watch();
        const changed = watchChanged(sign.current, seen);
        sign.current = seen;
        if (changed) {
          await mine.current.full();
          lastFull.current = Date.now();
          sign.current = undefined;
          succeeded(BASELINE_MS);
        } else succeeded();
      } catch {
        failed();
      } finally {
        working.current = false;
      }
      if (again.current) {
        again.current = false;
        void readNow();
      }
    };
    const timer = setInterval(() => void tick(), 1000);
    // coming back to the tab or the window: a full read when the last one is not fresh
    const back = (): void => {
      const g = gate();
      setPaused(!(g.visible && g.focused));
      if (mine.current.enabled && g.visible && !mine.current.busy && readOnReturn(lastFull.current, Date.now())) void readNow();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    window.addEventListener('blur', back);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
      window.removeEventListener('blur', back);
    };
  }, [readNow]);

  // a new wallet or none: the schedule and the baseline start over
  useEffect(() => {
    sign.current = undefined;
    failures.current = 0;
    setFailure(undefined);
    due.current = Date.now() + WATCH_MS;
  }, [enabled]);

  return { at, failure, paused, readNow, landed };
}
