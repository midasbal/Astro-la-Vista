import generated from '../generated/app-config.json' with { type: 'json' };

/** Public deployment facts, made at build time from the manifest (see scripts/make-app-config.ts). */
export const appConfig = generated;
