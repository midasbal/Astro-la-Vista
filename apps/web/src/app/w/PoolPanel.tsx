'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { Chain, TxSource } from '@astro/chain';
import { STACK_LABELS, fmt } from '@astro/chain';
import { LEVELS, messages, owns, resultLine, heldAssets, parseAmount, planWithdraw, prepareArming, prepareDisarm, prepareRearm, nextExitRound, prepareWithdraw, readRule, settle, suppliedSymbols } from '@astro/wallet';
import type { ActionName, ExitNext, HeldAsset, Messages, RuleFound, SmartWallet, WithdrawPlan } from '@astro/wallet';
import { poolRead, stackIds, txUrl, type StackId } from '../../lib/client.ts';
import { StackSwitch } from './StackSwitch.tsx';
import { TwoTapPanel } from './TwoTapPanel.tsx';
import { messageOf, useAction } from './useAction.ts';

interface Props {
  address: string;
  wallet: SmartWallet;
  chain: () => Chain;
  /** The throwaway account, opened when something is sent. It pays fees only. */
  payer: () => Promise<TxSource>;
  stack: StackId;
  onStack: (id: StackId) => void;
  /** Called after a pool action went through, so the wallet block above can read itself again. */
  onChanged: () => Promise<void>;
}

interface Loaded {
  held: HeldAsset[];
  rule: RuleFound | undefined;
  supplied: string[];
}

const money = (stroops: bigint): string => fmt(stroops, 4);

/** Supply and arm, re-arm, disarm and withdraw for one wallet on one stack. Every flow is prepare, then confirm with the passkey. */
export function PoolPanel({ address, wallet, chain, payer, stack, onStack, onChanged }: Props) {
  const [held, setHeld] = useState<HeldAsset[] | undefined>();
  const [rule, setRule] = useState<RuleFound | undefined | null>(undefined);
  const [supplied, setSupplied] = useState<string[]>([]);
  const [problem, setProblem] = useState('');
  const [symbol, setSymbol] = useState('');
  const [amount, setAmount] = useState('10');
  const [level, setLevel] = useState(0);
  const [outSymbol, setOutSymbol] = useState('');
  const [outAmount, setOutAmount] = useState('');
  const [outPlan, setOutPlan] = useState('');
  // Exit now: what each finished round said, and the round the next prompt belongs to
  const [exitLog, setExitLog] = useState<string[]>([]);
  const exitRound = useRef(1);

  // only the latest read of the latest stack may write to the screen
  const loading = useRef(0);
  const read = useCallback(async (): Promise<Loaded> => {
    const view = poolRead(chain(), stack);
    const [assets, found, inside] = await Promise.all([heldAssets(view, address), readRule(view, address), suppliedSymbols(view, address)]);
    return { held: assets, rule: found, supplied: inside };
  }, [address, chain, stack]);

  const show = (data: Loaded) => {
    setHeld(data.held);
    setRule(data.rule ?? null);
    setSupplied(data.supplied);
    if (data.rule !== undefined) setLevel(data.rule.level);
    setSymbol((current) => (data.held.some((a) => a.symbol === current && a.balance > 0n) ? current : (data.held.find((a) => a.balance > 0n)?.symbol ?? '')));
    setOutSymbol((current) => (data.supplied.includes(current) ? current : (data.supplied[0] ?? '')));
  };

  /** Reads the pool state of this wallet. With `done`, reads again for a few seconds until the change shows (a node can answer a moment late). */
  const load = useCallback(
    async (done?: (data: Loaded) => boolean) => {
      const mine = ++loading.current;
      setProblem('');
      try {
        const result = done === undefined ? { value: await read(), settled: true } : await settle(read, done);
        if (mine !== loading.current) return;
        show(result.value);
        if (!result.settled) setProblem('The change went through, but this node has not shown it yet. Tap Refresh in a few seconds.');
      } catch (error) {
        if (mine === loading.current) setProblem(messageOf(error));
      }
      await onChanged().catch(() => undefined);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [read, onChanged],
  );

  useEffect(() => {
    loading.current += 1;
    setHeld(undefined);
    setRule(undefined);
    setSupplied([]);
    setOutSymbol('');
    void load();
  }, [load]);

  // what can be withdrawn right now, from the pool's own numbers
  useEffect(() => {
    setOutPlan('');
    if (outSymbol === '') return;
    let current = true;
    planWithdraw(poolRead(chain(), stack), address, outSymbol)
      .then((plan: WithdrawPlan) => current && setOutPlan(`Supplied: ${money(plan.position)} ${outSymbol}. You can withdraw up to ${money(plan.max)} now.${plan.partial ? ' That is less than your whole position; the pool lends most of what is supplied, and the rest can be withdrawn later.' : ''}`))
      .catch((error: unknown) => current && setOutPlan(messageOf(error)));
    return () => {
      current = false;
    };
  }, [address, chain, outSymbol, stack, supplied]);

  // what each action waits to see after it went through
  const before = useRef<{ rule?: number; balance?: bigint; symbol?: string }>({});
  // whose messages are on the screen: each action shows its own, and the result of the last one is a line of its own
  const [msgs, msg] = useReducer(messages, {} as Messages);
  const arm = useAction(async (hash) => {
    msg({ type: 'done', action: 'arm', hash });
    await load((d) => d.rule !== undefined);
  });
  const rearm = useAction(async (hash) => {
    msg({ type: 'done', action: 'rearm', hash });
    await load((d) => d.rule !== undefined && d.rule.rule !== before.current.rule);
  });
  const disarm = useAction(async (hash) => {
    msg({ type: 'done', action: 'disarm', hash });
    await load((d) => d.rule === undefined);
  });
  const out = useAction(async (hash) => {
    msg({ type: 'done', action: 'withdraw', hash });
    await load((d) => (d.held.find((a) => a.symbol === before.current.symbol)?.balance ?? 0n) > (before.current.balance ?? 0n));
  });
  // Exit now: one round per passkey prompt. After each round the pool is read again; the next round is prepared at once (no prompt for that)
  // and the sentence says so, until nothing is left, the pool lets nothing more out, or the round limit is reached.
  const exit = useAction(async (hash) => {
    msg({ type: 'done', action: 'exit', hash });
    const took = lastRound.current;
    let next: ExitNext | undefined;
    for (let tries = 0; tries < 6 && next === undefined; tries++) {
      // a node can answer a moment late: read until the position has moved
      const seen = await nextExitRound(poolRead(chain(), stack), address, exitRound.current + 1, took).catch(() => undefined);
      if (seen !== undefined && (seen.kind !== 'take' || seen.plan.position < (took?.position ?? 0n))) next = seen;
      else await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    await load();
    if (next === undefined) {
      setExitLog((all) => [...all, 'The round went through, but this node has not shown it yet. Tap Refresh, then press the button again.']);
      return;
    }
    setExitLog((all) => [...all, next.line]);
    exitRound.current += 1;
    if (next.kind === 'take') await startExitRound(next);
  });
  const lastRound = useRef<{ amount: bigint; symbol: string; position: bigint } | undefined>(undefined);
  const anyBusy = arm.busy || rearm.busy || disarm.busy || out.busy || exit.busy;
  const env = async () => ({ ...poolRead(chain(), stack), payer: await payer() });
  const all = { arm, rearm, disarm, withdraw: out, exit };
  const clear = () => {
    Object.values(all).forEach((action) => action.reset());
    msg({ type: 'clear' });
  };
  // another action starts: the others forget what they said (an earlier arming's lines must not sit under a disarm)
  const begin = (name: ActionName) => {
    for (const [other, action] of Object.entries(all)) if (other !== name) action.reset();
    msg({ type: 'start', action: name });
  };

  const doArm = () => {
    begin('arm');
    // everything the sentence and the call need is taken now, so a later change in the form cannot make them differ
    const picked = { symbol, amount, level };
    void arm.prepare(async ({ progress, fresh }) => {
      const result = await prepareArming(await env(), wallet, { symbol: picked.symbol, amount: parseAmount(picked.amount), level: picked.level }, { progress, observe: fresh });
      for (const seen of result.observed) progress(`Observed ${seen.symbol} in its own transaction (${seen.hash.slice(0, 8)}).`);
      return { call: result.prepared, text: `Ready to supply ${picked.amount.trim()} ${picked.symbol} and arm the ${levelName(picked.level)} exit rule.` };
    });
  };
  const doRearm = () => {
    begin('rearm');
    const picked = { level, old: rule?.rule };
    before.current = { rule: picked.old };
    void rearm.prepare(async ({ progress, fresh }) => {
      const result = await prepareRearm(await env(), wallet, picked.level, { progress, observe: fresh });
      for (const seen of result.observed) progress(`Observed ${seen.symbol} in its own transaction (${seen.hash.slice(0, 8)}).`);
      before.current = { rule: result.oldRule };
      return { call: result.prepared, text: `Ready to re-arm with the ${levelName(picked.level)} level, replacing rule ${result.oldRule}.` };
    });
  };
  const doDisarm = () => {
    begin('disarm');
    void disarm.prepare(async () => {
      const result = await prepareDisarm(await env(), wallet);
      return { call: result.prepared, text: `Ready to remove exit rule ${result.rule}.` };
    });
  };
  const doOut = () => {
    begin('withdraw');
    const picked = { symbol: outSymbol, amount: outAmount.trim() };
    before.current = { symbol: picked.symbol, balance: held?.find((a) => a.symbol === picked.symbol)?.balance ?? 0n };
    void out.prepare(async ({ progress }) => {
      const result = await prepareWithdraw(await env(), wallet, picked.symbol, picked.amount === '' ? undefined : parseAmount(picked.amount));
      progress(result.plan.partial ? `Taking out ${money(result.plan.amount)} of ${money(result.plan.position)} ${result.plan.symbol}. A partial withdrawal is normal: Blend only lets out what keeps the pool under its limit.` : `Taking out all of your ${money(result.plan.position)} ${result.plan.symbol}.`);
      return { call: result.prepared, text: `Ready to withdraw ${money(result.plan.amount)} ${result.plan.symbol} to your wallet.` };
    });
  };

  /** Prepares one round of Exit now from what the pool says now; the passkey is asked only when the person taps confirm. */
  const startExitRound = async (next: Extract<ExitNext, { kind: 'take' }>) => {
    const round = exitRound.current;
    const symbol = next.plan.symbol;
    await exit.prepare(async () => {
      const result = await prepareWithdraw(await env(), wallet, symbol);
      lastRound.current = { amount: result.plan.amount, symbol, position: result.plan.position };
      return { call: result.prepared, text: `Ready for round ${round}: withdraw ${money(result.plan.amount)} ${symbol} to your wallet.` };
    });
  };
  const doExit = async () => {
    begin('exit');
    setExitLog([]);
    exitRound.current = 1;
    lastRound.current = undefined;
    try {
      const first = await nextExitRound(poolRead(chain(), stack), address, 1);
      setExitLog([first.line]);
      if (first.kind === 'take') await startExitRound(first);
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  const ids = stackIds();
  const holds = (held ?? []).filter((a) => a.balance > 0n);
  const levelName = (id: number) => LEVELS.find((l) => l.id === id)?.name ?? `level ${id}`;

  return (
    <section>
      <h2>Pool</h2>
      <StackSwitch
        ids={ids}
        value={stack}
        disabled={anyBusy}
        onChange={(id) => {
          clear();
          onStack(id);
        }}
      />
      <button disabled={anyBusy} onClick={() => void load()}>
        Refresh
      </button>
      {msgs.result !== undefined && (
        <p role="status">
          {resultLine(msgs.result.action)} <a href={txUrl(msgs.result.hash)} rel="noopener noreferrer" target="_blank">Transaction {msgs.result.hash.slice(0, 8)}</a>
        </p>
      )}
      <p>
        <a href={`/s/${address}?stack=${stack}`}>Public status page of this wallet</a> (anyone with the address can read it, no sign-in).
      </p>
      {stack === 'stack2' && (
        <p>
          Stack 2 practice tokens cannot be funded from this page. An operator sends them from the server with <code>node scripts/fund-wallet.ts {address} --stack 2</code>; ask for it and reload.
        </p>
      )}
      {problem !== '' && (
        <p role="alert" className="alert">
          {problem}
        </p>
      )}
      <h3>{STACK_LABELS[stack]}: what the wallet holds</h3>
      {held === undefined ? <p>Reading...</p> : holds.length === 0 ? <p>Nothing the pool takes. {stack === 'stack1' ? 'Send test lumens to the wallet first.' : 'See the note above.'}</p> : (
        <ul>
          {holds.map((a) => (
            <li key={a.asset}>
              {a.symbol}: {money(a.balance)}
            </li>
          ))}
        </ul>
      )}

      {rule === null && (
        <>
          <h3>Supply and arm</h3>
          <p>Supplies to the pool and adds an exit rule in one signature. Before that, each reserve the rule will watch is recorded in a transaction of its own, paid by the throwaway account, with no passkey.</p>
          <label>
            Asset{' '}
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
          </label>{' '}
          <label>
            Amount{' '}
            <input
              value={amount}
              inputMode="decimal"
              disabled={arm.busy}
              onChange={(event) => {
                setAmount(event.target.value);
                arm.reset();
              }}
            />
          </label>
          <fieldset disabled={arm.busy}>
            <legend>Level</legend>
            {LEVELS.map((l) => (
              <label key={l.id} className="choice">
                <input
                  type="radio"
                  name="level"
                  checked={level === l.id}
                  onChange={() => {
                    setLevel(l.id);
                    arm.reset();
                  }}
                />{' '}
                {l.name}: {l.text}
              </label>
            ))}
          </fieldset>
          <TwoTapPanel visible={owns(msgs, 'arm')} action={arm} prepareLabel="Prepare supply and arm" onPrepare={doArm} disabled={symbol === ''} />
        </>
      )}

      {rule !== null && rule !== undefined && (
        <>
          <h3>Your exit rule</h3>
          <ul>
            <li>Rule {rule.rule}, level {levelName(rule.level)}, watching {rule.guarded.length} reserve{rule.guarded.length === 1 ? '' : 's'}.</li>
            <li>Alarm {rule.alarm}: {rule.alarmText}</li>
          </ul>
          <h3>Re-arm</h3>
          <p>Takes the old rule off and puts a new one on in one signature, with new price limits taken now. Not possible while an alarm is on.</p>
          <fieldset disabled={rearm.busy}>
            <legend>Level</legend>
            {LEVELS.map((l) => (
              <label key={l.id} className="choice">
                <input
                  type="radio"
                  name="relevel"
                  checked={level === l.id}
                  onChange={() => {
                    setLevel(l.id);
                    rearm.reset();
                  }}
                />{' '}
                {l.name}: {l.text}
              </label>
            ))}
          </fieldset>
          <TwoTapPanel visible={owns(msgs, 'rearm')} action={rearm} prepareLabel="Prepare re-arm" onPrepare={doRearm} />
          <h3>Disarm</h3>
          <p>Removes the exit rule of this pool. Your passkey rule stays: it is how you sign for this wallet, and it cannot be removed from this page.</p>
          <TwoTapPanel visible={owns(msgs, 'disarm')} action={disarm} prepareLabel="Prepare disarm" onPrepare={doDisarm} />
        </>
      )}

      <h3>Exit now</h3>
      {supplied.length === 0 ? (
        <p>Nothing is supplied in this pool, so there is nothing to take out.</p>
      ) : (
        <>
          <p>
            Takes everything you have supplied in this pool back into your wallet, a round at a time, with one passkey prompt per round, until only dust is left. It does not remove your exit rule: Disarm stays separate. You can do this any time with your passkey; a stranger can move your funds only while an alarm is on, and only back into your wallet.
          </p>
          {owns(msgs, 'exit') && exitLog.length > 0 && (
            <ul aria-label="Exit now rounds">
              {exitLog.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          <TwoTapPanel visible={owns(msgs, 'exit')} action={exit} prepareLabel="Take everything out now" onPrepare={() => void doExit()} />
        </>
      )}

      <h3>Withdraw</h3>
      {supplied.length === 0 ? (
        <p>Nothing is supplied in this pool yet.</p>
      ) : (
        <>
          <label>
            Asset{' '}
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
          </label>{' '}
          <label>
            Amount (empty takes the most that can be withdrawn){' '}
            <input
              value={outAmount}
              inputMode="decimal"
              disabled={out.busy}
              onChange={(event) => {
                setOutAmount(event.target.value);
                out.reset();
              }}
            />
          </label>
          {outPlan !== '' && <p>{outPlan}</p>}
          <TwoTapPanel visible={owns(msgs, 'withdraw')} action={out} prepareLabel="Prepare withdrawal" onPrepare={doOut} />
        </>
      )}
    </section>
  );
}

