'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { LEVELS, SUPPLY_MORE_TEXT, messages, owns, resultLine, resultStillTrue, parseAmount, supplyMoreOffer } from '@astro/wallet';
import type { ActionName, ExitNext, Messages, PoolState, SmartWallet, WithdrawPlan } from '@astro/wallet';
import { Facts, Notice } from '../../components/app/kit.tsx';
import { useNotify } from '../../components/app/Notices.tsx';
import { explain } from '../../landing/wallet-errors.ts';
import { BRIEFS, WHY, amountProblem, exitEndWords, exitRoundWords, levelName, stackName, withdrawWords } from '../../landing/wallet-page.ts';
import type { StackKey } from '../../landing/wallet-page.ts';
import { stackIds, stackOf, txUrl, type StackId } from '../../lib/client.ts';
import { amountText } from '../../lib/numbers.ts';
import { ActionButtons, ActionCard, Field } from './parts.tsx';
import { PracticeFunds } from './practice-parts.tsx';
import { StackSwitch } from './StackSwitch.tsx';
import { StepSection, useShow } from './shell.tsx';
import { useWalletApi } from './wallet-api.tsx';
import { useAction } from './useAction.ts';

interface Props {
  address: string;
  wallet: SmartWallet;
  stack: StackId;
  onStack: (id: StackId) => void;
  /** What the wallet page read for this wallet on this stack, as one snapshot; undefined while it is being read. */
  state: PoolState | undefined;
  /** Reads the snapshot again. With `done`, reads until it shows (a node can answer a moment late); resolves with whether it showed. Rejects when nothing could be read. */
  reload: (done?: (pool: PoolState) => boolean) => Promise<boolean>;
  /** Told whenever one of the pool's actions starts or stops working, so another action of the page can wait for it. */
  onBusy: (busy: boolean) => void;
  /** True while the visitor is in the middle of an action here (working, or checked and waiting for the confirm, or the second prompt of Supply more): the page does not move on to another section meanwhile. */
  onHold: (holding: boolean) => void;
  /** Another action of the page (a payment) is working. */
  busyElsewhere: boolean;
  /** Practice funds arrived: the page reads the wallet again. */
  onFunded: () => void;
  /** The practice controls (the section Try an alarm), shown between Turn on protection and Manage. */
  between: ReactNode;
  /** Whether the visitor pressed "Use this pool", and what that press does. */
  chosen: boolean;
  onChosen: () => void;
  /** More actions for the Manage section (the payment). */
  manageExtra: ReactNode;
}

const NO_STACK = 'The wallet is still being read on this stack. This is available in a few seconds.';

/** The pool: which pool, what the wallet holds there, protecting savings (supply and arm, supply more, re-arm) and managing them (withdraw, Exit now, disarm). Every flow is prepare, then confirm with the passkey. */
export function PoolPanel({ address, wallet, stack, onStack, state, reload, onBusy, onHold, busyElsewhere, onFunded, between, manageExtra, chosen, onChosen }: Props) {
  const { notify } = useNotify();
  const flows = useWalletApi().pool;
  const show = useShow();
  const held = state?.held;
  // null: read, and there is no exit rule; undefined: not read yet
  const rule = state === undefined ? undefined : (state.rule ?? null);
  const supplied = (state?.supplied ?? []).map((p) => p.symbol);
  const [problem, setProblem] = useState<{ text: string; next: string } | undefined>();
  const [symbol, setSymbol] = useState('');
  const [amount, setAmount] = useState('10');
  const [level, setLevel] = useState(0);
  const [moreSymbol, setMoreSymbol] = useState('');
  const [moreAmount, setMoreAmount] = useState('10');
  // the asset of a supply that went through and whose re-arm is the step that is left (cleared when the re-arm is done)
  const [moreStep2, setMoreStep2] = useState<string | undefined>();
  const [outSymbol, setOutSymbol] = useState('');
  const [outAmount, setOutAmount] = useState('');
  const [outPlan, setOutPlan] = useState('');
  // Exit now: what each finished round said, and the round the next prompt belongs to
  const [exitLog, setExitLog] = useState<string[]>([]);
  const exitRound = useRef(1);
  const known = { policy: stackOf(stack).policy, helper: stackOf(stack).helper };
  // what each action says in its notice when it is done, taken when the action is prepared (the form may change afterwards)
  const said = useRef<Record<string, string>>({});

  // what the forms offer follows what was read: an asset that is no longer held is not left selected, and a new one is picked when none was
  useEffect(() => {
    if (state === undefined) return;
    if (state.rule !== undefined) setLevel(state.rule.level);
    const first = state.held.find((a) => a.balance > 0n)?.symbol ?? '';
    const keep = (current: string) => (state.held.some((a) => a.symbol === current && a.balance > 0n) ? current : first);
    setSymbol(keep);
    setMoreSymbol(keep);
    setOutSymbol((current) => (state.supplied.some((p) => p.symbol === current) ? current : (state.supplied[0]?.symbol ?? '')));
  }, [state]);

  /** Reads the snapshot again. With `done`, reads again for a few seconds until the change shows (a node can answer a moment late). */
  const load = useCallback(
    async (done?: (pool: PoolState) => boolean) => {
      setProblem(undefined);
      try {
        const settled = await reload(done);
        if (!settled) setProblem({ text: 'The change went through, but this node has not shown it yet.', next: 'The page reads again by itself in a few seconds.' });
      } catch (error) {
        setProblem(explain(error));
      }
    },
    [reload],
  );

  // what can be withdrawn right now, from the pool's own numbers
  useEffect(() => {
    setOutPlan('');
    if (outSymbol === '') return;
    let current = true;
    flows.planWithdraw(stack, address, outSymbol)
      .then((plan: WithdrawPlan) => current && setOutPlan(`Supplied: ${amountText(plan.position)} ${outSymbol}. You can withdraw up to ${amountText(plan.max)} now.${plan.partial ? ' That is less than your whole position: the pool lends most of what is supplied, and the rest can be withdrawn later.' : ''}`))
      .catch((error: unknown) => current && setOutPlan(explain(error, known).text));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, flows, outSymbol, stack, state]);

  // what each action waits to see after it went through
  const before = useRef<{ rule?: number; balance?: bigint; symbol?: string }>({});
  const balanceOf = (pool: PoolState, wanted: string | undefined): bigint => pool.held.find((a) => a.symbol === wanted)?.balance ?? 0n;
  // whose messages are on the screen: each action shows its own, and the result of the last one is a line of its own
  const [msgs, msg] = useReducer(messages, {} as Messages);
  const meta = (id: string, name: string, done: () => string, more: { next?: string; prompt?: { n: number; of: number }; final?: boolean } = {}) => () => ({ id, name, done: done(), known, ...more });

  const arm = useAction(
    async (hash) => {
      msg({ type: 'done', action: 'arm', hash });
      await load((d) => d.rule !== undefined);
    },
    meta('arm', 'Supply and arm', () => said.current['arm'] ?? 'Supplied and armed.', { next: 'Next: try an alarm.' }),
  );
  const rearm = useAction(
    async (hash) => {
      msg({ type: 'done', action: 'rearm', hash });
      await load((d) => d.rule !== undefined && d.rule.rule !== before.current.rule);
    },
    meta('rearm', 'Re-arm', () => said.current['rearm'] ?? 'Re-armed.'),
  );
  const disarm = useAction(
    async (hash) => {
      msg({ type: 'done', action: 'disarm', hash });
      await load((d) => d.rule === undefined);
    },
    meta('disarm', 'Disarm', () => 'Disarmed: your exit rule is removed. Your passkey still signs for this wallet.', { next: 'Your money stays supplied. Arm again with Supply and arm whenever you like.' }),
  );
  const out = useAction(
    async (hash) => {
      msg({ type: 'done', action: 'withdraw', hash });
      await load((d) => balanceOf(d, before.current.symbol) > (before.current.balance ?? 0n));
    },
    meta('withdraw', 'Withdraw', () => said.current['withdraw'] ?? 'Withdrawn to your wallet.'),
  );
  // Supply more is two prompts: the supply, then a re-arm that names what was just supplied. The second is prepared as soon as the first shows.
  const more = useAction(
    async (hash) => {
      msg({ type: 'done', action: 'more', hash });
      await load((d) => balanceOf(d, before.current.symbol) < (before.current.balance ?? 0n));
      setMoreStep2(before.current.symbol);
      doMoreRearm(before.current.symbol as string);
    },
    meta('more', 'Supply more', () => 'Supplied. Now the exit rule is replaced so that it covers the new money: you will be asked for one more passkey prompt.', { prompt: { n: 1, of: 2 }, final: false }),
  );
  const moreRearm = useAction(
    async (hash) => {
      msg({ type: 'done', action: 'moreRearm', hash });
      setMoreStep2(undefined);
      await load((d) => d.rule !== undefined && d.rule.rule !== before.current.rule);
    },
    meta('more', 'Supply more', () => 'Supplied and re-armed: the exit rule now covers everything the wallet has supplied here.', { prompt: { n: 2, of: 2 } }),
  );
  // Exit now: one round per passkey prompt. After each round the pool is read again; the next round is prepared at once (no prompt for that)
  // and the sentence says so, until nothing is left, the pool lets nothing more out, or the round limit is reached.
  const lastRound = useRef<{ amount: bigint; symbol: string; position: bigint } | undefined>(undefined);
  const exit = useAction(
    async (hash) => {
      msg({ type: 'done', action: 'exit', hash });
      const took = lastRound.current;
      let next: ExitNext | undefined;
      for (let tries = 0; tries < 6 && next === undefined; tries++) {
        // a node can answer a moment late: read until the position has moved
        const seen = await flows.nextExitRound(stack, address, exitRound.current + 1, took).catch(() => undefined);
        if (seen !== undefined && (seen.kind !== 'take' || seen.plan.position < (took?.position ?? 0n))) next = seen;
        else await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      await load();
      if (next === undefined) {
        const line = 'That went through, but this node has not shown it yet. The page reads again by itself; then press the button again.';
        setExitLog((all) => [...all, line]);
        notify({ id: 'exit', action: 'Exit now', state: 'done', text: line, tx: hash });
        return;
      }
      const line = next.kind === 'take' ? exitRoundWords(next.plan, exitRound.current + 1, took) : exitEndWords(next.line);
      setExitLog((all) => [...all, line]);
      exitRound.current += 1;
      if (next.kind === 'take') await startExitRound(next);
      else notify({ id: 'exit', action: 'Exit now', state: 'done', text: next.kind === 'done' ? `Everything is back in your wallet. ${line}` : line, tx: hash });
    },
    meta('exit', 'Exit now', () => (lastRound.current === undefined ? 'A round of Exit now went through.' : `${amountText(lastRound.current.amount)} ${lastRound.current.symbol} is back in your wallet.`), { final: false }),
  );
  const anyBusy = arm.busy || rearm.busy || disarm.busy || out.busy || exit.busy || more.busy || moreRearm.busy;
  useEffect(() => onBusy(anyBusy), [anyBusy, onBusy]);
  const holding = anyBusy || moreStep2 !== undefined || [arm, rearm, disarm, out, exit, more, moreRearm].some((a) => a.state.step === 'ready');
  useEffect(() => onHold(holding), [holding, onHold]);
  const all = { arm, rearm, disarm, withdraw: out, exit, more, moreRearm };
  const clear = () => {
    Object.values(all).forEach((action) => action.reset());
    msg({ type: 'clear' });
    setMoreStep2(undefined);
  };
  // another action starts: the others forget what they said (an earlier arming's lines must not sit under a disarm), and the stack it acts on is the stack that is shown
  const begin = (name: ActionName) => {
    for (const [other, action] of Object.entries(all)) if (other !== name) action.reset();
    if (name !== 'more' && name !== 'moreRearm') setMoreStep2(undefined);
    msg({ type: 'start', action: name });
    onStack(stack);
  };

  const recorded = (seen: { symbol: string }) => `Recorded the ${seen.symbol} reserve the exit rule will watch, in a transaction of its own. The fee account (a temporary account this browser keeps, funded with free test XLM) paid for it, and it needed no passkey.`;

  const doArm = () => {
    begin('arm');
    // everything the sentence and the call need is taken now, so a later change in the form cannot make them differ
    const picked = { symbol, amount, level };
    const shown = amountText(safe(picked.amount));
    said.current['arm'] = `Supplied ${shown} ${picked.symbol} and armed the ${levelName(picked.level)} exit rule.`;
    void arm.prepare(async ({ progress, fresh }) => {
      const result = await flows.prepareArming(stack, wallet, { symbol: picked.symbol, amount: parseAmount(picked.amount), level: picked.level }, { progress, observe: fresh });
      for (const seen of result.observed) progress(recorded(seen));
      return { call: result.prepared, text: `Ready to supply ${shown} ${picked.symbol} and arm the ${levelName(picked.level)} exit rule.` };
    });
  };
  const doRearm = () => {
    begin('rearm');
    const picked = { level, old: rule?.rule };
    before.current = { rule: picked.old };
    said.current['rearm'] = `Re-armed with the ${levelName(picked.level)} level: a new exit rule with today's prices replaced the old one.`;
    void rearm.prepare(async ({ progress, fresh }) => {
      const result = await flows.prepareRearm(stack, wallet, picked.level, { progress, observe: fresh });
      for (const seen of result.observed) progress(recorded(seen));
      before.current = { rule: result.oldRule };
      return { call: result.prepared, text: `Ready to re-arm with the ${levelName(picked.level)} level: your current exit rule is replaced by a new one.` };
    });
  };
  const doMore = () => {
    begin('more');
    const picked = { symbol: moreSymbol, amount: moreAmount, rule: rule?.rule };
    const shown = amountText(safe(picked.amount));
    before.current = { symbol: picked.symbol, balance: held?.find((a) => a.symbol === picked.symbol)?.balance ?? 0n, rule: picked.rule };
    void more.prepare(async () => {
      const result = await flows.prepareSupply(stack, wallet, picked.symbol, parseAmount(picked.amount));
      return { call: result.prepared, text: `Prompt 1 of 2: ready to supply ${shown} ${picked.symbol} to the pool.` };
    });
  };
  const doMoreRearm = (assetSymbol: string) => {
    const keep = rule?.level ?? level;
    before.current = { ...before.current, rule: rule?.rule };
    void moreRearm.prepare(async ({ progress, fresh }) => {
      const result = await flows.prepareRearm(stack, wallet, keep, { progress, observe: fresh, symbol: assetSymbol });
      for (const seen of result.observed) progress(recorded(seen));
      before.current = { ...before.current, rule: result.oldRule };
      return { call: result.prepared, text: `Prompt 2 of 2: ready to put the new exit rule on (${levelName(keep)} level), so that it covers the new money.` };
    });
  };
  const doDisarm = () => {
    begin('disarm');
    void disarm.prepare(async () => {
      const result = await flows.prepareDisarm(stack, wallet);
      return { call: result.prepared, text: 'Ready to remove your exit rule.' };
    });
  };
  const doOut = () => {
    begin('withdraw');
    const picked = { symbol: outSymbol, amount: outAmount.trim() };
    before.current = { symbol: picked.symbol, balance: held?.find((a) => a.symbol === picked.symbol)?.balance ?? 0n };
    void out.prepare(async ({ progress }) => {
      const result = await flows.prepareWithdraw(stack, wallet, picked.symbol, picked.amount === '' ? undefined : parseAmount(picked.amount));
      progress(withdrawWords(result.plan));
      said.current['withdraw'] = `Withdrawn: ${amountText(result.plan.amount)} ${result.plan.symbol} is back in your wallet.`;
      return { call: result.prepared, text: `Ready to withdraw ${amountText(result.plan.amount)} ${result.plan.symbol} to your wallet.` };
    });
  };

  /** Prepares one round of Exit now from what the pool says now; the passkey is asked only when the person taps confirm. */
  const startExitRound = async (next: Extract<ExitNext, { kind: 'take' }>) => {
    const symbolNow = next.plan.symbol;
    const sentence = exitRoundWords(next.plan, exitRound.current, exitRound.current > 1 ? lastRound.current : undefined);
    await exit.prepare(async () => {
      const result = await flows.prepareWithdraw(stack, wallet, symbolNow);
      lastRound.current = { amount: result.plan.amount, symbol: symbolNow, position: result.plan.position };
      return { call: result.prepared, text: `Ready: ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}` };
    });
  };
  const doExit = async () => {
    begin('exit');
    setExitLog([]);
    exitRound.current = 1;
    lastRound.current = undefined;
    try {
      const first = await flows.nextExitRound(stack, address, 1);
      setExitLog([first.kind === 'take' ? exitRoundWords(first.plan, 1) : exitEndWords(first.line)]);
      if (first.kind === 'take') await startExitRound(first);
    } catch (error) {
      setProblem(explain(error, known));
    }
  };

  const ids = stackIds();
  const key = stack as StackKey;
  const holds = (held ?? []).filter((a) => a.balance > 0n);
  const balanceNow = (sym: string): bigint | undefined => (held === undefined ? undefined : (held.find((a) => a.symbol === sym)?.balance ?? 0n));
  const offer = supplyMoreOffer({ rule: rule ?? null, held: held ?? [] });
  const armedNow = rule !== null && rule !== undefined;
  const resultShown = msgs.result !== undefined && state !== undefined && resultStillTrue(msgs.result.action, { armed: armedNow, hasSupplied: supplied.length > 0 });
  const elsewhere = (own: boolean): boolean => (anyBusy && !own) || busyElsewhere;
  const reading = state === undefined ? NO_STACK : undefined;
  const result = (group: ActionName[]): ReactNode =>
    resultShown && msgs.result !== undefined && group.includes(msgs.result.action) ? (
      <p className="ap-status ap-status-done">
        {resultLine(msgs.result.action)}{' '}
        <a href={txUrl(msgs.result.hash)} rel="noopener noreferrer" target="_blank">
          Transaction {msgs.result.hash.slice(0, 8)}
        </a>
      </p>
    ) : null;

  const armProblem = reading ?? (holds.length === 0 ? WHY.nothingHeld(key) : amountProblem(amount, balanceNow(symbol), symbol));
  const moreProblem = reading ?? (!offer.offered ? offer.reason : amountProblem(moreAmount, balanceNow(moreSymbol), moreSymbol));
  const outProblem = reading ?? (supplied.length === 0 ? WHY.nothingSupplied : outAmount.trim() === '' ? undefined : amountProblem(outAmount, state?.supplied.find((p) => p.symbol === outSymbol)?.value, outSymbol));
  const rearmProblem = reading ?? (supplied.length === 0 ? 'There is nothing supplied to re-arm over. Supply more puts money in and re-arms in the same go.' : rule !== null && rule !== undefined && rule.alarm !== 0 ? WHY.alarmOn(rule.alarm) : undefined);

  const poolSummary = chosen || armedNow || supplied.length > 0 ? stackName(key) : undefined;
  const protectSummary =
    armedNow && rule !== undefined && rule !== null
      ? supplied.length > 0
        ? `Supplied ${(state?.supplied ?? []).map((p) => `${amountText(p.value)} ${p.symbol}`).join(', ')}, ${levelName(rule.level)} exit rule`
        : 'Exit rule on, nothing supplied'
      : undefined;

  const levels = (name: string, onPick: (id: number) => void, disabled: boolean) => (
    <fieldset className="ap-choices" disabled={disabled}>
      <legend className="ap-field-label">Level</legend>
      <div className="ap-choice-row">
        {LEVELS.map((l) => (
          <label key={l.id} className="ap-choice" data-on={level === l.id ? 'true' : 'false'}>
            <input type="radio" name={name} checked={level === l.id} onChange={() => onPick(l.id)} />
            <span className="ap-choice-name">{l.name}</span>
            <span className="ap-choice-text">{l.text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );

  return (
    <>
      <StepSection id="pool" summary={poolSummary}>
        <StackSwitch
          ids={ids}
          value={stack}
          held={anyBusy ? 'An action is working, so the pool cannot be changed. You can choose again when it finishes.' : undefined}
          onChange={(id) => {
            clear();
            onStack(id);
          }}
        />
        <h3 className="ap-sub">What the wallet holds that {stackName(key)} takes</h3>
        {problem !== undefined && (
          <Notice tone="error" alert>
            <p>
              {problem.text} {problem.next}
            </p>
          </Notice>
        )}
        {held === undefined ? (
          <p className="ap-status">Reading from the network...</p>
        ) : holds.length > 0 ? (
          <Facts rows={holds.map((a) => ({ label: a.symbol, value: <span title={`${a.balance.toString()} stroops`}>{amountText(a.balance)}</span>, mono: true }))} />
        ) : (
          <>
            <p className="ap-sub-text">
              {key === 'stack2'
                ? 'Nothing yet: this pool lends practice USDC, and the wallet holds none. Press "Get practice funds" right here for free practice USDC; it shows in this list in a few seconds.'
                : 'Nothing yet: this pool takes test XLM, and the wallet holds none. Add test money first, and it shows here.'}
            </p>
            {key === 'stack2' && <PracticeFunds address={address} stack="stack2" after={onFunded} busyElsewhere={anyBusy || busyElsewhere} anchor={false} />}
          </>
        )}
        <ActionButtons
          specs={[
            {
              key: 'use-pool',
              label: `Use ${stackName(key)}`,
              primary: !chosen && !armedNow && supplied.length === 0,
              blocked: reading ?? (holds.length === 0 ? WHY.nothingHeld(key) : undefined),
              onClick: () => {
                onChosen();
                show('protect');
              },
            },
          ]}
        />
        <p className="ap-small">
          Anyone with the address can read your wallet&apos;s{' '}
          <a href={`/check/${address}?stack=${stack}`}>public status page</a>, with no sign-in.
        </p>
      </StepSection>

      <StepSection id="protect" summary={protectSummary}>
        {result(['arm', 'rearm', 'more', 'moreRearm'])}
        {rule === null && (
          <ActionCard
            id="supply-and-arm"
            title="Supply and arm"
            brief={BRIEFS['arm'] as (typeof BRIEFS)[string]}
            action={arm}
            prepareLabel="Check supply and arm"
            onPrepare={doArm}
            blocked={armProblem}
            busyElsewhere={elsewhere(arm.busy)}
            visible={owns(msgs, 'arm')}
            done={said.current['arm'] ?? 'Supplied and armed.'}
            next="Next: try an alarm."
          >
            <div className="ap-form">
              <Field label="Asset">
                <select
                  value={symbol}
                  disabled={arm.busy}
                  onChange={(event) => {
                    setSymbol(event.target.value);
                    arm.reset();
                  }}
                >
                  {holds.map((a) => (
                    <option key={a.asset} value={a.symbol}>
                      {a.symbol}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Amount" hint={balanceNow(symbol) === undefined ? undefined : `The wallet holds ${amountText(balanceNow(symbol) as bigint)} ${symbol}.`}>
                <input
                  className="ap-input"
                  value={amount}
                  inputMode="decimal"
                  disabled={arm.busy}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    arm.reset();
                  }}
                />
              </Field>
            </div>
            {levels('level', (id) => {
              setLevel(id);
              arm.reset();
            }, arm.busy)}
          </ActionCard>
        )}

        {rule === undefined && <p className="ap-status">Reading from the network...</p>}

        {armedNow && rule !== undefined && rule !== null && (
          <>
            <h3 className="ap-sub">Your exit rule</h3>
            <Facts
              rows={[
                { label: 'Level', value: `${levelName(rule.level)}, watching ${rule.guarded.length} reserve${rule.guarded.length === 1 ? '' : 's'} of the pool.` },
                { label: 'Alarm', value: `${rule.alarm === 0 ? 'Quiet' : `Alarm ${rule.alarm}`}: ${rule.alarmText}` },
                { label: 'Supplied', value: supplied.length === 0 ? 'Nothing is supplied here now, so the rule has nothing to watch over.' : (state?.supplied ?? []).map((p) => `${amountText(p.value)} ${p.symbol}`).join(', ') },
              ]}
            />
            <ActionCard
              id="supply-more"
              title="Supply more"
              brief={BRIEFS['more'] as (typeof BRIEFS)[string]}
              action={more}
              prepareLabel="Check the supply"
              onPrepare={doMore}
              blocked={moreStep2 !== undefined ? 'The second prompt is waiting below: finish it first. This is available again when it is done.' : moreProblem}
              busyElsewhere={elsewhere(more.busy || moreRearm.busy)}
              visible={owns(msgs, 'more')}
              prompt={{ n: 1, of: 2 }}
              done="Supplied."
            >
              <p className="ap-small">{SUPPLY_MORE_TEXT}</p>
              <div className="ap-form">
                <Field label="Asset">
                  <select
                    value={moreSymbol}
                    disabled={more.busy || moreRearm.busy}
                    onChange={(event) => {
                      setMoreSymbol(event.target.value);
                      more.reset();
                    }}
                  >
                    {holds.map((a) => (
                      <option key={a.asset} value={a.symbol}>
                        {a.symbol}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Amount" hint={`The new rule keeps your level (${levelName(rule.level)}).`}>
                  <input
                    className="ap-input"
                    value={moreAmount}
                    inputMode="decimal"
                    disabled={more.busy || moreRearm.busy}
                    onChange={(event) => {
                      setMoreAmount(event.target.value);
                      more.reset();
                    }}
                  />
                </Field>
              </div>
              {moreStep2 !== undefined && (
                <div className="ap-step2">
                  <p className="ap-sub-text">
                    <strong>Prompt 2 of 2: the new exit rule.</strong> It is prepared for you; confirm to finish.
                  </p>
                  <ActionCard
                    id="supply-more-rearm"
                    title="Re-arm over the new money"
                    brief={{ ...(BRIEFS['rearm'] as (typeof BRIEFS)[string]), what: 'Replaces the exit rule with a new one so that it covers the money you just supplied.' }}
                    action={moreRearm}
                    prepareLabel="Check the re-arm"
                    onPrepare={() => doMoreRearm(moreStep2)}
                    busyElsewhere={elsewhere(moreRearm.busy)}
                    prompt={{ n: 2, of: 2 }}
                    done="Supplied and re-armed."
                  />
                </div>
              )}
            </ActionCard>
            {moreStep2 === undefined && (
              <ActionCard
                id="re-arm"
                title="Re-arm"
                brief={BRIEFS['rearm'] as (typeof BRIEFS)[string]}
                action={rearm}
                prepareLabel="Check the re-arm"
                onPrepare={doRearm}
                blocked={rearmProblem}
                busyElsewhere={elsewhere(rearm.busy)}
                visible={owns(msgs, 'rearm')}
                done={said.current['rearm'] ?? 'Re-armed.'}
              >
                {levels('relevel', (id) => {
                  setLevel(id);
                  rearm.reset();
                }, rearm.busy)}
              </ActionCard>
            )}
          </>
        )}
      </StepSection>

      {between}

      <StepSection id="manage">
        {result(['withdraw', 'exit', 'disarm'])}
        <ActionCard
          id="withdraw"
          title="Withdraw"
          brief={BRIEFS['withdraw'] as (typeof BRIEFS)[string]}
          action={out}
          prepareLabel="Check the withdrawal"
          onPrepare={doOut}
          blocked={outProblem}
          busyElsewhere={elsewhere(out.busy)}
          visible={owns(msgs, 'withdraw')}
          done={said.current['withdraw'] ?? 'Withdrawn to your wallet.'}
        >
          {supplied.length > 0 && (
            <div className="ap-form">
              <Field label="Asset">
                <select
                  value={outSymbol}
                  disabled={out.busy}
                  onChange={(event) => {
                    setOutSymbol(event.target.value);
                    out.reset();
                  }}
                >
                  {supplied.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Amount" hint="Leave it empty to take out the most that can be withdrawn.">
                <input
                  className="ap-input"
                  value={outAmount}
                  inputMode="decimal"
                  disabled={out.busy}
                  onChange={(event) => {
                    setOutAmount(event.target.value);
                    out.reset();
                  }}
                />
              </Field>
            </div>
          )}
          {outPlan !== '' && <p className="ap-small">{outPlan}</p>}
          {supplied.length === 0 && state !== undefined && state.dust.length > 0 && <p className="ap-small">Only a trace of dust is left here, too small to take out.</p>}
        </ActionCard>
        <ActionCard
          id="exit-now"
          title="Exit now"
          brief={BRIEFS['exit'] as (typeof BRIEFS)[string]}
          action={exit}
          prepareLabel="Check the first round"
          onPrepare={() => void doExit()}
          blocked={reading ?? (supplied.length === 0 ? WHY.nothingSupplied : undefined)}
          busyElsewhere={elsewhere(exit.busy)}
          visible={owns(msgs, 'exit')}
          done={lastRound.current === undefined ? 'A round of Exit now went through.' : `${amountText(lastRound.current.amount)} ${lastRound.current.symbol} is back in your wallet.`}
        >
          {owns(msgs, 'exit') && exitLog.length > 0 && (
            <ol className="ap-flow-lines" aria-label="What Exit now did, round by round">
              {exitLog.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ol>
          )}
        </ActionCard>
        {armedNow && (
          <ActionCard
            id="disarm"
            title="Disarm"
            brief={BRIEFS['disarm'] as (typeof BRIEFS)[string]}
            action={disarm}
            prepareLabel="Disarm this pool"
            onPrepare={doDisarm}
            blocked={reading}
            busyElsewhere={elsewhere(disarm.busy)}
            visible={owns(msgs, 'disarm')}
            done="Disarmed: your exit rule is removed. Your passkey still signs for this wallet."
            next="Your money stays supplied."
          />
        )}
        {manageExtra}
      </StepSection>
    </>
  );
}

/** An amount typed in a form, read for a sentence; anything that cannot be read says 0 (the button is blocked with its reason before this matters). */
function safe(text: string): bigint {
  try {
    return parseAmount(text);
  } catch {
    return 0n;
  }
}
