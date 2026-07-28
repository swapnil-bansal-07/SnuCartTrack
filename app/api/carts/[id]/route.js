import { buildSnapshot } from '@/lib/pipeline';
import { ok, fail, SNAPSHOT_CACHE } from '@/lib/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request, ctx) {
  const { id } = await ctx.params;
  const snap = await buildSnapshot(Date.now());
  const cart = snap.carts.find((c) => c.id.toLowerCase() === String(id).toLowerCase());
  if (!cart) return fail(404, 'cart_not_found', `No cart with id "${id}"`);
  const etas = Object.entries(snap.etas)
    .map(([stopId, rows]) => rows.find((r) => r.cartId === cart.id))
    .filter(Boolean)
    .sort((a, b) => a.seconds - b.seconds);
  return ok({ t: snap.t, cart, etas }, { cache: SNAPSHOT_CACHE });
}
