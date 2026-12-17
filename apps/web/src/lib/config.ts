import generated from '../generated/app-config.json' with { type: 'json' };

/** The public keys of the site's practice accounts. `cover2` is absent until the second cover provider has been set up. */
interface PracticeControls {
  jumper: string;
  dispenser: string;
  cover2?: string;
  /** The practice market's follower account (it only trades on the practice market). */
  trader?: string;
}

/** Public deployment facts, made at build time from the manifest (see scripts/make-app-config.ts). */
export const appConfig = generated as Omit<typeof generated, 'practiceControls'> & { practiceControls?: PracticeControls };
