// Small helpers for the Developer Docs pages: addresses and files as links, and the numbers and lines the pages quote from the generated source (docs/dev-source.ts).
import { REPOSITORY_URL } from '../../site/chrome.ts';
import { DEV } from '../dev-source.ts';
import { xlmText } from '../figures.ts';

export const EXPLORER = 'https://stellar.expert/explorer/testnet/contract';

/** A contract address as a short link to the explorer: `CCDT…WPED`. */
export const contractLink = (id: string): string => `[${id.slice(0, 4)}…${id.slice(-4)}](${EXPLORER}/${id})`;

/** A file of the repository as a link to it. */
export const fileLink = (file: string, text: string = file): string => `[${text}](${REPOSITORY_URL}/blob/main/${file})`;

/** Lines of a file in the repository as a link, with the file's own name as its text. */
export const linesLink = (file: string, from: number, to: number = from, text?: string): string => {
  const name = text ?? `${file.split('/').pop()} ${from === to ? `line ${from}` : `lines ${from} to ${to}`}`;
  return `[${name}](${REPOSITORY_URL}/blob/main/${file}#L${from}${to === from ? '' : `-L${to}`})`;
};

/** The excerpt `id` of the generated source (throws when the page names one the generator did not make). */
export function excerpt(id: string) {
  const found = DEV.excerpts[id];
  if (found === undefined) throw new Error(`The docs have no excerpt "${id}".`);
  return found;
}

/** The link to a generated excerpt's lines. */
export const excerptLink = (id: string, text?: string): string => {
  const e = excerpt(id);
  return linesLink(e.file, e.from, e.to, text);
};

/** A named function or item of a file with its line as a link: the line is read from the excerpt that starts there. */
export const constant = (name: string) => {
  const found = DEV.constants[name];
  if (found === undefined) throw new Error(`The docs have no constant "${name}".`);
  return found;
};

/** A constant's value with thousands separated. */
export const value = (name: string): string => constant(name).value.toLocaleString('en-US');

/** A constant as a link to its line in its file. */
export const constLink = (name: string): string => linesLink(constant(name).file, constant(name).line, constant(name).line, name);

export const num = (n: number): string => n.toLocaleString('en-US');
export const DEV_LABEL = 'Developer docs';

/** Figures worked out from the generated source for the page texts (a percentage from a constant, minutes from seconds). The test lets a number of a page be one of these. */
export const DERIVED = {
  queuePercent: constant('QUEUE_LIMIT').value / 100_000,
  livenessMinutes: DEV.sender.livenessSec / 60,
  exitCeilingXlm: xlmText(DEV.ceilings.exit, true),
  afterVerdictXlm: xlmText(DEV.ceilings.exitAfterVerdict, true),
} as const;
