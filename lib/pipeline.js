import { getNetwork } from './network.js';
import { CAMPUS, CAMPUS_BOUNDARY } from './campus.js';
import { getLive, getHistory, DURABLE } from './store.js';
import { simulateFleet } from './sim.js';
import { snap } from './graph.js';
import { matchLoop, etaTable, ETA } from './eta.js';
import { alongPolyline, polylineSlice, round6, clamp } from './geo.js';

// One pipeline for every cart, real or synthetic:
//   raw fix -> snap to road -> match to service loop -> classify state
//           -> project the next 260 m of path -> ETA table
//
// The projected path is what makes 2-second polling feel like a live stream:
// the browser advances each cart along its own path polyline at 60 fps and
// the network only has to correct the drift.

const PATH_SPAN_METRES = 260;

/** Cyclic slice of a closed loop, so a cart near the seam still gets a path. */
function loopSlice(loop, dist, span) {
  const total = loop.total;
  const d = ((dist % total) + total) % total;
  if (d + span <= total) return polylineSlice(loop.coords, loop.cum, d, span);
  const head = polylineSlice(loop.coords, loop.cum, d, total - d);
  const tail = polylineSlice(loop.coords, loop.cum, 0, span - (total - d));
  return head.concat(tail.slice(1));
}

function classify(fix, ageMs) {
  if (fix.offService || fix.deviceState === 'depot' || fix.deviceState === 'charging') return 'depot';
  if (ageMs > ETA.OFFLINE_AFTER_MS) return 'offline';
  if ((fix.speed || 0) > 0.9) return 'moving';
  if (fix.deviceState === 'dwell') return 'dwell';
  return 'idle';
}

function processCart(net, fix, now, hist = []) {
  const ageMs = Math.max(0, now - fix.ts);
  const state = classify(fix, ageMs);

  const sn = snap(net.graph, fix.lng, fix.lat, fix.heading, { maxOffset: 45 });
  const lng = sn ? sn.lng : fix.lng;
  const lat = sn ? sn.lat : fix.lat;
  const heading = fix.heading ?? sn?.heading ?? 0;

  let effectiveHeading = fix.heading ?? null;
  if ((effectiveHeading == null || state !== 'moving') && Array.isArray(hist)) {
    for (const h of hist) {
      if (h && h.heading != null && (h.speed || 0) > 0.5) {
        effectiveHeading = h.heading;
        break;
      }
    }
  }

  // A device that declares its service loop is believed; only an unlabelled
  // device gets matched against every loop. Matching a labelled cart to the
  // nearest loop is how you end up reporting a Residence cart's position
  // against the Academic loop's stop order and emitting negative ETAs.
  const declared = fix.loopId ? net.loops.find((l) => l.id === fix.loopId) : null;
  const match = matchLoop(
    net, lng, lat,
    state === 'moving' ? heading : (effectiveHeading ?? null),
    declared ? declared.id : null
  );
  const loop = declared || match?.loop || null;
  const distAlong = declared
    ? (fix.distAlong ?? match?.distAlong ?? null)
    : (match?.distAlong ?? null);

  let path = null;
  let nextStop = fix.nextStop ?? null;
  let stopsAhead = [];

  if (loop && distAlong != null) {
    const inactive = state === 'offline' || state === 'depot';
    path = inactive ? null : loopSlice(loop, distAlong, PATH_SPAN_METRES);
    const total = loop.total;
    stopsAhead = loop.stopAt
      .map((s) => ({ id: s.id, name: s.name, rel: ((s.dist - distAlong + total) % total) }))
      .sort((a, b) => a.rel - b.rel);
    if (!nextStop) nextStop = stopsAhead.find((s) => s.rel > 8)?.id ?? stopsAhead[0]?.id;
  }

  return {
    id: fix.id,
    label: fix.label || fix.id,
    lat: round6(lat),
    lng: round6(lng),
    heading: Math.round(heading * 10) / 10,
    speed: Math.round((fix.speed || 0) * 100) / 100,
    accuracy: Math.round((fix.accuracy ?? 12) * 10) / 10,
    snapOffset: sn ? Math.round(sn.offset * 10) / 10 : null,
    state,
    ageMs,
    battery: fix.battery == null ? null : Math.round(fix.battery * 100) / 100,
    ts: fix.ts,
    loopId: loop?.id ?? null,
    loopName: loop?.name ?? null,
    loopColor: loop?.color ?? null,
    distAlong: distAlong == null ? null : Math.round(distAlong * 10) / 10,
    matchOffset: match ? Math.round(match.offset * 10) / 10 : null,
    confidence: match ? (match.confidence ?? 1.0) : 1.0,
    nextStop,
    atStop: fix.atStop ?? null,
    path,
    synthetic: Boolean(fix.synthetic),
    verified: Boolean(fix.verified),
    offService: Boolean(fix.offService),
    // Attached for the ETA engine, stripped before serialisation.
    _loop: loop,
    _snap: sn
  };
}

export async function buildSnapshot(now = Date.now()) {
  const net = await getNetwork();
  const live = await getLive(10 * 60 * 1000);
  const liveIds = new Set(Object.keys(live));
  const synthetic = simulateFleet(net, now, liveIds);

  const raw = [...Object.values(live), ...synthetic];
  const carts = await Promise.all(raw.map(async (fix) => {
    let hist = [];
    if (!fix.synthetic) {
      try { hist = await getHistory(fix.id, 15); } catch { /* ignore */ }
    }
    return processCart(net, fix, now, hist);
  }));

  // ETA engine needs the loop and snap objects; give them, then strip.
  const forEta = carts.map((c) => ({
    ...c,
    loop: c._loop,
    snap: c._snap ? { edgeIdx: c._snap.edge.idx, dist: c._snap.dist } : null
  }));
  const etas = etaTable(net, forEta, now, 3);

  const clean = carts.map(({ _loop, _snap, ...rest }) => rest);
  clean.sort((a, b) => a.id.localeCompare(b.id));

  const liveCount = clean.filter((c) => !c.synthetic).length;

  return {
    t: now,
    mode: liveCount > 0 ? (liveCount === clean.length ? 'live' : 'mixed') : 'synthetic',
    liveCount,
    fleetSize: clean.length,
    network: { source: net.source, ...net.stats },
    durable: DURABLE,
    carts: clean,
    etas
  };
}

/** Static reference payload: fetched once and cached hard by the client. */
export async function buildReference() {
  const net = await getNetwork();
  return {
    source: net.source,
    stats: net.stats,
    stops: net.stops.map((s) => ({
      id: s.id, name: s.name, kind: s.kind, hint: s.hint,
      lat: round6(s.snapped?.lat ?? s.lat),
      lng: round6(s.snapped?.lng ?? s.lng),
      snapOffset: s.snapped ? Math.round(s.snapped.offset) : null
    })),
    loops: net.loops.map((l) => ({
      id: l.id, name: l.name, color: l.color,
      lengthMetres: Math.round(l.total),
      stops: l.stopAt.map((s) => s.id),
      stopAt: l.stopAt.map((s) => ({ id: s.id, dist: Math.round(s.dist * 10) / 10 })),
      coords: l.coords.map((c) => [round6(c[0]), round6(c[1])])
    })),
    roads: net.ways.map((w) => w.coords.map((c) => [round6(c[0]), round6(c[1])])),
    boundary: CAMPUS_BOUNDARY,
    campus: { center: CAMPUS.center, bbox: CAMPUS.bbox, zoom: CAMPUS.defaultZoom }
  };
}

export { alongPolyline, clamp };
