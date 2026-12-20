'use client';

import { useEffect, useState } from 'react';
import { hostMode, rpIdFor, type HostMode } from '@astro/chain/host';
import { derToCompactLowS, spkiToRawKey, toBase64Url, toHex } from '@astro/wallet/conversions';
import { gateError } from '../../landing/gate-page.ts';
import type { Said } from '../../landing/gate-page.ts';
import { appConfig } from '../../lib/config.ts';
import { GateView } from './GateView.tsx';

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

export function GateClient() {
  const [where, setWhere] = useState<{ mode: HostMode; rpId: string | undefined; origin: string; host: string } | undefined>();
  const [created, setCreated] = useState<Created | undefined>();
  const [signed, setSigned] = useState<Signed | undefined>();
  const [ledger, setLedger] = useState<{ ok: boolean; text: string } | undefined>();
  const [problem, setProblem] = useState<(Said & { name: string }) | undefined>();
  const [copyNote, setCopyNote] = useState('');
  const [busy, setBusy] = useState<'create' | 'sign' | 'ledger' | undefined>();
  const [lastStep, setLastStep] = useState<'create' | 'sign' | 'ledger' | undefined>();
  const [api, setApi] = useState(true);

  useEffect(() => {
    setWhere({ mode: hostMode(window.location), rpId: rpIdFor(window.location), origin: window.location.origin, host: window.location.host });
    setApi(typeof PublicKeyCredential !== 'undefined' && typeof navigator.credentials !== 'undefined');
  }, []);

  async function run(which: 'create' | 'sign' | 'ledger', step: () => Promise<void>) {
    setBusy(which);
    setLastStep(which);
    setProblem(undefined);
    try {
      await step();
    } catch (error) {
      const name = typeof error === 'object' && error !== null && typeof (error as { name?: unknown }).name === 'string' ? (error as { name: string }).name : 'error';
      setProblem({ ...gateError(error, which), name });
    } finally {
      setBusy(undefined);
    }
  }

  const create = () =>
    run('create', async () => {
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
      // the Stellar libraries are loaded when they are first needed, so the page itself opens light
      const { walletAddress } = await import('@astro/chain/deployer');
      setCreated({ credentialId, publicKey, address: walletAddress(appConfig.network.passphrase, credentialId) });
    });

  const sign = () =>
    run('sign', async () => {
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
    run('ledger', async () => {
      try {
        const { makeServer } = await import('@astro/chain');
        const server = makeServer(appConfig.network.rpcs);
        const latest = await server.getLatestLedger();
        setLedger({ ok: true, text: `ledger ${latest.sequence}` });
      } catch {
        setLedger({ ok: false, text: 'failed' });
      }
    });

  const rpId = where?.rpId;
  const line = [
    'gate',
    `host=${where?.host ?? 'none'}`,
    `rpid=${rpId ?? 'none'}`,
    `create=${created !== undefined ? 'ok' : 'no'}`,
    created !== undefined ? `cred=${toBase64Url(created.credentialId).slice(0, 12)}` : '',
    created !== undefined ? `addr=${created.address.slice(0, 8)}` : '',
    `sign=${signed === undefined ? 'no' : signed.verified ? 'ok' : 'FAIL'}`,
    signed !== undefined ? `up=${+signed.flags.up} uv=${+signed.flags.uv} be=${+signed.flags.be} bs=${+signed.flags.bs}` : '',
    `rpc=${ledger === undefined ? 'no' : ledger.ok ? ledger.text.replace(' ', '') : 'FAIL'}`,
    `api=${typeof PublicKeyCredential !== 'undefined' ? 'yes' : 'no'}`,
    problem !== undefined ? `err=${problem.name}` : '',
  ]
    .filter((part) => part !== '')
    .join(' ');

  return (
    <GateView
      where={where === undefined ? undefined : { host: where.host, rpId }}
      api={api}
      busy={busy}
      created={created === undefined ? undefined : { credentialId: toBase64Url(created.credentialId), publicKey: toHex(created.publicKey), address: created.address }}
      signed={signed}
      ledger={ledger}
      problem={problem}
      lastStep={lastStep}
      line={line}
      copyNote={copyNote}
      onCreate={() => void create()}
      onSign={() => void sign()}
      onProbe={() => void probe()}
      onCopy={() => void navigator.clipboard.writeText(line).then(() => setCopyNote('Copied.'), () => setCopyNote('Copy was blocked. Select the text above and copy it by hand.'))}
    />
  );
}
