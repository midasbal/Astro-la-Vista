'use client';

import { useEffect } from 'react';
import { startMagnetic } from '../landing/magnetic.ts';

/** Makes every link marked data-magnetic lean toward a fine pointer. Renders nothing; on touch and with reduced motion it does nothing at all. */
export function Magnetic() {
  useEffect(() => startMagnetic(), []);
  return null;
}
