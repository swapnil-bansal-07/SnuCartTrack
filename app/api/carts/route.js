import { buildSnapshot } from '@/lib/pipeline';
import { ok, SNAPSHOT_CACHE } from '@/lib/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request) {
  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  const loop = url.searchParams.get('loop');
  const snap = await buildSnapshot(Date.now());
  let carts = snap.carts;
  if (state) carts = carts.filter((c) => c.state === state);
  if (loop) carts = carts.filter((c) => c.loopId === loop);
  return ok({ t: snap.t, mode: snap.mode, count: carts.length, carts }, { cache: SNAPSHOT_CACHE });
}
