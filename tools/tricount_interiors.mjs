// Estimation du nombre de triangles ajoutés par le kit d'intérieur (prototype) : rejoue les appels du kit
// pour la passerelle, la coursive du pont C et le poste du Héron avec un constructeur factice.
// Usage : node tools/tricount_interiors.mjs
import { cladWall, techCeiling, floorLine, consoleDesk, shellSeat, wallScreen, chamferPanel, DESK_LOW, segLeafGeo } from '../src/world/interiorkit.js';

let tris = 0;
const B = { add(g) { tris += (g.index ? g.index.count : g.attributes.position.count) / 3; } };
const m = {}, K = new Proxy({}, { get: (t, k) => (['accent', 'wash', 'screen', 'holo'].includes(k) ? () => m : m) });
const count = (f) => { tris = 0; f(); return Math.round(tris); };
const yC = 9.2, H = 4, acc = 0x6fd0ff;
const bridge = count(() => {
  cladWall(B, { K, axis: 'z', at: 68.11, n: 1, a0: -41.9, a1: -31.1, y: yC, h: H, accent: acc });
  cladWall(B, { K, axis: 'z', at: 95.89, n: -1, a0: -41.9, a1: -31.1, y: yC, h: H, accent: acc });
  cladWall(B, { K, axis: 'x', at: -31.11, n: -1, a0: 68.1, a1: 95.9, y: yC, h: H, accent: acc, holes: [[80.6, 83.4, 2.8]], slot: 4 });
  for (const [a, b] of [[68.1, 71.75], [92.25, 95.9]]) cladWall(B, { K, axis: 'x', at: -41.89, n: 1, a0: a, a1: b, y: yC, h: H, accent: acc, slot: 0 });
  cladWall(B, { K, axis: 'x', at: -41.87, n: 1, a0: 71.95, a1: 92.05, y: yC, h: 0.9, accent: acc, low: true });
  techCeiling(B, K, -5.3, 5.3, -13.85, 13.85, yC + H, { side: 1.4 });
  for (let i = 0; i < 4; i++) { consoleDesk(B, K, 0, 0, 0, 0, 2.2, acc); shellSeat(B, K, 0, 0, 0, 0); }
  shellSeat(B, K, 0, 0, 0, 0); for (let i = 0; i < 6; i++) floorLine(B, K, [0, 0], [1, 1], 0, acc);
  wallScreen(B, K, { axis: 'z', at: 0, n: 1 }, 0, 0, 2, 1, 'map', acc); wallScreen(B, K, { axis: 'z', at: 0, n: 1 }, 0, 0, 2, 1, 'map', acc);
  for (let i = 0; i < 6; i++) B.add(chamferPanel(0.1, 3.1, 0.12, 0.03));
});
const corridor = count(() => {
  cladWall(B, { K, axis: 'z', at: 80.11, n: 1, a0: -30.89, a1: -2.11, y: yC, h: H, accent: acc, holes: [[-19, -17.2, 2.4], [-10, -8.2, 2.4]] });
  cladWall(B, { K, axis: 'z', at: 83.89, n: -1, a0: -30.89, a1: -2.11, y: yC, h: H, accent: acc, holes: [[-12, -10.2, 2.4]] });
  cladWall(B, { K, axis: 'x', at: -2.11, n: -1, a0: 80.11, a1: 83.89, y: yC, h: H, accent: acc, slot: 0 });
  cladWall(B, { K, axis: 'x', at: -30.89, n: 1, a0: 80.11, a1: 83.89, y: yC, h: H, accent: acc, holes: [[80.6, 83.4, 2.8]], slot: 0 });
  techCeiling(B, K, 80.11, 83.89, -30.89, -2.11, yC + H, { side: 1.0 });
});
const door = count(() => { for (let k = 0; k < 6; k++) B.add(segLeafGeo(0.32, 2.4, 0.05, k % 3 === 0)); });
const heron = count(() => {
  for (let i = 0; i < 2; i++) { consoleDesk(B, K, 0, 0, 0, 0, 1.25, acc, ['nav', 'sys'], null, DESK_LOW, false); shellSeat(B, K, 0, 0, 0, 0); floorLine(B, K, [0, 0], [0, 1], 0, acc); }
  floorLine(B, K, [0, 0], [1, 0], 0, acc); B.add(chamferPanel(2.4, 0.86, 0.56, 0.14));
  for (const sx of [-1, 1]) cladWall(B, { K, axis: 'z', at: sx * 3.24, n: -sx, a0: -16.2, a1: -9.05, y: 5.45, h: 0.9, accent: acc, low: true });
});
console.log(JSON.stringify({ bridge, corridor, doorPerUnit: door, heron }));
