'use client';

import { useEffect } from 'react';
import { startDissolve } from '../landing/dissolve.ts';

/** Switches the landing scene's dissolve on once the page has loaded. It draws nothing itself; without script, or with reduced motion, the scene stays plain text. */
export function SceneController() {
  useEffect(() => {
    const scene = document.getElementById('landing-scene');
    return scene === null ? undefined : startDissolve(scene);
  }, []);
  return null;
}
