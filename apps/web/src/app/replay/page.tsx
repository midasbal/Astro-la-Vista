import { isPublicReplay } from '@astro/chain/replay';
import { buildReplayView } from '@astro/chain/replay-text';
import type { Para, Piece, Table } from '@astro/chain/replay-text';
import published from '../../replay/published.json';
import { appConfig } from '../../lib/config.ts';
import { VerifyReplay } from './VerifyReplay.tsx';

export const metadata = { title: 'The replay' };

// Every word and number on this page comes from buildReplayView (packages/chain/src/replay-text.ts), which a test reads; this file only lays it out.
function Pieces({ of }: { of: Para | Piece[] }) {
  return (
    <>
      {of.map((piece, i) =>
        typeof piece === 'string' ? (
          <span key={i}>{piece}</span>
        ) : (
          <a key={i} href={piece.href} rel="noopener noreferrer" target="_blank">
            {piece.text}
          </a>
        ),
      )}
    </>
  );
}

function Grid({ table }: { table: Table }) {
  return (
    <div className="table-scroll">
    <table>
      <thead>
        <tr>
          {table.head.map((h) => (
            <th key={h}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, i) => (
          <tr key={i}>
            {row.map((cell, j) => (
              <td key={j}>
                <Pieces of={[cell]} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

export default function ReplayPage() {
  const data: unknown = published;
  const view = isPublicReplay(data) ? buildReplayView(data) : undefined;
  return (
    <main id="main">
      <h1>The replay</h1>
      {view ? (
        <>
          {view.about.map((text) => (
            <p key={text}>{text}</p>
          ))}
          <p>
            <Pieces of={view.run} />
          </p>
          {view.divergence ? (
            <p role="alert" className="alert">
              <Pieces of={view.divergence} />
            </p>
          ) : null}

          <h2>Who sent the exits</h2>
          <p>{view.exitsIntro}</p>
          <Grid table={view.exits} />
          {view.alsoExited ? (
            <p>
              <Pieces of={view.alsoExited} />
            </p>
          ) : null}

          {view.window ? (
            <>
              <h2>The window</h2>
              <p>{view.window}</p>
            </>
          ) : null}

          <h2>The wallets</h2>
          <Grid table={view.wallets} />

          <h2>Every step</h2>
          {view.groups.map((group) => (
            <section key={group.title}>
              <h3>{group.title}</h3>
              <ol start={group.first}>
                {group.steps.map((step) => (
                  <li key={step.label}>
                    <p>
                      <strong>{step.label}</strong> ({step.where})
                    </p>
                    {step.facts.length > 0 ? <p>{step.facts.join('; ')}.</p> : null}
                    {step.backstop.map((line) => (
                      <p key={line}>{line}.</p>
                    ))}
                    {step.txs.length > 0 ? (
                      <p>
                        Transactions: <Pieces of={step.txs.flatMap((t) => [t, ' '])} />
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </>
      ) : (
        <>
          <p>
            A staged rerun of the pattern behind the February lending-pool losses, on a practice pool of our own with our own tokens and our own small market, on the test network only.
          </p>
          <p>The replay has not been published yet.</p>
        </>
      )}
      {isPublicReplay(data) && (appConfig.botSources ?? []).length > 0 ? <VerifyReplay replay={data} botSources={appConfig.botSources ?? []} /> : null}
      <h2>What this does not show</h2>
      <ul>
        {(view?.limits ?? NO_LIMITS).map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </main>
  );
}

const NO_LIMITS = [
  "The rule rescues a wallet only before a borrow takes the pool's free cash. After that, nobody can withdraw, armed or not.",
  'Alarms 2, 6 and 7 come late: the policy still allows the exit, but by then the pool may have no cash left to pay it.',
  'This is a test-network practice setup, not a claim about any live pool.',
];
