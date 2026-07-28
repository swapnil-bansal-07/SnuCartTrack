#!/usr/bin/env node
// Build-time OpenStreetMap import.
//
// Runs before `next build` and freezes the campus road network into the
// deployment artifact. Doing this at build time rather than at request time
// buys three things that matter in production:
//   1. Determinism -- every serverless instance shares one identical graph, so
//      the loops the browser draws are the loops the ETA engine routes over.
//   2. Latency -- the first snapshot after a cold start does not wait on a
//      third-party API that can take 20 seconds under load.
//   3. Failure isolation -- Overpass being down cannot degrade the product.
//
// If the import fails the file records `source: "seed"` and the app falls back
// to the hand-authored geometry in lib/campus.js.
//
// Keep BBOX in sync with CAMPUS.bbox.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BBOX = { south: 28.5150, west: 77.5600, north: 28.5360, east: 77.5850 };

const DRIVABLE = new Set([
  'service', 'residential', 'unclassified', 'tertiary', 'tertiary_link',
  'secondary', 'secondary_link', 'primary', 'primary_link',
  'living_street', 'road', 'track', 'pedestrian'
]);
const SPEED = {
  service: 14, track: 12, pedestrian: 8, living_street: 12, residential: 18,
  unclassified: 20, road: 18, tertiary: 24, tertiary_link: 18,
  secondary: 25, secondary_link: 20, primary: 25, primary_link: 20
};
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../lib/generated/roads.json');
const query = `[out:json][timeout:40];way["highway"](${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east});out geom;`;

function metres(coords) {
  let t = 0;
  for (let i = 1; i < coords.length; i++) {
    const dy = (coords[i][1] - coords[i - 1][1]) * 111132;
    const dx = (coords[i][0] - coords[i - 1][0]) * 111412 * Math.cos(coords[i][1] * Math.PI / 180);
    t += Math.hypot(dx, dy);
  }
  return t;
}

async function main() {
  mkdirSync(dirname(out), { recursive: true });
  for (const url of ENDPOINTS) {
    try {
      process.stdout.write(`[osm] querying ${new URL(url).host}… `);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 45000);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'SNUCartTrack/1.0 (https://github.com/snu-carttrack)'
        },
        body: 'data=' + encodeURIComponent(query),
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (!res.ok) { console.log(`HTTP ${res.status}`); continue; }
      const json = await res.json();
      const ways = [];
      for (const el of json.elements || []) {
        if (el.type !== 'way' || !el.geometry) continue;
        const cls = el.tags?.highway;
        if (!DRIVABLE.has(cls)) continue;
        if (el.tags?.access === 'private' && cls !== 'service') continue;
        if ([
          'osm-547215916', 'osm-547215943', 'osm-547288377',
          'osm-432385377', 'osm-432385378', 'osm-423056216',
          'osm-547215900', 'osm-547215901'
        ].includes(`osm-${el.id}`)) continue;
        const coords = el.geometry.map((g) => [
          Math.round(g.lon * 1e6) / 1e6,
          Math.round(g.lat * 1e6) / 1e6
        ]);
        if (coords.length < 2) continue;
        ways.push({ id: `osm-${el.id}`, name: el.tags?.name || 'Campus road', speedKph: SPEED[cls] || 16, coords });
      }
      const total = ways.reduce((s, w) => s + metres(w.coords), 0);
      console.log(`${ways.length} ways, ${Math.round(total)} m`);
      if (ways.length >= 6 && total >= 1500) {
        writeFileSync(out, JSON.stringify({
          source: 'osm', fetchedAt: new Date().toISOString(),
          bbox: BBOX, wayCount: ways.length, totalMetres: Math.round(total), ways
        }));
        console.log(`[osm] wrote ${out}`);
        return;
      }
      console.log('[osm] extract too thin, trying next mirror');
    } catch (e) {
      console.log(`failed (${e?.message || e})`);
    }
  }
  writeFileSync(out, JSON.stringify({
    source: 'seed', fetchedAt: new Date().toISOString(), bbox: BBOX, wayCount: 0, ways: []
  }));
  console.log('[osm] no usable extract; falling back to built-in geometry');
}

main().catch((e) => {
  console.log('[osm] unexpected failure:', e?.message || e);
  writeFileSync(out, JSON.stringify({ source: 'seed', fetchedAt: new Date().toISOString(), ways: [] }));
});
