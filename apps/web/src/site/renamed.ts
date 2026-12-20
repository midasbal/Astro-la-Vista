// The pages were renamed to say what they are. Each old address answers with a permanent redirect to the new one (next.config.ts), and
// scripts/check-site.ts proves it. Passkeys are bound to the host name, not to the path, so nothing a wallet holds depends on these paths.

/** [old path, new path]. */
export const RENAMED: ReadonlyArray<readonly [string, string]> = [
  ['/w', '/wallet'],
  ['/s', '/check'],
  ['/replay', '/rescue'],
  ['/gate', '/passkey-check'],
];
