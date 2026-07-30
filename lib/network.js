import { CAMPUS, SEED_ROADS, STOPS, LOOPS, STOP_INDEX, applyOverrides } from './campus.js';
import { buildGraph, snap, route } from './graph.js';
import { polylineMeasure } from './geo.js';
import BAKED from './generated/roads.json' with { type: 'json' };
import { getVersion, getOverrides } from './store.js';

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

let baseCache = null;
let baseInflight = null;
const TTL_MS = 12 * 60 * 60 * 1000;

async function getBaseNetwork() {
  if (baseCache && Date.now() - baseCache.builtAt < TTL_MS) return baseCache;
  if (baseInflight) return baseInflight;
  baseInflight = (async () => {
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

    const EXCLUDED_WAY_IDS = new Set([
      'osm-547215916', 'osm-547215943', 'osm-547288377',
      'osm-432385377', 'osm-432385378', 'osm-423056216',
      'osm-547215900', 'osm-547215901'
    ]);
    ways = ways.filter((w) => !EXCLUDED_WAY_IDS.has(w.id));

    let graph = buildGraph(ways);
    if (graph.edges.length < 5) {
      source = 'seed';
      ways = SEED_ROADS;
    }

    baseCache = { source, endpoint, importedAt, ways, builtAt: Date.now() };
    baseInflight = null;
    return baseCache;
  })();
  return baseInflight;
}

let finalCache = null;
let finalInflight = null;

export async function getNetwork() {
  const currentVersion = await getVersion();
  
  if (currentVersion === null && finalCache) return finalCache;
  const targetVersion = currentVersion === null ? 0 : currentVersion;
  
  if (finalCache && Date.now() - finalCache.base.builtAt < TTL_MS && finalCache.version === targetVersion) {
    return finalCache;
  }
  if (finalInflight) return finalInflight;
  
  finalInflight = (async () => {
    const base = await getBaseNetwork();
    
    if (finalCache && finalCache.base.builtAt === base.builtAt && finalCache.version === targetVersion) {
      finalInflight = null;
      return finalCache;
    }

    const ov = currentVersion === null ? null : await getOverrides();
    
    // A version bump we can't fetch the document for is not a version we can build.
    if (ov === null && currentVersion !== null && finalCache) {
      finalInflight = null;
      return finalCache;
    }
    
    // If it's a cold start and ov === null, we build with no overrides but mark version as null
    const actualVersion = (currentVersion === null || ov === null) ? null : targetVersion;

    const ways = applyOverrides(base.ways, ov);
    const graph = buildGraph(ways);

    const stops = STOPS.map((s) => {
      const sn = snap(graph, s.lng, s.lat, null, { maxOffset: 180 });
      return {
        ...s,
        snapped: sn ? { edgeIdx: sn.edge.idx, dist: sn.dist, lng: sn.lng, lat: sn.lat, offset: sn.offset } : null
      };
    });
    const stopIndex = Object.fromEntries(stops.map((s) => [s.id, s]));

    const loops = LOOPS.map((loop) => buildLoop(graph, stopIndex, loop)).filter(Boolean);

    finalCache = {
      source: base.source, endpoint: base.endpoint, importedAt: base.importedAt,
      base, ways, graph, stops, stopIndex, loops,
      version: actualVersion,
      builtAt: Date.now(),
      stats: { ...graph.stats, loops: loops.length }
    };
    finalInflight = null;
    return finalCache;
  })();
  return finalInflight;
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
