// The passkey check page's words and decisions (/passkey-check). Pure: nothing here touches the page, the browser or the network.
// The page keeps what it checks and how (a throwaway passkey made on the official host, one signature over a random challenge verified in the browser, one read of the latest ledger);
// this file only says what each state means for the visitor and what to do next. The browser's own error text is never shown; the names below are the standard ones.
import type { Tone } from './app-types.ts';
import type { MarkedHeading } from './trust.ts';

const heading = (before: string, mark: string, after: string): MarkedHeading => ({ before, mark, after, text: `${before}${mark}${after}` });

export const GATE_PAGE = {
  label: 'Passkey check',
  heading: heading('Can this device hold a ', 'passkey', '?'),
  lead: 'A passkey is what opens a wallet here: your device unlocks it with your screen lock, and nothing is written down. This check finds out in about a minute whether this browser and device can make one and use it.',
  small: 'It makes a throwaway passkey, signs one random challenge with it, checks the signature in this browser and reads the latest ledger of the test network. It sends no transaction and writes nothing to any chain. Do not use a passkey made here for anything else.',
  host: (host: string): string => `Passkeys are switched off on ${host}. You can read this page, but to run the check, open the official site.`,
} as const;

export const GATE_STEPS = {
  create: {
    id: 'create',
    label: 'Step 1',
    title: 'Make a throwaway passkey',
    lead: 'Your device will ask you to approve with your screen lock, and may ask where to keep the passkey: in your password manager, or on another device by scanning a code (a QR code) with its camera.',
    button: 'Create passkey',
  },
  sign: {
    id: 'sign',
    label: 'Step 2',
    title: 'Use it once',
    lead: 'The passkey signs a random challenge, and this page checks the signature itself, the way the network will check a wallet signature. Nothing is sent anywhere.',
    button: 'Sign with passkey',
  },
  ledger: {
    id: 'ledger',
    label: 'Step 3',
    title: 'Reach the test network',
    lead: 'Reads the number of the latest ledger (the network is a chain of numbered ledgers) from the public test network, to show that this connection can reach it.',
    button: 'Read the latest ledger',
  },
  line: {
    id: 'result',
    label: 'Result',
    title: 'The result, in one line',
    lead: 'If something looks wrong, copy this line and send it to us: it says what this device did, and holds no secret.',
    copy: 'Copy result line',
  },
} as const;

/** The two reasons a button waits, said where the button is. */
export const GATE_WHY = {
  busy: 'Another step is running. It is available again when that finishes.',
  needCreate: 'Make the passkey in step 1 first.',
} as const;

export interface GateFacts {
  /** The host rule's answer: undefined until the page has read where it is open. */
  readonly host: { readonly allowed: boolean; readonly name: string } | undefined;
  /** Whether the browser offers the passkey interface at all (PublicKeyCredential exists). */
  readonly api: boolean;
  readonly busy: 'create' | 'sign' | 'ledger' | undefined;
  readonly created: boolean;
  /** undefined: not tried; otherwise whether every check of the signature passed, and the names of the checks that did not. */
  readonly signed: { readonly verified: boolean; readonly failed: readonly string[] } | undefined;
  /** The last thing that went wrong, already put into words. */
  readonly problem: Said | undefined;
}

export interface Said {
  readonly text: string;
  readonly next: string;
}

export interface Standing {
  readonly tone: Tone;
  readonly headline: string;
  readonly next: string;
  /** a link the next step needs: `href` is local */
  readonly link?: { readonly label: string; readonly href: string };
}

/** The one sentence that says where the check stands for this visitor, and what to do next. */
export function standing(f: GateFacts): Standing {
  if (f.host === undefined) return { tone: 'unread', headline: 'Reading where this page is open.', next: 'This takes a moment.' };
  if (!f.host.allowed) return { tone: 'none', headline: `Passkeys are switched off on ${f.host.name}.`, next: 'Open the official site to run the check. You can still run step 3 here, which needs no passkey.' };
  if (!f.api) {
    return {
      tone: 'alarm',
      headline: 'This browser cannot make passkeys.',
      next: 'Open this page in an up-to-date Safari, Chrome, Edge or Firefox, or on a phone. Private or embedded browsers (inside another app) often switch passkeys off.',
    };
  }
  if (f.busy === 'create') return { tone: 'unread', headline: 'Waiting for your device to make the passkey.', next: 'Approve the prompt that opened on your device with your screen lock.' };
  if (f.busy === 'sign') return { tone: 'unread', headline: 'Waiting for your device to sign.', next: 'Approve the prompt that opened on your device with your screen lock.' };
  if (f.signed?.verified === true) {
    return { tone: 'quiet', headline: 'This device can hold a passkey and use it.', next: 'Nothing else is needed here. You can enter the app and make your wallet.', link: { label: 'Open the wallet page', href: '/wallet' } };
  }
  if (f.signed !== undefined) {
    return {
      tone: 'alarm',
      headline: 'The passkey signed, but this page could not confirm the signature.',
      next: `The check that failed: ${f.signed.failed.join(', ')}. Try another browser or device, and send us the result line at the end of this page.`,
    };
  }
  if (f.problem !== undefined) return { tone: 'alarm', headline: f.problem.text, next: 'What to do is written under the button you pressed.' };
  if (f.created) return { tone: 'unread', headline: 'The passkey was made on this device.', next: 'Next: use it once, in step 2.' };
  return { tone: 'unread', headline: 'This browser offers passkeys. Whether this device can make one is not known yet.', next: 'Press "Create passkey" in step 1 and approve the prompt with your screen lock.' };
}

/** What a failure of a step means for this visitor. Standard error names only; whatever else was thrown is shown as a general sentence, never as the browser's own text. */
export function gateError(error: unknown, step: 'create' | 'sign' | 'ledger'): Said {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (step === 'ledger') return { text: 'This device could not reach the test network.', next: 'Check the connection and try again. If it keeps failing, the public test network may be busy: wait a minute.' };
  if (name === 'NotAllowedError') {
    return step === 'create'
      ? { text: 'The passkey prompt was cancelled, refused or timed out.', next: 'If you cancelled it, press "Create passkey" again and approve. If no prompt ever opened, your device may have no screen lock: turn one on (a PIN, a pattern, a fingerprint or a face) and try again.' }
      : { text: 'The passkey prompt was cancelled or timed out.', next: 'Press "Sign with passkey" again and approve the prompt.' };
  }
  if (name === 'NotSupportedError') return { text: 'This browser or device cannot make the kind of passkey a wallet needs: one that the device itself unlocks with a screen lock.', next: 'Turn on a screen lock on this device, or try another browser or a phone.' };
  if (name === 'SecurityError') return { text: 'The browser would not use a passkey for this page address.', next: 'Open the official site address and run the check there.' };
  if (name === 'InvalidStateError') return { text: 'This device already holds a passkey from this check.', next: 'That is fine: reload the page to start the check again, or go on to the next step.' };
  if (name === 'AbortError') return { text: 'The passkey request was stopped before it finished.', next: 'Press the button again.' };
  if (message === 'Passkeys are not allowed on this host.') return { text: 'Passkeys are switched off on this page address.', next: 'Open the official site to run the check.' };
  if (message === 'Create a passkey on this host first.') return { text: 'There is no passkey to sign with yet.', next: 'Make one in step 1 first.' };
  return { text: 'The passkey step did not finish, and this device gave no usable reason.', next: 'Try again. If it repeats, try another browser or device and send us the result line at the end of this page.' };
}

/** The checks of the signature, in words (the names are the ones the page keeps in the result). */
export const CHECK_WORDS: Readonly<Record<string, string>> = {
  'client data type': 'the kind of request the browser reported',
  challenge: 'the challenge that was signed',
  origin: 'the address of this page',
  'rp id hash': 'the passkey domain',
  'user presence or verification flag': 'that you were present and unlocked the device',
  signature: 'the signature itself',
};

export const checkWords = (failed: readonly string[]): string[] => failed.map((name) => CHECK_WORDS[name] ?? name);

/** What the four flags of the signature say, for a person. */
export function flagWords(flags: { up: boolean; uv: boolean; be: boolean; bs: boolean }): ReadonlyArray<{ label: string; value: string }> {
  return [
    { label: 'You were present', value: flags.up ? 'Yes: the device asked for you to be there.' : 'No: the device did not ask for you to be there.' },
    { label: 'Your screen lock was used', value: flags.uv ? 'Yes: it was your fingerprint, face, PIN or pattern.' : 'No: nothing proved that it was you.' },
    { label: 'Can be copied to your other devices', value: flags.be ? 'Yes: your password manager or cloud account may keep a copy.' : 'No: the passkey stays on this device.' },
    { label: 'Has been copied', value: flags.bs ? 'Yes: a copy is kept in your password manager or cloud account.' : 'No: no copy has been made.' },
  ];
}

export const LEDGER_SAID = {
  ok: (sequence: string): string => `The test network answered: its latest ledger is ${sequence}.`,
  failed: 'The test network could not be reached from this device.',
} as const;
