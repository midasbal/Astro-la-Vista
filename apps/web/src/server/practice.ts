// The server side of the practice controls. Only the route files under app/api/practice import this file, and nothing else in the app
// does, so the three practice keys (JUMPER_SECRET, DISPENSER_SECRET, COVER2_SECRET: environment variables of the hosting service, testnet
// practice accounts that hold practice money only; COVER2 has no authority over anything, only its own backstop shares in our pool) cannot reach any page or client file. check-bundle fails the build if a client chunk
// ever holds anything shaped like a secret key.
//
// Every limit comes from the chain (see packages/chain/src/practice.ts), never from memory of this process: an instance that has just
// started, or a second one, reaches the same answer. One transaction per source account per ledger: each practice account is one source,
// so two requests that arrive together cannot both send. The second is told "busy" at once (a signed transaction the node does not take
// is never sent again), instead of a pool of source accounts, which would need more keys on the server and would let two requests
// pass the same limit check.
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import {
  Chain,
  FailedOnChain,
  FeeOverCap,
  coverCall,
  coverTargetOf,
  judgePull,
  judgeReplace,
  readCoverFacts,
  GUARD_LIMITS,
  PRACTICE_LIMITS,
  TtlCache,
  READER_ADDRESS,
  addr,
  bool,
  dripToken,
  i128,
  judgeDrip,
  judgeJump,
  judgeRestore,
  readDripFacts,
  readMoveFacts,
  refusalGate,
  scaledCap,
  rpcUrlsFrom,
  testnetNetwork,
} from '@astro/chain';
import type { CoverAction, CoverFacts, DripKind, StackConfig, Verdict } from '@astro/chain';
import { readRuleZero } from '@astro/wallet';
import { appConfig } from '../lib/config';

export interface PracticeReply {
  /** HTTP status. */
  status: number;
  body: { ok: boolean; what: string; hash?: string; ledger?: number; link?: string; limit?: string; freeInLedgers?: number; pending?: boolean };
}

const allStacks = (): StackConfig[] => appConfig.stacks as unknown as StackConfig[];
const txUrl = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;

// The guard (packages/chain/src/guard.ts). These tables live in the memory of one running instance: a new or another instance starts empty.
// They are consulted only to REFUSE; whatever can lead to a send is judged from a fresh read in the same call (see `refusalGate`).
const refusals = new TtlCache<PracticeReply>(GUARD_LIMITS.entries);
const notOurs = new TtlCache<PracticeReply>(GUARD_LIMITS.entries);
const now = (): number => Date.now();
/** After a send the facts have changed: a refusal kept from before must not be given again for something the send just changed. */
const forgetMoves = (): void => {
  refusals.delete('jump');
  refusals.delete('restore');
};

const reply = (status: number, body: PracticeReply['body']): PracticeReply => ({ status, body });
const refusal = (verdict: Extract<Verdict, { ok: false }>): PracticeReply => reply(verdict.limit === 'daily ceiling' || verdict.limit === 'per wallet' ? 429 : 409, { ok: false, what: verdict.text, limit: verdict.limit, ...(verdict.freeInLedgers !== undefined ? { freeInLedgers: verdict.freeInLedgers } : {}) });

class Busy extends Error {}

const serverChain = (): Chain => new Chain(testnetNetwork(rpcUrlsFrom(process.env)), { log: () => undefined });

/** The practice key named by `variable`, only if it is the account the deployment record names. A missing or wrong key means the controls are off. */
function signer(variable: 'JUMPER_SECRET' | 'DISPENSER_SECRET' | 'COVER2_SECRET'): Keypair | undefined {
  const text = process.env[variable]?.trim();
  const expected = appConfig.practiceControls?.[variable === 'JUMPER_SECRET' ? 'jumper' : variable === 'DISPENSER_SECRET' ? 'dispenser' : 'cover2'];
  if (!text || !expected || !StrKey.isValidEd25519SecretSeed(text)) return undefined;
  const key = Keypair.fromSecret(text);
  return key.publicKey() === expected ? key : undefined;
}

const off = (): PracticeReply => reply(503, { ok: false, what: 'The practice controls are switched off on this deployment.', limit: 'off' });
const unreadable = (): PracticeReply =>
  reply(503, { ok: false, what: 'The network could not be read just now, so nothing was done. Try again in a few seconds.', limit: 'network' });

/** Sends one contract call from a practice account. Never sends the same signed transaction twice: a transaction the node did not take is a "busy". */
async function send(chain: Chain, source: Keypair, contract: string, fn: string, args: xdr.ScVal[], label: string): Promise<PracticeReply> {
  let signed: string | undefined;
  try {
    const done = await chain.invoke(source, contract, fn, args, {
      label,
      quiet: true,
      maxFee: await scaledCap(chain, PRACTICE_LIMITS.maxFee),
      retryOnChainFailure: false,
      onSigned: (hash) => {
        signed = hash;
      },
      onUnsent: () => {
        throw new Busy();
      },
    });
    return reply(200, { ok: true, what: `${label}: done in ledger ${done.ledger}.`, hash: done.hash, ledger: done.ledger, link: txUrl(done.hash) });
  } catch (error) {
    if (error instanceof FeeOverCap && error.rent) return reply(503, { ok: false, what: error.message, limit: 'network' });
    if (error instanceof Busy) return reply(503, { ok: false, what: 'The practice account is busy with another request. Try again in a few seconds. Nothing was sent.', limit: 'busy' });
    if (error instanceof FailedOnChain) return reply(502, { ok: false, what: `${label}: the transaction failed on the network (${error.hash}). Nothing changed. Try again.`, hash: error.hash, limit: 'failed' });
    if (signed !== undefined) return reply(202, { ok: false, pending: true, what: `${label}: sent, but not confirmed yet. Look for the transaction below; it may still land.`, hash: signed, link: txUrl(signed) });
    return unreadable();
  }
}

/** The jump or the restore: the cheapest refusals first (switched off, then a refusal given a moment ago), then one fresh read, then the send. */
async function move(route: 'jump' | 'restore'): Promise<PracticeReply> {
  const key = signer('JUMPER_SECRET');
  const stack1 = allStacks().find((s) => s.id === 'stack1');
  if (!key || !stack1?.practiceMarket) return off();
  const market = stack1.practiceMarket;
  const chain = serverChain();
  let displaced = 0n;
  const gate = await refusalGate(refusals, route, now, GUARD_LIMITS.refusalMs, async () => {
    let facts;
    try {
      facts = await readMoveFacts(chain, stack1, key.publicKey());
    } catch {
      return { refusal: unreadable(), remember: false };
    }
    const verdict = route === 'jump' ? judgeJump(facts) : judgeRestore(facts);
    if (!verdict.ok) return { refusal: refusal(verdict), remember: true };
    displaced = facts.displaced;
    return 'proceed';
  });
  if (gate !== 'proceed') return gate.refusal;
  try {
    return route === 'jump'
      ? await send(chain, key, market, 'swap', [addr(key.publicKey()), bool(true), i128(PRACTICE_LIMITS.jumpQusd)], 'The practice price was moved up')
      : await send(chain, key, market, 'swap', [addr(key.publicKey()), bool(false), i128(displaced)], 'The practice price was put back');
  } finally {
    forgetMoves();
  }
}

/**
 * Pull the second cover (queue its own backstop shares) or put it back (dequeue them). cover2 is an ordinary account: the call is
 * fixed in code (`coverCall`: its own shares, the default run's pool, an amount read from the chain), and nothing in the request decides
 * it beyond which of the two routes was called. Same shape as the price moves: the cheapest refusals first, one fresh read, the send.
 */
async function cover(route: CoverAction): Promise<PracticeReply> {
  const key = signer('COVER2_SECRET');
  const two = allStacks().find((s) => s.id === 'stack2');
  const target = key !== undefined && two !== undefined ? coverTargetOf(two, key.publicKey()) : undefined;
  if (key === undefined || target === undefined) return off();
  const chain = serverChain();
  let facts: CoverFacts | undefined;
  const gate = await refusalGate(refusals, route, now, GUARD_LIMITS.refusalMs, async () => {
    try {
      facts = await readCoverFacts(chain, target, { pulls: route === 'pull' });
    } catch {
      return { refusal: unreadable(), remember: false };
    }
    const verdict = route === 'pull' ? judgePull(facts) : judgeReplace(facts);
    if (!verdict.ok) return { refusal: refusal(verdict), remember: true };
    return 'proceed';
  });
  if (gate !== 'proceed' || facts === undefined) return gate === 'proceed' ? unreadable() : gate.refusal;
  try {
    const call = coverCall(route, target, facts);
    return await send(chain, key, call.contract, call.fn, call.args, route === 'pull' ? 'The cover was pulled' : 'The cover was put back');
  } finally {
    refusals.delete('pull');
    refusals.delete('replace');
  }
}

export const pull = (): Promise<PracticeReply> => cover('pull');
export const replace = (): Promise<PracticeReply> => cover('replace');
export const jump = (): Promise<PracticeReply> => move('jump');
export const restore = (): Promise<PracticeReply> => move('restore');

export async function drip(input: unknown): Promise<PracticeReply> {
  const key = signer('DISPENSER_SECRET');
  if (!key) return off();
  const body = (typeof input === 'object' && input !== null ? input : {}) as { wallet?: unknown; stack?: unknown };
  const wallet = typeof body.wallet === 'string' ? body.wallet.trim() : '';
  if (!StrKey.isValidContract(wallet)) return reply(400, { ok: false, what: 'That is not a wallet address (it starts with C and is 56 characters).', limit: 'input' });
  const kind: DripKind | undefined = body.stack === 'stack1' ? 'xlm' : body.stack === 'stack2' ? 'pusdc' : undefined;
  if (kind === undefined) return reply(400, { ok: false, what: 'Say which stack the funds are for: stack1 (lumens) or stack2 (practice USDC).', limit: 'input' });
  const chain = serverChain();
  const cacheKey = `drip:${kind}:${wallet}`;
  const gate = await refusalGate(refusals, cacheKey, now, GUARD_LIMITS.refusalMs, async () => {
    // an address already found not to be one of ours is refused from memory (60 seconds; 10 when there was simply no wallet there yet)
    const known = notOurs.get(wallet, now());
    if (known !== undefined) return { refusal: known, remember: false };
    try {
      // rule 0 first: only a wallet made of our account code and our passkey verifier, with exactly one signer and no policy, gets anything
      const rule = await readRuleZero(chain, READER_ADDRESS, wallet);
      if (!rule.ok) {
        const no = reply(422, { ok: false, what: `Practice funds go only to a wallet made by this site. ${rule.reason}`, limit: 'wallet' });
        notOurs.set(wallet, no, now(), rule.reason === 'There is no wallet at this address.' ? GUARD_LIMITS.noWalletMs : GUARD_LIMITS.notOursMs);
        return { refusal: no, remember: false };
      }
      const token = dripToken(kind, allStacks(), appConfig.network.passphrase);
      const facts = await readDripFacts(chain, kind, token, key.publicKey(), wallet);
      const verdict = judgeDrip(facts);
      if (!verdict.ok) return { refusal: refusal(verdict), remember: true };
      return 'proceed';
    } catch {
      return { refusal: unreadable(), remember: false };
    }
  });
  if (gate !== 'proceed') return gate.refusal;
  try {
    const token = dripToken(kind, allStacks(), appConfig.network.passphrase);
    const amount = kind === 'xlm' ? PRACTICE_LIMITS.drip.xlm : PRACTICE_LIMITS.drip.pusdc;
    const label = kind === 'xlm' ? 'Practice lumens were sent' : 'Practice USDC was sent';
    return await send(chain, key, token, 'transfer', [addr(key.publicKey()), addr(wallet), i128(amount)], label);
  } catch {
    return unreadable();
  } finally {
    refusals.delete(cacheKey);
  }
}
