import { getNetwork } from '@/lib/network';
import { buildSnapshot } from '@/lib/pipeline';
import { route as findRoute, snap as snapPoint } from '@/lib/graph';
import { ok, fail, SNAPSHOT_CACHE } from '@/lib/http';
import { round6 } from '@/lib/geo';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request) {
  const url = new URL(request.url);
  const net = await getNetwork();
  const stopId = url.searchParams.get('stop');
  const cartId = url.searchParams.get('cart');
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');

  const parse = (s) => {
    const [a, b] = String(s).split(',').map(Number);
    return Number.isFinite(a) && Number.isFinite(b) ? { lng: a, lat: b } : null;
  };

  let origin = null;
  let heading = null;
  let speed = 0;

  if (cartId) {
    const snapshot = await buildSnapshot(Date.now());
    const cart = snapshot.carts.find((c) => c.id.toLowerCase() === cartId.toLowerCase());
    if (!cart) return fail(404, 'cart_not_found', `No cart with id "${cartId}"`);
    origin = { lng: cart.lng, lat: cart.lat };
    heading = cart.heading;
    speed = cart.speed;
  } else if (from) {
    origin = parse(from);
    if (!origin) return fail(400, 'bad_from', 'from must be "lng,lat"');
  } else {
    return fail(400, 'missing_origin', 'Provide either cart or from');
  }

  let target = null;
  if (stopId) {
    const stop = net.stopIndex[stopId];
    if (!stop?.snapped) return fail(404, 'stop_not_found', `No stop with id "${stopId}"`);
    target = { lng: stop.snapped.lng, lat: stop.snapped.lat };
  } else if (to) {
    target = parse(to);
    if (!target) return fail(400, 'bad_to', 'to must be "lng,lat"');
  } else {
    return fail(400, 'missing_target', 'Provide either stop or to');
  }

  const a = snapPoint(net.graph, origin.lng, origin.lat, heading, { maxOffset: 120 });
  const b = snapPoint(net.graph, target.lng, target.lat, null, { maxOffset: 180 });
  if (!a || !b) return fail(422, 'off_network', 'Origin or target could not be snapped to a campus road');

  const r = findRoute(net.graph, { edge: a.edge, dist: a.dist, heading, speed }, { edge: b.edge, dist: b.dist });
  if (!r) return fail(422, 'no_path', 'No connected path exists on the current road network');

  return ok({
    distanceMetres: Math.round(r.distance),
    driveSeconds: Math.round(r.duration),
    turns: r.turns,
    source: net.source,
    coords: r.coords.map((c) => [round6(c[0]), round6(c[1])])
  }, { cache: SNAPSHOT_CACHE });
}
