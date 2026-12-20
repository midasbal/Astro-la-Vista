import { isPublicReplay } from '@astro/chain/replay';
import type { PublicReplay } from '@astro/chain/replay';

import type { Para, Piece } from '@astro/chain/replay-text';
import { BackToTop } from '../../components/BackToTop.tsx';
import { Bullets, Entry, Facts, Notice, Opening, Section, Stats, Verdict } from '../../components/app/kit.tsx';
import { REPLAY_PAGE, buildCast, buildOutcome, buildTimeline, exitRecords, replayView, spanText, walletRecords, whoLine } from '../../landing/replay-page.ts';
import { STORY_WORDS, lentSymbol } from '../../landing/story.ts';
import { VERIFY_WORDS, stackOfRun } from '../../landing/verify.ts';
import { appConfig } from '../../lib/config.ts';
import { stacks } from '../../lib/client.ts';
import { tidy } from '../../lib/numbers.ts';
import published from '../../replay/published.json';
import '../app.css';
import { VerifyReplay } from './VerifyReplay.tsx';
import { pageMeta } from '../../lib/meta.ts';

export const metadata = pageMeta({ title: 'The recorded rescue', description: 'A staged replay on a practice pool of ours, on the test network: who got out, who lost, and every ledger in between.', path: '/rescue' });

// Every fact on this page comes from the record through buildReplayView (packages/chain/src/replay-text.ts) and the landing's own figures (landing/story.ts); this file only lays it out.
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

const ext = (link: { text: string; href: string } | undefined) =>
  link === undefined ? (
    'none'
  ) : (
    <a href={link.href} rel="noopener noreferrer" target="_blank">
      {link.text}
    </a>
  );

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function Replay({ data }: { data: PublicReplay }) {
  const view = replayView(data);
  const outcome = buildOutcome(data, view);
  const stackId = stackOfRun(data, stacks());
  const symbol = lentSymbol(data);
  const cast = buildCast(data);
  const groups = buildTimeline(data);
  const exits = exitRecords(data, view, stackId, symbol);
  const wallets = walletRecords(data, view, stackId, symbol);
  const words = REPLAY_PAGE;
  return (
    <>
      <section className="ap-summary" aria-labelledby="outcome-title">
        <p className="ap-label" id="outcome-title">
          {words.outcome.label}
        </p>
        {outcome !== undefined ? (
          <>
            <Verdict tone="back" tight>
              {outcome.verdict}
            </Verdict>
            <p className="ap-small ap-who">{whoLine(data)}</p>
            {outcome.framing !== undefined && <p className="ap-next">{outcome.framing}</p>}
            <Stats stats={outcome.stats} />
            {outcome.window !== undefined && <p className="ap-small">{outcome.window}</p>}
          </>
        ) : (
          <p className="ap-status">{words.outcome.waiting}</p>
        )}
        {view.divergence !== undefined && (
          <Notice tone="warning">
            <p>
              <Pieces of={view.divergence} />
            </p>
          </Notice>
        )}
        <p className="ap-small">
          <Pieces of={view.run} />
        </p>
      </section>

      <Section id={words.cast.id} label={words.cast.label} title={words.cast.title} lead={words.cast.lead}>
        <Facts rows={cast.map((c) => ({ label: c.name, value: c.text }))} />
        <h3 className="ap-sub">{words.cast.terms.title}</h3>
        <Facts rows={words.cast.terms.items.map((t) => ({ label: t.term, value: t.text }))} />
      </Section>

      <Section id={words.timeline.id} label={words.timeline.label} title={words.timeline.title} lead={words.timeline.lead}>
        <p className="ap-small">{words.timeline.sender}</p>
        <div className="ap-groups">
          {groups.map((group) => (
            <details className="ap-group" key={group.title} {...(group.open ? { open: true } : {})}>
              <summary>
                <span className="ap-group-title">{group.title}</span>
                <span className="ap-group-span">{spanText(group.firstLedger, group.lastLedger, group.steps.length)}</span>
              </summary>
              {group.intro !== undefined && <p className="ap-group-intro">{group.intro}</p>}
              <ol className="ap-steps">
                {group.steps.map((step) => (
                  <li className="ap-step" data-tone={step.tone} key={step.id}>
                    <p className="ap-step-when">
                      <i className="ap-mark" data-tone={step.tone} aria-hidden="true" />
                      <span>
                        <span className="ap-step-ledger">Ledger {step.ledger}</span>
                        <span className="ap-step-time">{step.time}</span>
                      </span>
                    </p>
                    <div className="ap-step-body">
                      <p className="ap-step-title">{tidy(step.title)}</p>
                      {step.facts.length > 0 && <p className="ap-step-facts">{tidy(step.facts.join('; '))}.</p>}
                      {step.backstop.map((line) => (
                        <p className="ap-step-facts" key={line}>
                          {tidy(line)}.
                        </p>
                      ))}
                      {step.txs.length > 0 && (
                        <p className="ap-step-txs">
                          {step.txs.length === 1 ? 'Transaction' : 'Transactions'}:{' '}
                          {step.txs.map((tx) => (
                            <span key={tx.href}>
                              <a href={tx.href} rel="noopener noreferrer" target="_blank">
                                {tx.text}
                              </a>
                              {tx.note !== undefined && <span className="ap-step-note"> ({tx.note})</span>}{' '}
                            </span>
                          ))}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </details>
          ))}
        </div>
      </Section>

      <Section id={words.exits.id} label={words.exits.label} title={words.exits.title} lead={words.exits.lead}>
        <p className="ap-exits-intro">{view.exitsIntro}</p>
        <ol className="ap-entries">
          {exits.map((exit) => (
            <Entry
              key={exit.key}
              tone={exit.tone}
              title={`${exit.name}: ${exit.alarm.toLowerCase()}`}
              text={`${capital(exit.when)}. Sent by ${exit.sentBy}.`}
              fields={[
                { label: 'Wallet', value: exit.statusHref !== undefined ? <a href={exit.statusHref}>{exit.name}, status page</a> : exit.name },
                { label: 'Ledger', value: exit.ledger, mono: true },
                { label: 'After the trigger', value: exit.afterTrigger },
                { label: 'After the script first read the alarm', value: exit.afterRead },
                { label: 'Returned', value: exit.returned, mono: true },
                { label: 'Paying account', value: ext(exit.account), mono: true },
                { label: 'Transaction', value: ext(exit.tx), mono: true },
              ]}
            />
          ))}
        </ol>
        {view.alsoExited !== undefined && (
          <p className="ap-small ap-note">
            <Pieces of={view.alsoExited} />
          </p>
        )}
      </Section>

      <Section id={words.wallets.id} label={words.wallets.label} title={words.wallets.title} lead={words.wallets.lead}>
        <ol className="ap-entries">
          {wallets.map((wallet) => (
            <Entry
              key={wallet.key}
              tone={wallet.tone}
              title={wallet.name}
              tag={wallet.role}
              fields={[
                { label: 'Supplied', value: wallet.supplied, mono: true },
                { label: 'Returned', value: wallet.returned, mono: true },
                { label: 'Still in the pool', value: wallet.stillInPool, mono: true },
                { label: 'Lost', value: wallet.lost, mono: true },
                { label: 'Address', value: ext(wallet.address), mono: true },
                { label: 'Status page', value: wallet.statusHref !== undefined ? <a href={wallet.statusHref}>Check {wallet.name} now</a> : 'none' },
              ]}
            />
          ))}
        </ol>
      </Section>

      {(appConfig.botSources ?? []).length > 0 && <VerifyReplay replay={data} botSources={appConfig.botSources ?? []} />}

      <Section id={words.limits.id} label={words.limits.label} title={words.limits.title}>
        <Bullets items={view.limits} />
        <p className="ap-small ap-note">{VERIFY_WORDS.note}</p>
      </Section>
    </>
  );
}

export default function ReplayPage() {
  const data: unknown = published;
  const replay = isPublicReplay(data) ? data : undefined;
  const view = replay !== undefined ? replayView(replay) : undefined;
  return (
    <>
      <main id="main" className="ap-page">
        <Opening
          label={REPLAY_PAGE.label}
          heading={REPLAY_PAGE.headingParts}
          lead={view !== undefined ? (view.about[0] ?? REPLAY_PAGE.notPublished.lead) : REPLAY_PAGE.notPublished.lead}
          small={view !== undefined ? `${view.about[1] ?? ''} ${STORY_WORDS.scopeTail}`.trim() : STORY_WORDS.scopeLead}
        />
        {replay !== undefined ? (
          <Replay data={replay} />
        ) : (
          <>
            <Notice tone="warning">
              <p>{REPLAY_PAGE.notPublished.note}</p>
            </Notice>
            <Section id={REPLAY_PAGE.limits.id} label={REPLAY_PAGE.limits.label} title={REPLAY_PAGE.limits.title}>
              <Bullets items={NO_LIMITS} />
            </Section>
          </>
        )}
        <section className="ap-closing" aria-labelledby="closing-label">
          <p className="ap-label" id="closing-label">
            {REPLAY_PAGE.closing.label}
          </p>
          <nav className="ap-links" aria-label="Related pages">
            {REPLAY_PAGE.closing.links.map((link) => (
              <a key={link.href} href={link.href}>
                {link.text}
              </a>
            ))}
          </nav>
        </section>
      </main>
      <BackToTop />
    </>
  );
}

const NO_LIMITS = [
  "The rule rescues a wallet only before a borrow takes the pool's free cash. After that, nobody can withdraw, armed or not.",
  'Alarms 2, 6 and 7 come late: the policy still allows the exit, but by then the pool may have no cash left to pay it.',
  'This is a test-network practice setup, not a claim about any live pool.',
];
