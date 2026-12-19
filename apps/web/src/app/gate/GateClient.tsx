'use client';

import { useEffect, useState } from 'react';
import { makeServer } from '@astro/chain';
import { walletAddress } from '@astro/chain/deployer';
import { hostMode, rpIdFor, type HostMode } from '@astro/chain/host';
import { derToCompactLowS, spkiToRawKey, toBase64Url, toHex } from '@astro/wallet/conversions';
import { appConfig } from '../../lib/config.ts';

const bytesOf = (buffer: ArrayBuffer): Uint8Array => new Uint8Array(buffer);
const random = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));
const sha256 = async (data: Uint8Array): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource));
const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((value, i) => value === b[i]);

interface Created {
  credentialId: Uint8Array;
  publicKey: Uint8Array;
  address: string;
}

interface Signed {
  verified: boolean;
  detail: string;
  flags: { up: boolean; uv: boolean; be: boolean; bs: boolean };
}

function describeError(error: unknown): string {
  if (error instanceof DOMException) return `${error.name}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

export function GateClient() {
  const [where, setWhere] = useState<{ mode: HostMode; rpId: string | undefined; origin: string; host: string } | undefined>();
  const [created, setCreated] = useState<Created | undefined>();
  const [signed, setSigned] = useState<Signed | undefined>();
  const [ledger, setLedger] = useState<{ ok: boolean; text: string } | undefined>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setWhere({ mode: hostMode(window.location), rpId: rpIdFor(window.location), origin: window.location.origin, host: window.location.host });
  }, []);

  if (where === undefined) return <p>Checking the host.</p>;
  const rpId = where.rpId;

  async function run(step: () => Promise<void>) {
    setBusy(true);
    setNote('');
    try {
      await step();
    } catch (error) {
      setNote(describeError(error));
    } finally {
      setBusy(false);
    }
  }

  const create = () =>
    run(async () => {
      // The rp id comes from the host rule and nowhere else; a host that the rule refuses never reaches the browser prompt.
      const id = rpIdFor(window.location);
      if (id === undefined) throw new Error('Passkeys are not allowed on this host.');
      setSigned(undefined);
      const credential = (await navigator.credentials.create({
        publicKey: {
          rp: { id, name: 'Astro la Vista' },
          user: { id: random(16) as BufferSource, name: 'gate-test', displayName: 'Gate test' },
          challenge: random(32) as BufferSource,
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
          attestation: 'none',
          timeout: 120000,
        },
      })) as PublicKeyCredential | null;
      if (credential === null) throw new Error('No credential was returned.');
      const response = credential.response as AuthenticatorAttestationResponse;
      const spki = response.getPublicKey();
      if (spki === null) throw new Error('The browser did not return a public key.');
      const publicKey = spkiToRawKey(bytesOf(spki));
      const credentialId = bytesOf(credential.rawId);
      setCreated({ credentialId, publicKey, address: walletAddress(appConfig.network.passphrase, credentialId) });
    });

  const sign = () =>
    run(async () => {
      const id = rpIdFor(window.location);
      if (id === undefined || created === undefined) throw new Error('Create a passkey on this host first.');
      const challenge = random(32);
      const assertion = (await navigator.credentials.get({
        publicKey: { challenge: challenge as BufferSource, rpId: id, userVerification: 'required', allowCredentials: [{ type: 'public-key', id: created.credentialId as BufferSource }], timeout: 120000 },
      })) as PublicKeyCredential | null;
      if (assertion === null) throw new Error('No assertion was returned.');
      const response = assertion.response as AuthenticatorAssertionResponse;
      const authData = bytesOf(response.authenticatorData);
      const clientDataJSON = bytesOf(response.clientDataJSON);
      const clientData = JSON.parse(new TextDecoder().decode(clientDataJSON)) as { type?: string; challenge?: string; origin?: string };
      const flagsByte = authData[32] ?? 0;
      const flags = { up: (flagsByte & 0x01) !== 0, uv: (flagsByte & 0x04) !== 0, be: (flagsByte & 0x08) !== 0, bs: (flagsByte & 0x10) !== 0 };
      const problems: string[] = [];
      if (clientData.type !== 'webauthn.get') problems.push('client data type');
      if (clientData.challenge !== toBase64Url(challenge)) problems.push('challenge');
      if (clientData.origin !== window.location.origin) problems.push('origin');
      if (!equal(authData.slice(0, 32), await sha256(new TextEncoder().encode(id)))) problems.push('rp id hash');
      if (!flags.up || !flags.uv) problems.push('user presence or verification flag');
      // WebCrypto checks the signature over authenticatorData followed by the hash of the client data, as the chain will.
      const signedBytes = new Uint8Array([...authData, ...(await sha256(clientDataJSON))]);
      const key = await crypto.subtle.importKey('raw', created.publicKey as BufferSource, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      const compact = derToCompactLowS(bytesOf(response.signature));
      const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, compact as BufferSource, signedBytes as BufferSource);
      if (!valid) problems.push('signature');
      setSigned({ verified: problems.length === 0, detail: problems.length === 0 ? 'all checks passed' : `failed: ${problems.join(', ')}`, flags });
    });

  const probe = () =>
    run(async () => {
      try {
        const server = makeServer(appConfig.network.rpcs);
        const latest = await server.getLatestLedger();
        setLedger({ ok: true, text: `ledger ${latest.sequence}` });
      } catch (error) {
        setLedger({ ok: false, text: `failed: ${describeError(error)}` });
      }
    });

  const line = [
    'gate',
    `host=${where.host}`,
    `rpid=${rpId ?? 'none'}`,
    `create=${created !== undefined ? 'ok' : 'no'}`,
    created !== undefined ? `cred=${toBase64Url(created.credentialId).slice(0, 12)}` : '',
    created !== undefined ? `addr=${created.address.slice(0, 8)}` : '',
    `sign=${signed === undefined ? 'no' : signed.verified ? 'ok' : 'FAIL'}`,
    signed !== undefined ? `up=${+signed.flags.up} uv=${+signed.flags.uv} be=${+signed.flags.be} bs=${+signed.flags.bs}` : '',
    `rpc=${ledger === undefined ? 'no' : ledger.ok ? ledger.text.replace(' ', '') : 'FAIL'}`,
    `api=${typeof PublicKeyCredential !== 'undefined' ? 'yes' : 'no'}`,
  ]
    .filter((part) => part !== '')
    .join(' ');

  return (
    <section>
      {rpId === undefined ? (
        <p role="alert" className="alert">
          Passkeys are switched off on {where.host}. Open the official host to run this check.
        </p>
      ) : (
        <>
          <h2>1. Create a passkey</h2>
          <p>Passkey domain: {rpId}</p>
          <button className="primary" disabled={busy} onClick={create}>
            Create passkey
          </button>
          {created !== undefined && (
            <ul>
              <li>Credential id: <code>{toBase64Url(created.credentialId)}</code></li>
              <li>Public key (65 bytes): <code>{toHex(created.publicKey)}</code></li>
              <li>Address it would derive to: <code>{created.address}</code></li>
            </ul>
          )}
          <h2>2. Sign a random challenge</h2>
          <button disabled={busy || created === undefined} onClick={sign}>
            Sign with passkey
          </button>
          {signed !== undefined && (
            <p>
              {signed.verified ? 'Verified in this browser.' : 'Not verified.'} {signed.detail}. Flags: presence {String(signed.flags.up)}, verification {String(signed.flags.uv)}, backup eligible {String(signed.flags.be)}, backed up {String(signed.flags.bs)}.
            </p>
          )}
        </>
      )}
      <h2>{rpId === undefined ? '1' : '3'}. Read the latest ledger</h2>
      <button disabled={busy} onClick={probe}>
        Read ledger from the public testnet
      </button>
      {ledger !== undefined && <p>{ledger.text}</p>}
      {note !== '' && (
        <p role="alert" className="alert">
          {note}
        </p>
      )}
      <h2>Result line</h2>
      <textarea readOnly value={line} rows={3} onFocus={(event) => event.currentTarget.select()} />
      <button onClick={() => void navigator.clipboard.writeText(line).catch(() => setNote('Copy was blocked. Select the text and copy it by hand.'))}>Copy result line</button>
    </section>
  );
}
