import pkg from '@next/env';
const { loadEnvConfig } = pkg;
import { resolve } from 'path';

// Load .env.local variables just like Next.js does
loadEnvConfig(resolve(process.cwd()));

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
    throw new Error(`Failed to fetch from /api/roads. Is the dev server running? ${e.message}`);
  }

  const initialVersion = initialRoads.version;
  const initialWays = initialRoads.ways || [];
  
  if (initialWays.length === 0) {
    throw new Error('No ways found from /api/roads.');
  }

  // Find a live road to tombstone
  const liveWay = initialWays[0];
  const liveId = liveWay.id;
  console.log(`Found live road: ${liveId} (${liveWay.name})`);
  console.log(`Current version: ${initialVersion}`);

  // Fetch initial snapshot to capture ETAs
  const initialSnap = await fetchSnapshot();
  const initialEtaJson = JSON.stringify(initialSnap.etas);

  const { putOverrides, getOverrides } = await import('../lib/store.js');
  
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
    throw new Error('\n💥 Tests failed.');
  }
}

run().catch(console.error);
