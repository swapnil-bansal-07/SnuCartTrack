import { buildReference } from '@/lib/pipeline';
import { ok, fail, REFERENCE_CACHE } from '@/lib/http';

export const runtime = 'nodejs';
// Dynamic on purpose: this must be assembled from the same in-process graph
// that /api/snapshot routes over, or the browser would draw one road network
// while carts move along another.
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return ok(await buildReference(), { cache: REFERENCE_CACHE });
  } catch (e) {
    return fail(503, 'network_unavailable', 'Road network could not be assembled', { detail: String(e?.message || e) });
  }
}
