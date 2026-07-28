export const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

export function ok(body, { cache, extra } = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      ...JSON_HEADERS,
      ...(cache ? { 'Cache-Control': cache } : { 'Cache-Control': 'no-store' }),
      ...extra
    }
  });
}

export function fail(status, code, message, extra = {}) {
  return new Response(JSON.stringify({ error: { code, message, ...extra } }), {
    status,
    headers: { ...JSON_HEADERS, 'Cache-Control': 'no-store' }
  });
}

/**
 * Snapshot cache policy. s-maxage=1 lets Vercel's edge collapse a thousand
 * simultaneous pollers into roughly one origin request per second, which is
 * the single biggest reason polling beats a socket fan-out here.
 */
export const SNAPSHOT_CACHE = 'public, s-maxage=1, stale-while-revalidate=8';
export const REFERENCE_CACHE = 'public, s-maxage=3600, stale-while-revalidate=86400';
