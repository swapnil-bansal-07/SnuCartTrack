import { CAMPUS, SEED_ROADS, STOPS, LOOPS, STOP_INDEX } from './campus.js';
import { buildGraph, snap, route } from './graph.js';
import { polylineMeasure } from './geo.js';
import BAKED from './generated/roads.json' with { type: 'json' };

// Highway classes a golf cart can actually drive. Footways, steps and
// cycleways are deliberately excluded -- routing a cart down a staircase is
// the kind of thing that destroys trust in an ETA on day one.
const DRIVABLE = new Set([
  'service', 'residential', 'unclassified', 'tertiary', 'tertiary_link',
  'secondary', 'secondary_link', 'primary', 'primary_link',
  'living_street', 'road', 'track', 'pedestrian'
]);

const SPEED_BY_CLASS = {
  service: 14, track: 12, pedestrian: 8, living_street: 12,
  residential: 18, unclassified: 20, road: 18,
  tertiary: 24, tertiary_link: 18, secondary: 25, secondary_link: 20,
  primary: 25, primary_link: 20
};

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

// Quality gate. Anything thinner than this is worse than the hand-authored
// fallback, so we do not use it.
const MIN_WAYS = 6;
const MIN_TOTAL_METRES = 1500;

function overpassQuery() {
  const { south, west, north, east } = CAMPUS.bbox;
  return `[out:json][timeout:25];way["highway"](${south},${west},${north},${east});out geom;`;
}

async function fetchOsmWays() {
  const body = 'data=' + encodeURIComponent(overpassQuery());
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: controller.signal,
        // Cache the upstream response at the Next data layer for 12 hours.
        next: { revalidate: 43200 }
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const json = await res.json();
      const ways = [];
      for (const el of json.elements || []) {
        if (el.type !== 'way' || !el.geometry) continue;
        const cls = el.tags?.highway;
        if (!DRIVABLE.has(cls)) continue;
        if (el.tags?.access === 'private' && cls !== 'service') continue;
        const coords = el.geometry.map((g) => [g.lon, g.lat]);
        if (coords.length < 2) continue;
        ways.push({
          id: `osm-${el.id}`,
          name: el.tags?.name || labelFor(cls),
          speedKph: SPEED_BY_CLASS[cls] || 16,
          coords
        });
      }
      const total = ways.reduce((s, w) => s + polylineMeasure(w.coords).total, 0);
      if (ways.length >= MIN_WAYS && total >= MIN_TOTAL_METRES) {
        return { ways, total, endpoint: url };
      }
    } catch {
      // Try the next mirror.
    }
  }
  return null;
}

function labelFor(cls) {
  if (cls === 'service') return 'Service road';
  if (cls === 'pedestrian') return 'Campus walkway';
  if (cls === 'living_street') return 'Campus lane';
  return 'Campus road';
}

let cached = null;
let inflight = null;
const TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Assemble the network once per server instance.
 *
 * Order of preference:
 *   1. lib/generated/roads.json -- frozen at build time, identical on every
 *      instance, zero latency. This is the production path.
 *   2. A live Overpass query -- only if the build-time import produced
 *      nothing, so a bad build day still self-repairs.
 *   3. SEED_ROADS -- always works, never blocks a deploy.
 */
export async function getNetwork() {
  if (cached && Date.now() - cached.builtAt < TTL_MS) return cached;
  if (inflight) return inflight;
  inflight = (async () => {
    let source = 'seed';
    let ways = SEED_ROADS;
    let endpoint = null;
    let importedAt = null;

    /*
    if (BAKED?.source === 'osm' && Array.isArray(BAKED.ways) && BAKED.ways.length >= MIN_WAYS) {
      source = 'osm';
      ways = BAKED.ways;
      endpoint = 'build-time import';
      importedAt = BAKED.fetchedAt || null;
    } else {
      try {
        const osm = await fetchOsmWays();
        if (osm) {
          source = 'osm';
          ways = osm.ways;
          endpoint = osm.endpoint;
          importedAt = new Date().toISOString();
        }
      } catch {
        // fall through to seed
      }
    }
    */

    // Exclude internal pedestrian walkways through boys' hostels (Dibang/Gir cluster)
    // so carts route along the outer perimeter road instead of cutting through service lanes.
    const EXCLUDED_WAY_IDS = new Set([
      'osm-547215916', 'osm-547215943', 'osm-547288377',
      'osm-432385377', 'osm-432385378', 'osm-423056216',
      'osm-547215900', 'osm-547215901'
    ]);
    ways = ways.filter((w) => !EXCLUDED_WAY_IDS.has(w.id));

    let graph = buildGraph(ways);
    // Guard: if the extract somehow builds a degenerate graph, drop back.
    if (graph.edges.length < 5) {
      source = 'seed';
      ways = SEED_ROADS;
      graph = buildGraph(ways);
    }

    const stops = STOPS.map((s) => {
      const sn = snap(graph, s.lng, s.lat, null, { maxOffset: 180 });
      return {
        ...s,
        snapped: sn ? { edgeIdx: sn.edge.idx, dist: sn.dist, lng: sn.lng, lat: sn.lat, offset: sn.offset } : null
      };
    });
    const stopIndex = Object.fromEntries(stops.map((s) => [s.id, s]));

    const loops = LOOPS.map((loop) => buildLoop(graph, stopIndex, loop)).filter(Boolean);

    cached = {
      source, endpoint, importedAt, ways, graph, stops, stopIndex, loops,
      builtAt: Date.now(),
      stats: { ...graph.stats, loops: loops.length }
    };
    inflight = null;
    return cached;
  })();
  return inflight;
}

/**
 * Stitch a stop sequence into a closed driving loop over the graph, recording
 * where each stop falls along it. If a leg is unroutable the loop falls back
 * to a direct connection so the service degrades rather than disappears.
 */
function buildLoop(graph, stopIndex, loop) {
  const seq = loop.stops.map((id) => stopIndex[id]).filter((s) => s && s.snapped);
  if (seq.length < 2) return null;

  const coords = [];
  const stopAt = [];
  let cursor = 0;

  for (let i = 0; i < seq.length; i++) {
    const a = seq[i];
    const b = seq[(i + 1) % seq.length];
    stopAt.push({ id: a.id, name: a.name, kind: a.kind, dist: cursor });

    const from = { edge: graph.edges[a.snapped.edgeIdx], dist: a.snapped.dist, heading: null, speed: 0 };
    const to = { edge: graph.edges[b.snapped.edgeIdx], dist: b.snapped.dist };
    const r = route(graph, from, to, { allowUTurn: true });
    const seg = r && r.coords.length >= 2
      ? r.coords
      : [[a.snapped.lng, a.snapped.lat], [b.snapped.lng, b.snapped.lat]];

    if (coords.length === 0) coords.push(seg[0]);
    for (let j = 1; j < seg.length; j++) {
      const last = coords[coords.length - 1];
      if (Math.abs(last[0] - seg[j][0]) < 1e-9 && Math.abs(last[1] - seg[j][1]) < 1e-9) continue;
      coords.push(seg[j]);
    }
    cursor = polylineMeasure(coords).total;
  }

  const { cum, total } = polylineMeasure(coords);
  if (!(total > 50)) return null;
  return { ...loop, coords, cum, total, stopAt };
}

export { STOP_INDEX };
