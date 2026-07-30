// Campus reference data for Shiv Nadar University, Chithera / Dadri,
// Gautam Buddha Nagar, UP. Campus anchor taken from the OSM way for the
// university (28.5233 N, 77.5690 E), 286-acre site.
//
// TWO SOURCES OF TRUTH, deliberately:
//   1. ROAD GEOMETRY comes from OpenStreetMap at runtime (lib/osm.js). Real
//      surveyed asphalt, updated by anyone who edits OSM.
//   2. STOP POSITIONS are listed here as approximate anchors and are snapped
//      onto whichever road network actually loads. Replace the lat/lng below
//      with GPS readings from a 30-minute walk of the campus before go-live;
//      until then treat them as "correct to about 50 m".
//
// SEED_ROADS is the offline fallback used only if Overpass is unreachable.
// It is a hand-authored approximation of the ring road + spine, good enough
// to keep the product functional but not survey-accurate.

import STOPS_DATA from './generated/stops.json' with { type: 'json' };

export const CAMPUS = {
  name: 'Shiv Nadar University',
  short: 'SNU',
  center: { lat: 28.5233, lng: 77.569 },
  // Bounding box used for the Overpass query and for rejecting off-campus GPS.
  bbox: { south: 28.5150, west: 77.5600, north: 28.5360, east: 77.5850 },
  defaultZoom: 15.4,
  maxZoom: 19,
  minZoom: 13.5,
  timezone: 'Asia/Kolkata'
};

export const CAMPUS_BOUNDARY = [
  [77.5761, 28.5336], [77.5759, 28.5333], [77.5751, 28.5338], [77.5746, 28.5333], [77.5742, 28.5336],
  [77.574, 28.5335], [77.5745, 28.5331], [77.574, 28.5327], [77.5741, 28.5326], [77.5734, 28.532],
  [77.5738, 28.5314], [77.5734, 28.5309], [77.5734, 28.5309], [77.5731, 28.5306], [77.5728, 28.5308],
  [77.5722, 28.5301], [77.572, 28.5302], [77.5715, 28.5295], [77.5716, 28.5292], [77.5716, 28.5291],
  [77.5717, 28.5289], [77.5717, 28.5288], [77.5717, 28.5287], [77.5716, 28.5286], [77.5713, 28.5282],
  [77.5712, 28.5281], [77.5711, 28.5279], [77.5711, 28.5277], [77.571, 28.5275], [77.5709, 28.5273],
  [77.5708, 28.5271], [77.5707, 28.5268], [77.5705, 28.5266], [77.5704, 28.5263], [77.5703, 28.5261],
  [77.5702, 28.5258], [77.5698, 28.5251], [77.5697, 28.525], [77.5699, 28.5249], [77.5694, 28.5243],
  [77.5691, 28.5237], [77.5689, 28.5233], [77.5688, 28.5229], [77.5686, 28.5228], [77.5683, 28.5224],
  [77.568, 28.5221], [77.5688, 28.5218], [77.5688, 28.5218], [77.5687, 28.5217], [77.5684, 28.5214],
  [77.5688, 28.521], [77.5689, 28.5209], [77.569, 28.5208], [77.5692, 28.5205], [77.5694, 28.5203],
  [77.5696, 28.5202], [77.5701, 28.5207], [77.5705, 28.5203], [77.5711, 28.5198], [77.5713, 28.5196],
  [77.5714, 28.5196], [77.5714, 28.5195], [77.5715, 28.5194], [77.5717, 28.5193], [77.5718, 28.5192],
  [77.5724, 28.5192], [77.5729, 28.5191], [77.573, 28.5191], [77.5731, 28.5191], [77.5735, 28.5189],
  [77.5738, 28.5188], [77.5739, 28.5187], [77.5742, 28.5185], [77.5744, 28.5184], [77.5747, 28.5182],
  [77.5749, 28.518], [77.5753, 28.5178], [77.5758, 28.5188], [77.5759, 28.519], [77.5763, 28.5198],
  [77.5771, 28.5214], [77.5773, 28.5218], [77.5775, 28.5224], [77.5778, 28.5238], [77.5782, 28.5242],
  [77.5781, 28.5243], [77.578, 28.5244], [77.5781, 28.5246], [77.5785, 28.525], [77.5788, 28.5253],
  [77.5789, 28.5254], [77.5788, 28.5256], [77.579, 28.5262], [77.5792, 28.5267], [77.5795, 28.527],
  [77.58, 28.5269], [77.5811, 28.5264], [77.5813, 28.5266], [77.581, 28.5269], [77.5806, 28.5272],
  [77.581, 28.5277], [77.5808, 28.5279], [77.581, 28.5283], [77.5808, 28.5285], [77.5805, 28.5286],
  [77.5801, 28.5289], [77.5807, 28.5296], [77.581, 28.5294], [77.5816, 28.53], [77.5801, 28.5309],
  [77.5799, 28.5307], [77.5797, 28.5308], [77.5791, 28.5302], [77.5786, 28.5306], [77.578, 28.5302],
  [77.5779, 28.5303], [77.5772, 28.5297], [77.5767, 28.5292], [77.5761, 28.5288], [77.5758, 28.529],
  [77.5758, 28.529], [77.5755, 28.5293], [77.576, 28.5299], [77.5762, 28.53], [77.5767, 28.5304],
  [77.5773, 28.5308], [77.5772, 28.531], [77.5778, 28.5315], [77.5775, 28.5318], [77.5771, 28.5315],
  [77.5765, 28.5319], [77.5761, 28.5322], [77.5766, 28.5326], [77.5761, 28.533], [77.5764, 28.5334],
  [77.5761, 28.5336]
];

/**
 * Stops. `kind` drives marker weight in the UI: 'hub' stops are drawn larger
 * because they carry most boardings.
 */
export const STOPS = STOPS_DATA;

export const STOP_INDEX = Object.fromEntries(STOPS.map((s) => [s.id, s]));

/**
 * Service loops. Each loop is an ordered stop sequence; the routing engine
 * builds the real driving path between consecutive stops over the road graph.
 * Loops are closed (last leg returns to the first stop).
 */
export const LOOPS = [
  {
    id: 'academic',
    name: 'Academic Loop',
    color: '#FFB020',
    stops: ['main-gate', 'academic-a', 'academic-b', 'academic-c', 'academic-d', 'stop-1785055170198', 'stop-1785054871201', 'sports', 'stop-1785055615691', 'stop-1785055383562', 'stop-1785055659731'].filter((id) => STOP_INDEX[id])
  },
  {
    id: 'residence',
    name: 'Residence Loop',
    color: '#4FC3F7',
    stops: ['stop-1785055512475', 'stop-1785054871201', 'stop-1785055170198', 'academic-d', 'academic-c', "academic-b", "academic-a", "stop-1785055383562"].filter((id) => STOP_INDEX[id])
  },
  {
    id: 'perimeter',
    name: 'Perimeter Loop',
    color: '#B08CFF',
    stops: ['main-gate', 'stop-1785061581529', 'stop-1785055383562', 'stop-1785055659731', 'stop-1785055615691', 'sports', 'stop-1785054871201', 'stop-1785055512475', 'stop-1785055170198'].filter((id) => STOP_INDEX[id])
  }
];

/**
 * The fleet. `loop` and `phase` only matter while the platform is running on
 * synthetic telemetry; once a real device POSTs to /api/gps under a cart id,
 * that cart switches to live data and the simulator stops emitting for it.
 */
export const FLEET = [];

// --- Fallback road network -------------------------------------------------
// Used only when the OSM import fails. Ring road, central spine, cross road
// and the spurs that make the network genuinely connected (not a star).

export const SEED_ROADS = [
  {
    id: 'ring',
    name: 'Perimeter Road',
    speedKph: 20,
    coords: [
      [77.5652, 28.5228], [77.5654, 28.525], [77.5658, 28.5266], [77.5668, 28.5273],
      [77.5698, 28.5275], [77.5718, 28.5272], [77.5728, 28.5262], [77.5732, 28.524],
      [77.573, 28.5218], [77.5722, 28.5204], [77.57, 28.5194], [77.5678, 28.5195],
      [77.5662, 28.5201], [77.5654, 28.5214], [77.5652, 28.5228]
    ]
  },
  {
    id: 'spine',
    name: 'Central Spine',
    speedKph: 18,
    coords: [
      [77.5698, 28.5275], [77.5697, 28.5262], [77.5696, 28.5245], [77.5695, 28.5232],
      [77.5696, 28.5218], [77.5697, 28.5206], [77.57, 28.5194]
    ]
  },
  {
    id: 'cross',
    name: 'Cross Avenue',
    speedKph: 18,
    coords: [
      [77.5652, 28.5228], [77.567, 28.523], [77.5695, 28.5232], [77.5712, 28.5234], [77.5732, 28.524]
    ]
  },
  {
    id: 'library-link',
    name: 'Library Link',
    speedKph: 14,
    coords: [
      [77.5696, 28.5245], [77.5702, 28.5243], [77.5702, 28.5236], [77.5712, 28.5234]
    ]
  },
  {
    id: 'hostel-link',
    name: 'Hostel Link',
    speedKph: 14,
    coords: [
      [77.5662, 28.5201], [77.5668, 28.521], [77.5672, 28.521], [77.5682, 28.5212],
      [77.5692, 28.5215], [77.5696, 28.5218]
    ]
  },
  {
    id: 'medical-link',
    name: 'Medical Link',
    speedKph: 14,
    coords: [
      [77.5697, 28.5206], [77.5708, 28.5207], [77.5715, 28.5212], [77.5715, 28.5222], [77.5712, 28.5234]
    ]
  },
  {
    id: 'research-link',
    name: 'Research Link',
    speedKph: 16,
    coords: [
      [77.5697, 28.5262], [77.5708, 28.5258], [77.5712, 28.5254], [77.5718, 28.525], [77.5732, 28.524]
    ]
  },
  {
    id: 'amphi-link',
    name: 'Amphitheatre Walk',
    speedKph: 12,
    coords: [
      [77.567, 28.523], [77.5675, 28.5238], [77.568, 28.5246], [77.569, 28.5248], [77.5696, 28.5245]
    ]
  },
  {
    id: 'gate-2-link',
    name: 'Gate 2 Link',
    speedKph: 18,
    coords: [
      [77.5728, 28.5262], [77.580715, 28.530238]
    ]
  },
  {
    id: 'gate-1-link',
    name: 'Gate 1 Link',
    speedKph: 18,
    coords: [
      [77.5728, 28.5262], [77.576305, 28.533383]
    ]
  },
  {
    id: 'gate-1-to-gate-2',
    name: 'Perimeter Outer',
    speedKph: 18,
    coords: [
      [77.576305, 28.533383], [77.580715, 28.530238]
    ]
  }
];

export function applyOverrides(roads, ov) {
  const gone  = new Set(ov?.removed ?? []);
  const base  = roads
    .filter(r => !gone.has(r.id))
    .map(r => ({ ...r, ...(ov?.edited?.[r.id] ?? {}) }));
  const added = (ov?.added ?? []).filter(r => !gone.has(r.id));
  return [...base, ...added];
}

