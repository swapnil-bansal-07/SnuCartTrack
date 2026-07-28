import { getNetwork } from '@/lib/network';
import { buildSnapshot } from '@/lib/pipeline';
import { storeHealth } from '@/lib/store';
import { authConfigured } from '@/lib/validate';
import { ok } from '@/lib/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const BOOT = Date.now();

export async function GET() {
  const t0 = Date.now();
  const checks = {};
  let status = 'ok';

  try {
    const net = await getNetwork();
    checks.roadNetwork = {
      ok: net.graph.edges.length >= 5,
      source: net.source,
      sourceLabel: net.source === 'osm' ? 'OpenStreetMap (live import)' : 'Built-in fallback geometry',
      ...net.stats,
      builtAt: new Date(net.builtAt).toISOString()
    };
    if (net.source !== 'osm') status = 'degraded';
  } catch (e) {
    checks.roadNetwork = { ok: false, error: String(e?.message || e) };
    status = 'down';
  }

  checks.store = await storeHealth();
  if (!checks.store.ok) status = 'degraded';

  try {
    const snap = await buildSnapshot(Date.now());
    const byState = {};
    for (const c of snap.carts) byState[c.state] = (byState[c.state] || 0) + 1;
    checks.fleet = {
      ok: snap.carts.length > 0,
      mode: snap.mode,
      fleetSize: snap.fleetSize,
      liveDevices: snap.liveCount,
      syntheticDevices: snap.fleetSize - snap.liveCount,
      byState
    };
    if (snap.mode === 'synthetic') status = status === 'ok' ? 'degraded' : status;
  } catch (e) {
    checks.fleet = { ok: false, error: String(e?.message || e) };
    status = 'down';
  }

  checks.ingest = {
    ok: true,
    deviceAuthEnforced: authConfigured(),
    note: authConfigured() ? 'x-device-key required' : 'Set INGEST_KEY or DEVICE_KEYS to require device auth'
  };

  return ok({
    status,
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || 'local',
    region: process.env.VERCEL_REGION || 'local',
    uptimeSeconds: Math.round((Date.now() - BOOT) / 1000),
    checkMs: Date.now() - t0,
    checks,
    serverTime: new Date().toISOString()
  });
}
