import { isExternal, parseInline } from '../../docs/inline.ts';

/** A text with the docs' small markup (code, bold, links) as elements. A link to another site is a plain link with rel noopener noreferrer. */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((token, i) => {
        if (token.kind === 'code') return <code key={i}>{token.text}</code>;
        if (token.kind === 'strong') return <strong key={i}>{token.text}</strong>;
        if (token.kind === 'link')
          return isExternal(token.href) ? (
            <a key={i} href={token.href} rel="noopener noreferrer" target="_blank">
              {token.text}
            </a>
          ) : (
            <a key={i} href={token.href}>
              {token.text}
            </a>
          );
        return <span key={i}>{token.text}</span>;
      })}
    </>
  );
}
