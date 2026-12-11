import { drip } from '../../../../server/practice';
import { handle } from '../../../../server/respond';

// A public route, no login: what it may do is limited by the chain (see packages/chain/src/practice.ts), not by this server.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  return handle(request, (body) => drip(body), true);
}
