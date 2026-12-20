import { Facts, Notice, Section, Verdict } from '../../components/app/kit.tsx';
import { GATE_PAGE, GATE_STEPS, GATE_WHY, LEDGER_SAID, checkWords, flagWords, gateError, standing } from '../../landing/gate-page.ts';
import type { Said } from '../../landing/gate-page.ts';
import { ActionButtons } from '../../components/app/ActionButtons.tsx';

export type Step = 'create' | 'sign' | 'ledger';

export interface GateViewProps {
  /** undefined until the page has read where it is open; `rpId` is undefined where passkeys are switched off */
  readonly where: { readonly host: string; readonly rpId: string | undefined } | undefined;
  readonly api: boolean;
  readonly busy: Step | undefined;
  readonly created: { readonly credentialId: string; readonly publicKey: string; readonly address: string } | undefined;
  readonly signed: { readonly verified: boolean; readonly detail: string; readonly flags: { up: boolean; uv: boolean; be: boolean; bs: boolean } } | undefined;
  readonly ledger: { readonly ok: boolean; readonly text: string } | undefined;
  readonly problem: Said | undefined;
  readonly lastStep: Step | undefined;
  readonly line: string;
  readonly copyNote: string;
  readonly onCreate: () => void;
  readonly onSign: () => void;
  readonly onProbe: () => void;
  readonly onCopy: () => void;
}

/** What /passkey-check shows, from its state alone (no browser calls): the client below feeds it, and the review fixtures can too. */
export function GateView({ where, api, busy, created, signed, ledger, problem, lastStep, line, copyNote, onCreate, onSign, onProbe, onCopy }: GateViewProps) {
  const rpId = where?.rpId;
  const failed = signed !== undefined && !signed.verified ? signed.detail.replace(/^failed: /, '').split(', ') : [];
  const now = standing({
    host: where === undefined ? undefined : { allowed: where.rpId !== undefined, name: where.host },
    api,
    busy,
    created: created !== undefined,
    signed: signed === undefined ? undefined : { verified: signed.verified, failed: checkWords(failed) },
    problem,
  });

  const off = rpId === undefined;
  const wait = busy !== undefined ? GATE_WHY.busy : undefined;
  const blockedCreate = off || !api ? 'Not available on this page or in this browser, see the sentence at the top.' : wait;
  const blockedSign = off || !api ? 'Not available on this page or in this browser, see the sentence at the top.' : (wait ?? (created === undefined ? GATE_WHY.needCreate : undefined));
  const stepProblem = (which: 'create' | 'sign' | 'ledger') => (problem !== undefined && lastStep === which ? problem : undefined);

  return (
    <>
      <div className="ap-summary">
        <Verdict tone={now.tone} tight>
          {now.headline}
        </Verdict>
        <p className="ap-next">
          {now.next}
          {now.link !== undefined && (
            <>
              {' '}
              <a href={now.link.href}>{now.link.label}</a>.
            </>
          )}
        </p>
      </div>

      {where !== undefined && off && (
        <Notice tone="readonly">
          <p>{GATE_PAGE.host(where.host)}</p>
        </Notice>
      )}

      <Section {...GATE_STEPS.create}>
        <p className="ap-sub-text">
          Passkey domain: <code>{rpId ?? 'none on this page'}</code>. A passkey only works on the address it was made for.
        </p>
        <ActionButtons specs={[{ key: 'create', label: GATE_STEPS.create.button, onClick: onCreate, primary: true, ...(blockedCreate !== undefined ? { blocked: blockedCreate } : {}) }]} />
        <StepProblem said={stepProblem('create')} />
        {created !== undefined && (
          <>
            <p className="ap-status ap-status-done">The passkey was made on this device.</p>
            <details className="ap-details">
              <summary>What was made, in full</summary>
              <Facts
                rows={[
                  { label: 'Credential id', value: created.credentialId, mono: true },
                  { label: 'Public key (65 bytes)', value: created.publicKey, mono: true },
                  { label: 'Wallet address it would give', value: created.address, mono: true },
                ]}
              />
            </details>
          </>
        )}
      </Section>

      <Section {...GATE_STEPS.sign}>
        <ActionButtons specs={[{ key: 'sign', label: GATE_STEPS.sign.button, onClick: onSign, primary: created !== undefined, ...(blockedSign !== undefined ? { blocked: blockedSign } : {}) }]} />
        <StepProblem said={stepProblem('sign')} />
        {signed !== undefined && (
          <>
            <p className={signed.verified ? 'ap-status ap-status-done' : 'ap-status ap-status-failed'} role={signed.verified ? 'status' : 'alert'}>
              {signed.verified ? 'Checked in this browser: the signature is valid, and every other check passed.' : `The signature did not pass. What failed: ${checkWords(failed).join(', ')}.`}
            </p>
            <Facts rows={flagWords(signed.flags).map((f) => ({ label: f.label, value: f.value }))} />
          </>
        )}
      </Section>

      <Section {...GATE_STEPS.ledger}>
        <ActionButtons specs={[{ key: 'ledger', label: GATE_STEPS.ledger.button, onClick: onProbe, ...(wait !== undefined ? { blocked: wait } : {}) }]} />
        <StepProblem said={ledger !== undefined && !ledger.ok ? gateError(undefined, 'ledger') : undefined} />
        {ledger !== undefined && ledger.ok && <p className="ap-status ap-status-done">{LEDGER_SAID.ok(ledger.text.replace('ledger ', ''))}</p>}
      </Section>

      <Section {...GATE_STEPS.line}>
        <textarea className="ap-lineout" readOnly value={line} rows={4} aria-label="Result line" onFocus={(event) => event.currentTarget.select()} />
        <ActionButtons
          specs={[
            {
              key: 'copy',
              label: GATE_STEPS.line.copy,
              onClick: onCopy,
            },
          ]}
        />
        {copyNote !== '' && (
          <p className="ap-status" role="status">
            {copyNote}
          </p>
        )}
      </Section>
    </>
  );
}

function StepProblem({ said }: { said: Said | undefined }) {
  if (said === undefined) return null;
  return (
    <div className="ap-status ap-status-failed" role="alert">
      <p>{said.text}</p>
      <p>{said.next}</p>
    </div>
  );
}
