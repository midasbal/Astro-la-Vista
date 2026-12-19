import type { Verify as VerifyData } from '../landing/verify.ts';
import { indexText } from '../landing/trust.ts';

/**
 * "Check it yourself": three checks of the recorded rescue after it, each a number, a title, one line on what you will see, the hash or address it is about
 * (shortened, with the whole value in the link's address and the accessible name) and a link. Plain server markup: no script, nothing to load, nothing hidden.
 * The hashes and addresses come from the committed record (landing/verify.ts).
 */
export function Verify({ verify }: { verify: VerifyData }) {
  return (
    <section className="verify" id="check" aria-labelledby="verify-title">
      <div className="verify-inner">
        <div className="verify-head">
          <p className="verify-label">{verify.label}</p>
          <h2 id="verify-title">{verify.heading}</h2>
          <p className="verify-intro">{verify.intro}</p>
        </div>
        <ol className="verify-checks">
          {verify.checks.map((check, i) => (
            <li key={check.id} className="verify-check" data-check={check.id}>
              <span className="verify-index">{indexText(i)}</span>
              <h3>{check.title}</h3>
              <p>{check.line}</p>
              {check.code !== undefined && (
                <code className="verify-code" title={check.code.full}>
                  <span aria-hidden="true">{check.code.short}</span>
                  <span className="visually-hidden">{check.code.label}</span>
                </code>
              )}
              <a className="verify-link" href={check.link.href} {...(check.link.external ? { rel: 'noopener noreferrer', target: '_blank' } : {})}>
                {check.link.text}
                <span className="visually-hidden">{check.code !== undefined ? `, ${check.code.label}` : ''}</span>
              </a>
            </li>
          ))}
        </ol>
        <p className="verify-note">{verify.note}</p>
      </div>
    </section>
  );
}
