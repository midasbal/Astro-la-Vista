import { DOCS } from '../../../docs/docs-data.ts';
import { searchIndex } from '../../../docs/registry.ts';

// The search index of the docs: built from the pages at build time (this route is static), fetched by the browser the first time the search opens, from this site only.
export const dynamic = 'force-static';

const body = JSON.stringify(searchIndex(DOCS.pages));

export function GET(): Response {
  return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' } });
}
