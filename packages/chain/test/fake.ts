// A scripted stand-in for the RPC server: just enough for the send pipeline to run without a network.
import { Account, Keypair, SorobanDataBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import { Chain } from '../src/chain.ts';
import type { TxSource } from '../src/chain.ts';
import { testnetNetwork } from '../src/network.ts';

export interface Script {
  /** Resource fee of every simulation, in stroops (the fee is this plus the classic part). */
  minResourceFee?: string;
  /** What each send answers, in order; the last one repeats. */
  sends?: Array<'ok' | 'badseq' | 'try-again'>;
  /** What each poll answers, in order; the last one repeats. */
  polls?: Array<'SUCCESS' | 'FAILED'>;
  /** Resource fee of the restore preamble, in stroops. */
  restoreFee?: string;
  /** A restore preamble the first simulation asks for. */
  restoreKeys?: xdr.LedgerKey[];
  /** The auth entries a simulation records. */
  auth?: () => xdr.SorobanAuthorizationEntry[];
  /** The account does not exist on the ledger. */
  noAccount?: boolean;
}

export interface Calls {
  simulations: number;
  sends: number;
  polls: number;
  signs: number;
  pauses: number[];
}

export function fakeChain(script: Script): { chain: Chain; calls: Calls } {
  const calls: Calls = { simulations: 0, sends: 0, polls: 0, signs: 0, pauses: [] };
  let restoreAsked = false;
  const server = {
    getAccount: async (address: string) => {
      if (script.noAccount) throw new Error('account not found');
      return new Account(address, '10');
    },
    getLatestLedger: async () => ({ sequence: 1000 }),
    simulateTransaction: async () => {
      calls.simulations += 1;
      const base = { id: '1', latestLedger: 1000, events: [], _parsed: true, minResourceFee: script.minResourceFee ?? '1000', cost: { cpuInsns: '0', memBytes: '0' } };
      if (script.restoreKeys && !restoreAsked) {
        restoreAsked = true;
        return { ...base, transactionData: new SorobanDataBuilder(), result: { auth: [], retval: xdr.ScVal.scvVoid() }, restorePreamble: { minResourceFee: script.restoreFee ?? '500', transactionData: new SorobanDataBuilder().setFootprint([], script.restoreKeys) } };
      }
      return { ...base, transactionData: new SorobanDataBuilder().setResourceFee(base.minResourceFee), result: { auth: script.auth ? script.auth() : [], retval: xdr.ScVal.scvVoid() } };
    },
    sendTransaction: async () => {
      const step = script.sends?.[Math.min(calls.sends, (script.sends?.length ?? 1) - 1)] ?? 'ok';
      calls.sends += 1;
      if (step === 'badseq') return { status: 'ERROR', hash: `h${calls.sends}`, errorResult: { result: { type: 'txBadSeq' } } };
      if (step === 'try-again') return { status: 'TRY_AGAIN_LATER', hash: `h${calls.sends}` };
      return { status: 'PENDING', hash: `h${calls.sends}` };
    },
    pollTransaction: async (hash: string) => {
      const step = script.polls?.[Math.min(calls.polls, (script.polls?.length ?? 1) - 1)] ?? 'SUCCESS';
      calls.polls += 1;
      return { status: step, ledger: 1001, returnValue: undefined, resultXdr: undefined, txHash: hash };
    },
  } as unknown as rpc.Server;
  const chain = new Chain(testnetNetwork(), { server, pause: async (ms) => void calls.pauses.push(ms) });
  return { chain, calls };
}

/** A source that counts how often it signs. */
export function countingSource(calls: Calls): TxSource {
  const key = Keypair.random();
  return {
    publicKey: () => key.publicKey(),
    sign: (hash) => {
      calls.signs += 1;
      return key.sign(hash as Buffer);
    },
  };
}
