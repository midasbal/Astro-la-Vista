import { RULE_WORDS, buildRule } from '../landing/rule.ts';

/**
 * "The whole rule": the exit policy's own decision as real source, coloured on the server (spans with a class, no style, no library). The lines are
 * copied from the contract file and a test fails if they ever differ from it. The code box scrolls sideways inside itself when a line is wider than the
 * screen; its text is plain text, so it can be selected and copied.
 */
export function RulePanel() {
  const rule = buildRule();
  return (
    <div className="rule" id="rule" role="group" aria-labelledby="rule-title">
      <div className="rule-head">
        <p className="trust-label">{RULE_WORDS.label}</p>
        <h3 id="rule-title">{RULE_WORDS.heading}</h3>
        <p className="rule-lead">{RULE_WORDS.lead}</p>
      </div>
      <figure className="rule-code">
        <figcaption>{rule.caption}</figcaption>
        <pre tabIndex={0} aria-label={rule.label}>
          <code>
            {rule.lines.map((line) => (
              <span key={line.n} className="rl" data-n={line.n}>
                {line.pieces.map((p, i) => (p.kind === 'plain' ? p.text : <span key={i} className={`rc-${p.kind}`}>{p.text}</span>))}
                {'\n'}
              </span>
            ))}
          </code>
        </pre>
      </figure>
      <div className="rule-facts">
        <p className="rule-proofs">
          <b className="rule-count">{rule.proofs}</b> {RULE_WORDS.proofsTail}
        </p>
        <p className="rule-review">{RULE_WORDS.review}</p>
        <a className="rule-link" href={rule.href} rel="noopener noreferrer" target="_blank">
          {RULE_WORDS.link}
        </a>
      </div>
    </div>
  );
}
