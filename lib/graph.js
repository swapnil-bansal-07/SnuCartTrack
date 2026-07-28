import {
  projector, haversine, bearing, bearingGap, closestOnSegment,
  polylineMeasure, alongPolyline, clamp
} from './geo.js';

// Cost model. Everything is in seconds so A* optimises journey time, not
// distance -- on a campus the ring road is genuinely faster than cutting
// through the service lanes even though it is longer.
export const COST = {
  // Seconds added for a turn, scaled by how sharp it is. A 90-degree turn in
  // a golf cart really does cost 3-4 seconds of deceleration + acceleration.
  TURN_PENALTY_PER_90DEG: 4.0,
  // A U-turn is expensive and, on most campus roads, socially impossible.
  U_TURN_PENALTY: 22.0,
  // Below this speed a cart is considered stationary and free to turn around.
  U_TURN_FREE_BELOW_MPS: 0.9,
  DEFAULT_SPEED_KPH: 16,
  MAX_SPEED_KPH: 25
};

const QUANT = 1e5; // ~1.1 m node snapping. Enough to weld shared OSM vertices.

function nodeKey(lng, lat) {
  return `${Math.round(lng * QUANT)}:${Math.round(lat * QUANT)}`;
}

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(item) {
    const a = this.a;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Build a routable graph from an array of ways:
 *   { id, name, speedKph, coords: [[lng,lat], ...] }
 *
 * Ways are split at every vertex shared by two or more ways (a junction), so
 * edges run junction-to-junction and turn penalties can be applied correctly.
 */
export function buildGraph(ways) {
  const useCount = new Map();
  for (const w of ways) {
    for (let i = 0; i < w.coords.length; i++) {
      const k = nodeKey(w.coords[i][0], w.coords[i][1]);
      // Endpoints always count as junctions so ways never get merged silently.
      const bump = i === 0 || i === w.coords.length - 1 ? 2 : 1;
      useCount.set(k, (useCount.get(k) || 0) + bump);
    }
  }

  const nodes = new Map();
  const edges = [];
  const adj = new Map();

  const nodeId = (lng, lat) => {
    const k = nodeKey(lng, lat);
    if (!nodes.has(k)) nodes.set(k, { key: k, lng, lat });
    return k;
  };
  const link = (n, entry) => {
    if (!adj.has(n)) adj.set(n, []);
    adj.get(n).push(entry);
  };

  for (const w of ways) {
    const speed = clamp(w.speedKph || COST.DEFAULT_SPEED_KPH, 6, COST.MAX_SPEED_KPH) / 3.6;
    let piece = [w.coords[0]];
    for (let i = 1; i < w.coords.length; i++) {
      piece.push(w.coords[i]);
      const k = nodeKey(w.coords[i][0], w.coords[i][1]);
      const isJunction = (useCount.get(k) || 0) >= 2;
      if (isJunction || i === w.coords.length - 1) {
        if (piece.length >= 2) {
          const a = piece[0], b = piece[piece.length - 1];
          if (nodeKey(a[0], a[1]) !== nodeKey(b[0], b[1])) {
            const { cum, total } = polylineMeasure(piece);
            if (total > 0.5) {
              const idx = edges.length;
              const from = nodeId(a[0], a[1]);
              const to = nodeId(b[0], b[1]);
              edges.push({
                idx, wayId: w.id, name: w.name || 'Campus road',
                from, to, coords: piece, cum, length: total, speed,
                time: total / speed,
                headOut: bearing(piece[0][0], piece[0][1], piece[1][0], piece[1][1]),
                headIn: bearing(
                  piece[piece.length - 2][0], piece[piece.length - 2][1],
                  piece[piece.length - 1][0], piece[piece.length - 1][1]
                )
              });
              link(from, { edge: idx, dir: 1, to });
              link(to, { edge: idx, dir: -1, to: from });
            }
          }
        }
        piece = [w.coords[i]];
      }
    }
  }

  // Bounding boxes for cheap snap pre-filtering.
  for (const e of edges) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of e.coords) {
      if (c[0] < minX) minX = c[0];
      if (c[0] > maxX) maxX = c[0];
      if (c[1] < minY) minY = c[1];
      if (c[1] > maxY) maxY = c[1];
    }
    e.bbox = [minX, minY, maxX, maxY];
  }

  const anchor = edges.length ? edges[0].coords[0] : [77.569, 28.5233];
  return {
    nodes, edges, adj,
    proj: projector(anchor[1], anchor[0]),
    stats: { ways: ways.length, edges: edges.length, nodes: nodes.size }
  };
}

/** Heading of an edge at parameter t (metres along), respecting direction. */
export function headingOnEdge(edge, dist, dir = 1) {
  const p = alongPolyline(edge.coords, edge.cum, clamp(dist, 0, edge.length));
  return dir === 1 ? p.heading : (p.heading + 180) % 360;
}

/**
 * Snap a GPS fix onto the network.
 *
 * `heading` gates candidate edges: two parallel campus lanes 12 m apart are
 * indistinguishable by distance alone under 8 m GPS error, but a cart moving
 * north is on the northbound one. Pure nearest-edge snapping is the classic
 * failure mode here and is explicitly rejected.
 *
 * Returns { edge, dist, lng, lat, offset, heading, score } or null.
 */
export function snap(graph, lng, lat, heading = null, opts = {}) {
  const maxOffset = opts.maxOffset ?? 45;
  const { fwd } = graph.proj;
  const [px, py] = fwd(lng, lat);
  const pad = maxOffset / 100000; // generous degrees pad for the bbox filter
  let best = null;

  for (const e of graph.edges) {
    if (lng < e.bbox[0] - pad || lng > e.bbox[2] + pad) continue;
    if (lat < e.bbox[1] - pad || lat > e.bbox[3] + pad) continue;
    for (let i = 1; i < e.coords.length; i++) {
      const [ax, ay] = fwd(e.coords[i - 1][0], e.coords[i - 1][1]);
      const [bx, by] = fwd(e.coords[i][0], e.coords[i][1]);
      const r = closestOnSegment(px, py, ax, ay, bx, by);
      const offset = Math.sqrt(r.d2);
      if (offset > maxOffset) continue;

      const segLen = e.cum[i] - e.cum[i - 1];
      const dist = e.cum[i - 1] + r.t * segLen;
      const segHeading = bearing(
        e.coords[i - 1][0], e.coords[i - 1][1], e.coords[i][0], e.coords[i][1]
      );

      // Cost = lateral error + heading disagreement, in comparable units.
      // 90 degrees of disagreement is worth ~20 m of lateral error.
      let score = offset;
      let dir = 1;
      if (heading != null) {
        const fwdGap = bearingGap(heading, segHeading);
        const revGap = bearingGap(heading, (segHeading + 180) % 360);
        const gap = Math.min(fwdGap, revGap);
        dir = fwdGap <= revGap ? 1 : -1;
        score += (gap / 90) * 20;
      }
      if (!best || score < best.score) {
        const inv = graph.proj.inv(r.x, r.y);
        best = {
          edge: e, dist, lng: inv[0], lat: inv[1],
          offset, dir, heading: dir === 1 ? segHeading : (segHeading + 180) % 360,
          score
        };
      }
    }
  }
  return best;
}

function turnCost(inHeading, outHeading) {
  const gap = bearingGap(inHeading, outHeading);
  if (gap > 150) return COST.U_TURN_PENALTY;
  return (gap / 90) * COST.TURN_PENALTY_PER_90DEG;
}

/**
 * Time-optimal route between two snapped positions.
 *
 * from: { edge, dist, heading?, speed? }   to: { edge, dist }
 * Returns { coords, distance, duration, turns } or null if disconnected.
 */
export function route(graph, from, to, opts = {}) {
  const allowUTurn = (from.speed ?? 0) < COST.U_TURN_FREE_BELOW_MPS || opts.allowUTurn;
  const maxSpeed = COST.MAX_SPEED_KPH / 3.6;

  // Same edge, and the target is ahead of us: no search needed.
  if (from.edge.idx === to.edge.idx) {
    const ahead = to.dist >= from.dist;
    const dirOk = from.heading == null
      || (ahead ? bearingGap(from.heading, headingOnEdge(from.edge, from.dist, 1)) < 90
                : bearingGap(from.heading, headingOnEdge(from.edge, from.dist, -1)) < 90);
    if (dirOk || allowUTurn) {
      const lo = Math.min(from.dist, to.dist);
      const hi = Math.max(from.dist, to.dist);
      const coords = sliceEdge(from.edge, lo, hi, ahead);
      const distance = hi - lo;
      const duration = distance / from.edge.speed + (dirOk ? 0 : COST.U_TURN_PENALTY);
      return { coords, distance, duration, turns: dirOk ? 0 : 1 };
    }
  }

  const targets = new Map(); // nodeKey -> extra seconds to reach `to`
  targets.set(to.edge.from, to.dist / to.edge.speed);
  targets.set(to.edge.to, (to.edge.length - to.dist) / to.edge.speed);

  const goalNode = graph.nodes.get(to.edge.from) || graph.nodes.get(to.edge.to);
  const h = (nk) => {
    const n = graph.nodes.get(nk);
    if (!n || !goalNode) return 0;
    return haversine(n.lng, n.lat, goalNode.lng, goalNode.lat) / maxSpeed;
  };

  const open = new Heap();
  const seen = new Map(); // stateKey -> g
  const parent = new Map();

  const seed = (nodeKey_, gCost, viaEdge, viaDir, headIn) => {
    const key = `${nodeKey_}|${viaEdge}:${viaDir}`;
    if (seen.has(key) && seen.get(key) <= gCost) return;
    seen.set(key, gCost);
    parent.set(key, { edge: viaEdge, dir: viaDir, prev: null, node: nodeKey_, headIn });
    open.push({ key, node: nodeKey_, g: gCost, f: gCost + h(nodeKey_), headIn, edge: viaEdge, dir: viaDir });
  };

  // Two ways off the current edge: forward to its end, or back to its start.
  const fwdHead = headingOnEdge(from.edge, from.dist, 1);
  const revHead = headingOnEdge(from.edge, from.dist, -1);
  const fwdPenalty = from.heading == null ? 0
    : bearingGap(from.heading, fwdHead) > 120 && !allowUTurn ? COST.U_TURN_PENALTY : 0;
  const revPenalty = from.heading == null ? 0
    : bearingGap(from.heading, revHead) > 120 && !allowUTurn ? COST.U_TURN_PENALTY : 0;

  seed(from.edge.to, (from.edge.length - from.dist) / from.edge.speed + fwdPenalty, from.edge.idx, 1, from.edge.headIn);
  seed(from.edge.from, from.dist / from.edge.speed + revPenalty, from.edge.idx, -1, (from.edge.headOut + 180) % 360);

  let goal = null;
  let guard = 0;
  while (open.size && guard++ < 20000) {
    const cur = open.pop();
    if (seen.get(cur.key) < cur.g) continue;

    if (targets.has(cur.node)) {
      const total = cur.g + targets.get(cur.node);
      if (!goal || total < goal.total) goal = { total, state: cur.key, node: cur.node };
      // Keep searching briefly: the other end of the target edge may be better.
      if (goal && cur.g > goal.total) break;
    }

    const out = graph.adj.get(cur.node) || [];
    for (const nb of out) {
      if (nb.edge === cur.edge) continue; // never immediately re-traverse
      const e = graph.edges[nb.edge];
      const outHeading = nb.dir === 1 ? e.headOut : (e.headIn + 180) % 360;
      const g = cur.g + e.time + turnCost(cur.headIn, outHeading);
      const key = `${nb.to}|${nb.edge}:${nb.dir}`;
      if (seen.has(key) && seen.get(key) <= g) continue;
      seen.set(key, g);
      parent.set(key, {
        edge: nb.edge, dir: nb.dir, prev: cur.key, node: nb.to,
        headIn: nb.dir === 1 ? e.headIn : (e.headOut + 180) % 360
      });
      open.push({
        key, node: nb.to, g, f: g + h(nb.to),
        headIn: nb.dir === 1 ? e.headIn : (e.headOut + 180) % 360,
        edge: nb.edge, dir: nb.dir
      });
    }
  }

  if (!goal) return null;

  // Walk the parent chain back to the origin.
  const chain = [];
  let k = goal.state;
  while (k) {
    const p = parent.get(k);
    if (!p) break;
    chain.push(p);
    k = p.prev;
  }
  chain.reverse();

  const coords = [];
  let distance = 0;
  const first = chain[0];
  if (first) {
    const seg = first.dir === 1
      ? sliceEdge(from.edge, from.dist, from.edge.length, true)
      : sliceEdge(from.edge, 0, from.dist, false);
    pushCoords(coords, seg);
    distance += first.dir === 1 ? from.edge.length - from.dist : from.dist;
  }
  for (let i = 1; i < chain.length; i++) {
    const e = graph.edges[chain[i].edge];
    const seg = chain[i].dir === 1 ? e.coords : [...e.coords].reverse();
    pushCoords(coords, seg);
    distance += e.length;
  }
  // Final partial edge into the destination.
  const endNode = goal.node;
  if (endNode === to.edge.from) {
    pushCoords(coords, sliceEdge(to.edge, 0, to.dist, true));
    distance += to.dist;
  } else {
    pushCoords(coords, sliceEdge(to.edge, to.dist, to.edge.length, false));
    distance += to.edge.length - to.dist;
  }

  return { coords, distance, duration: goal.total, turns: Math.max(0, chain.length - 1) };
}

function pushCoords(out, seg) {
  for (const c of seg) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - c[0]) < 1e-9 && Math.abs(last[1] - c[1]) < 1e-9) continue;
    out.push(c);
  }
}

/** Geometry of an edge between two along-distances, optionally reversed. */
function sliceEdge(edge, lo, hi, forward) {
  const a = alongPolyline(edge.coords, edge.cum, lo);
  const b = alongPolyline(edge.coords, edge.cum, hi);
  const mid = [];
  for (let i = a.index; i < b.index; i++) mid.push(edge.coords[i]);
  const seg = [[a.lng, a.lat], ...mid, [b.lng, b.lat]];
  return forward ? seg : seg.reverse();
}
