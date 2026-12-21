// The docs as the web app serves them: built once from the committed rescue record. The record is read here and nowhere else in the docs.
import { isPublicReplay } from '@astro/chain/replay';
import published from '../replay/published.json';
import { buildDocs } from './registry.ts';

const record: unknown = published;
if (!isPublicReplay(record)) throw new Error('The committed rescue record is not a published replay, so the docs cannot be built.');
export const DOCS = buildDocs(record);
