'use client';

import { useEffect } from 'react';
import { startReplay } from '../landing/replay-scene.ts';
import type { Timeline } from '../landing/replay-math.ts';

/** Switches the replay section's pinned scroll on once the page has loaded. It draws nothing itself; without script, with reduced motion, or on a screen that cannot hold it, the section stays a list and a drawing. */
export function ReplayController({ timeline, steps }: { timeline: Timeline; steps: number }) {
  useEffect(() => {
    const scene = document.getElementById('replay-scene');
    return scene === null ? undefined : startReplay(scene, timeline, steps, { debug: document.getElementById('scene-debug') !== null });
  }, [timeline, steps]);
  return null;
}
