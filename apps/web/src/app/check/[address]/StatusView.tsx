import type { ReactNode } from 'react';
import { STACK_LABELS } from '@astro/chain';
import { EXIT_DUST, LEVELS, backstopDetails, backstopSentence } from '@astro/wallet';
import type { PoolStatus } from '@astro/wallet';
import { Entry, Facts, Notice, Row, Section, Stats, Verdict } from '../../../components/app/kit.tsx';
import type { StatView, Tone } from '../../../components/app/kit.tsx';
import { ALARM_WORDS, EARLY, LATE, STACK2_NOTE, STATE_WORDS, STAT_FAILED, STAT_LABELS, STAT_WAIT, STATUS_PAGE, alarmNote, alarmRows, answerOf, verdictLine } from '../../../landing/wallet-status.ts';
import type { Picked, StackKey } from '../../../landing/wallet-status.ts';
import { shorten } from '../../../landing/verify.ts';
import { explorerUrl, txUrl } from '../../../lib/client.ts';
import { priceText } from '../../../lib/format.ts';
import { ReadLine } from '../../wallet/parts.tsx';
import { boardText } from '../../../lib/board-text.ts';
import { amountText, exactText, percentText } from '../../../lib/numbers.ts';
import type { LastExit } from '../../../lib/last-exit.ts';

const money = (stroops: bigint, digits = 2): string => amountText(stroops, digits);
const percent = (value: bigint): string => percentText(value);
const stackName = (id: string): string => (id === 'stack1' ? 'Stack 1' : id === 'stack2' ? 'Stack 2' : id);

/** The wallet of the recorded rescue this address is, when it is one: its name, the ledger and transaction of the bot's exit for it. */
export interface RecordedWallet {
  name: string;
  ledger: number | undefined;
  tx: string | undefined;
}

export interface ReadProblem {
  headline: string;
  next: string;
}

export interface StatusViewProps {
  address: string;
  ids: readonly StackKey[];
  /** False until the first read has come back, whatever it said. */
  loaded: boolean;
  /** A read is going on (the first one, or a refresh). */
  reading: boolean;
  /** When the last read finished (milliseconds since 1970), undefined before the first. */
  readAt: number | undefined;
  /** The reading of the stack shown. */
  status: PoolStatus | undefined;
  picked: Picked;
  /** Stacks whose read did not come back, with the words for each. */
  failed: readonly StackKey[];
  /** The whole read did not come back (a good reading, if any, stays on screen under it). */
  problem: ReadProblem | undefined;
  lastExit: LastExit | undefined;
  recorded: RecordedWallet | undefined;
  reaction: string | undefined;
  /** What the stranger check says about the bot, from the record. */
  botNote: string;
  onRefresh: () => void;
  onChoose: (id: StackKey) => void;
  /** The stranger check (its own state and its own network ask). */
  stranger: ReactNode;
  /** The practice controls (shared with the wallet page). */
  practice: ReactNode;
}

function waiting(value: string, state: Tone): StatView[] {
  return (['rule', 'alarm', 'pool', 'wallet'] as const).map((id) => ({ id, label: STAT_LABELS[id], value, state, text: '' }));
}

/** The four figures of a reading: the rule, the alarm, what is in the pool, what is in the wallet. */
export function statsOf(status: PoolStatus): StatView[] {
  const armed = status.armed !== undefined;
  const unserved = status.alarm === undefined && status.unservedRun !== undefined;
  const supplied = status.position !== undefined && status.position.value >= EXIT_DUST ? status.position : undefined;
  const alarm = status.alarm;
  return [
    {
      id: 'rule',
      label: STAT_LABELS.rule,
      value: armed || unserved ? 'Armed' : status.wallet.exists ? 'Not armed' : 'No wallet',
      state: armed ? 'quiet' : unserved ? 'unread' : 'none',
      text: status.armed !== undefined ? `${status.armed.levelName} level, on ${stackName(status.stack)}${status.run !== undefined ? `, run ${status.run}` : ''}` : unserved ? `Run ${status.unservedRun}, which our bot does not watch` : status.wallet.exists ? 'No rule on this pool' : '',
    },
    {
      id: 'alarm',
      label: STAT_LABELS.alarm,
      value: alarm === undefined ? 'None' : alarm === 0 ? 'Quiet' : `Alarm ${alarm}`,
      state: alarm === undefined ? 'none' : alarm === 0 ? 'quiet' : 'alarm',
      text: alarm === undefined ? (status.wallet.exists ? 'No rule, so no alarm is read' : '') : boardText(status.alarmText ?? ''),
    },
    {
      id: 'pool',
      label: STAT_LABELS.pool,
      value: supplied !== undefined ? money(supplied.value) : '0',
      unit: status.symbol,
      state: supplied !== undefined ? 'back' : 'none',
      text: supplied === undefined ? 'Nothing supplied to the pool' : supplied.partial ? `Of it, ${money(supplied.canWithdraw)} can be taken out now` : 'All of it can be taken out now',
    },
    { id: 'wallet', label: STAT_LABELS.wallet, value: money(status.wallet.balance), unit: status.symbol, state: 'none', text: 'Held by the wallet itself' },
  ];
}

function Summary({ address, loaded, reading, readAt, status, picked, failed, problem, lastExit, onRefresh, onChoose, ids }: StatusViewProps) {
  const names = ids.map(stackName);
  const answer = status !== undefined ? answerOf({ status, dust: EXIT_DUST, lastExit: lastExit?.text }) : undefined;
  const showsOnlyProblem = status === undefined && problem !== undefined;
  return (
    <section className="ap-summary" aria-labelledby="answer-title">
      <p className="ap-label" id="answer-title">
        The answer
      </p>
      <p className="ap-address">
        <span className="ap-address-label">Wallet</span>
        <code className="ap-addr-full">{address}</code>
        <code className="ap-addr-short" title={address} aria-hidden="true">
          {shorten(address)}
        </code>
        <a href={explorerUrl(address)} rel="noopener noreferrer" target="_blank">
          Open in explorer
        </a>
      </p>
      {answer !== undefined ? (
        <>
          <Verdict tone={answer.tone} tight>
            {answer.headline}
          </Verdict>
          <p className="ap-next">{answer.next}</p>
          {answer.caveat !== undefined && <p className="ap-small">{answer.caveat}</p>}
          {alarmNote(status?.alarm) !== undefined && <p className="ap-small">{alarmNote(status?.alarm)}</p>}
          {status?.wallet.exists === true && <Stats stats={statsOf(status)} />}
        </>
      ) : showsOnlyProblem ? (
        <>
          <Verdict tone="unread" tight>
            {problem.headline}
          </Verdict>
          <p className="ap-next">{problem.next}</p>
          <Stats stats={waiting(STAT_FAILED, 'unread')} />
        </>
      ) : (
        <>
          <Verdict tone="unread" tight>
            {STATUS_PAGE.reading(names)}
          </Verdict>
          <Stats stats={waiting(STAT_WAIT, 'unread')} />
        </>
      )}
      <ReadLine reading={reading} at={readAt} ledger={status?.ledger} consistent={status?.consistent !== false} onRefresh={onRefresh} />
      {status !== undefined && (
        <p className="ap-stackline">
          {picked.named ? 'Showing' : 'Read on ' + names.join(' and ') + '. Showing'} {STACK_LABELS[status.stack]}
          {status.run !== undefined ? `, run ${status.run}` : ''}.
          {picked.others.map((id) => (
            <span key={id}>
              {' '}
              {STATUS_PAGE.alsoOn(stackName(id))}{' '}
              <button type="button" className="ap-switch" onClick={() => onChoose(id)}>
                Show {stackName(id)} instead
              </button>
            </span>
          ))}
          {picked.others.length === 0 && picked.id !== undefined && status.wallet.exists && status.armed === undefined && status.unservedRun === undefined && (status.position === undefined || status.position.value < EXIT_DUST) && !picked.named ? ` ${STATUS_PAGE.noneOn}` : ''}
        </p>
      )}
      {loaded &&
        failed.map((id) => (
          <Notice key={id} tone="warning">
            <p>{STATUS_PAGE.partFailed(stackName(id))}</p>
          </Notice>
        ))}
      {problem !== undefined && status !== undefined && (
        <Notice tone="error" alert>
          <p>
            {problem.headline} {problem.next} The reading above is the last good one.
          </p>
        </Notice>
      )}
    </section>
  );
}

function RuleSection({ status }: { status: PoolStatus }) {
  const words = STATUS_PAGE.rule;
  const armed = status.armed;
  const level = armed === undefined ? undefined : LEVELS.find((l) => l.id === armed.level);
  const unserved = status.alarm === undefined && status.unservedRun !== undefined;
  return (
    <Section id={words.id} label={words.label} title={words.title} lead={words.lead}>
      <Facts
        rows={[
          { label: 'Exit rule', value: armed !== undefined ? `Armed at the ${armed.levelName} level` : unserved ? `Armed on run ${status.unservedRun}, which our bot does not watch` : 'Not armed' },
          ...(level !== undefined ? [{ label: 'What the level means', value: boardText(level.text) }] : []),
          { label: 'Pool', value: `${STACK_LABELS[status.stack]}${status.run !== undefined ? `, run ${status.run}` : ''}` },
          ...(armed !== undefined
            ? [
                { label: 'Armed at ledger', value: String(armed.armedLedger), mono: true },
                { label: 'Guards the share value of', value: `${armed.guarded.length} reserve${armed.guarded.length === 1 ? '' : 's'} supplied` },
                { label: 'Watches the price of', value: `${status.watched.length} reserve${status.watched.length === 1 ? '' : 's'}, listed below` },
              ]
            : []),
          { label: 'Wallet state', value: STATE_WORDS[status.wallet.state] },
        ]}
      />
      {status.stack === 'stack2' && <p className="ap-small ap-note">{STACK2_NOTE}</p>}
    </Section>
  );
}

function AlarmRows({ title, text, group, status }: { title: string; text: string; group: readonly number[]; status: PoolStatus }) {
  return (
    <div className="ap-alarm-group">
      <h3 className="ap-sub">{title}</h3>
      <p className="ap-small ap-sub-text">{text}</p>
      <ul className="ap-rows">
        {alarmRows(group, status).map((row) => (
          <Row key={row.n} tone={row.tone} label={`Alarm ${row.n}`} tag={row.tag}>
            {row.text}
          </Row>
        ))}
      </ul>
    </div>
  );
}

function AlarmSection({ status }: { status: PoolStatus }) {
  const words = STATUS_PAGE.alarms;
  return (
    <Section id={words.id} label={words.label} title={words.title} lead={words.lead}>
      <AlarmRows {...ALARM_WORDS.early} group={EARLY} status={status} />
      <AlarmRows {...ALARM_WORDS.late} group={LATE} status={status} />
      <p className="ap-small ap-note">{status.armed !== undefined ? ALARM_WORDS.armedOne : ALARM_WORDS.notArmed}</p>
      <h3 className="ap-sub">The pool&apos;s backstop</h3>
      <p>{boardText(backstopSentence(status.status?.threshold ?? status.backstop.threshold, status.status?.warning_line ?? status.backstop.warningLine).text)}</p>
      <details className="ap-details">
        <summary>Details of the backstop</summary>
        <ul>
          <li>{backstopDetails(status.status?.threshold ?? status.backstop.threshold, status.status?.warning_line ?? status.backstop.warningLine)}</li>
          {status.status !== undefined && (
            <>
              <li>After the pool&apos;s bad debt is auctioned it would read {money(status.status.threshold_after)}.</li>
              <li>
                Share of the cover queued to leave: {percent(status.status.queued_pct)} (alarm 2 at {percent(status.status.queue_limit)}).
              </li>
            </>
          )}
        </ul>
      </details>
    </Section>
  );
}

function MoneySection({ status }: { status: PoolStatus }) {
  const words = STATUS_PAGE.money;
  const decimals = status.armed?.decimals ?? 7;
  const practice = status.priceNote !== undefined ? ' (practice price)' : '';
  const supplied = status.position !== undefined && status.position.value >= EXIT_DUST ? status.position : undefined;
  return (
    <Section id={words.id} label={words.label} title={words.title} lead={words.lead}>
      <Facts
        rows={[
          { label: `Supplied in ${status.symbol}`, value: supplied !== undefined ? <span title={`${exactText(supplied.value)} ${status.symbol}`}>{money(supplied.value, 4)} {status.symbol}</span> : `Nothing is supplied in ${status.symbol}.`, mono: supplied !== undefined },
          ...(supplied !== undefined
            ? [
                {
                  label: 'Can really be taken out now',
                  value: `${money(supplied.canWithdraw, 4)} ${status.symbol}${supplied.partial ? ': less than the whole position, because the pool lends out most of what is supplied and Blend only lets out what keeps it under its limit' : ': all of it'}`,
                },
              ]
            : []),
          { label: `${status.symbol} in the wallet itself`, value: <span title={`${exactText(status.wallet.balance)} ${status.symbol}`}>{money(status.wallet.balance, 4)} {status.symbol}</span>, mono: true },
        ]}
      />
      {status.watched.length > 0 && (
        <>
          <h3 className="ap-sub">{STATUS_PAGE.prices.title}</h3>
          <p className="ap-small ap-sub-text">{STATUS_PAGE.prices.text}</p>
          {status.priceNote !== undefined && <p className="ap-small ap-sub-text">{status.priceNote}</p>}
          <ol className="ap-entries">
            {status.watched.map((line) => {
              const inside = line.price !== undefined && line.price >= line.lower && line.price <= line.upper;
              const tone: Tone = line.oracleFailed || line.price === undefined ? 'unread' : inside ? 'quiet' : 'alarm';
              return (
                <Entry
                  level={4}
                  key={line.symbol}
                  tone={tone}
                  title={line.symbol}
                  tag={line.oracleFailed || line.price === undefined ? 'no price' : inside ? 'inside its limits' : 'outside its limits'}
                  fields={[
                    { label: `Anchor, when armed${practice}`, value: priceText(line.anchor, decimals), mono: true },
                    { label: `Price now${practice}`, value: line.oracleFailed ? 'the price feed did not answer' : priceText(line.price, decimals), mono: true },
                    { label: 'Quiet between', value: `${priceText(line.lower, decimals)} to ${priceText(line.upper, decimals)}`, mono: true },
                    { label: 'Price age', value: line.priceAgeSeconds === undefined ? 'none' : `${line.priceAgeSeconds} seconds`, mono: true },
                  ]}
                />
              );
            })}
          </ol>
        </>
      )}
    </Section>
  );
}

function StrangerSection({ status, lastExit, recorded, botNote, reaction, stranger }: StatusViewProps & { status: PoolStatus }) {
  const words = STATUS_PAGE.stranger;
  const verdict = status.verdict !== undefined ? verdictLine(status.verdict) : undefined;
  return (
    <Section id={words.id} label={words.label} title={words.title} lead={words.lead}>
      {verdict !== undefined && (
        <ul className="ap-rows">
          <Row tone={verdict.tone} label="Policy" tag={status.verdict?.code === 0 ? 'would accept' : 'would refuse'}>
            {verdict.text}
          </Row>
        </ul>
      )}
      {stranger}
      <h3 className="ap-sub">The newest exit for this wallet</h3>
      {lastExit !== undefined ? (
        <p className="ap-exit-line">
          {lastExit.text}{' '}
          {lastExit.tx !== undefined && (
            <a href={txUrl(lastExit.tx)} rel="noopener noreferrer" target="_blank">
              Open the transaction
            </a>
          )}
        </p>
      ) : (
        <p className="ap-status">No exit has been recorded for this wallet since it armed (this page looks back two days).</p>
      )}
      {recorded !== undefined && (
        <p className="ap-exit-line">
          This is wallet {recorded.name} of the recorded rescue.{' '}
          {recorded.ledger !== undefined ? `The bot's exit for it landed in ledger ${recorded.ledger}` : 'The record has its exit'}
          {recorded.tx !== undefined && (
            <>
              :{' '}
              <a href={txUrl(recorded.tx)} rel="noopener noreferrer" target="_blank">
                open the transaction
              </a>
            </>
          )}
          . The whole rescue is on <a href="/rescue">the replay page</a>.
        </p>
      )}
      <p className="ap-small">
        {botNote}
        {reaction !== undefined ? ` ${reaction}` : ''}
      </p>
    </Section>
  );
}

/** What /check/<address> shows, from what was read. No hooks and no network: the container reads, this lays out. */
export function StatusView(props: StatusViewProps) {
  const { status } = props;
  const exists = status !== undefined && status.wallet.exists;
  return (
    <>
      <Summary {...props} />
      {exists && <RuleSection status={status} />}
      {exists && <AlarmSection status={status} />}
      {exists && <MoneySection status={status} />}
      {exists && status.armed !== undefined && <StrangerSection {...props} status={status} />}
      {exists && (
        <Section id={STATUS_PAGE.practice.id} label={STATUS_PAGE.practice.label} title={STATUS_PAGE.practice.title} lead={STATUS_PAGE.practice.lead}>
          {props.practice}
        </Section>
      )}
      <section className="ap-closing" aria-labelledby="closing-label">
        <p className="ap-label" id="closing-label">
          {STATUS_PAGE.closing.label}
        </p>
        <nav className="ap-links" aria-label="Related pages">
          {STATUS_PAGE.closing.links.map((link) => (
            <a key={link.href} href={link.href}>
              {link.text}
            </a>
          ))}
        </nav>
      </section>
    </>
  );
}
