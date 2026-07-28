import { authenticate, rateLimit } from '@/lib/validate';
import { getLive, putFix } from '@/lib/store';
import { ok, fail } from '@/lib/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/heartbeat  { "cartId":"SNU-01", "battery":0.74, "deviceState":"idle" }
 *
 * A parked cart should not burn battery sending identical positions every
 * second. It sends a heartbeat instead: same liveness signal, a fraction of
 * the bytes, and the map keeps showing it as present rather than offline.
 */
export async function POST(request) {
  const now = Date.now();
  let body;
  try { body = await request.json(); } catch { return fail(400, 'bad_json', 'Request body must be JSON'); }

  const cartId = String(body?.cartId || body?.id || '').trim();
  if (!cartId) return fail(400, 'missing_cart_id', 'cartId is required');

  const limited = rateLimit(`hb:${cartId}`, 1, 8);
  if (!limited.ok) return fail(429, 'rate_limited', 'Heartbeat too frequent', { retryAfterSeconds: limited.retryAfter });

  const auth = authenticate(cartId, request.headers.get('x-device-key') || '');
  if (!auth.ok) return fail(401, 'unauthorized', 'Missing or invalid x-device-key');

  const live = await getLive(30 * 60 * 1000);
  const prev = live[cartId];
  if (!prev) {
    return fail(409, 'no_position', 'Send at least one GPS fix before heartbeating', { cartId });
  }

  let battery = Number(body?.battery);
  if (Number.isFinite(battery)) battery = battery > 1 ? battery / 100 : battery;

  await putFix(cartId, {
    ...prev,
    ts: now,
    speed: 0,
    battery: Number.isFinite(battery) ? Math.max(0, Math.min(1, battery)) : prev.battery,
    deviceState: ['idle', 'dwell', 'depot', 'charging'].includes(body?.deviceState) ? body.deviceState : 'idle',
    verified: auth.verified
  });

  return ok({ cartId, acknowledged: now, nextHeartbeatSeconds: 15 });
}

export async function GET() {
  return fail(405, 'method_not_allowed', 'Use POST to send a heartbeat');
}
