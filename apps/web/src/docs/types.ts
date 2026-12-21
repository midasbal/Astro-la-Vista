// The shapes of the docs. A page is plain data (no JSX), so that the tests, the search index and the pages all read the same words and the same figures.
// Inline markup in a text: `code`, **bold** and [label](href); nothing else (see inline.ts).
import type { MarkedHeading } from '../landing/trust.ts';

export type CalloutTone = 'note' | 'important' | 'warning';

export interface Stat {
  readonly label: string;
  readonly value: string;
  readonly unit?: string;
  readonly note?: string;
  readonly tone?: 'quiet' | 'alarm' | 'back' | 'none';
}

export interface Card {
  readonly title: string;
  readonly text: string;
  readonly href: string;
}

export interface RecordItem {
  readonly title: string;
  readonly tag?: string;
  readonly tone?: 'quiet' | 'alarm' | 'back' | 'none' | 'unread';
  readonly text?: string;
  readonly fields?: readonly { readonly label: string; readonly value: string }[];
}

export type DiagramId = 'mechanism' | 'alarm-map' | 'rescue-ruler' | 'rescue-outcomes' | 'fee-bars' | 'stacks' | 'mainnet-path' | 'five-steps' | 'architecture' | 'alarm-inputs' | 'sender-loop';

export type Block =
  | { readonly kind: 'p'; readonly text: string }
  | { readonly kind: 'list'; readonly items: readonly string[] }
  | { readonly kind: 'steps'; readonly items: readonly { readonly title: string; readonly text: string }[] }
  | { readonly kind: 'callout'; readonly tone: CalloutTone; readonly title: string; readonly text: string }
  | { readonly kind: 'stats'; readonly items: readonly Stat[] }
  | { readonly kind: 'code'; readonly label: string; readonly code: string }
  | { readonly kind: 'records'; readonly items: readonly RecordItem[] }
  | { readonly kind: 'cards'; readonly items: readonly Card[] }
  | { readonly kind: 'source'; readonly id: string; readonly note?: string }
  | { readonly kind: 'diagram'; readonly id: DiagramId; readonly caption: string }
  | { readonly kind: 'tracks'; readonly items: readonly { readonly title: string; readonly lead: string; readonly points: readonly { readonly title: string; readonly text: string }[] }[] };

export interface Section {
  readonly id: string;
  readonly title: string;
  readonly blocks: readonly Block[];
}

export type DocsGroup = 'user' | 'developer';

export interface DocsPage {
  readonly slug: string;
  /** the address: "/docs" for the introduction, "/docs/<slug>" for the rest */
  readonly path: string;
  readonly group: DocsGroup;
  /** the sidebar's name for the page */
  readonly nav: string;
  /** the small label above the heading */
  readonly label: string;
  readonly heading: MarkedHeading;
  readonly lead: string;
  readonly description: string;
  readonly sections: readonly Section[];
  /** slugs of the pages the cards at the end point to */
  readonly related: readonly string[];
}

/** One searchable entry: a page, or a heading of a page. */
export interface SearchEntry {
  readonly path: string;
  readonly page: string;
  readonly heading: string;
  readonly text: string;
}
