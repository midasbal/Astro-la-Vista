'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Chain, DEPLOYER_ADDRESS, noteLedger, readSnapshot, readWalletFast, type HostMode, hostMode, rpIdFor, walletAddress, deployerKeypair } from '@astro/chain';
import type { WalletView } from '@astro/chain';
import { connectWallet, createFlow, createStart, deployWallet, fundWallet, loadPoolState, parseLumens, preparePayment, readRuleZero, readFirst, resolveSignIn, settle } from '@astro/wallet';
import type { CreateEvent, CreateState, PoolState, SmartWallet, PasskeySigner } from '@astro/wallet';
import { Throwaway, browserEnv, browserSigner, createPasskey, signIn } from '@astro/wallet/browser';
import { Facts, Notice, Section, Stats, Verdict } from '../../components/app/kit.tsx';
import { RecentList, useNotify } from '../../components/app/Notices.tsx';
import { explain } from '../../landing/wallet-errors.ts';
import { BRIEFS, COIN, CREATE_PASSKEY_LINE, NO_WALLET_WAYS, SECTIONS, START, WALLET_PAGE, WHY, amountProblem, guide, standingStats } from '../../landing/wallet-page.ts';
import type { Standing, StackKey } from '../../landing/wallet-page.ts';
import { appConfig } from '../../lib/config.ts';
import { explorerUrl, makeChain, poolRead, readContext, stack1, stackOf, txUrl, VIEWER } from '../../lib/client.ts';
import type { StackId } from '../../lib/client.ts';
import { UNIT, amountText } from '../../lib/numbers.ts';
import { ActionButtons, ActionCard, Field, ReadLine, WalletAddress } from './parts.tsx';
import { PoolPanel } from './PoolPanel.tsx';
import { PracticeCard } from './practice-parts.tsx';
import { PracticePanel } from './PracticePanel.tsx';
import { useAction } from './useAction.ts';

interface Session {
  address: string;
  signer: PasskeySigner;
  wallet: SmartWallet;
}

/** Everything the page shows about the wallet, read together: the wallet block and the pool of the chosen stack, at one ledger. */
interface Snapshot {
  view: WalletView;
  ruleZero: string;
  pool: PoolState;
  /** The ledger all of it was read at, when it was one ledger. */
  ledger: number | undefined;
  consistent: boolean;
}

const FUND_STROOPS = 100n * UNIT;

export function WalletClient() {
  const { notify } = useNotify();
  const [mode, setMode] = useState<HostMode | undefined>();
  const [session, setSession] = useState<Session | undefined>();
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>();
  const [readAt, setReadAt] = useState<number | undefined>();
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState('');
  const [amount, setAmount] = useState('1');
  const [to, setTo] = useState('');
  // the steps of creating a wallet: "not finished" is shown only once a step really failed after the passkey was made
  const [startFailed, setStartFailed] = useState(false);
  const [creation, creationStep] = useReducer(createFlow as (state: CreateState<PasskeySigner>, event: CreateEvent<PasskeySigner>) => CreateState<PasskeySigner>, createStart);
  // what the Fund button says, next to the button (the notice goes after a few seconds; this stays)
  const [fundLine, setFundLine] = useState<{ text: string; hash?: string; failed?: boolean } | undefined>();
  const [stack, setStack] = useState<StackId>('stack1');
  const [poolBusy, setPoolBusy] = useState(false);
  const chainRef = useRef<Chain | undefined>(undefined);

  useEffect(() => {
    setMode(hostMode(window.location));
  }, []);

  // one function for the life of the page: the pool panel reads again whenever this changes, and it must not on every keystroke
  const chain = useCallback((): Chain => (chainRef.current ??= makeChain()), []);
  const xlm = (): string => stack1().assets['XLM'] as string;
  // opened again every time: a cheap balance read that replaces the throwaway when it has run low
  const throwaway = async (): Promise<Throwaway> => Throwaway.open(localStorage, chain(), xlm());
  const env = async () => ({ chain: chain(), payer: await throwaway(), xlm: xlm() });
  const known = { policy: stackOf(stack).policy, helper: stackOf(stack).helper };

  const stackRef = useRef<StackId>(stack);
  stackRef.current = stack;
  // only the latest read may write to the screen (a switch of stack or a newer action makes an older read stale)
  const readCount = useRef(0);

  /** One snapshot: the wallet block and the pool of the chosen stack, all read together, again when they were not at one ledger or older than one already seen. */
  const read = useCallback(async (address: string, id: StackId): Promise<Snapshot> => {
    const snap = await readSnapshot(chain(), async (c) => {
      const [view, rule, pool] = await Promise.all([readWalletFast(readContext(c), address, { pool: stack1().pool as string, asset: xlm() }), readRuleZero(c, VIEWER, address), loadPoolState(poolRead(c, id), address)]);
      return { view, ruleZero: rule.ok ? 'only your passkey signs for this wallet' : rule.reason, pool };
    });
    return { ...snap.value, pool: { ...snap.value.pool, ...(snap.ledger !== undefined ? { ledger: snap.ledger } : {}), consistent: snap.consistent }, ledger: snap.ledger, consistent: snap.consistent };
  }, []);

  const show = (shot: Snapshot): void => {
    setSnapshot(shot);
    setReadAt(Date.now());
  };

  /** The first read of a wallet that was just made or found: tried again by itself for a few seconds until one read works. */
  const refreshFirst = useCallback(
    async (address: string): Promise<void> => {
      // a node that is behind would show the wallet as it was before the transaction that just made or changed it: the newest ledger is noted first
      await chain().latestLedger().then(noteLedger, () => undefined);
      const mine = ++readCount.current;
      setReading(true);
      try {
        const shot = await readFirst(() => read(address, stackRef.current));
        if (mine === readCount.current) show(shot);
      } finally {
        if (mine === readCount.current) setReading(false);
      }
    },
    [read],
  );

  /** Reads the wallet and shows it. With `changed`, reads again for a few seconds until the change shows (a node can answer a moment late); returns whether it showed. */
  const refresh = useCallback(
    async (address: string, changed?: (shot: Snapshot) => boolean): Promise<boolean> => {
      const mine = ++readCount.current;
      setReading(true);
      try {
        const result = changed === undefined ? { value: await read(address, stackRef.current), settled: true } : await settle(() => read(address, stackRef.current), changed);
        if (mine === readCount.current) show(result.value);
        return result.settled;
      } finally {
        if (mine === readCount.current) setReading(false);
      }
    },
    [read],
  );

  const sessionAddress = session?.address;
  // the pool panel asks for a new snapshot after an action, and says what it waits to see (kept stable: the panel depends on it)
  const reloadPool = useCallback(
    async (done?: (pool: PoolState) => boolean): Promise<boolean> => {
      if (sessionAddress === undefined) return true;
      return refresh(sessionAddress, done === undefined ? undefined : (shot) => done(shot.pool));
    },
    [sessionAddress, refresh],
  );
  // another stack was chosen: the snapshot is read again for it, and what was read for the other stack is not shown for this one
  const firstStack = useRef(true);
  useEffect(() => {
    if (firstStack.current) {
      firstStack.current = false;
      return;
    }
    if (sessionAddress !== undefined) void refresh(sessionAddress).catch(() => undefined);
  }, [stack, sessionAddress, refresh]);
  // funds arrived through the practice buttons: read until the wallet shows more of something than it did
  const heldTotal = (pool: PoolState | undefined): bigint => (pool?.held ?? []).reduce((sum, a) => sum + a.balance, 0n);
  const fundsCame = useCallback(async () => {
    const before = heldTotal(snapshot?.pool);
    if (sessionAddress !== undefined) await refresh(sessionAddress, (shot) => heldTotal(shot.pool) > before).catch(() => undefined);
  }, [sessionAddress, refresh, snapshot]);

  /** Runs one of the steps that have no two taps (create, sign in, fund, refresh) with a notice that follows it and says what went wrong in plain words. */
  async function run(id: string, name: string, step: () => Promise<void>) {
    setBusy(id);
    try {
      await step();
    } catch (error) {
      if (id === 'create' || id === 'sign-in') setStartFailed(true);
      const said = explain(error, known);
      notify({ id, action: name, state: 'failed', text: said.text, next: said.next });
    } finally {
      setBusy('');
    }
  }

  // ---- create: the passkey prompt comes first, straight from the tap; everything slower follows it
  const finish = async (signer: PasskeySigner) => {
    const address = walletAddress(appConfig.network.passphrase, signer.credentialId);
    notify({ id: 'create', action: 'Create a wallet', state: 'working', text: 'Putting your wallet on the network. This takes a few seconds.', step: { n: 2, of: 3 }, waiting: 'the network' });
    const flow = await env();
    const made = await deployWallet(flow, deployerKeypair(), signer);
    // rule 0 was read inside deployWallet and anything but exactly this passkey was refused; only now is anything offered
    setSession({ address: made.wallet.address, signer, wallet: made.wallet });
    creationStep({ type: 'finished' });
    notify({ id: 'create', action: 'Create a wallet', state: 'working', text: 'Your wallet is made. Reading it from the network.', step: { n: 3, of: 3 }, waiting: 'the network', ...(made.hash !== undefined ? { tx: made.hash } : {}) });
    // the wallet exists and is ours; a read that fails now (a node that does not show it yet) is a note, not a failed creation
    const readOk = await refreshFirst(made.wallet.address).then(
      () => true,
      () => false,
    );
    notify({
      id: 'create',
      action: 'Create a wallet',
      state: 'done',
      text: made.created ? `Your wallet is ready. Its address starts ${address.slice(0, 6)}.` : 'The wallet already existed and is yours.',
      next: readOk ? 'Next, put test money in it (step 1 below).' : 'The wallet was made, but reading it failed. Tap Refresh in a few seconds, then put test money in it.',
      ...(made.hash !== undefined ? { tx: made.hash } : {}),
    });
  };

  const create = () =>
    run('create', 'Create a wallet', async () => {
      creationStep({ type: 'begin' });
      notify({ id: 'create', action: 'Create a wallet', state: 'working', text: 'Your device is asking for a new passkey. Approve its prompt.', step: { n: 1, of: 3 }, waiting: 'your passkey prompt' });
      try {
        const passkeyEnv = browserEnv();
        const key = await createPasskey(passkeyEnv);
        const signer = browserSigner(passkeyEnv, key);
        creationStep({ type: 'passkey', signer });
        await finish(signer);
      } catch (error) {
        creationStep({ type: 'failed', message: explain(error).text });
        throw error;
      }
    });

  // the passkey exists already: only the slower steps are tried again, with no new prompt
  const retryCreate = () =>
    run('create', 'Create a wallet', async () => {
      if (creation.step !== 'stranded') return;
      const { signer } = creation;
      creationStep({ type: 'retry' });
      try {
        await finish(signer);
      } catch (error) {
        creationStep({ type: 'failed', message: explain(error).text });
        throw error;
      }
    });

  // ---- sign in: discoverable passkey, nothing stored is needed
  const signInNow = () =>
    run('sign-in', 'Sign in', async () => {
      notify({ id: 'sign-in', action: 'Sign in', state: 'working', text: 'Choose your passkey when your device asks.', step: { n: 1, of: 2 }, waiting: 'your passkey prompt' });
      const passkeyEnv = browserEnv();
      const picked = await signIn(passkeyEnv);
      notify({ id: 'sign-in', action: 'Sign in', state: 'working', text: 'Finding your wallet from the passkey.', step: { n: 2, of: 2 }, waiting: 'the network' });
      // reading needs no throwaway account: sign-in alone never makes or funds one
      const reader = { chain: chain(), viewer: VIEWER };
      const { address, publicKey } = await resolveSignIn(reader, picked);
      const signer = browserSigner(passkeyEnv, { credentialId: picked.credentialId, publicKey });
      const wallet = await connectWallet(reader, address, signer);
      setSession({ address, signer, wallet });
      const readOk = await refreshFirst(address).then(
        () => true,
        () => false,
      );
      notify({ id: 'sign-in', action: 'Sign in', state: 'done', text: 'Signed in. Your wallet was found from your passkey alone.', next: readOk ? 'Read it below, or carry on where you left off.' : 'Reading the wallet failed just now. Tap Refresh in a few seconds.' });
    });

  const fund = () =>
    run('fund', 'Send test XLM', async () => {
      if (!session) return;
      setFundLine({ text: `Sending 100 test ${COIN}...` });
      notify({ id: 'fund', action: 'Send test XLM', state: 'working', text: `The throwaway account is sending 100 test ${COIN} to your wallet. This takes a few seconds.`, step: { n: 1, of: 2 }, waiting: 'the network' });
      const before = snapshot?.view.balance ?? 0n;
      try {
        const result = await fundWallet(await env(), session.address, FUND_STROOPS);
        noteLedger(result.ledger);
        notify({ id: 'fund', action: 'Send test XLM', state: 'working', text: 'Sent. Waiting for the balance to show.', step: { n: 2, of: 2 }, waiting: 'the network', tx: result.hash, ledger: result.ledger });
        // the balance is read again until it shows the XLM (a node can answer a moment late)
        const shown = await refresh(session.address, (shot) => shot.view.balance >= before + FUND_STROOPS).catch(() => false);
        const text = shown ? `100 test ${COIN} is in your wallet.` : `100 test ${COIN} was sent. The balance has not shown it yet.`;
        setFundLine({ text, hash: result.hash });
        notify({ id: 'fund', action: 'Send test XLM', state: 'done', text, next: shown ? 'Next, choose a pool (step 2).' : 'Tap Refresh in a few seconds.', tx: result.hash, ledger: result.ledger });
      } catch (error) {
        const said = explain(error, known);
        setFundLine({ text: `${said.text} ${said.next}`, failed: true });
        notify({ id: 'fund', action: 'Send test XLM', state: 'failed', text: said.text, next: said.next });
      }
    });

  const refreshNow = () =>
    run('refresh', 'Refresh', async () => {
      if (!session) return;
      await refresh(session.address);
    });

  // ---- pay: tap one prepares (a read and a simulation), tap two goes straight to the passkey
  const pay = useAction(
    async () => {
      if (session) await refresh(session.address);
    },
    () => ({ id: 'pay', name: `Send ${COIN}`, done: `${amount.trim()} ${COIN} was sent.`, known }),
  );
  const doPay = () => {
    if (!session) return;
    const picked = { amount, to: to.trim() };
    void pay.prepare(async () => {
      const stroops = parseLumens(picked.amount);
      const flow = await env();
      const destination = picked.to === '' ? flow.payer.publicKey() : picked.to;
      const prepared = await preparePayment(flow, session.wallet, destination, stroops);
      return { call: prepared, text: `Ready to send ${amountText(stroops)} ${COIN} to ${picked.to === '' ? 'the throwaway account' : picked.to}.` };
    });
  };

  if (mode === undefined) return <p className="ap-status">{WALLET_PAGE.checkingHost}</p>;
  const allowed = rpIdFor(window.location) !== undefined;
  const pool = snapshot !== undefined && snapshot.pool.stack === stack ? snapshot.pool : undefined;
  const standing: Standing | undefined =
    session === undefined || pool === undefined
      ? undefined
      : { stack: stack as StackKey, xlm: snapshot?.view.balance, held: pool.held, supplied: pool.supplied, rule: pool.rule };
  const now = guide(session === undefined ? undefined : standing);
  const statusHref = session === undefined ? '#' : `/check/${session.address}?stack=${stack}`;
  const xlmNow = snapshot?.view.balance;
  const payProblem = pool === undefined ? WHY.reading : amountProblem(amount, xlmNow, COIN);
  const anyBusy = busy !== '';

  return (
    <>
      {!allowed && (
        <Notice tone="readonly">
          <p>{WALLET_PAGE.host(window.location.host)}</p>
          <p>
            <NoWalletWays />
          </p>
        </Notice>
      )}

      {allowed && session === undefined && (
        <Section id="start" label="Start" title="Create a wallet, or sign in" lead="One passkey is all a wallet needs. There is no seed phrase to write down and nothing to install.">
          <p className="ap-sub-text">{CREATE_PASSKEY_LINE}</p>
          {creation.step === 'stranded' && (
            <Notice tone="warning" alert>
              <p>
                A passkey was made on this device, but its wallet was not finished. {START.finish.text} {creation.message}
              </p>
            </Notice>
          )}
          <Facts
            rows={[
              { label: START.create.label, value: START.create.text },
              { label: START.signIn.label, value: START.signIn.text },
            ]}
          />
          <ActionButtons
            specs={[
              { key: 'create', label: START.create.label, onClick: () => void create(), blocked: anyBusy ? WHY.busy : undefined, primary: true },
              { key: 'sign-in', label: START.signIn.label, onClick: () => void signInNow(), blocked: anyBusy ? WHY.busy : undefined },
              ...(creation.step === 'stranded' ? [{ key: 'finish', label: START.finish.label, onClick: () => void retryCreate(), blocked: anyBusy ? WHY.busy : undefined }] : []),
            ]}
          />
          {(startFailed || !('PublicKeyCredential' in window)) && (
            <p className="ap-small ap-ways">
              <NoWalletWays />
            </p>
          )}
        </Section>
      )}

      {session !== undefined && (
        <>
          <div className="ap-summary">
            <WalletAddress address={session.address} explorer={explorerUrl(session.address)} />
            <Verdict tone={now.tone} tight>
              {now.headline}
            </Verdict>
            <p className="ap-next">
              {now.next}
              {now.link !== undefined && (
                <>
                  {' '}
                  <a href={now.link.href === '#status' ? statusHref : now.link.href}>{now.link.label}</a>.
                </>
              )}
            </p>
            {standing !== undefined && <Stats stats={standingStats(standing)} />}
            <ReadLine reading={reading} at={readAt} ledger={snapshot?.ledger} consistent={snapshot?.consistent ?? true} onRefresh={() => void refreshNow()} blocked={anyBusy ? WHY.busy : undefined} />
            {snapshot !== undefined && (
              <details className="ap-details">
                <summary>Who signs for this wallet</summary>
                <p className="ap-small">{snapshot.ruleZero.charAt(0).toUpperCase() + snapshot.ruleZero.slice(1)}. Anyone can read your wallet on the public status page; only your passkey can move your money, apart from the exit rule below.</p>
              </details>
            )}
          </div>

          <Section {...SECTIONS.fund}>
            <PracticeCard
              id="fund-card"
              title="Send 100 test XLM"
              brief={BRIEFS['fund'] as (typeof BRIEFS)[string]}
              label="Send 100 test XLM"
              blocked={anyBusy ? (busy === 'fund' ? 'It is sending. This is available again when it has finished.' : WHY.busy) : undefined}
              onClick={() => void fund()}
            >
              <p className="ap-small">The test network&apos;s faucet cannot fund a wallet address directly, so the throwaway account sends it.</p>
            </PracticeCard>
            {fundLine !== undefined && (
              <p className={fundLine.failed === true ? 'ap-status ap-status-failed' : 'ap-status ap-status-done'}>
                {fundLine.text}
                {fundLine.hash !== undefined && (
                  <>
                    {' '}
                    <a href={txUrl(fundLine.hash)} rel="noopener noreferrer" target="_blank">
                      Transaction {fundLine.hash.slice(0, 8)}
                    </a>
                  </>
                )}
              </p>
            )}
          </Section>

          <PoolPanel
            address={session.address}
            wallet={session.wallet}
            chain={chain}
            payer={throwaway}
            stack={stack}
            onStack={setStack}
            state={pool}
            reload={reloadPool}
            onBusy={setPoolBusy}
            busyElsewhere={pay.busy || anyBusy}
            onFunded={() => void fundsCame()}
            between={
              <Section {...SECTIONS.try}>
                <PracticePanel address={session.address} stack={stack} onFunded={() => void fundsCame()} {...(pool !== undefined ? { wallet: { armed: pool.rule !== undefined, hasSupplied: pool.supplied.length > 0 } } : {})} />
              </Section>
            }
            manageExtra={
              <ActionCard
                id="pay"
                title={`Send ${COIN}`}
                brief={BRIEFS['pay'] as (typeof BRIEFS)[string]}
                action={pay}
                prepareLabel="Check the payment"
                onPrepare={doPay}
                blocked={payProblem}
                busyElsewhere={poolBusy}
                done={`${amountText(safeLumens(amount))} ${COIN} was sent.`}
              >
                <div className="ap-form">
                  <Field label={`Amount (${COIN})`} hint={xlmNow === undefined ? undefined : `The wallet holds ${amountText(xlmNow)} ${COIN}.`}>
                    <input
                      className="ap-input"
                      disabled={pay.state.step === 'confirming'}
                      value={amount}
                      inputMode="decimal"
                      onChange={(event) => {
                        setAmount(event.target.value);
                        pay.reset();
                      }}
                    />
                  </Field>
                  <Field label="To" hint="Leave it empty to send it back to the throwaway account.">
                    <input
                      className="ap-input"
                      disabled={pay.state.step === 'confirming'}
                      value={to}
                      onChange={(event) => {
                        setTo(event.target.value);
                        pay.reset();
                      }}
                    />
                  </Field>
                </div>
              </ActionCard>
            }
          />

          <Section {...SECTIONS.recent}>
            <RecentList />
            <p className="ap-small">The public deployer account (it holds nothing of value and only helps make wallets): <code>{DEPLOYER_ADDRESS}</code></p>
          </Section>
        </>
      )}
    </>
  );
}

function safeLumens(text: string): bigint {
  try {
    return parseLumens(text);
  } catch {
    return 0n;
  }
}


/** One line for a visitor who cannot use a passkey here, or whose attempt failed: what needs no wallet. */
function NoWalletWays() {
  const { lead, links } = NO_WALLET_WAYS;
  return (
    <>
      {lead}{' '}
      {links.map((link, i) => (
        <span key={link.href}>
          <a href={link.href}>{link.text}</a>
          {i < links.length - 2 ? ', ' : i === links.length - 2 ? ' and ' : '.'}
        </span>
      ))}
    </>
  );
}
