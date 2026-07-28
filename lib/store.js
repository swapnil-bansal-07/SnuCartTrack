// Live-position store.
//
// Serverless functions do not share memory, so the in-memory adapter is
// correct only for a single instance. That is fine for a pilot with one warm
// lambda and it is honest about its limits: /api/health reports
// `durable: false` so nobody ships it to 30 carts by accident.
//
// Set UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (or Vercel KV's
// KV_REST_API_URL + KV_REST_API_TOKEN) and the same code path becomes durable
// and instance-independent with no other changes.

const KEY = 'carttrack:live';
const HISTORY = 'carttrack:hist';
const TTL_SECONDS = 900;

const REST_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';

export const DURABLE = Boolean(REST_URL && REST_TOKEN);

const mem = new Map();
const memHistory = new Map();

async function pipeline(commands) {
  const res = await fetch(`${REST_URL}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${REST_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(commands),
    cache: 'no-store'
  });
  if (!res.ok) throw new Error(`redis ${res.status}`);
  return res.json();
}

/** Record a validated fix for a cart. */
export async function putFix(cartId, fix) {
  const payload = JSON.stringify(fix);
  if (!DURABLE) {
    mem.set(cartId, fix);
    const h = memHistory.get(cartId) || [];
    h.push(fix);
    while (h.length > 40) h.shift();
    memHistory.set(cartId, h);
    return;
  }
  await pipeline([
    ['HSET', KEY, cartId, payload],
    ['EXPIRE', KEY, TTL_SECONDS],
    ['LPUSH', `${HISTORY}:${cartId}`, payload],
    ['LTRIM', `${HISTORY}:${cartId}`, 0, 39],
    ['EXPIRE', `${HISTORY}:${cartId}`, TTL_SECONDS]
  ]);
}

/** All fixes newer than `maxAgeMs`, keyed by cart id. */
export async function getLive(maxAgeMs = 120000) {
  const now = Date.now();
  const out = {};
  if (!DURABLE) {
    for (const [id, fix] of mem) {
      if (now - fix.ts <= maxAgeMs) out[id] = fix;
    }
    return out;
  }
  try {
    const [res] = await pipeline([['HGETALL', KEY]]);
    const flat = res?.result || [];
    for (let i = 0; i < flat.length; i += 2) {
      try {
        const fix = JSON.parse(flat[i + 1]);
        if (now - fix.ts <= maxAgeMs) out[flat[i]] = fix;
      } catch { /* skip malformed entry */ }
    }
  } catch {
    // A Redis outage must never take the map down; fall back to synthetic.
    return {};
  }
  return out;
}

/** Recent fixes for one cart, newest first. Used for speed smoothing. */
export async function getHistory(cartId, limit = 20) {
  if (!DURABLE) return (memHistory.get(cartId) || []).slice(-limit).reverse();
  try {
    const [res] = await pipeline([['LRANGE', `${HISTORY}:${cartId}`, 0, limit - 1]]);
    return (res?.result || []).map((s) => {
      try { return JSON.parse(s); } catch { return null; }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

export async function storeHealth() {
  if (!DURABLE) return { durable: false, backend: 'memory', ok: true, note: 'Single-instance only' };
  try {
    const t0 = Date.now();
    await pipeline([['PING']]);
    return { durable: true, backend: 'redis', ok: true, latencyMs: Date.now() - t0 };
  } catch (e) {
    return { durable: true, backend: 'redis', ok: false, error: String(e.message || e) };
  }
}
