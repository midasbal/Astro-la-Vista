'use client';

import { useEffect } from 'react';
import { startHow } from '../landing/how-scene.ts';

/** Starts the "How it works" reveal and its loops once the page has loaded. It draws nothing itself; without script, or with reduced motion, the section stays complete and still. */
export function HowController() {
  useEffect(() => {
    const section = document.getElementById('how');
    return section === null ? undefined : startHow(section);
  }, []);
  return null;
}
