import { getNetwork } from '../lib/network.js';
import { route } from '../lib/graph.js';

async function run() {
  const net = await getNetwork();
  const ig = net.stops.find(s => s.name === 'Inner Gate');
  const sc = net.stops.find(s => s.name === 'Indoor Sports Complex');
  
  const from = { edge: net.graph.edges[ig.snapped.edgeIdx], dist: ig.snapped.dist, heading: null, speed: 0 };
  const to = { edge: net.graph.edges[sc.snapped.edgeIdx], dist: sc.snapped.dist };
  const r = route(net.graph, from, to, { allowUTurn: true });
  
  console.log(`Inner Gate -> Indoor Sports Complex: dist=${r ? r.distance.toFixed(1)+'m' : 'NO ROUTE'}`);
  if (r) {
    const seenWays = new Set();
    for (let i = 0; i < r.coords.length - 1; i++) {
      const p1 = r.coords[i], p2 = r.coords[i+1];
      const edge = net.graph.edges.find(e => 
        e.coords.some(c => Math.abs(c[0]-p1[0])<1e-5 && Math.abs(c[1]-p1[1])<1e-5) && 
        e.coords.some(c => Math.abs(c[0]-p2[0])<1e-5 && Math.abs(c[1]-p2[1])<1e-5)
      );
      if (edge && !seenWays.has(edge.wayId)) {
        seenWays.add(edge.wayId);
        console.log(`Way ID: ${edge.wayId} | Name: ${edge.name} | Len: ${edge.length.toFixed(1)}m | Start: ${edge.coords[0].map(n=>n.toFixed(4))} -> End: ${edge.coords[edge.coords.length-1].map(n=>n.toFixed(4))}`);
      }
    }
  }
}
run();
