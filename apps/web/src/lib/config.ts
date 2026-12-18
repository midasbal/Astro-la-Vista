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
export const appConfig = generated as Omit<typeof generated, 'practiceControls' | 'botSources' | 'checkWallets' | 'probeWallet'> & {
  practiceControls?: PracticeControls;
  /** The bot's paying accounts (public keys). */
  botSources?: string[];
  /** One armed wallet of ours per stack: the board reads the policy's view of it for the independent feed's price. */
  checkWallets?: { stack: 'stack1' | 'stack2'; run?: number; wallet: string; rule: number }[];
  /** Our own probe wallet: only used to say whose wallet an exit was. */
  probeWallet?: string;
};
