import { CAMPUS, LOOPS } from './campus.js';
import { haversine } from './geo.js';

export const LIMITS = {
  MAX_SPEED_MPS: 14,        // 50 km/h -- a golf cart cannot do this
  MAX_ACCURACY_M: 60,       // worse than this is not a usable fix
  MAX_CLOCK_SKEW_MS: 300000,
  GEOFENCE_MARGIN_M: 600,   // allow the approach road and the car park
  TELEPORT_MPS: 22,         // implied speed that means spoofing or multipath
  MAX_BATCH: 60
};

const CART_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/;

function num(v) {
  const n = typeof v === 'string' ? Number(v) : v;
  return Number.isFinite(n) ? n : null;
}

function insideCampus(lng, lat) {
  const { south, west, north, east } = CAMPUS.bbox;
  const m = LIMITS.GEOFENCE_MARGIN_M;
  const dLat = m / 111132;
  const dLng = m / (111412 * Math.cos(CAMPUS.center.lat * Math.PI / 180));
  return lat >= south - dLat && lat <= north + dLat && lng >= west - dLng && lng <= east + dLng;
}

/**
 * Validate one fix. Returns { ok, fix } or { ok:false, code, message }.
 * `now` is injected so this is testable and deterministic.
 */
export function validateFix(input, cartId, now) {
  if (!CART_ID.test(cartId || '')) {
    return { ok: false, code: 'bad_cart_id', message: 'cartId must be 3-24 chars, alphanumeric plus - and _' };
  }
  const lat = num(input?.lat);
  const lng = num(input?.lng ?? input?.lon);
  if (lat == null || lng == null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { ok: false, code: 'bad_coordinates', message: 'lat and lng are required and must be valid degrees' };
  }
  if (!insideCampus(lng, lat)) {
    return { ok: false, code: 'outside_geofence', message: 'Fix is outside the campus geofence and was discarded' };
  }

  let speed = num(input?.speed);
  if (speed == null || speed < 0) speed = 0;
  if (speed > LIMITS.MAX_SPEED_MPS) {
    return { ok: false, code: 'implausible_speed', message: `speed above ${LIMITS.MAX_SPEED_MPS} m/s is rejected` };
  }

  let accuracy = num(input?.accuracy);
  if (accuracy == null || accuracy < 0) accuracy = 12;
  if (accuracy > LIMITS.MAX_ACCURACY_M) {
    return { ok: false, code: 'poor_accuracy', message: `accuracy worse than ${LIMITS.MAX_ACCURACY_M} m is not usable` };
  }

  let heading = num(input?.heading);
  if (heading != null) heading = ((heading % 360) + 360) % 360;

  let ts = num(input?.ts) ?? now;
  if (ts < 1e12) ts *= 1000; // tolerate seconds-precision devices
  if (Math.abs(ts - now) > LIMITS.MAX_CLOCK_SKEW_MS) {
    return { ok: false, code: 'clock_skew', message: 'ts differs from server time by more than 5 minutes' };
  }
  ts = Math.min(ts, now); // never accept a fix from the future

  let battery = num(input?.battery);
  if (battery != null) {
    if (battery > 1) battery = battery / 100;
    battery = Math.max(0, Math.min(1, battery));
  }

  const deviceState = ['moving', 'dwell', 'idle', 'depot', 'charging'].includes(input?.deviceState)
    ? input.deviceState
    : speed > 0.9 ? 'moving' : 'idle';

  const validLoopIds = new Set(LOOPS.map(l => l.id));
  let loopId = input?.loopId ? String(input.loopId).trim().toLowerCase() : null;
  if (loopId && !validLoopIds.has(loopId)) loopId = null;

  return {
    ok: true,
    fix: {
      id: cartId, label: input?.label || cartId,
      lat, lng, heading, speed, accuracy, ts,
      battery: battery ?? null,
      deviceState,
      loopId: loopId ?? null,
      synthetic: false
    }
  };
}

/** Reject fixes that imply teleportation from the previous known position. */
export function plausibleAgainst(prev, fix) {
  if (!prev) return { ok: true };
  const dt = Math.max(1, (fix.ts - prev.ts) / 1000);
  if (dt <= 0) return { ok: true };
  const d = haversine(prev.lng, prev.lat, fix.lng, fix.lat);
  const implied = d / dt;
  // Allow generous slack for the first fix after a gap, where the cart really
  // could have moved a long way.
  const allowance = dt > 60 ? LIMITS.TELEPORT_MPS * 2 : LIMITS.TELEPORT_MPS;
  if (implied > allowance) {
    return { ok: false, code: 'implausible_jump', message: `implied speed ${implied.toFixed(1)} m/s from previous fix` };
  }
  return { ok: true };
}

// --- Device authentication -------------------------------------------------
// DEVICE_KEYS: JSON object, e.g. {"SNU-01":"k_live_...","SNU-02":"..."}
// INGEST_KEY:  single shared key, acceptable for a pilot fleet.

let keyMap = null;
function keys() {
  if (keyMap) return keyMap;
  keyMap = {};
  try {
    if (process.env.DEVICE_KEYS) keyMap = JSON.parse(process.env.DEVICE_KEYS);
  } catch { keyMap = {}; }
  return keyMap;
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function authConfigured() {
  return Boolean(process.env.INGEST_KEY || process.env.DEVICE_KEYS);
}

export function authenticate(cartId, presented) {
  if (!authConfigured()) {
    return { ok: true, verified: false, reason: 'no_keys_configured' };
  }
  const perDevice = keys()[cartId];
  if (perDevice && constantTimeEqual(perDevice, presented || '')) return { ok: true, verified: true };
  if (process.env.INGEST_KEY && constantTimeEqual(process.env.INGEST_KEY, presented || '')) {
    return { ok: true, verified: true };
  }
  return { ok: false, verified: false };
}

// --- Rate limiting ---------------------------------------------------------
// Token bucket, per key. Per-instance only, which is stated in /api/health.
// A real fleet of 8-30 carts never approaches these numbers; the limit exists
// to stop a looping device or a curious student from flooding ingest.

const buckets = new Map();

export function rateLimit(key, ratePerSec = 4, burst = 20) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b) {
    b = { tokens: burst, last: now };
    if (buckets.size >= 5000) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }
  } else {
    buckets.delete(key);
  }
  b.tokens = Math.min(burst, b.tokens + ((now - b.last) / 1000) * ratePerSec);
  b.last = now;
  buckets.set(key, b);
  if (b.tokens < 1) {
    return { ok: false, retryAfter: Math.ceil((1 - b.tokens) / ratePerSec) };
  }
  b.tokens -= 1;
  return { ok: true, remaining: Math.floor(b.tokens) };
}
