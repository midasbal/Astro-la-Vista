'use client';

import { useEffect } from 'react';
import { startDissolve } from '../landing/dissolve.ts';
import type { Timeline } from '../landing/replay-math.ts';

/** Switches the landing scene's dissolve on once the page has loaded (and fills the debug readout when the page was opened with ?scene=debug). It draws nothing itself; without script, or with reduced motion, the scene stays plain text. */
export function SceneController({ story }: { story?: { timeline: Timeline; slots: number } }) {
  useEffect(() => {
    const scene = document.getElementById('landing-scene');
    return scene === null ? undefined : startDissolve(scene, { debug: document.getElementById('scene-debug'), ...(story !== undefined ? { story } : {}) });
  }, [story]);
  return null;
}
