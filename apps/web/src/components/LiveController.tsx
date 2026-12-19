'use client';

import { useEffect } from 'react';
import { startLive } from '../landing/live-scene.ts';

/** Starts the live strip's reveal once the page is in the browser. Renders nothing. */
export function LiveController() {
  useEffect(() => {
    const section = document.getElementById('live');
    return section === null ? undefined : startLive(section);
  }, []);
  return null;
}
