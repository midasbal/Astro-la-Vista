// The host rule. A passkey is bound to the exact host it was made on, so the app creates or uses one only on the
// canonical host (or on localhost in a development build). This file is the only place that spells the host.

export const CANONICAL_HOST = 'astro-la-vista.vercel.app';

/** The parts of `window.location` the rule looks at. */
export interface HostLocation {
  protocol: string;
  hostname: string;
  port: string;
}

export type HostMode = 'canonical' | 'development' | 'other';

/**
 * The development host. In a production build this is `undefined`: the bundler replaces the environment test with a constant
 * and drops the string, so a shipped bundle cannot accept localhost (scripts/check-bundle.ts looks for it).
 */
const DEV_HOST: string | undefined = process.env.NODE_ENV === 'development' ? 'localhost' : undefined;

/** The canonical host: https, this hostname exactly (no case folding, no trailing dot, no look-alike), no port. */
export function isCanonicalHost(location: HostLocation): boolean {
  return location.protocol === 'https:' && location.hostname === CANONICAL_HOST && location.port === '';
}

/** The mode of a location under a given development host (`undefined` for a production build). Exposed so tests can exercise both builds. */
export function hostModeWith(location: HostLocation, devHost: string | undefined): HostMode {
  if (isCanonicalHost(location)) return 'canonical';
  if (devHost !== undefined && location.hostname === devHost && (location.protocol === 'http:' || location.protocol === 'https:')) return 'development';
  return 'other';
}

export const hostMode = (location: HostLocation): HostMode => hostModeWith(location, DEV_HOST);

/** The relying party id for a location, or `undefined` where passkeys must not be created or used. */
export function rpIdWith(location: HostLocation, devHost: string | undefined): string | undefined {
  const mode = hostModeWith(location, devHost);
  if (mode === 'canonical') return CANONICAL_HOST;
  if (mode === 'development') return devHost;
  return undefined;
}

export const rpIdFor = (location: HostLocation): string | undefined => rpIdWith(location, DEV_HOST);

/** Where the app sends people who are on any other host. */
export const canonicalUrl = (): string => `https://${CANONICAL_HOST}/`;
