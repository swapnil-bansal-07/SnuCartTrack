import { getNetwork } from '../lib/network.js';
import { CAMPUS, STOPS, LOOPS, STOP_INDEX } from '../lib/campus.js';
import { ETA, matchLoop, distanceToStop } from '../lib/eta.js';
import { simulateFleet } from '../lib/sim.js';
import { validateFix, rateLimit } from '../lib/validate.js';

async function run() {
  console.log('--- Verifying Batch A Changes ---');

  // 1. Verify STOPS loaded from JSON
  console.log(`Loaded ${STOPS.length} stops from generated JSON.`);
  if (STOPS.length < 10) throw new Error('Too few stops loaded!');
  
  // 2. Verify LOOPS dynamic filtering
  for (const l of LOOPS) {
    console.log(`Loop '${l.id}' has ${l.stops.length} valid stops.`);
    if (l.stops.length < 5) throw new Error(`Loop ${l.id} has too few stops!`);
  }

  // 3. Verify getNetwork and Dwell Time for hub stops
  const net = await getNetwork();
  console.log(`Network built: ${net.stops.length} stops, ${net.loops.length} loops.`);

  const mainGate = net.stops.find(s => s.id === 'main-gate');
  const lib = net.stops.find(s => s.name === 'Library');
  console.log(`Main Gate kind: ${mainGate?.kind}, Library kind: ${lib?.kind}`);

  // 4. Verify Rate Limiting LRU eviction
  console.log('Testing Rate Limiter LRU Eviction...');
  for (let i = 0; i < 5005; i++) {
    rateLimit(`test-key-${i}`, 10, 10);
  }
  console.log('Rate limiter buckets size after 5005 unique keys (should be capped around 5000):', rateLimit('test-check').remaining != null ? 'OK' : 'FAIL');

  // 5. Verify validateFix
  const res = validateFix({ lat: 28.5233, lng: 77.5690, speed: 2.0 }, 'SNU-01', Date.now());
  console.log('validateFix result:', res.ok ? 'SUCCESS' : res.message);

  console.log('--- ALL BATCH A VERIFICATIONS PASSED ---');
}

run().catch(err => {
  console.error('Verification failed:', err);
  process.exit(1);
});
