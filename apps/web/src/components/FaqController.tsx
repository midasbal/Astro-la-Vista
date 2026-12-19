'use client';

import { useEffect } from 'react';
import { startFaq } from '../landing/faq-scene.ts';

/** Starts the FAQ's accordion and reveal once the page is in the browser. Renders nothing. */
export function FaqController() {
  useEffect(() => {
    const section = document.getElementById('faq');
    return section === null ? undefined : startFaq(section);
  }, []);
  return null;
}
