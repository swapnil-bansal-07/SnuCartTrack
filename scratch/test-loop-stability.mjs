import { getNetwork } from '../lib/network.js';
import { STOPS, LOOPS } from '../lib/campus.js';
import { matchLoop } from '../lib/eta.js';
import { putFix, getHistory } from '../lib/store.js';
import { buildSnapshot } from '../lib/pipeline.js';

// 1 deg lat is ~111,000m -> 2m is ~0.000018 deg
const JITTER_DEG = 0.000018;

function randomJitter() {
  return (Math.random() * 2 - 1) * JITTER_DEG;
}

async function runTests() {
  console.log('=== Running Loop Stability Regression Tests ===');
  const net = await getNetwork();
  const blockB = STOPS.find(s => s.id === 'academic-b');
  if (!blockB) throw new Error('Academic Block B stop not found!');
  console.log(`Academic Block B position: lat=${blockB.lat}, lng=${blockB.lng}`);

  // --- Test 1: Declared Loop ID (Labelled Cart) under ±2m Jitter ---
  console.log('\n--- Test 1: Declared Loop ID Stability (50 samples) ---');
  let flipsDeclared = 0;
  for (let i = 0; i < 50; i++) {
    const jLat = blockB.lat + randomJitter();
    const jLng = blockB.lng + randomJitter();
    // Test matching with declared loopId = 'residence'
    const match = matchLoop(net, jLng, jLat, null, 'residence');
    if (!match || match.loop.id !== 'residence') {
      flipsDeclared++;
    }
  }
  console.log(`Declared loop flips across 50 jittered samples: ${flipsDeclared}`);
  if (flipsDeclared > 0) throw new Error('Declared loop ID flipped under jitter!');
  console.log('PASSED: Declared loop ID is 100% stable under ±2m jitter.');

  // --- Test 2: Unlabelled Cart with Stale Heading in History (Both Directions) ---
  console.log('\n--- Test 2: Stale Heading Propagation for Parked Carts (Both Directions) ---');
  const cartRes = 'TEST-PARKED-RES';
  const cartAcad = 'TEST-PARKED-ACAD';
  const now = Date.now();
  
  // Cart 1 arrived 5 seconds ago moving along Residence loop (heading 57 deg) at speed 4 m/s
  await putFix(cartRes, {
    id: cartRes, lat: blockB.lat, lng: blockB.lng, speed: 4.0, heading: 57, accuracy: 5, ts: now - 5000, synthetic: false
  });
  // Now Cart 1 is parked at Block B: speed 0, heading null (NaN on device), with ±2m jitter
  await putFix(cartRes, {
    id: cartRes, lat: blockB.lat + randomJitter(), lng: blockB.lng + randomJitter(), speed: 0, heading: null, accuracy: 5, ts: now, synthetic: false
  });

  // Cart 2 arrived 5 seconds ago moving along Academic loop (heading 237 deg) at speed 4 m/s
  await putFix(cartAcad, {
    id: cartAcad, lat: blockB.lat, lng: blockB.lng, speed: 4.0, heading: 237, accuracy: 5, ts: now - 5000, synthetic: false
  });
  // Now Cart 2 is parked at Block B: speed 0, heading null (NaN on device), with ±2m jitter
  await putFix(cartAcad, {
    id: cartAcad, lat: blockB.lat + randomJitter(), lng: blockB.lng + randomJitter(), speed: 0, heading: null, accuracy: 5, ts: now, synthetic: false
  });

  const snap = await buildSnapshot(now);
  const pRes = snap.carts.find(c => c.id === cartRes);
  const pAcad = snap.carts.find(c => c.id === cartAcad);
  
  console.log(`Parked Res cart matched loop: '${pRes?.loopId}', expected: 'residence'`);
  console.log(`Parked Acad cart matched loop: '${pAcad?.loopId}', expected: 'academic'`);
  
  if (pRes?.loopId !== 'residence') throw new Error(`Parked Res cart matched '${pRes?.loopId}' instead of 'residence'!`);
  if (pAcad?.loopId !== 'academic') throw new Error(`Parked Acad cart matched '${pAcad?.loopId}' instead of 'academic'!`);
  console.log('PASSED: Stale heading successfully disambiguated and locked loop ID in both directions.');

  // --- Test 3: Confidence Degradation when Top 2 Candidates Score within 4m ---
  console.log('\n--- Test 3: Confidence Degradation Heuristic ---');
  // When an unlabelled cart is placed at a point where two loops overlap without heading,
  // the score margin between top 1 and top 2 is ~0m (<= 4m).
  const overlapMatch = matchLoop(net, blockB.lng, blockB.lat, null, null);
  console.log(`Overlap match loop: '${overlapMatch?.loop?.id}', score: ${overlapMatch?.score?.toFixed(2)}, confidence: ${overlapMatch?.confidence}`);
  if (overlapMatch && overlapMatch.confidence > 0.4) {
    throw new Error(`Confidence was ${overlapMatch.confidence}, expected <= 0.4 when candidates overlap!`);
  }
  console.log('PASSED: Confidence collapsed hard when top loop candidates scored within 4m.');

  console.log('\n=== ALL REGRESSION TESTS PASSED ===');
}

runTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
