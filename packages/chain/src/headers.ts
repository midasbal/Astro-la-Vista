// The security headers of the site, as pure data and pure functions, so that the server (proxy.ts, next.config) and the checker
// (scripts/check-site.ts) use the very same text. The content security policy has a nonce per request.

/**
 * The only places the page may talk to. Horizon is the test network's public history service: the replay page reads the replay's exit
 * transactions from it, with plain GET requests, so a visitor can check them (packages/chain/src/replay-check.ts).
 */
export const CONNECT_ALLOW_LIST: readonly string[] = ['https://soroban-testnet.stellar.org', 'https://friendbot.stellar.org', 'https://horizon-testnet.stellar.org'];

/** Headers that do not change per request. */
export const STATIC_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  {
    key: 'Permissions-Policy',
    value: 'publickey-credentials-create=(self), publickey-credentials-get=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), interest-cohort=()',
  },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
];

/** The nonce must be unpredictable and fresh for every request; this only checks its shape. */
export const isNonce = (value: string): boolean => /^[A-Za-z0-9+/=_-]{16,}$/.test(value);

/**
 * The content security policy for one request. A development build adds what the dev server needs (eval for React's debugging,
 * its websocket) and leaves out the upgrade of insecure requests, which would break plain http on localhost.
 */
export function buildCsp(options: { nonce: string; development: boolean }): string {
  const { nonce, development } = options;
  if (!isNonce(nonce)) throw new Error('The nonce is missing or too short.');
  const directives: string[] = [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${CONNECT_ALLOW_LIST.join(' ')}${development ? ' ws://localhost:*' : ''}`,
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "worker-src 'none'",
  ];
  if (!development) directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}

/** The nonce a policy carries in its script-src, or undefined. */
export function nonceOf(csp: string): string | undefined {
  return /script-src[^;]*'nonce-([^']+)'/.exec(csp)?.[1];
}

/** Problems with a policy served by a production build: empty when it is exactly what `buildCsp` makes for the nonce it carries. */
export function cspProblems(csp: string, development = false): string[] {
  const nonce = nonceOf(csp);
  if (nonce === undefined || !isNonce(nonce)) return ['the policy carries no usable nonce in script-src'];
  const expected = buildCsp({ nonce, development });
  const problems: string[] = [];
  if (csp !== expected) problems.push(`the policy differs from the expected one:\n    served:   ${csp}\n    expected: ${expected}`);
  if (!development && /'unsafe-(inline|eval)'/.test(csp)) problems.push("the policy allows 'unsafe-inline' or 'unsafe-eval' in a production build");
  return problems;
}
