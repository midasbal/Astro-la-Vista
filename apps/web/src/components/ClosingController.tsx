'use client';

import { useEffect } from 'react';
import { startClosing } from '../landing/closing-scene.ts';

/** Starts the closing section's orbit, watcher and reveal once the page is in the browser. Renders nothing. */
export function ClosingController() {
  useEffect(() => {
    const section = document.getElementById('closing');
    return section === null ? undefined : startClosing(section);
  }, []);
  return null;
}
