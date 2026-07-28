import { buildSnapshot } from '@/lib/pipeline';
import { ok, fail, SNAPSHOT_CACHE } from '@/lib/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request) {
  const url = new URL(request.url);
  const stop = url.searchParams.get('stop');
  const limit = Math.min(10, Math.max(1, Number(url.searchParams.get('limit')) || 3));
  const snap = await buildSnapshot(Date.now());

  if (!stop) {
    const all = {};
    for (const [k, v] of Object.entries(snap.etas)) all[k] = v.slice(0, limit);
    return ok({ t: snap.t, mode: snap.mode, etas: all }, { cache: SNAPSHOT_CACHE });
  }
  if (!(stop in snap.etas)) {
    return fail(404, 'stop_not_found', `No stop with id "${stop}"`, { validStops: Object.keys(snap.etas) });
  }
  return ok({ t: snap.t, mode: snap.mode, stop, etas: snap.etas[stop].slice(0, limit) }, { cache: SNAPSHOT_CACHE });
}
