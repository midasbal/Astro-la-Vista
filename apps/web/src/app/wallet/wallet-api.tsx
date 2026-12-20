'use client';

// Everything the wallet page does to the network and to the passkey, behind one object. The real one (`realApi`) is what the site runs and is built from exactly the functions the page called
// before this seam existed: the same reads, the same operations in the same order with the same arguments, the same signer. A page can be given another (`WalletApiProvider`): a test or a review
// page that must run the real components without a network.
import { createContext, useContext } from 'react';
import { Chain, DEPLOYER_ADDRESS, alarmOf, hostMode, noteLedger, positions, readContextFor, readCoverFacts, readExits, readMoveFacts, readSnapshot, readWalletFast, rpIdFor, walletAddress, deployerKeypair, coverTargetOf } from '@astro/chain';
import type { CoverFacts, HostMode, MoveFacts, TxSource, WalletView } from '@astro/chain';
import { connectWallet, deployWallet, fundWallet, loadPoolState, nextExitRound, planWithdraw, preparePayment, prepareArming, prepareDisarm, prepareRearm, prepareSupply, prepareWithdraw, readRuleZero, resolveSignIn } from '@astro/wallet';
import type { PasskeySigner, PoolState, PreparedCall, SmartWallet } from '@astro/wallet';
import { Throwaway, browserEnv, browserSigner, createPasskey, signIn } from '@astro/wallet/browser';
import { appConfig } from '../../lib/config.ts';
import { makeChain, poolRead, readContext, stack1, stackOf, VIEWER } from '../../lib/client.ts';
import type { StackId } from '../../lib/client.ts';
import type { WatchSign } from '../../landing/live-read.ts';
import { post } from './practiceCalls.ts';

/** Everything the page shows about the wallet, read together: the wallet block and the pool of the chosen stack, at one ledger. */
export interface Snapshot {
  view: WalletView;
  ruleZero: string;
  pool: PoolState;
  /** The ledger all of it was read at, when it was one ledger. */
  ledger: number | undefined;
  consistent: boolean;
}

type WithStack<F> = F extends (env: never, ...rest: infer R) => infer T ? (stack: StackId, ...rest: R) => T : never;

/** The flows of the pool panel, each acting on the stack it is given. */
export interface PoolFlows {
  prepareArming: WithStack<typeof prepareArming>;
  prepareRearm: WithStack<typeof prepareRearm>;
  prepareSupply: WithStack<typeof prepareSupply>;
  prepareDisarm: WithStack<typeof prepareDisarm>;
  prepareWithdraw: WithStack<typeof prepareWithdraw>;
  planWithdraw: WithStack<typeof planWithdraw>;
  nextExitRound: WithStack<typeof nextExitRound>;
}

export type PriceFacts = MoveFacts & { price: bigint | undefined; reference: bigint | undefined; displaced: bigint };

/** What the practice panels read, and the calls they make to the site's own practice routes. */
export interface PracticeApi {
  /** The facts of the practice price (Stack 1), and the wallet's exits after the last move. */
  readMove: (address: string | undefined) => Promise<{ facts: PriceFacts; exits: { ledger: number; reason: number }[] }>;
  /** The facts of the second cover (Stack 2). Undefined: this build has none. */
  readCover: () => Promise<CoverFacts | undefined>;
  post: typeof post;
}

export interface WalletApi {
  host: () => { allowed: boolean; mode: HostMode };
  passkeys: () => boolean;
  /** Notes the newest ledger the node knows, so that a node that is behind is not read as the truth. */
  noteLatest: () => Promise<void>;
  /** The full read: the wallet block, rule 0 and the pool of the chosen stack, as one snapshot. */
  readFull: (address: string, stack: StackId) => Promise<Snapshot>;
  /** The light read: the alarm of the exit rule (when there is one) and the raw positions of the pool. */
  watch: (address: string, stack: StackId, rule: number | undefined) => Promise<WatchSign>;
  createPasskey: () => Promise<PasskeySigner>;
  addressOf: (signer: PasskeySigner) => string;
  deploy: (signer: PasskeySigner) => Promise<{ wallet: SmartWallet; created: boolean; hash?: string }>;
  pickPasskey: () => Promise<{ resolve: () => Promise<{ address: string; signer: PasskeySigner; wallet: SmartWallet }> }>;
  fund: (address: string, stroops: bigint) => Promise<{ hash: string; ledger: number }>;
  /** The call that sends lumens from the wallet, prepared; and the address it goes to when none is typed (the fee account). */
  preparePay: (wallet: SmartWallet, to: string, stroops: bigint) => Promise<PreparedCall>;
  feeAccount: () => Promise<string>;
  pool: PoolFlows;
  practice: PracticeApi;
}

const xlm = (): string => stack1().assets['XLM'] as string;

/** The pool flows over one chain and one fee account. */
export function poolFlowsOver(chain: () => Chain, payer: () => Promise<TxSource>): PoolFlows {
  const env = async (stack: StackId) => ({ ...poolRead(chain(), stack), payer: await payer() });
  return {
    prepareArming: async (stack, wallet, params, options) => prepareArming(await env(stack), wallet, params, options),
    prepareRearm: async (stack, wallet, level, options) => prepareRearm(await env(stack), wallet, level, options),
    prepareSupply: async (stack, wallet, symbol, amount) => prepareSupply(await env(stack), wallet, symbol, amount),
    prepareDisarm: async (stack, wallet) => prepareDisarm(await env(stack), wallet),
    prepareWithdraw: async (stack, wallet, symbol, amount) => prepareWithdraw(await env(stack), wallet, symbol, amount),
    planWithdraw: (stack, address, symbol) => planWithdraw(poolRead(chain(), stack), address, symbol),
    nextExitRound: (stack, address, round, took) => nextExitRound(poolRead(chain(), stack), address, round, took),
  };
}

function makeRealApi(): WalletApi {
  let held: Chain | undefined;
  // one chain for the life of the page: the pool panel reads again whenever it changes, and it must not on every keystroke
  const chain = (): Chain => (held ??= makeChain());
  // opened again every time: a cheap balance read that replaces the fee account when it has run low
  const payer = async (): Promise<Throwaway> => Throwaway.open(localStorage, chain(), xlm());
  const flowEnv = async () => ({ chain: chain(), payer: await payer(), xlm: xlm() });
  return {
    host: () => ({ allowed: rpIdFor(window.location) !== undefined, mode: hostMode(window.location) }),
    passkeys: () => 'PublicKeyCredential' in window,
    noteLatest: () => chain().latestLedger().then(noteLedger, () => undefined),
    readFull: async (address, id) => {
      const snap = await readSnapshot(chain(), async (c) => {
        const [view, rule, pool] = await Promise.all([readWalletFast(readContext(c), address, { pool: stack1().pool as string, asset: xlm() }), readRuleZero(c, VIEWER, address), loadPoolState(poolRead(c, id), address)]);
        return { view, ruleZero: rule.ok ? 'only your passkey signs for this wallet' : rule.reason, pool };
      });
      return { ...snap.value, pool: { ...snap.value.pool, ...(snap.ledger !== undefined ? { ledger: snap.ledger } : {}), consistent: snap.consistent }, ledger: snap.ledger, consistent: snap.consistent };
    },
    watch: async (address, id, rule) => {
      const stack = stackOf(id);
      const ctx = readContextFor(chain(), stack, VIEWER);
      const [alarm, held2] = await Promise.all([rule === undefined ? Promise.resolve(undefined) : alarmOf(ctx, address, rule), positions(chain(), VIEWER, stack.pool as string, address)]);
      const supply = [...held2.supply.entries()].sort((a, b) => a[0] - b[0]).map(([index, amount]) => `${index}:${amount}`).join(',');
      return { alarm, position: supply };
    },
    createPasskey: async () => {
      const passkeyEnv = browserEnv();
      const key = await createPasskey(passkeyEnv);
      return browserSigner(passkeyEnv, key);
    },
    addressOf: (signer) => walletAddress(appConfig.network.passphrase, signer.credentialId),
    deploy: async (signer) => {
      const made = await deployWallet(await flowEnv(), deployerKeypair(), signer);
      return { wallet: made.wallet, created: made.created, ...(made.hash !== undefined ? { hash: made.hash } : {}) };
    },
    pickPasskey: async () => {
      const passkeyEnv = browserEnv();
      const picked = await signIn(passkeyEnv);
      return {
        resolve: async () => {
          // reading needs no fee account: signing in alone never makes or funds one
          const reader = { chain: chain(), viewer: VIEWER };
          const { address, publicKey } = await resolveSignIn(reader, picked);
          const signer = browserSigner(passkeyEnv, { credentialId: picked.credentialId, publicKey });
          const wallet = await connectWallet(reader, address, signer);
          return { address, signer, wallet };
        },
      };
    },
    fund: async (address, stroops) => {
      const result = await fundWallet(await flowEnv(), address, stroops);
      // a read right after must not come from a node that is behind this transaction
      noteLedger(result.ledger);
      return { hash: result.hash, ledger: result.ledger };
    },
    preparePay: async (wallet, to, stroops) => preparePayment(await flowEnv(), wallet, to, stroops),
    feeAccount: async () => (await payer()).publicKey(),
    pool: poolFlowsOver(chain, payer),
    practice: {
      readMove: async (address) => {
        const controls = appConfig.practiceControls;
        if (controls === undefined) throw new Error('No practice controls.');
        const c = makeChain();
        const facts = await readMoveFacts(c, stack1(), controls.jumper);
        const policy = stack1().policy;
        const exits = address !== undefined && policy !== undefined && facts.lastJumpLedger !== undefined ? await readExits(c, policy, address, facts.lastJumpLedger).catch(() => []) : [];
        return { facts, exits };
      },
      readCover: async () => {
        const cover2 = appConfig.practiceControls?.cover2;
        const target = cover2 === undefined ? undefined : coverTargetOf(stackOf('stack2'), cover2);
        return target === undefined ? undefined : readCoverFacts(makeChain(), target, { pulls: false });
      },
      post,
    },
  };
}

let real: WalletApi | undefined;
/** The api the site runs on, made on first use (in the browser). */
export const realApi = (): WalletApi => (real ??= makeRealApi());

const WalletApiContext = createContext<WalletApi | undefined>(undefined);
export const WalletApiProvider = WalletApiContext.Provider;
/** The api of this page: the one given by a provider, else the real one. */
export const useWalletApi = (): WalletApi => useContext(WalletApiContext) ?? realApi();

export { DEPLOYER_ADDRESS };
