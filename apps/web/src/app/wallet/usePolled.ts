'use client';

// Reads the practice facts on the page's schedule (landing/live-read.ts): at once when its section opens, then every 30 seconds while nothing stands and every 10 while a move or a pull stands (there is
// something to count down), only while the page is visible and its tab focused, and slower after a failed read. Nothing is read while the section is shut.
import { useEffect, useRef } from 'react';
import { practiceDelay } from '../../landing/live-read.ts';

/** `read` resolves with whether something stands (a moved price, a pulled cover) and rejects when it could not read. */
export function usePolled(read: () => Promise<boolean>, active: boolean): void {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (!active) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let failures = 0;
    let standing = false;
    const loop = async (): Promise<void> => {
      if (stopped) return;
      if (document.visibilityState === 'visible' && document.hasFocus()) {
        try {
          standing = await latest.current();
          failures = 0;
        } catch {
          failures += 1;
        }
      }
      if (!stopped) timer = setTimeout(() => void loop(), practiceDelay(standing, failures));
    };
    void loop();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [active]);
}
