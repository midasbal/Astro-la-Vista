'use client';

import { useEffect } from 'react';
import { startDocs } from '../../docs/scene.ts';

/** Starts the docs page's menu sheet, search and rail once the page is in the browser. Renders nothing. */
export function DocsController() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>('[data-docs]');
    return root === null ? undefined : startDocs(root);
  }, []);
  return null;
}
