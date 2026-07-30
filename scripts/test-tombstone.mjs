import pkg from '@next/env';
const { loadEnvConfig } = pkg;
import { resolve } from 'path';

// Load .env.local variables just like Next.js does
loadEnvConfig(resolve(process.cwd()));

import { putOverrides, getOverrides } from '../lib/store.js';

const wait = (ms) => new Promise(res => setTimeout(res, ms));

async function fetchRoads() {
  const res = await fetch('http://localhost:3000/api/roads');
  if (!res.ok) throw new Error(`Roads fetch failed: ${res.status}`);
  return res.json();
}

async function fetchSnapshot(stopId) {
  const res = await fetch('http://localhost:3000/api/snapshot');
  if (!res.ok) throw new Error(`Snapshot fetch failed: ${res.status}`);
  const snap = await res.json();
  return snap;
}

async function run() {
  console.log('1. Fetching live roads and snapshot from dev server...');
  
  let initialRoads;
  try {
    initialRoads = await fetchRoads();
  } catch (e) {
    console.error('Failed to fetch from /api/roads. Is the dev server running?', e.message);
    process.exit(1);
  }

  const initialVersion = initialRoads.version;
  const initialWays = initialRoads.ways || [];
  
  if (initialWays.length === 0) {
    console.error('No ways found from /api/roads.');
    process.exit(1);
  }

  // Find a live OSM ID and ensure it is currently in the network
  const liveWay = initialWays.find(w => w.id.startsWith('osm-'));
  if (!liveWay) {
    console.error('Could not find an OSM way in the network to tombstone.');
    process.exit(1);
  }
  const liveId = liveWay.id;
  console.log(`Found live road: ${liveId} (${liveWay.name})`);
  console.log(`Current version: ${initialVersion}`);

  // Fetch initial snapshot to capture ETAs
  const initialSnap = await fetchSnapshot();
  const initialEtaJson = JSON.stringify(initialSnap.etas);

  console.log('\n2. Writing test tombstone...');
  const current = await getOverrides();
  const toRemove = [...(current.removed || []), liveId, 'gate-1-to-gate-2'];

  const newVer = await putOverrides({
    ...current,
    removed: toRemove
  });
  console.log(`Tombstone written. Storage adapter reports new version: ${newVer}`);

  console.log('\n3. Waiting 6 seconds to clear micro-cache...');
  await wait(6000);

  console.log('\n4. Fetching roads and snapshot again to assert changes...');
  const finalRoads = await fetchRoads();
  const finalWays = finalRoads.ways || [];

  // Assertions
  console.log('\n--- ASSERTIONS ---');
  let passed = true;

  // Assert version incremented
  if (finalRoads.version !== initialVersion) {
    console.log(`✅ Version incremented correctly (${initialVersion} -> ${finalRoads.version})`);
  } else {
    console.error(`❌ Version did not increment. Still ${finalRoads.version}`);
    passed = false;
  }

  // Assert road is gone
  const stillExists = finalWays.find(w => w.id === liveId);
  if (!stillExists) {
    console.log(`✅ Live road ${liveId} was successfully removed from the network.`);
  } else {
    console.error(`❌ Live road ${liveId} is STILL in the network!`);
    passed = false;
  }

  const seedExists = finalWays.find(w => w.id === 'gate-1-to-gate-2');
  if (!seedExists) {
    console.log(`✅ Seed road 'gate-1-to-gate-2' was successfully removed from the network (if it was present).`);
  } else {
    console.error(`❌ Seed road 'gate-1-to-gate-2' is STILL in the network!`);
    passed = false;
  }

  // Assert ETAs changed
  const finalSnap = await fetchSnapshot();
  const finalEtaJson = JSON.stringify(finalSnap.etas);
  if (initialEtaJson !== finalEtaJson) {
    console.log(`✅ ETAs changed, proving routing layer rebuilt without the road.`);
  } else {
    console.warn(`⚠️ ETAs did NOT change. (This might be normal if the road wasn't on an active cart's critical path, but worth checking).`);
  }

  if (passed) {
    console.log('\n🎉 All assertions passed!');
  } else {
    console.log('\n💥 Tests failed.');
    process.exit(1);
  }
}

run().catch(console.error);
