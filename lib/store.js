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
const ROADS_DOC_KEY = 'carttrack:roads:doc';
const ROADS_VER_KEY = 'carttrack:roads:version';
const TTL_SECONDS = 900;

const REST_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';

export const DURABLE = Boolean(REST_URL && REST_TOKEN);

const mem = new Map();
const memHistory = new Map();

async function pipeline(commands, signal = null) {
  const reqOpts = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${REST_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(commands),
    cache: 'no-store'
  };
  if (signal) reqOpts.signal = signal;

  const res = await fetch(`${REST_URL}/pipeline`, reqOpts);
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

let versionCache = { ver: 0, ts: 0 };
let docCache = { doc: null, ts: 0 };
const MICRO_CACHE_TTL = 5000;

export async function getVersion() {
  if (!DURABLE) return 0;
  if (Date.now() - versionCache.ts < MICRO_CACHE_TTL) {
    return versionCache.ver;
  }
  
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
  
  try {
    const [res] = await pipeline([['GET', ROADS_VER_KEY]], controller.signal);
    clearTimeout(timer);
    const ver = res?.result == null ? 0 : parseInt(res.result, 10);
    const finalVer = isNaN(ver) ? 0 : ver;
    versionCache = { ver: finalVer, ts: Date.now() };
    return finalVer;
  } catch (e) {
    clearTimeout(timer);
    console.error('Redis getVersion failed:', e.message || e);
    versionCache = { ver: null, ts: Date.now() };
    return null; // Degrade gracefully
  }
}

export async function getOverrides() {
  if (!DURABLE) return {};
  if (Date.now() - docCache.ts < MICRO_CACHE_TTL) {
    return docCache.doc;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);

  try {
    const [res] = await pipeline([['GET', ROADS_DOC_KEY]], controller.signal);
    clearTimeout(timer);
    const doc = res?.result ? JSON.parse(res.result) : {};
    docCache = { doc, ts: Date.now() };
    return doc;
  } catch (e) {
    clearTimeout(timer);
    console.error('Redis getOverrides failed:', e.message || e);
    docCache = { doc: null, ts: Date.now() };
    return null; // Degrade gracefully
  }
}

export async function putOverrides(doc) {
  if (!DURABLE) throw new Error('Redis is required for overrides');
  
  // Write the document FIRST, then INCR the version.
  // This prevents readers from seeing a new version but fetching the old document.
  
  // We predict the new version to bake it into the doc if needed
  const currentVer = await getVersion();
  const targetVer = (currentVer === null ? 0 : currentVer) + 1;
  const finalDoc = { ...doc, version: targetVer };
  
  // 1. SET Document
  await pipeline([['SET', ROADS_DOC_KEY, JSON.stringify(finalDoc)]]);
  // 2. INCR Version
  await pipeline([['INCR', ROADS_VER_KEY]]);
  
  versionCache = { ver: targetVer, ts: Date.now() };
  docCache = { doc: finalDoc, ts: Date.now() };
  return targetVer;
}

