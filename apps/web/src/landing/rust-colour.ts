// A small Rust colourer for the one excerpt the landing shows ("The whole rule"). It runs on the server while the page is built, makes plain spans with
// a class, and nothing else: no library, no style attribute, nothing for the browser to run. Joined again, the pieces are exactly the text that went in (a test
// checks that for the shown lines), so the colour can never change what is read or copied.

export type Kind = 'plain' | 'keyword' | 'type' | 'string' | 'number' | 'comment';
export interface Piece {
  readonly kind: Kind;
  readonly text: string;
}

const KEYWORDS = new Set(['let', 'if', 'else', 'for', 'in', 'match', 'return', 'fn', 'pub', 'use', 'mut', 'const', 'struct', 'enum', 'impl', 'where', 'as', 'while', 'loop', 'break', 'continue']);
// The grammar: a line comment, a string, a number, a word, or one other character. Each line is coloured on its own.
const TOKEN = /\/\/.*|"(?:[^"\\]|\\.)*"|\b\d[\d_]*\b|[A-Za-z_][A-Za-z0-9_]*|[\s\S]/g;

/** The pieces of one line, neighbours of the same kind merged. A word that starts with a capital (Error, Party, Some) is a type; one in capitals (WITHDRAW) a constant, coloured the same. */
export function colourLine(line: string): Piece[] {
  const pieces: Piece[] = [];
  const push = (kind: Kind, text: string): void => {
    const last = pieces[pieces.length - 1];
    if (last !== undefined && last.kind === kind) pieces[pieces.length - 1] = { kind, text: last.text + text };
    else pieces.push({ kind, text });
  };
  for (const match of line.matchAll(TOKEN)) {
    const t = match[0];
    if (t.startsWith('//')) push('comment', t);
    else if (t.startsWith('"')) push('string', t);
    else if (/^\d/.test(t)) push('number', t);
    else if (KEYWORDS.has(t)) push('keyword', t);
    else if (/^[A-Z]/.test(t)) push('type', t);
    else push('plain', t);
  }
  return pieces;
}

/** The text a line's pieces make when joined. */
export const textOf = (pieces: readonly Piece[]): string => pieces.map((p) => p.text).join('');
