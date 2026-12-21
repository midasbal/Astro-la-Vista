import { Inline } from './Inline.tsx';
import { DEV } from '../../docs/dev-source.ts';
import { colourLine } from '../../landing/rust-colour.ts';
import { REPOSITORY_URL } from '../../site/chrome.ts';

/** The address of lines of a file in the repository. */
export const sourceHref = (file: string, from: number, to: number): string => `${REPOSITORY_URL}/blob/main/${file}#L${from}-L${to}`;

/**
 * A code excerpt: the lines of a file as the generator (scripts/make-docs-source.ts) copied them, each with its own line number in the file, and a link to the same lines in the repository.
 * The colour is plain spans with a class, made here from the text of each line; joined again, the pieces are exactly the line.
 */
export function Source({ id, note }: { id: string; note?: string | undefined }) {
  const excerpt = DEV.excerpts[id];
  if (excerpt === undefined) throw new Error(`The docs have no excerpt "${id}".`);
  const range = excerpt.from === excerpt.to ? `line ${excerpt.from}` : `lines ${excerpt.from} to ${excerpt.to}`;
  return (
    <figure className="dc-source" data-lang={excerpt.lang}>
      <figcaption>
        <span className="dc-source-file">
          {excerpt.file}, {range}
        </span>
        <a href={sourceHref(excerpt.file, excerpt.from, excerpt.to)} rel="noopener noreferrer" target="_blank">
          Read it on GitHub
        </a>
      </figcaption>
      <pre tabIndex={0} aria-label={`Source: ${excerpt.file}, ${range}`}>
        <code>
          {excerpt.lines.map((line, i) => (
            <span className="dc-sl" data-n={excerpt.from + i} key={i}>
              {colourLine(line).map((p, j) => (p.kind === 'plain' ? p.text : <span key={j} className={`rc-${p.kind}`}>{p.text}</span>))}
              {'\n'}
            </span>
          ))}
        </code>
      </pre>
      {note !== undefined && <p className="dc-source-note"><Inline text={note} /></p>}
    </figure>
  );
}
