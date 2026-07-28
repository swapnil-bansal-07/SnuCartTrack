import { validateFix, plausibleAgainst, authenticate, authConfigured, rateLimit, LIMITS } from '@/lib/validate';
import { putFix, getLive } from '@/lib/store';
import { ok, fail } from '@/lib/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/gps
 * Single:  { "cartId":"SNU-01", "lat":28.5233, "lng":77.5690, "speed":3.9,
 *            "heading":142, "accuracy":6, "ts":1721800000000, "battery":0.82 }
 * Batch:   { "cartId":"SNU-01", "fixes":[ {...}, {...} ] }
 *
 * Batch exists because campus dead zones are real: the device buffers to flash
 * and flushes on reconnect. Accepting a batch is the difference between a
 * usable history and a history full of holes.
 */
export async function POST(request) {
  const now = Date.now();
  let body;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'bad_json', 'Request body must be JSON');
  }

  const cartId = String(body?.cartId || body?.id || '').trim();
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';

  const ipLimit = rateLimit(`ip:${ip}`, 15, 60);
  if (!ipLimit.ok) {
    return fail(429, 'rate_limited', 'Too many requests from this IP; slow down', { retryAfterSeconds: ipLimit.retryAfter });
  }

  const limited = rateLimit(`gps:${ip}:${cartId || 'anon'}`, 4, 24);
  if (!limited.ok) {
    return fail(429, 'rate_limited', 'Too many fixes for this cart; slow down', { retryAfterSeconds: limited.retryAfter });
  }

  const presented = request.headers.get('x-device-key') || '';
  const auth = authenticate(cartId, presented);
  if (!auth.ok) return fail(401, 'unauthorized', 'Missing or invalid x-device-key');

  const fixes = Array.isArray(body?.fixes) ? body.fixes : [body];
  if (fixes.length > LIMITS.MAX_BATCH) {
    return fail(413, 'batch_too_large', `At most ${LIMITS.MAX_BATCH} fixes per request`);
  }

  const live = await getLive(10 * 60 * 1000);
  let prev = live[cartId] || null;

  const accepted = [];
  const rejected = [];

  for (const raw of fixes) {
    const v = validateFix(raw, cartId, now);
    if (!v.ok) { rejected.push({ code: v.code, message: v.message, ts: raw?.ts ?? null }); continue; }
    const p = plausibleAgainst(prev, v.fix);
    if (!p.ok) { rejected.push({ code: p.code, message: p.message, ts: v.fix.ts }); continue; }
    v.fix.verified = auth.verified;
    accepted.push(v.fix);
    prev = v.fix;
  }

  // Only the newest accepted fix becomes the live position; the rest are
  // history. Ordering is enforced here, not trusted from the device.
  accepted.sort((a, b) => a.ts - b.ts);
  for (const f of accepted) await putFix(cartId, f);

  const status = accepted.length === 0 ? 422 : rejected.length ? 207 : 202;
  return new Response(JSON.stringify({
    cartId,
    accepted: accepted.length,
    rejected: rejected.length,
    verified: auth.verified,
    authEnforced: authConfigured(),
    latest: accepted.length ? accepted[accepted.length - 1].ts : null,
    errors: rejected.slice(0, 10),
    serverTime: now
  }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export async function GET() {
  return fail(405, 'method_not_allowed', 'Use POST to submit GPS fixes');
}
