// The design lab's switches: which options exist, what the address of a choice looks like, and how a query is read back.
// Everything here is plain data and pure functions, so the page can read the address on the server and the panel can rewrite it in the browser.

export interface Option {
  readonly id: string;
  readonly name: string;
  readonly note: string;
}

export const PALETTES: readonly Option[] = [
  { id: 'a', name: 'Flare', note: 'Warm black, bone paper, flare orange. The accent is the alarm.' },
  { id: 'b', name: 'Exit sign', note: 'Green-black, pale paper, exit green. The accent is the way out.' },
  { id: 'c', name: 'Starlight', note: 'Blue-black, cream paper, star gold. The accent is the signal.' },
  { id: 'd', name: 'Signal lime', note: 'Graphite, off-white, acid lime. The accent is the way out, the alarm is orange.' },
  { id: 'e', name: 'Ice', note: 'Cold ink, frost paper, pale ice. The accent is the way out, the alarm is coral.' },
  { id: 'f', name: 'Oxblood', note: 'Brown-black, linen paper, crimson. The accent is the alarm.' },
];

export const TYPES: readonly Option[] = [
  { id: 'a', name: 'Archivo Expanded', note: 'Archivo Expanded 800, Archivo, IBM Plex Mono. A heavy extended grotesk.' },
  { id: 'b', name: 'Bricolage', note: 'Bricolage Grotesque 800 with Instrument Serif italic for the accent words, Instrument Sans, JetBrains Mono.' },
  { id: 'c', name: 'Serif', note: 'Instrument Serif with its italic, Archivo, IBM Plex Mono. Editorial, one weight.' },
  { id: 'd', name: 'Syne', note: 'Syne 800 (very wide, art-gallery), Instrument Sans, Martian Mono.' },
  { id: 'e', name: 'Shoulders', note: 'Big Shoulders Display 800 in capitals (tall and narrow, like signage), Schibsted Grotesk, JetBrains Mono.' },
  { id: 'f', name: 'Anybody', note: 'Anybody 800 at 125 percent width, Schibsted Grotesk, IBM Plex Mono.' },
];

export const MARKS: readonly Option[] = [
  { id: '6', name: 'Orbit, italic la, exit line', note: 'The three details Midas asked for, all in the accent: the ring through the o, "la" in an italic serif, the line rising out of the last letter. Favicon: the orbit.' },
  { id: '7', name: 'Same, la in text colour', note: 'The same three details, but "la" in the text colour, so only the ring and the line carry the accent. Favicon: the orbit.' },
  { id: '8', name: 'Orbit and italic la', note: 'The ring and the italic accent "la", no exit line. Favicon: the orbit.' },
  { id: '9', name: 'Orbit and exit line', note: 'The ring and the exit line, "la" in the display face, no italic. Favicon: the orbit.' },
  { id: '1', name: 'Accent on la', note: 'The name in paper, "la" in the accent. Favicon: la.' },
  { id: '2', name: 'Exit line', note: 'A thin accent line rises out of the last letter and ends in one ledger square. Favicon: the A with the line.' },
  { id: '3', name: 'Ledger dot', note: 'The i of Vista loses its round dot for a square accent dot, the shape of a ledger. Favicon: that i.' },
  { id: '4', name: 'Orbit', note: 'A thin accent ring passes through the o of Astro, behind it above and in front of it below. Favicon: the o with the ring.' },
  { id: '5', name: 'Italic la', note: 'The name in the display face, "la" in an italic serif in the accent. Favicon: la.' },
];

export const MODES: readonly Option[] = [
  { id: 'dark', name: 'Dark', note: 'The main direction.' },
  { id: 'light', name: 'Light paper', note: 'To judge whether the docs could be light.' },
];

export const VIEWS: readonly Option[] = [
  { id: 'desk', name: 'Desktop', note: 'A wide frame; it narrows on a small screen.' },
  { id: 'phone', name: 'Phone', note: 'A 390 pixel frame.' },
  { id: 'both', name: 'Both', note: 'The desktop frame, then the phone frame.' },
];

export const BUTTONS: readonly Option[] = [
  { id: 'accent', name: 'Accent fill', note: 'The primary button is filled with the accent.' },
  { id: 'paper', name: 'Paper fill', note: 'The primary button is filled with the paper colour with ink text; the accent stays for meaning (alarm lines, wordmark details, the accent words).' },
];

export const READS: readonly Option[] = [
  { id: 'soft', name: 'Soft', note: 'Docs reading: body text a little dimmer than headings, larger, taller lines, a shorter measure, links without an accent underline.' },
  { id: 'std', name: 'As before', note: 'Docs reading as in the first lab: full text colour, 64 character measure, accent underline on links.' },
];

export interface LabState {
  palette: string;
  type: string;
  mark: string;
  mode: string;
  view: string;
  button: string;
  read: string;
  panel: 'open' | 'min';
}

export const DEFAULTS: LabState = { palette: 'f', type: 'f', mark: '6', mode: 'dark', view: 'desk', button: 'accent', read: 'soft', panel: 'open' };

const pick = (value: string | string[] | undefined, list: readonly Option[], fallback: string): string => {
  const v = Array.isArray(value) ? value[0] : value;
  return v !== undefined && list.some((o) => o.id === v) ? v : fallback;
};

/** The state a query asks for; anything unknown or missing falls back to the default of that switch. */
export function parseState(params: Record<string, string | string[] | undefined>): LabState {
  const panel = Array.isArray(params['panel']) ? params['panel'][0] : params['panel'];
  return {
    palette: pick(params['palette'], PALETTES, DEFAULTS.palette),
    type: pick(params['type'], TYPES, DEFAULTS.type),
    mark: pick(params['mark'], MARKS, DEFAULTS.mark),
    mode: pick(params['mode'], MODES, DEFAULTS.mode),
    view: pick(params['view'], VIEWS, DEFAULTS.view),
    button: pick(params['button'], BUTTONS, DEFAULTS.button),
    read: pick(params['read'], READS, DEFAULTS.read),
    panel: panel === 'min' ? 'min' : 'open',
  };
}

/** The query of a state: every switch is spelled out, so a copied address means the same thing tomorrow. */
export function toQuery(state: LabState): string {
  const parts = [`palette=${state.palette}`, `type=${state.type}`, `mark=${state.mark}`, `mode=${state.mode}`, `view=${state.view}`, `button=${state.button}`, `read=${state.read}`];
  if (state.panel === 'min') parts.push('panel=min');
  return parts.join('&');
}

export const labHref = (state: LabState): string => `/lab?${toQuery(state)}`;

export const find = (list: readonly Option[], id: string): Option => list.find((o) => o.id === id) ?? (list[0] as Option);
