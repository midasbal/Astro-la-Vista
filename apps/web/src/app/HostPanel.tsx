'use client';

import { useEffect, useState } from 'react';
import { CANONICAL_HOST, canonicalUrl, hostMode, rpIdFor, type HostMode } from '@astro/chain/host';

/** Says which host the page is on and whether wallets may be made here. On any other host it shows a read-only banner. */
export function HostPanel() {
  const [info, setInfo] = useState<{ host: string; mode: HostMode; rpId: string | undefined } | undefined>();
  useEffect(() => {
    setInfo({ host: window.location.host, mode: hostMode(window.location), rpId: rpIdFor(window.location) });
  }, []);
  if (info === undefined) return <p>Checking the host.</p>;
  return (
    <section>
      {info.mode === 'other' && (
        <p role="alert" className="alert">
          Read only. This is not the official host, so passkeys and wallets are switched off here. Use <a href={canonicalUrl()}>{canonicalUrl()}</a>.
        </p>
      )}
      <h2>Host</h2>
      <ul>
        <li>This page is on: {info.host}</li>
        <li>Official host: {CANONICAL_HOST}</li>
        <li>Mode: {info.mode}</li>
        <li>May create wallets here: {info.rpId !== undefined ? `yes (passkey domain ${info.rpId})` : 'no'}</li>
      </ul>
    </section>
  );
}
