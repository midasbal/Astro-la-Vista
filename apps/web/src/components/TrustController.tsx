'use client';

import { useEffect } from 'react';
import { startTrust } from '../landing/trust-scene.ts';

/** Starts the trust section's reveal once the page has loaded. It draws nothing itself; without script, or with reduced motion, the section stays complete and still. */
export function TrustController() {
  useEffect(() => {
    const section = document.getElementById('trust');
    return section === null ? undefined : startTrust(section);
  }, []);
  return null;
}
