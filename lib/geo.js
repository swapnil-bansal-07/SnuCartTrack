// Geodesy primitives. Campus-scale (< 2 km), so an equirectangular local
// projection is accurate to well under 1 cm here and is ~40x cheaper than
// running haversine inside the routing inner loop.

export const R_EARTH = 6371008.8;
export const DEG = Math.PI / 180;

/** Metres per degree at a given latitude. */
export function scaleAt(lat) {
  const mPerDegLat = 111132.92 - 559.82 * Math.cos(2 * lat * DEG) + 1.175 * Math.cos(4 * lat * DEG);
  const mPerDegLng = 111412.84 * Math.cos(lat * DEG) - 93.5 * Math.cos(3 * lat * DEG);
  return { mPerDegLat, mPerDegLng };
}

/** Build a local ENU projector anchored at (lat0,lng0). */
export function projector(lat0, lng0) {
  const { mPerDegLat, mPerDegLng } = scaleAt(lat0);
  return {
    fwd: (lng, lat) => [(lng - lng0) * mPerDegLng, (lat - lat0) * mPerDegLat],
    inv: (x, y) => [lng0 + x / mPerDegLng, lat0 + y / mPerDegLat],
    mPerDegLat,
    mPerDegLng
  };
}

export function haversine(aLng, aLat, bLng, bLat) {
  const dLat = (bLat - aLat) * DEG;
  const dLng = (bLng - aLng) * DEG;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * DEG) * Math.cos(bLat * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial bearing a->b, degrees clockwise from true north. */
export function bearing(aLng, aLat, bLng, bLat) {
  const y = Math.sin((bLng - aLng) * DEG) * Math.cos(bLat * DEG);
  const x =
    Math.cos(aLat * DEG) * Math.sin(bLat * DEG) -
    Math.sin(aLat * DEG) * Math.cos(bLat * DEG) * Math.cos((bLng - aLng) * DEG);
  return (Math.atan2(y, x) / DEG + 360) % 360;
}

/** Smallest signed difference between two bearings, in (-180, 180]. */
export function bearingDelta(a, b) {
  let d = ((b - a + 540) % 360) - 180;
  return d;
}

/** Shortest angular distance between two bearings, 0..180. */
export function bearingGap(a, b) {
  return Math.abs(bearingDelta(a, b));
}

/**
 * Closest point on segment AB to P, all in projected metres.
 * Returns { t, x, y, d2 } where t is the clamped parameter along AB.
 */
export function closestOnSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  let t = len2 === 0 ? 0 : ((px - ax) * vx + (py - ay) * vy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + t * vx;
  const y = ay + t * vy;
  const dx = px - x;
  const dy = py - y;
  return { t, x, y, d2: dx * dx + dy * dy };
}

/** Cumulative metric lengths of a [lng,lat] polyline. */
export function polylineMeasure(coords) {
  const cum = [0];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    cum.push(total);
  }
  return { cum, total };
}

/**
 * Position at `dist` metres along a [lng,lat] polyline.
 * Returns { lng, lat, heading, index, remaining }.
 */
export function alongPolyline(coords, cum, dist) {
  const total = cum[cum.length - 1];
  const d = dist <= 0 ? 0 : dist >= total ? total : dist;
  let i = 1;
  // Linear scan is fine: campus route legs are < 60 vertices.
  while (i < cum.length - 1 && cum[i] < d) i++;
  const segLen = cum[i] - cum[i - 1] || 1;
  const f = (d - cum[i - 1]) / segLen;
  const a = coords[i - 1];
  const b = coords[i];
  return {
    lng: a[0] + (b[0] - a[0]) * f,
    lat: a[1] + (b[1] - a[1]) * f,
    heading: bearing(a[0], a[1], b[0], b[1]),
    index: i,
    remaining: total - d
  };
}

/** Slice a polyline from `dist` metres onward, capped at `span` metres. */
export function polylineSlice(coords, cum, dist, span) {
  const start = alongPolyline(coords, cum, dist);
  const out = [[round6(start.lng), round6(start.lat)]];
  const end = Math.min(cum[cum.length - 1], dist + span);
  for (let i = start.index; i < coords.length; i++) {
    if (cum[i] >= end) break;
    out.push([round6(coords[i][0]), round6(coords[i][1])]);
  }
  const tail = alongPolyline(coords, cum, end);
  out.push([round6(tail.lng), round6(tail.lat)]);
  return out;
}

export function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

export function clamp(n, lo, hi) {
  return n < lo ? lo : n > hi ? hi : n;
}

/** Deterministic hash -> [0,1). Used for reproducible GPS jitter. */
export function hash01(...parts) {
  let h = 2166136261;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000000) / 1000000;
}
