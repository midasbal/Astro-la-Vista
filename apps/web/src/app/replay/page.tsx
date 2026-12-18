import { isPublicReplay } from '@astro/chain/replay';
import type { PublicExit, PublicReplay } from '@astro/chain/replay';
import published from '../../replay/published.json';

export const metadata = { title: 'The replay' };

const txUrl = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;
const UNIT = 10_000_000n;
/** Amounts in the record are whole stroops; the page shows whole units with four decimals. */
function units(value: string): string {
  const big = BigInt(value);
  const sign = big < 0n ? '-' : '';
  const abs = big < 0n ? -big : big;
  const whole = (abs / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = ((abs % UNIT) / 1000n).toString().padStart(4, '0');
  return `${sign}${whole}.${fraction}`;
}
const AMOUNT_KEYS = new Set(['supplied', 'uReturned', 'badDebt', 'modelBadDebt', 'writtenOff', 'modelWrittenOff', 'filledDebt', 'debtLeft', 'debtBefore', 'free', 'withdrawable', 'borrowed', 'borrowedAfter', 'owed', 'filledOwed', 'valueBefore', 'lpDeposited', 'exitReturned']);
const short = (value: string): string => `${value.slice(0, 6)}...${value.slice(-4)}`;
const SENDER: Record<PublicExit['by'], string> = {
  bot: "the service's bot (Railway)",
  script: 'the replay script itself (the bot had not sent it)',
  owner: "the wallet's owner",
  other: 'another account',
  unknown: 'not found (the position was already gone)',
};

function numberText(key: string, value: unknown): string {
  if (AMOUNT_KEYS.has(key) && (typeof value === 'string' || typeof value === 'number') && /^-?\d+$/.test(String(value))) return units(String(value));
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object' && value !== null) return Object.entries(value).map(([k, v]) => `${k} ${String(v)}`).join('; ');
  return String(value);
}

function Replay({ data }: { data: PublicReplay }) {
  const bot = data.exits.filter((e) => e.by === 'bot');
  return (
    <>
      <p>
        Run {data.run} on the test network, pool {short(data.pool)}. Mode: {data.mode === 'bot' ? "the service's bot sent the exits" : 'the replay script sent every exit itself'}. Code revision: {data.revision}
        {data.laterRevisions ? ` (resumed on ${data.laterRevisions.join(', ')})` : ''}. Started {data.startedAt}, published from a record finished {data.finishedAt}.
      </p>
      {data.divergence ? (
        <p role="alert" className="alert">
          This replay stopped where the model and the chain parted
          {data.divergence.what ? `, while it was ${data.divergence.what}` : ''}
          {data.divergence.stepLabel ? ` (step: ${data.divergence.stepLabel})` : ''}.{' '}
          {data.divergence.step === 'refill'
            ? 'The model expected the deposit into the backstop to be accepted, so that alarm 7 would show. Blend refused it: a drained backstop holds no tokens while shares are still outstanding, so nothing can be deposited. Alarms 2 to 6 all showed; alarm 7 did not. '
            : ''}
          The closing steps still ran after it: the filler repaid its debt and every wallet took out what it could.
        </p>
      ) : null}

      <h2>Who sent the exits</h2>
      <p>
        {bot.length} of {data.exits.filter((e) => e.by !== 'owner').length} exits were sent by the bot that serves this site. The script only waited, and sent an exit itself only if the bot had not within a few ledgers. A ledger is about five seconds.
      </p>
      <table>
        <thead>
          <tr>
            <th>Wallet</th>
            <th>When</th>
            <th>Sent by</th>
            <th>Paying account</th>
            <th>Alarm</th>
            <th>Ledger</th>
            <th>After the trigger</th>
            <th>After the script first read the alarm</th>
            <th>Returned</th>
            <th>Transaction</th>
          </tr>
        </thead>
        <tbody>
          {data.exits.map((e, i) => (
            <tr key={`${e.wallet}-${e.step}-${i}`}>
              <td>{e.wallet.toUpperCase()}</td>
              <td>{e.step}</td>
              <td>{SENDER[e.by]}</td>
              <td>{e.source ? short(e.source) : 'none'}</td>
              <td>{e.alarm >= 0 ? e.alarm : 'none'}</td>
              <td>{e.ledger ?? 'none'}</td>
              <td>{e.deltaFromTrigger === undefined ? 'none' : `${e.deltaFromTrigger} ledgers`}</td>
              <td>{e.deltaFromRead === undefined ? 'none' : `${e.deltaFromRead} ledgers`}</td>
              <td>{units(e.returned)}</td>
              <td>
                {e.tx ? (
                  <a href={txUrl(e.tx)} rel="noopener noreferrer" target="_blank">
                    {short(e.tx)}
                  </a>
                ) : (
                  'none'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {data.window ? (
        <>
          <h2>The window</h2>
          <p>
            From the ledger where the new price was accepted ({data.window.acceptedLedger}) to the attacker's borrow ({data.window.borrowLedger}) there were {data.window.ledgers} ledgers, about {data.window.seconds} seconds. A wallet that is armed must be out inside that window; a wallet that is not armed has no one to send its exit.
          </p>
        </>
      ) : null}

      <h2>The wallets</h2>
      <table>
        <thead>
          <tr>
            <th>Wallet</th>
            <th>Role</th>
            <th>Address</th>
            <th>Supplied</th>
            <th>Returned</th>
            <th>Still in the pool</th>
            <th>Lost</th>
          </tr>
        </thead>
        <tbody>
          {data.wallets.map((w) => (
            <tr key={w.wallet}>
              <td>{w.wallet.toUpperCase()}</td>
              <td>{w.role}</td>
              <td>{w.address ? short(w.address) : 'none'}</td>
              <td>{units(w.supplied)}</td>
              <td>{units(w.returned)}</td>
              <td>{units(w.stillInPool)}</td>
              <td>{units(w.lost)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Every step</h2>
      <ol>
        {data.steps.map((s) => (
          <li key={s.id}>
            <p>
              <strong>{s.label}</strong> (ledger {s.ledger}, {s.time})
            </p>
            {Object.keys(s.numbers).length > 0 ? (
              <p>
                {Object.entries(s.numbers)
                  .map(([k, v]) => `${k}: ${numberText(k, v)}`)
                  .join('; ')}
              </p>
            ) : null}
            {s.txs.length > 0 ? (
              <p>
                Transactions:{' '}
                {s.txs.map((t) => (
                  <span key={t}>
                    <a href={txUrl(t)} rel="noopener noreferrer" target="_blank">
                      {short(t)}
                    </a>{' '}
                  </span>
                ))}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
    </>
  );
}

export default function ReplayPage() {
  const data: unknown = published;
  return (
    <main>
      <h1>The replay</h1>
      <p>
        A staged rerun of the pattern behind the February lending-pool losses, on a practice pool of our own with our own tokens and our own small market, on the test network only. It shows the order of events and what the exit rule did in them. It does not show that depositors in any other pool would have been saved.
      </p>
      {isPublicReplay(data) ? (
        <Replay data={data} />
      ) : (
        <p>The replay has not been published yet.</p>
      )}
      <h2>What this does not show</h2>
      <ul>
        <li>The rule rescues a wallet only before a borrow takes the pool's free cash. After that, nobody can withdraw, armed or not.</li>
        <li>Alarms 6 and 7 are detection only: they report that the backstop is thin or has been used, and no rule can recover money from them.</li>
        <li>Alarm 7 cannot show after a full drain, and an auction can raise alarm 6 for a short time until the next observation.</li>
        <li>A pool is used once: a replay damages its pool, so each run uses a fresh pool.</li>
        <li>Prices, markets and tokens are ours. The practice market follows the real price of the lumen in small steps; it is not a feed anyone else relies on.</li>
        <li>This is a test-network practice setup, not a claim about any live pool.</li>
      </ul>
    </main>
  );
}
