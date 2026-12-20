'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { DEPLOYER_ADDRESS } from '@astro/chain';
import { createFlow, createStart, parseLumens, readFirst, settle } from '@astro/wallet';
import type { CreateEvent, CreateState, PoolState, SmartWallet, PasskeySigner } from '@astro/wallet';
import { Facts, Notice, Stats, Verdict } from '../../components/app/kit.tsx';
import { RecentList, useNotify } from '../../components/app/Notices.tsx';
import { explain } from '../../landing/wallet-errors.ts';
import { stepModel } from '../../landing/wallet-sections.ts';
import type { Progress, StepId } from '../../landing/wallet-sections.ts';
import { BRIEFS, COIN, CREATE_PASSKEY_LINE, NO_WALLET_WAYS, START, WALLET_PAGE, WHY, WINDOWS_HINT, amountProblem, guide, levelName, standingStats, stackName } from '../../landing/wallet-page.ts';
import type { Standing, StackKey } from '../../landing/wallet-page.ts';
import { explorerUrl, stackOf, txUrl } from '../../lib/client.ts';
import type { StackId } from '../../lib/client.ts';
import { UNIT, amountText } from '../../lib/numbers.ts';
import { ReadAge, ReadFull } from './LiveRead.tsx';
import { ActionButtons, ActionCard, Field, WalletAddress } from './parts.tsx';
import { PoolPanel } from './PoolPanel.tsx';
import { PracticeCard } from './practice-parts.tsx';
import { PracticePanel } from './PracticePanel.tsx';
import { StepSection, WalletShell } from './shell.tsx';
import type { LiveView } from './shell.tsx';
import { useAction } from './useAction.ts';
import { useLiveRead } from './useLiveRead.ts';
import { useWalletApi } from './wallet-api.tsx';
import type { Snapshot } from './wallet-api.tsx';

interface Session {
  address: string;
  signer: PasskeySigner;
  wallet: SmartWallet;
}

const FUND_STROOPS = 100n * UNIT;
const shortAddress = (a: string): string => `${a.slice(0, 5)}...${a.slice(-4)}`;

export function WalletClient() {
  const api = useWalletApi();
  const { notify } = useNotify();
  const [host, setHost] = useState<ReturnType<typeof api.host> | undefined>();
  const [session, setSession] = useState<Session | undefined>();
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>();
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
  const [chosen, setChosen] = useState(false);
  const [poolBusy, setPoolBusy] = useState(false);
  const [poolHold, setPoolHold] = useState(false);

  useEffect(() => {
    setHost(api.host());
  }, [api]);

  const knownOf = (id: StackId) => ({ policy: stackOf(id).policy, helper: stackOf(id).helper });
  const stackRef = useRef<StackId>(stack);
  stackRef.current = stack;
  // only the latest read may write to the screen (a switch of stack or a newer action makes an older read stale)
  const readCount = useRef(0);
  // the live read hook, which the reads below tell when a full read landed
  const landedRef = useRef<() => void>(() => undefined);

  const show = (shot: Snapshot): void => {
    setSnapshot(shot);
    landedRef.current();
  };

  /** The first read of a wallet that was just made or found: tried again by itself for a few seconds until one read works. */
  const refreshFirst = useCallback(
    async (address: string): Promise<void> => {
      // a node that is behind would show the wallet as it was before the transaction that just made or changed it: the newest ledger is noted first
      await api.noteLatest();
      const mine = ++readCount.current;
      setReading(true);
      try {
        const shot = await readFirst(() => api.readFull(address, stackRef.current));
        if (mine === readCount.current) show(shot);
      } finally {
        if (mine === readCount.current) setReading(false);
      }
    },
    [api],
  );

  /** Reads the wallet and shows it. With `changed`, reads again for a few seconds until the change shows (a node can answer a moment late); returns whether it showed. */
  const refresh = useCallback(
    async (address: string, changed?: (shot: Snapshot) => boolean): Promise<boolean> => {
      const mine = ++readCount.current;
      setReading(true);
      try {
        const result = changed === undefined ? { value: await api.readFull(address, stackRef.current), settled: true } : await settle(() => api.readFull(address, stackRef.current), changed);
        if (mine === readCount.current) show(result.value);
        return result.settled;
      } finally {
        if (mine === readCount.current) setReading(false);
      }
    },
    [api],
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

  const pool = snapshot !== undefined && snapshot.pool.stack === stack ? snapshot.pool : undefined;
  const anyBusy = busy !== '';

  // the page reads by itself: a light watch about every 10 seconds, a full read when it sees a change or when the visitor comes back
  const live = useLiveRead({
    enabled: session !== undefined && pool !== undefined,
    busy: anyBusy || poolBusy || reading,
    watch: () => api.watch(session?.address ?? '', stack, pool?.rule?.rule),
    full: async () => {
      if (session === undefined) return;
      const mine = ++readCount.current;
      const shot = await api.readFull(session.address, stackRef.current);
      if (mine === readCount.current) setSnapshot(shot);
    },
  });
  landedRef.current = live.landed;

  /** Runs one of the steps that have no two taps (create, sign in, fund) with a notice that follows it and says what went wrong in plain words. */
  async function run(id: string, name: string, step: () => Promise<void>) {
    setBusy(id);
    try {
      await step();
    } catch (error) {
      if (id === 'create' || id === 'sign-in') setStartFailed(true);
      const said = explain(error, knownOf(stackRef.current));
      notify({ id, action: name, state: 'failed', text: said.text, next: said.next });
    } finally {
      setBusy('');
    }
  }

  // ---- create: the passkey prompt comes first, straight from the tap; everything slower follows it
  const finish = async (signer: PasskeySigner) => {
    const address = api.addressOf(signer);
    notify({ id: 'create', action: 'Create a wallet', state: 'working', text: 'Putting your wallet on the network. This takes a few seconds.', waiting: 'the network' });
    const made = await api.deploy(signer);
    // rule 0 was read inside deployWallet and anything but exactly this passkey was refused; only now is anything offered
    setSession({ address: made.wallet.address, signer, wallet: made.wallet });
    creationStep({ type: 'finished' });
    notify({ id: 'create', action: 'Create a wallet', state: 'working', text: 'Your wallet is made. Reading it from the network.', waiting: 'the network', ...(made.hash !== undefined ? { tx: made.hash } : {}) });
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
      next: readOk ? 'Next, add test money.' : 'The wallet was made, but reading it failed. The page tries again by itself; then add test money.',
      ...(made.hash !== undefined ? { tx: made.hash } : {}),
    });
  };

  const create = () =>
    run('create', 'Create a wallet', async () => {
      creationStep({ type: 'begin' });
      notify({ id: 'create', action: 'Create a wallet', state: 'working', text: 'Your device is asking for a new passkey. Approve its prompt.', waiting: 'your passkey prompt' });
      try {
        const signer = await api.createPasskey();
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
      notify({ id: 'sign-in', action: 'Sign in', state: 'working', text: 'Choose your passkey when your device asks.', waiting: 'your passkey prompt' });
      const picked = await api.pickPasskey();
      notify({ id: 'sign-in', action: 'Sign in', state: 'working', text: 'Finding your wallet from the passkey.', waiting: 'the network' });
      const found = await picked.resolve();
      setSession({ address: found.address, signer: found.signer, wallet: found.wallet });
      const readOk = await refreshFirst(found.address).then(
        () => true,
        () => false,
      );
      notify({ id: 'sign-in', action: 'Sign in', state: 'done', text: 'Signed in. Your wallet was found from your passkey alone.', next: readOk ? 'Carry on where you left off.' : 'Reading the wallet failed just now. The page tries again by itself.' });
    });

  const fund = () =>
    run('fund', 'Send test XLM', async () => {
      if (!session) return;
      setFundLine({ text: `Sending 100 test ${COIN}...` });
      notify({ id: 'fund', action: 'Send test XLM', state: 'working', text: `The fee account is sending 100 test ${COIN} to your wallet. This takes a few seconds.`, waiting: 'the network' });
      const before = snapshot?.view.balance ?? 0n;
      try {
        const result = await api.fund(session.address, FUND_STROOPS);
        notify({ id: 'fund', action: 'Send test XLM', state: 'working', text: 'Sent. Waiting for the balance to show.', waiting: 'the network', tx: result.hash, ledger: result.ledger });
        // the balance is read again until it shows the XLM (a node can answer a moment late)
        const shown = await refresh(session.address, (shot) => shot.view.balance >= before + FUND_STROOPS).catch(() => false);
        const text = shown ? `100 test ${COIN} is in your wallet.` : `100 test ${COIN} was sent. The balance has not shown it yet.`;
        setFundLine({ text, hash: result.hash });
        notify({ id: 'fund', action: 'Send test XLM', state: 'done', text, next: shown ? 'Next, choose a pool.' : 'The page reads again by itself in a few seconds.', tx: result.hash, ledger: result.ledger });
      } catch (error) {
        const said = explain(error, knownOf(stackRef.current));
        setFundLine({ text: `${said.text} ${said.next}`, failed: true });
        notify({ id: 'fund', action: 'Send test XLM', state: 'failed', text: said.text, next: said.next });
      }
    });

  const readNow = async (): Promise<void> => {
    if (!session) return;
    setReading(true);
    const ok = await live.readNow();
    setReading(false);
    if (!ok) notify({ id: 'read', action: 'Read now', state: 'failed', text: 'The network could not be read just now. Nothing on your wallet changed.', next: 'The page tries again by itself.' });
  };

  // ---- pay: tap one prepares (a read and a simulation), tap two goes straight to the passkey
  const pay = useAction(
    async () => {
      if (session) await refresh(session.address);
    },
    () => ({ id: 'pay', name: `Send ${COIN}`, done: `${amount.trim()} ${COIN} was sent.`, known: knownOf(stackRef.current) }),
  );
  const doPay = () => {
    if (!session) return;
    const picked = { amount, to: to.trim() };
    void pay.prepare(async () => {
      const stroops = parseLumens(picked.amount);
      const destination = picked.to === '' ? await api.feeAccount() : picked.to;
      const prepared = await api.preparePay(session.wallet, destination, stroops);
      return { call: prepared, text: `Ready to send ${amountText(stroops)} ${COIN} to ${picked.to === '' ? 'the fee account' : picked.to}.` };
    });
  };

  const holdsNow = (pool?.held ?? []).some((a) => a.balance > 0n);
  const progress: Progress = {
    signedIn: session !== undefined,
    read: pool !== undefined,
    empty: snapshot !== undefined && snapshot.view.balance <= 0n && !holdsNow,
    holds: holdsNow,
    chosen,
    armed: pool?.rule !== undefined,
    hasSupplied: (pool?.supplied.length ?? 0) > 0,
  };
  const before = useRef<StepId | undefined>(undefined);
  const model = stepModel(progress, before.current);
  before.current = model.current;

  if (host === undefined) return <p className="ap-status">{WALLET_PAGE.checkingHost}</p>;
  const allowed = host.allowed;
  const standing: Standing | undefined =
    session === undefined || pool === undefined ? undefined : { stack: stack as StackKey, xlm: snapshot?.view.balance, held: pool.held, supplied: pool.supplied, rule: pool.rule };
  const now = guide(session === undefined ? undefined : standing);
  const statusHref = session === undefined ? '#' : `/check/${session.address}?stack=${stack}`;
  const xlmNow = snapshot?.view.balance;
  const payProblem = pool === undefined ? WHY.reading : amountProblem(amount, xlmNow, COIN);

  const alarm: LiveView['alarm'] =
    session === undefined
      ? { tone: 'none', text: 'None yet', short: 'No wallet yet' }
      : pool === undefined
        ? { tone: 'unread', text: 'Reading', short: 'Reading' }
        : pool.rule === undefined
          ? { tone: 'none', text: 'None: no exit rule yet', short: 'No exit rule yet' }
          : pool.rule.alarm === 0
            ? { tone: 'quiet', text: 'Quiet', short: 'Alarm quiet' }
            : { tone: 'alarm', text: `On: ${pool.rule.alarmText}`, short: 'Alarm on' };
  const view: LiveView = {
    wallet: session === undefined ? 'No wallet yet' : shortAddress(session.address),
    ...(session !== undefined ? { walletFull: session.address } : {}),
    pool: session === undefined ? 'None yet' : stackName(stack as StackKey),
    alarm,
    rule: pool?.rule !== undefined ? `${levelName(pool.rule.level)}, on` : session === undefined ? 'None yet' : pool === undefined ? 'Reading' : 'Not armed',
  };
  const lockedNote = <p className="ap-small">This opens once you have a wallet.</p>;
  const reason = anyBusy ? WHY.busy : undefined;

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

      <WalletShell
        model={model}
        hold={poolHold || anyBusy || pay.state.step === 'preparing' || pay.state.step === 'ready' || pay.state.step === 'confirming'}
        live={view}
        age={<ReadAge reading={reading} at={live.at} failure={live.failure} />}
        read={<ReadFull reading={reading} at={live.at} failure={live.failure} paused={live.paused} onRead={() => void readNow()} blocked={session === undefined ? WHY.noPasskey : reason} />}
      >
        {session !== undefined && (
          <div className="wp-headline">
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
          </div>
        )}

        <StepSection id="wallet" summary={session === undefined ? undefined : `Signed in as ${shortAddress(session.address)}`}>
          {session === undefined ? (
            allowed ? (
              <>
                <p className="ap-sub-text">{CREATE_PASSKEY_LINE}</p>
                {creation.step === 'stranded' && (
                  <Notice tone="warning" alert>
                    <p>
                      A passkey was made on this device, but its wallet was not finished. {START.finish.text} {creation.message}
                    </p>
                  </Notice>
                )}
                <ActionButtons
                  specs={[
                    { key: 'create', label: START.create.label, onClick: () => void create(), blocked: anyBusy ? WHY.busy : undefined, primary: true, working: busy === 'create' },
                    { key: 'sign-in', label: START.signIn.label, onClick: () => void signInNow(), blocked: anyBusy ? WHY.busy : undefined, working: busy === 'sign-in' },
                    ...(creation.step === 'stranded' ? [{ key: 'finish', label: START.finish.label, onClick: () => void retryCreate(), blocked: anyBusy ? WHY.busy : undefined }] : []),
                  ]}
                />
                <details className="wp-fold">
                  <summary>What happens</summary>
                  <div className="wp-fold-body">
                    <Facts
                      rows={[
                        { label: START.create.label, value: START.create.text },
                        { label: START.signIn.label, value: START.signIn.text },
                      ]}
                    />
                  </div>
                </details>
                <details className="wp-fold">
                  <summary>{WINDOWS_HINT.title}</summary>
                  <div className="wp-fold-body">
                    {WINDOWS_HINT.text.map((line) => (
                      <p className="ap-small" key={line}>
                        {line}
                      </p>
                    ))}
                  </div>
                </details>
                {(startFailed || !api.passkeys()) && (
                  <p className="ap-small ap-ways">
                    <NoWalletWays />
                  </p>
                )}
              </>
            ) : (
              <p className="ap-small">{WALLET_PAGE.host(window.location.host)}</p>
            )
          ) : (
            <>
              <WalletAddress address={session.address} explorer={explorerUrl(session.address)} />
              {standing !== undefined && <Stats stats={standingStats(standing)} />}
              {snapshot !== undefined && (
                <details className="wp-fold">
                  <summary>Who signs for this wallet</summary>
                  <div className="wp-fold-body">
                    <p className="ap-small">{snapshot.ruleZero.charAt(0).toUpperCase() + snapshot.ruleZero.slice(1)}. Anyone can read your wallet on the public status page; only your passkey can move your money, apart from the exit rule.</p>
                  </div>
                </details>
              )}
            </>
          )}
        </StepSection>

        <StepSection id="fund" summary={session !== undefined && xlmNow !== undefined && model.states.fund === 'done' ? `The wallet holds ${amountText(xlmNow)} ${COIN}` : undefined}>
          {session === undefined ? (
            lockedNote
          ) : (
            <>
              <PracticeCard
                id="fund-card"
                title="Send 100 test XLM"
                brief={BRIEFS['fund'] as (typeof BRIEFS)[string]}
                label="Send 100 test XLM"
                working={busy === 'fund'}
                blocked={anyBusy ? (busy === 'fund' ? 'It is sending. This is available again when it has finished.' : WHY.busy) : undefined}
                onClick={() => void fund()}
              />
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
            </>
          )}
        </StepSection>

        {session === undefined ? (
          <>
            <StepSection id="pool">{lockedNote}</StepSection>
            <StepSection id="protect">{lockedNote}</StepSection>
            <StepSection id="try">{lockedNote}</StepSection>
            <StepSection id="manage">{lockedNote}</StepSection>
          </>
        ) : (
          <PoolPanel
            address={session.address}
            wallet={session.wallet}
            stack={stack}
            onStack={(id) => {
              if (id !== stackRef.current) setChosen(false);
              setStack(id);
            }}
            chosen={chosen}
            onChosen={() => setChosen(true)}
            state={pool}
            reload={reloadPool}
            onBusy={setPoolBusy}
            onHold={setPoolHold}
            busyElsewhere={pay.busy || anyBusy}
            onFunded={() => void fundsCame()}
            between={
              <StepSection id="try" summary={pool?.rule !== undefined && pool.rule.alarm !== 0 ? 'An alarm is on' : undefined}>
                <PracticePanel address={session.address} stack={stack} onFunded={() => void fundsCame()} onWatch={() => void readNow()} {...(pool !== undefined ? { wallet: { armed: pool.rule !== undefined, hasSupplied: pool.supplied.length > 0 } } : {})} />
              </StepSection>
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
                  <Field label="To" hint="Leave it empty to send it back to the fee account.">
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
        )}

        <StepSection id="recent">
          <RecentList />
          <p className="ap-small">
            The public deployer account (it holds nothing of value and only helps make wallets): <code>{DEPLOYER_ADDRESS}</code>
          </p>
        </StepSection>
      </WalletShell>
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
