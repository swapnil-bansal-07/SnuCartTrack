import { buildSnapshot } from '@/lib/pipeline';
import { ok, fail, SNAPSHOT_CACHE } from '@/lib/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request) {
  const started = Date.now();
  try {
    const url = new URL(request.url);
    const snapshot = await buildSnapshot(Date.now());
    const stop = url.searchParams.get('stop');
    if (stop) snapshot.focus = { stop, etas: snapshot.etas[stop] || [] };
    snapshot.serverMs = Date.now() - started;
    return ok(snapshot, {
      cache: SNAPSHOT_CACHE,
      extra: { 'Server-Timing': `pipeline;dur=${snapshot.serverMs}` }
    });
  } catch (e) {
    return fail(503, 'snapshot_unavailable', 'Could not build a fleet snapshot', { detail: String(e?.message || e) });
  }
}
