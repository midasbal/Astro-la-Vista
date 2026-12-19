'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Chain, DEPLOYER_ADDRESS, UserError, deployerKeypair, readWallet, type HostMode, hostMode, rpIdFor, walletAddress } from '@astro/chain';
import type { WalletView } from '@astro/chain';
import { RetryNeeded, connectWallet, createFlow, createStart, deployWallet, fundWallet, parseLumens, preparePayment, readRuleZero, readFirst, resolveSignIn, settle, start, twoTap } from '@astro/wallet';
import type { CreateEvent, CreateState } from '@astro/wallet';
import type { SmartWallet } from '@astro/wallet';
import type { PreparedCall } from '@astro/wallet';
import { Throwaway, browserEnv, browserSigner, createPasskey, describePasskeyError, signIn } from '@astro/wallet/browser';
import type { PasskeySigner } from '@astro/wallet';
import { appConfig } from '../../lib/config.ts';
import { explorerUrl, makeChain, readContext, stack1, txUrl, VIEWER } from '../../lib/client.ts';
import type { StackId } from '../../lib/client.ts';
import { UNIT, lumens } from '../../lib/format.ts';
import { PoolPanel } from './PoolPanel.tsx';
import { PracticePanel } from './PracticePanel.tsx';

interface Session {
  address: string;
  signer: PasskeySigner;
  wallet: SmartWallet;
}

interface Snapshot {
  view: WalletView;
  rules: number;
  ruleZero: string;
}

export function WalletClient() {
  const [mode, setMode] = useState<HostMode | undefined>();
  const [session, setSession] = useState<Session | undefined>();
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>();
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [amount, setAmount] = useState('1');
  const [to, setTo] = useState('');
  // the steps of creating a wallet: "not finished" is shown only once a step really failed after the passkey was made
  const [creation, creationStep] = useReducer(createFlow as (state: CreateState<PasskeySigner>, event: CreateEvent<PasskeySigner>) => CreateState<PasskeySigner>, createStart);
  // what the Fund button says, next to the button (the log at the top of the page is out of sight from down there)
  const [fundLine, setFundLine] = useState<{ text: string; hash?: string; alert?: boolean } | undefined>();
  const [stack, setStack] = useState<StackId>('stack1');
  const [pay, dispatch] = useReducer(twoTap, start);
  const chainRef = useRef<Chain | undefined>(undefined);
  const preparedRef = useRef<PreparedCall | undefined>(undefined);

  useEffect(() => {
    setMode(hostMode(window.location));
  }, []);

  // one function for the life of the page: the pool panel reads again whenever this changes, and it must not on every keystroke
  const chain = useCallback((): Chain => (chainRef.current ??= makeChain()), []);
  const xlm = (): string => stack1().assets['XLM'] as string;
  const env = async () => ({ chain: chain(), payer: await throwaway(), xlm: xlm() });
  // opened again every time: a cheap balance read that replaces the throwaway when it has run low
  const throwaway = async (): Promise<Throwaway> => Throwaway.open(localStorage, chain(), xlm());
  const say = (line: string) => setLog((lines) => [...lines, line]);

  const read = useCallback(async (address: string): Promise<Snapshot> => {
    const c = chain();
    const view = await readWallet(readContext(c), address, { pool: stack1().pool as string, asset: xlm() });
    const rules = await c.view<number>(VIEWER, address, 'get_context_rules_count');
    const rule = await readRuleZero(c, VIEWER, address);
    return { view, rules, ruleZero: rule.ok ? 'only your passkey signs for this wallet' : rule.reason };
  }, []);

  /** The first read of a wallet that was just made or found: tried again by itself for a few seconds until one read works. */
  const refreshFirst = useCallback(
    async (address: string): Promise<void> => {
      setSnapshot(await readFirst(() => read(address)));
    },
    [read],
  );

  /** Reads the wallet and shows it. With `changed`, reads again for a few seconds until the change shows (a node can answer a moment late); returns whether it showed. */
  const refresh = useCallback(
    async (address: string, changed?: (shot: Snapshot) => boolean): Promise<boolean> => {
      if (changed === undefined) {
        setSnapshot(await read(address));
        return true;
      }
      const result = await settle(() => read(address), changed);
      setSnapshot(result.value);
      return result.settled;
    },
    [read],
  );

  const sessionAddress = session?.address;
  // the wallet block reads itself again after a pool action (kept stable: the pool panel depends on it)
  const onChanged = useCallback(async () => {
    if (sessionAddress !== undefined) await refresh(sessionAddress);
  }, [sessionAddress, refresh]);

  async function run(label: string, step: () => Promise<void>) {
    setBusy(label);
    setNote('');
    try {
      await step();
    } catch (error) {
      setNote(error instanceof UserError ? error.message : describePasskeyError(error));
    } finally {
      setBusy('');
    }
  }

  // ---- create: the passkey prompt comes first, straight from the tap; everything slower follows it
  const finish = async (signer: PasskeySigner) => {
    const address = walletAddress(appConfig.network.passphrase, signer.credentialId);
    say(`Your wallet address will be ${address}.`);
    const flow = await env();
    const made = await deployWallet(flow, deployerKeypair(), signer);
    // rule 0 was read inside deployWallet and anything but exactly this passkey was refused; only now is anything offered
    say(made.created ? `Wallet deployed (${made.hash?.slice(0, 8) ?? ''}).` : 'The wallet already existed and is yours.');
    setSession({ address: made.wallet.address, signer, wallet: made.wallet });
    creationStep({ type: 'finished' });
    // the wallet exists and is ours; a read that fails now (a node that does not show it yet) is a note, not a failed creation
    await refreshFirst(made.wallet.address).catch((error: unknown) => say(`The wallet was made, but reading it failed (${error instanceof UserError ? error.message : 'try Refresh'}). Tap Refresh in a few seconds.`));
  };

  const create = () =>
    run('Creating', async () => {
      setLog([]);
      creationStep({ type: 'begin' });
      try {
        const passkeyEnv = browserEnv();
        const key = await createPasskey(passkeyEnv);
        say('Passkey made.');
        const signer = browserSigner(passkeyEnv, key);
        creationStep({ type: 'passkey', signer });
        await finish(signer);
      } catch (error) {
        creationStep({ type: 'failed', message: error instanceof UserError ? error.message : describePasskeyError(error) });
        throw error;
      }
    });

  // the passkey exists already: only the slower steps are tried again, with no new prompt
  const retryCreate = () =>
    run('Finishing', async () => {
      if (creation.step !== 'stranded') return;
      const { signer } = creation;
      creationStep({ type: 'retry' });
      try {
        await finish(signer);
      } catch (error) {
        creationStep({ type: 'failed', message: error instanceof UserError ? error.message : describePasskeyError(error) });
        throw error;
      }
    });

  // ---- sign in: discoverable passkey, nothing stored is needed
  const signInNow = () =>
    run('Signing in', async () => {
      setLog([]);
      const passkeyEnv = browserEnv();
      const picked = await signIn(passkeyEnv);
      // reading needs no throwaway account: sign-in alone never makes or funds one
      const reader = { chain: chain(), viewer: VIEWER };
      const { address, publicKey } = await resolveSignIn(reader, picked);
      const signer = browserSigner(passkeyEnv, { credentialId: picked.credentialId, publicKey });
      const wallet = await connectWallet(reader, address, signer);
      say('Signed in. The wallet was found from your passkey alone.');
      setSession({ address, signer, wallet });
      await refreshFirst(address).catch((error: unknown) => say(`Signed in, but reading the wallet failed (${error instanceof UserError ? error.message : 'try Refresh'}). Tap Refresh in a few seconds.`));
    });

  const fund = () =>
    run('Funding', async () => {
      if (!session) return;
      setFundLine({ text: 'Sending 100 test lumens...' });
      const before = snapshot?.view.balance ?? 0n;
      try {
        const result = await fundWallet(await env(), session.address, 100n * UNIT);
        say(`Sent 100 test lumens to the wallet (${result.hash.slice(0, 8)}).`);
        setFundLine({ text: 'Sent 100 test lumens.', hash: result.hash });
        // the balance is read again until it shows the lumens (a node can answer a moment late)
        const shown = await refresh(session.address, (shot) => shot.view.balance >= before + 100n * UNIT).catch(() => false);
        setFundLine({ text: shown ? 'Sent 100 test lumens.' : 'Sent 100 test lumens. The balance has not shown them yet; tap Refresh in a few seconds.', hash: result.hash });
      } catch (error) {
        setFundLine({ text: error instanceof UserError ? error.message : describePasskeyError(error), alert: true });
      }
    });

  // what was prepared is for the amount and address it was prepared with: changing either throws it away
  const resetPayment = () => {
    preparedRef.current = undefined;
    dispatch({ type: 'reset' });
  };

  // ---- pay: tap one prepares (a read and a simulation), tap two goes straight to the passkey
  const prepare = async () => {
    if (!session) return;
    dispatch({ type: 'prepare' });
    setNote('');
    try {
      const stroops = parseLumens(amount);
      const flow = await env();
      const destination = to.trim() === '' ? flow.payer.publicKey() : to.trim();
      const prepared = await preparePayment(flow, session.wallet, destination, stroops);
      preparedRef.current = prepared;
      dispatch({ type: 'prepared', summary: { label: prepared.label, fee: prepared.fee, cap: prepared.cap, prompts: prepared.prompts, ...(prepared.note ? { note: prepared.note } : {}) } });
    } catch (error) {
      dispatch({ type: 'failed', message: error instanceof UserError ? error.message : describePasskeyError(error) });
    }
  };

  const confirm = async () => {
    const prepared = preparedRef.current;
    if (!prepared || pay.step !== 'ready') return;
    dispatch({ type: 'confirm' });
    try {
      const done = await prepared.confirm();
      preparedRef.current = undefined;
      dispatch({ type: 'confirmed', hash: done.hash, signatures: done.passkeySignatures });
      if (session) await refresh(session.address);
    } catch (error) {
      if (error instanceof RetryNeeded) {
        dispatch({ type: 'retry', signatures: error.signatures, hash: error.hash });
        await prepare();
        return;
      }
      dispatch({ type: 'failed', message: error instanceof UserError ? error.message : describePasskeyError(error) });
    }
  };

  if (mode === undefined) return <p>Checking the host.</p>;
  const allowed = rpIdFor(window.location) !== undefined;

  return (
    <section>
      {!allowed && (
        <p role="alert" className="alert">
          Read only. Wallets and passkeys are switched off on {window.location.host}. Open the official site to create a wallet or sign in.
        </p>
      )}
      {allowed && session === undefined && (
        <>
          <h2>Start</h2>
          <button className="primary" disabled={busy !== ''} onClick={create}>
            Create wallet
          </button>
          <button disabled={busy !== ''} onClick={signInNow}>
            Sign in with passkey
          </button>
          {creation.step === 'stranded' && (
            <p role="alert">
              A passkey was made but its wallet is not finished ({creation.message}). <button disabled={busy !== ''} onClick={retryCreate}>Finish creating the wallet</button> (no new passkey is needed).
            </p>
          )}
          <p>Creating asks for a new passkey on this device. Signing in lets you pick a passkey you already made here, on this or another device.</p>
        </>
      )}
      {busy !== '' && <p>{busy}...</p>}
      {note !== '' && (
        <p role="alert" className="alert">
          {note}
        </p>
      )}
      {log.length > 0 && (
        <ul>
          {log.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {session !== undefined && (
        <>
          <h2>Wallet</h2>
          {snapshot === undefined && busy === '' && <p>The wallet is made, but this node has not shown it yet. Tap Refresh below.</p>}
          {snapshot === undefined && busy !== '' && <p role="status">Reading the wallet...</p>}
          <ul>
            <li>
              Address: <code>{session.address}</code> (<a href={explorerUrl(session.address)} rel="noopener noreferrer" target="_blank">open in explorer</a>)
            </li>
            {snapshot !== undefined && (
              <>
                <li>State on Stack 1 (lumens in Blend's testnet pool): {snapshot.view.state}</li>
                <li>Lumens: {lumens(snapshot.view.balance)}</li>
                <li>Rules: {snapshot.rules}</li>
                <li>Who signs: {snapshot.ruleZero}</li>
              </>
            )}
          </ul>
          <h2>Fund</h2>
          <p>The throwaway account sends 100 test lumens to your wallet (the faucet cannot fund a wallet address directly).</p>
          <button disabled={busy !== ''} onClick={fund}>
            Send 100 test lumens
          </button>{' '}
          <button disabled={busy !== ''} onClick={() => void run('Refreshing', () => refresh(session.address).then(() => undefined))}>
            Refresh
          </button>
          {fundLine !== undefined && (
            <p role={fundLine.alert ? 'alert' : 'status'} className={fundLine.alert ? 'alert' : undefined}>
              {fundLine.text}
              {fundLine.hash !== undefined && (
                <>
                  {' '}
                  (<a href={txUrl(fundLine.hash)} rel="noopener noreferrer" target="_blank">transaction {fundLine.hash.slice(0, 8)}</a>)
                </>
              )}
            </p>
          )}
          <h2>Pay</h2>
          <p>Send test lumens from your wallet. Two taps: prepare shows the fee, confirm asks for your passkey.</p>
          <label>
            Amount (lumens) <input disabled={pay.step === "confirming"} value={amount} onChange={(event) => { setAmount(event.target.value); resetPayment(); }} inputMode="decimal" />
          </label>
          <br />
          <label>
            To (leave empty to send back to the throwaway account) <input disabled={pay.step === "confirming"} value={to} onChange={(event) => { setTo(event.target.value); resetPayment(); }} size={56} />
          </label>
          <br />
          <button disabled={busy !== '' || pay.step === 'preparing' || pay.step === 'confirming'} onClick={prepare}>
            1. Prepare payment
          </button>
          <button disabled={pay.step !== 'ready' || busy !== ''} onClick={confirm}>
            2. Confirm with passkey
          </button>
          {pay.step === 'preparing' && <p>Checking the payment...</p>}
          {'notice' in pay && pay.notice !== undefined && <p role="alert">{pay.notice}</p>}
          {pay.step === 'ready' && (
            <p>
              Ready to send {amount.trim()} lumens to {to.trim() === '' ? 'the throwaway account' : to.trim()}. The network fee is at least {lumens(pay.summary.fee)} lumens (the limit is {lumens(pay.summary.cap)}). {pay.summary.note ? `${pay.summary.note} ` : ''}Confirming shows {pay.summary.prompts} passkey prompt{pay.summary.prompts === 1 ? '' : 's'}.
            </p>
          )}
          {pay.step === 'confirming' && <p>Waiting for your passkey and the network...</p>}
          {pay.step === 'done' && (
            <p>
              Done. <a href={txUrl(pay.hash)} rel="noopener noreferrer" target="_blank">Transaction {pay.hash.slice(0, 8)}</a>, passkey signatures used: {pay.signatures}.
            </p>
          )}
          {pay.step === 'failed' && (
            <p role="alert" className="alert">
              {pay.message}
            </p>
          )}
          <PoolPanel address={session.address} wallet={session.wallet} chain={chain} payer={throwaway} stack={stack} onStack={setStack} onChanged={onChanged} />
          <PracticePanel address={session.address} stack={stack} />
        </>
      )}
      <p>Deployer (public, holds nothing of value): {DEPLOYER_ADDRESS}</p>
    </section>
  );
}
