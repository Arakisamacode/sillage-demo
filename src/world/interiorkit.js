import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Kit d'intérieur « Sillage » (prototype) : le langage des intérieurs de vaisseau.
//  - parois en panneaux chanfreinés posés sur un fond sombre : les joints sont des creux noirs, pas des traits peints ;
//  - trois registres par paroi : soubassement gunmetal, panneaux céramique, panneaux acoustiques sombres en partie
//    haute ; une gorge lumineuse (corniche + ruban émissif caché) sépare les deux registres supérieurs ;
//  - liseré lumineux au pied des parois, à la couleur de la zone (signalétique : un accent par zone) ;
//  - plafond technique : rives pleines, fentes lumineuses, travées en caillebotis laissant voir les réseaux ;
//  - consoles et sièges à profils continus (extrusions), écrans et holos sobres dessinés une fois (pas de mise à jour).
// L'éclairage d'appoint est « cuit » : voiles additifs en dégradé (lumière rasante des gorges) plutôt que des
// lumières dynamiques. Tout passe par le Builder (fusion par matériau) ; aucune fonction n'est conservée après la
// construction (pas de fermeture durable) : les caches sont au niveau du module.

/** couleurs d'accent par zone (signalétique), prises dans la palette de la charte DA */
export const ZONE = {
  commandement: 0x4fe0d2,   // turquoise de la charte (les écrans de pilotage sont « énergie / données »)
  equipage: 0xffb347,       // ambre de la charte (information)
  machines: 0xe0662a,       // orange brûlé (liseré de la charte)
  medical: 0x3be07a,        // vert de la charte
  cargo: 0xffb347,
};

const KITS = new WeakMap();
const GEO = new Map();
const TEX = new Map();

// ------------------------------------------------------------------ textures (dessinées une fois)
function canvasTex(key, w, h, draw) {
  let t = TEX.get(key);
  if (t) return t;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  TEX.set(key, t);
  return t;
}
/** dégradé vertical : opaque en bas (v = 0), nul en haut */
function fadeTex() {
  return canvasTex('fade', 4, 128, (g, w, h) => {
    const gr = g.createLinearGradient(0, h, 0, 0);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.45)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.12)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
  });
}
const hex = (c) => '#' + new THREE.Color(c).getHexString();
/** texture répétée (bois, tissu, sol) : dessinée en gris neutre, teintée par la couleur du matériau */
function tiledTex(key, size, draw) {
  const t = canvasTex(key, size, size, draw);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
const rng = (seed) => { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };
/** sol composite sombre : dalles de 0,75 m (4 × 4 par répétition de 3 m), joints fins, grain mat */
function floorTex() {
  return tiledTex('floor', 512, (g, w) => {
    const r = rng(11), n = 4, s = w / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const v = 214 + Math.floor(r() * 14); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(i * s, j * s, s, s); }
    for (let k = 0; k < 9000; k++) { const v = Math.floor(r() * 255); g.fillStyle = `rgba(${v},${v},${v},0.04)`; g.fillRect(r() * w, r() * w, 1 + r() * 2, 1 + r() * 2); }
    g.fillStyle = 'rgba(0,0,0,0.45)';
    for (let i = 0; i <= n; i++) { g.fillRect(i * s - 0.5, 0, 1, w); g.fillRect(0, i * s - 0.5, w, 1); }
  });
}
/** fil du bois (lames de 1 m, veines longues le long de x) */
function woodTex() {
  return tiledTex('wood', 256, (g, w) => {
    const r = rng(7);
    g.fillStyle = '#b4b4b4'; g.fillRect(0, 0, w, w);
    for (let i = 0; i < 220; i++) {
      const y = r() * w, a = 0.05 + r() * 0.12;
      g.strokeStyle = r() > 0.45 ? `rgba(30,20,12,${a})` : `rgba(255,245,230,${a * 0.6})`; g.lineWidth = 0.6 + r() * 2.4;
      g.beginPath(); g.moveTo(0, y);
      for (let x = 0; x <= w; x += 16) g.lineTo(x, y + Math.sin(x * 0.025 + i) * 2.2 + Math.sin(x * 0.09 + i * 3) * 0.7);
      g.stroke();
    }
  });
}
/** trame de tissu (fil croisé fin) */
function weaveTex() {
  return tiledTex('weave', 64, (g, w) => {
    const r = rng(3);
    g.fillStyle = '#bdbdbd'; g.fillRect(0, 0, w, w);
    for (let y = 0; y < w; y += 2) { g.fillStyle = `rgba(0,0,0,${0.05 + r() * 0.07})`; g.fillRect(0, y, w, 1); }
    for (let x = 0; x < w; x += 2) { g.fillStyle = `rgba(255,255,255,${0.03 + r() * 0.05})`; g.fillRect(x, 0, 1, w); }
  });
}
/** fenêtre-écran des cabines : ciel étoilé, limbe de la planète */
function spaceTex() {
  return canvasTex('space', 256, 160, (g, w, h) => {
    const r = rng(5), gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, '#02040a'); gr.addColorStop(1, '#0a1526'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    for (let k = 0; k < 160; k++) { g.fillStyle = `rgba(255,255,255,${0.2 + r() * 0.8})`; g.fillRect(r() * w, r() * h, r() > 0.95 ? 2 : 1, 1); }
    const p = g.createRadialGradient(w * 0.8, h * 1.9, h * 1.2, w * 0.8, h * 1.9, h * 1.45);
    p.addColorStop(0, '#3a6a9a'); p.addColorStop(0.85, '#7ab0d8'); p.addColorStop(1, 'rgba(120,180,230,0)');
    g.fillStyle = p; g.fillRect(0, 0, w, h);
  });
}

/** interface d'écran : fond sombre ou transparent (holo), traits fins, une couleur */
function uiTex(kind, color, holo) {
  return canvasTex(`ui|${kind}|${color}|${holo}`, 512, 256, (g, w, h) => {
    const col = hex(color), dim = hex(new THREE.Color(color).multiplyScalar(0.4));
    if (!holo) { g.fillStyle = '#05080b'; g.fillRect(0, 0, w, h); }
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 2;
    let s = kind.length * 977 + (color % 1000); const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    g.font = '600 18px sans-serif';
    if (kind === 'nav') {
      // orbite, cap, échelle
      g.globalAlpha = 0.9; g.beginPath(); g.ellipse(w * 0.36, h * 0.55, 150, 62, -0.2, 0, Math.PI * 2); g.stroke();
      g.globalAlpha = 0.5; g.beginPath(); g.ellipse(w * 0.36, h * 0.55, 96, 40, -0.2, 0, Math.PI * 2); g.stroke();
      g.globalAlpha = 1; g.beginPath(); g.arc(w * 0.36, h * 0.55, 16, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(w * 0.36 + 142, h * 0.55 - 30, 5, 0, Math.PI * 2); g.fill();
      g.globalAlpha = 0.8; for (let i = 0; i < 5; i++) g.fillRect(w * 0.72, 40 + i * 36, 110 * (0.3 + r() * 0.7), 6);
      g.fillText('CAP 274 · Δv 0,42', w * 0.66, h - 18);
    } else if (kind === 'sys') {
      g.globalAlpha = 0.9; g.fillText('SYSTÈMES', 16, 28);
      for (let i = 0; i < 8; i++) { const v = 0.25 + r() * 0.7; g.globalAlpha = 0.35; g.fillRect(16, 46 + i * 24, w * 0.55, 12); g.globalAlpha = 0.95; g.fillRect(16, 46 + i * 24, w * 0.55 * v, 12); }
      g.globalAlpha = 0.7; g.beginPath(); g.arc(w * 0.82, h * 0.5, 70, -Math.PI * 0.8, Math.PI * 0.4); g.lineWidth = 8; g.stroke(); g.lineWidth = 2;
      g.beginPath(); g.arc(w * 0.82, h * 0.5, 54, 0, Math.PI * 2); g.stroke();
    } else if (kind === 'map') {
      g.globalAlpha = 0.25; for (let x = 0; x < w; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); } for (let y = 0; y < h; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
      g.globalAlpha = 1; g.lineWidth = 3; g.beginPath(); g.moveTo(40, h - 40); g.bezierCurveTo(160, 40, 320, 230, w - 50, 50); g.stroke();
      for (const [x, y] of [[40, h - 40], [w - 50, 50]]) { g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.stroke(); }
      g.lineWidth = 2; g.fillText('HALDEN-7 → CORVIN', 24, 30);
    } else {   // 'comms' : onde et liste
      g.globalAlpha = 0.9; g.beginPath(); for (let x = 0; x < w * 0.6; x += 3) g.lineTo(16 + x, h * 0.35 + Math.sin(x * 0.08) * 22 * Math.sin(x * 0.011)); g.stroke();
      g.globalAlpha = 0.7; for (let i = 0; i < 5; i++) g.fillRect(16, h * 0.6 + i * 18, 60 + r() * 200, 7);
      g.globalAlpha = 1; g.fillText('CANAL 3 · STATION', w * 0.62, 30);
      g.strokeRect(w * 0.64, 50, w * 0.32, h - 80);
    }
    // cadre fin et coins (langage d'interface commun)
    g.globalAlpha = holo ? 0.6 : 0.4; g.strokeStyle = holo ? col : dim; g.lineWidth = 2;
    for (const [x, y, dx, dy] of [[4, 4, 1, 1], [w - 4, 4, -1, 1], [4, h - 4, 1, -1], [w - 4, h - 4, -1, -1]]) { g.beginPath(); g.moveTo(x + dx * 26, y); g.lineTo(x, y); g.lineTo(x, y + dy * 26); g.stroke(); }
  });
}

// ------------------------------------------------------------------ matériaux
export function interiorKit(mats) {
  let K = KITS.get(mats);
  if (K) return K;
  const additive = (map, color, opacity = 1) => new THREE.MeshBasicMaterial({ map, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
  const cache = {};
  const tex = (m, wear) => { mats.addWear(m, wear); return m; };
  K = {
    recess: new THREE.MeshStandardMaterial({ color: 0x15181b, roughness: 0.8, metalness: 0.3 }),
    ceramic: mats.smooth(0xc9ccc8, 0.55, 0.0, { grime: 0.25, scratch: 0.25, rust: 0 }),
    ceramicWarm: mats.smooth(0x8f8b84, 0.6, 0.0, { grime: 0.3, scratch: 0.3, rust: 0 }),
    gunmetal: mats.smooth(0x3a3f44, 0.38, 0.85, { grime: 0.35, scratch: 0.55, rust: 0 }),
    graphite: mats.smooth(0x1c1f23, 0.5, 0.35, { grime: 0.2, scratch: 0.3, rust: 0 }),
    acoustic: mats.plastic(0x2e3236, 0.96),
    // sol composite : texture sombre dédiée, mat (presque pas de reflet d'environnement : il paraissait gris clair)
    floor: tex(new THREE.MeshStandardMaterial({ color: 0x1e2024, map: floorTex(), roughness: 0.93, metalness: 0, envMapIntensity: 0.08 }), { grime: 0.3, scratch: 0.06, rust: 0, floor: 0 }),
    floorInlay: mats.smooth(0x2c3034, 0.72, 0.4, { grime: 0.3, scratch: 0.2, rust: 0, floor: 0 }),
    // pièces de vie : bois sombre, tissu chaud, parquet foncé
    wood: tex(new THREE.MeshStandardMaterial({ color: 0x7a5236, map: woodTex(), roughness: 0.52, metalness: 0, envMapIntensity: 0.5 }), { grime: 0.12, scratch: 0.12, rust: 0, floor: 0.3 }),
    woodFloor: tex(new THREE.MeshStandardMaterial({ color: 0x3a2619, map: woodTex(), roughness: 0.82, metalness: 0, envMapIntensity: 0.08 }), { grime: 0.25, scratch: 0.1, rust: 0, floor: 0 }),
    coveWarm: mats.emissive(0xffc88e, 2.3),
    porthole: new THREE.MeshBasicMaterial({ map: spaceTex(), color: new THREE.Color(1.15, 1.15, 1.15) }),
    /** tissu (trame fine), une teinte par appel */
    fabric: (c = 0x6b5646) => cache['f' + c] || (cache['f' + c] = tex(new THREE.MeshStandardMaterial({ color: c, map: weaveTex(), roughness: 0.96, metalness: 0, envMapIntensity: 0.3 }), { grime: 0.2, scratch: 0, rust: 0, floor: 0.4 })),
    grating: mats.grating(),
    upholstery: mats.plastic(0x2a2826, 0.75),
    leatherWarm: mats.plastic(0x5a3a28, 0.55),
    screenGlass: new THREE.MeshStandardMaterial({ color: 0x05070a, roughness: 0.4, metalness: 0.1, envMapIntensity: 0.3 }),
    cove: mats.emissive(0xffe6c8, 2.4),
    coveCool: mats.emissive(0xdcecff, 2.2),
    accent: (c) => cache['a' + c] || (cache['a' + c] = mats.emissive(c, 2.6)),
    /** voile additif en dégradé (lumière cuite d'une gorge), teinté */
    wash: (c, k = 0.32) => cache['w' + c + k] || (cache['w' + c + k] = additive(fadeTex(), new THREE.Color(c).multiplyScalar(k))),
    /** écran intégré (fond sombre) */
    screen: (kind, c, i = 1.3) => cache['s' + kind + c + i] || (cache['s' + kind + c + i] = new THREE.MeshBasicMaterial({ map: uiTex(kind, c, false), color: new THREE.Color(i, i, i) })),
    /** projection holographique (traits seuls, additif, discret) */
    holo: (kind, c, k = 0.8) => cache['h' + kind + c + k] || (cache['h' + kind + c + k] = Object.assign(additive(uiTex(kind, c, true), new THREE.Color(k, k, k)), { side: THREE.DoubleSide })),
  };
  K.floorInlay.envMapIntensity = 0.15;
  KITS.set(mats, K);
  return K;
}

// ------------------------------------------------------------------ géométries partagées
/**
 * Panneau chanfreiné (face avant +z, dos en z = 0) : coins haut-gauche et bas-droit plus coupés.
 * `open` : sans le dos ni le chanfrein arrière (panneau plaqué contre un fond, jamais vu de dos) : −40 % de triangles.
 */
export function chamferPanel(w, h, t = 0.04, c = 0.06, open = false) {
  const k = `p${w.toFixed(3)}|${h.toFixed(3)}|${t}|${c}|${open ? 1 : 0}`;
  let g = GEO.get(k);
  if (g) return g;
  const a = Math.min(c, w * 0.3, h * 0.3), b = a * 0.35, x = w / 2, y = h / 2;
  const s = new THREE.Shape();
  s.moveTo(-x + a, y); s.lineTo(x - b, y); s.lineTo(x, y - b); s.lineTo(x, -y + a); s.lineTo(x - a, -y); s.lineTo(-x + b, -y); s.lineTo(-x, -y + b); s.lineTo(-x, y - a); s.closePath();
  const bt = Math.min(0.015, t * 0.4);
  g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: true, bevelThickness: bt, bevelSize: Math.min(0.012, a * 0.4), bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, bt);
  if (open) g = dropBack(g, bt + 1e-4);
  GEO.set(k, g);
  return g;
}
/** retire les triangles entièrement derrière z = zMax (géométrie non indexée) */
function dropBack(g, zMax) {
  const src = g.index ? g.toNonIndexed() : g, P = src.attributes.position.array, keep = [];
  for (let i = 0; i < P.length; i += 9) if (Math.max(P[i + 2], P[i + 5], P[i + 8]) > zMax) keep.push(i / 9);
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) {
    const A = src.attributes[name]; if (!A) continue;
    const n = A.itemSize * 3, arr = new Float32Array(keep.length * n);
    keep.forEach((t, j) => arr.set(A.array.subarray(t * n, t * n + n), j * n));
    out.setAttribute(name, new THREE.BufferAttribute(arr, A.itemSize));
  }
  return out;
}
function boxGeo(w, h, d) {
  const k = `b${w.toFixed(3)}|${h.toFixed(3)}|${d.toFixed(3)}`;
  let g = GEO.get(k);
  if (!g) { g = new THREE.BoxGeometry(w, h, d); GEO.set(k, g); }
  return g;
}
function planeGeo(w, h) {
  const k = `q${w.toFixed(3)}|${h.toFixed(3)}`;
  let g = GEO.get(k);
  if (!g) { g = new THREE.PlaneGeometry(w, h); GEO.set(k, g); }
  return g;
}
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);
function mtx(x, y, z, rx = 0, ry = 0, rz = 0) { _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e); return new THREE.Matrix4().compose(_v.set(x, y, z), _q, _one); }
function put(B, geo, mat, m, parent) { B.add(geo, mat, m, { cast: false, parent }); }

/**
 * Repère d'une paroi : axis 'z' = paroi le long de z à x = at ; 'x' = le long de x à z = at ; n = côté de la pièce (±1).
 * Renvoie la matrice d'un élément posé à l'abscisse u (le long de la paroi), hauteur v, décollement d.
 */
function wallM(o, u, v, d, rx = 0) {
  if (o.axis === 'z') return mtx(o.at + o.n * d, v, u, rx, o.n > 0 ? Math.PI / 2 : -Math.PI / 2);
  return mtx(u, v, o.at + o.n * d, rx, o.n > 0 ? 0 : Math.PI);
}
/** segments [a, b] de la paroi entre les ouvertures (sous la hauteur v) */
function spans(a0, a1, holes, v, pad = 0.02) {
  const out = []; let cur = a0;
  for (const [a, b, hh] of [...holes].sort((p, q) => p[0] - q[0])) { if (v >= hh) continue; if (a - pad > cur) out.push([cur, a - pad]); cur = Math.max(cur, b + pad); }
  if (a1 > cur) out.push([cur, a1]);
  return out;
}
/** pose une rangée de panneaux sur [a0,a1] (module nominal W), entre les hauteurs v0..v1 */
function panelRow(B, o, a0, a1, v0, v1, W, mat, t, d0, parent, slotEvery = 0, slotMat = null) {
  const L = a1 - a0; if (L < 0.2) return;
  const n = Math.max(1, Math.round(L / W)), w = L / n, gap = 0.035, h = v1 - v0 - gap;
  for (let i = 0; i < n; i++) {
    const u = a0 + (i + 0.5) * w;
    if (slotEvery && i % slotEvery === slotEvery - 1 && w > 0.6) {
      // module de service : creux sombre (greebles uniquement dans le creux), filet d'accent vertical
      const ws = Math.min(0.42, w * 0.4), wr = w - ws - gap;
      put(B, chamferPanel(wr, h, t, 0.06, true), mat, wallM(o, u - ws / 2 - gap / 2, (v0 + v1) / 2, d0), parent);
      const us = u + wr / 2 + gap / 2;
      for (let k = 0; k < 4; k++) put(B, boxGeo(ws * (0.5 + 0.12 * (k % 3)), 0.09 + 0.05 * (k % 2), 0.05), k % 2 ? o.K.gunmetal : o.K.graphite, wallM(o, us, v0 + 0.25 + k * (h - 0.4) / 3.2, d0 + 0.02), parent);
      put(B, boxGeo(0.012, h * 0.7, 0.01), o.K.accent(o.accent), wallM(o, us - ws / 2 + 0.05, (v0 + v1) / 2, d0 + 0.03), parent);
      continue;
    }
    put(B, chamferPanel(w - gap, h, t, 0.06, true), mat === o.K.ceramic && (i + Math.round(a0)) % 3 === 1 ? o.K.ceramicWarm : mat, wallM(o, u, (v0 + v1) / 2, d0), parent);
  }
}

/**
 * Habillage d'une paroi plane.
 * o = { axis, at, n, a0, a1, y, h, holes: [[a, b, hDoor]], accent, K, mid: matériau du registre central,
 *       cove: true (gorge lumineuse), plinth: true (liseré de sol), W: module, slot: tous les n modules, parent }
 */
export function cladWall(B, o) {
  const K = o.K, y = o.y, h = o.h, holes = o.holes || [], W = o.W ?? 1.25, P = o.parent;
  const vPl = 0.11, vLow = Math.min(0.92, h - 0.02), vCove = o.coveAt ?? 2.66, vTop = h - 0.03;
  const base = o.base || K.gunmetal, top = o.top || K.acoustic, frame = o.frame || K.gunmetal, coveM = o.coveMat || K.cove;
  // fond sombre (les joints entre panneaux sont des creux), en tronçons autour des ouvertures
  for (const [a, b] of spans(o.a0, o.a1, holes, 0, 0)) put(B, boxGeo(b - a, h, 0.02), K.recess, wallM(o, (a + b) / 2, y + h / 2, 0.012), P);
  for (const [a, b, hh] of holes) if (hh < h) put(B, boxGeo(b - a, h - hh, 0.02), K.recess, wallM(o, (a + b) / 2, y + hh + (h - hh) / 2, 0.012), P);
  for (const [a, b] of spans(o.a0, o.a1, holes, 0.5)) {
    // plinthe en retrait + liseré de sol (couleur de la zone) + voile sur le sol
    if (o.plinth !== false) {
      put(B, boxGeo(b - a, vPl, 0.04), K.graphite, wallM(o, (a + b) / 2, y + vPl / 2, 0.03), P);
      put(B, boxGeo(b - a - 0.1, 0.012, 0.012), K.accent(o.accent), wallM(o, (a + b) / 2, y + vPl + 0.008, 0.075), P);
      put(B, planeGeo(b - a - 0.1, 0.45), K.wash(o.accent, 0.22), wallM(o, (a + b) / 2, y + 0.004, 0.08 + 0.225, Math.PI / 2), P);
    }
    panelRow(B, o, a, b, y + vPl + 0.02, y + vLow, W * 1.3, base, 0.05, 0.03, P);
    if (!o.low) panelRow(B, o, a, b, y + vLow + 0.02, y + vCove, W, o.mid || K.ceramic, 0.04, 0.03, P, o.slot ?? 3);
  }
  if (o.low) return;
  // registre haut : corniche, ruban caché, voile montant, panneaux acoustiques (au-dessus des portes aussi)
  for (const [a, b] of spans(o.a0, o.a1, holes, vCove)) {
    if (o.cove !== false) {
      put(B, chamferPanel(b - a - 0.04, 0.1, 0.12, 0.03, true), o.corniche || K.ceramic, wallM(o, (a + b) / 2, y + vCove + 0.06, 0.03), P);
      put(B, boxGeo(b - a - 0.1, 0.012, 0.03), coveM, wallM(o, (a + b) / 2, y + vCove + 0.12, 0.1), P);
      put(B, planeGeo(b - a - 0.1, Math.min(1.2, vTop - vCove - 0.1)), K.wash(o.washColor ?? 0xffe2c0, 0.42), wallM(o, (a + b) / 2, y + vCove + 0.13 + Math.min(1.2, vTop - vCove - 0.1) / 2, 0.075), P);
    }
    panelRow(B, o, a, b, y + vCove + 0.16, y + vTop, W, top, 0.03, 0.03, P);
  }
  for (const [a, b, hh] of holes) if (hh > vCove - 0.1 && hh + 0.5 < vTop) panelRow(B, o, a, b, y + hh + 0.26, y + vTop, W, top, 0.03, 0.03, P);
  // encadrements des ouvertures : jambages chanfreinés gunmetal, linteau avec filet d'accent
  for (const [a, b, hh] of holes) {
    if (hh >= h) continue;
    for (const u of [a - 0.09, b + 0.09]) put(B, chamferPanel(0.18, hh + 0.04, 0.1, 0.05, true), frame, wallM(o, u, y + (hh + 0.04) / 2, 0.02), P);
    put(B, chamferPanel(b - a + 0.36, 0.22, 0.1, 0.08, true), frame, wallM(o, (a + b) / 2, y + hh + 0.11, 0.02), P);
    put(B, boxGeo(b - a - 0.2, 0.02, 0.01), K.accent(o.accent), wallM(o, (a + b) / 2, y + hh + 0.12, 0.135), P);
    if (hh + 0.5 < vCove) panelRow(B, o, a, b, y + hh + 0.24, y + vCove, 2, o.mid || K.ceramic, 0.04, 0.03, P);
  }
}

/**
 * Plafond technique au-dessus d'un rectangle (x0..x1, z0..z1, sous-face à y) : rives pleines, deux fentes
 * lumineuses le long de z, travée centrale alternant panneaux acoustiques et caillebotis (réseaux visibles).
 */
export function techCeiling(B, K, x0, x1, z0, z1, y, o = {}) {
  const drop = o.drop ?? 0.22, yc = y - drop, W = x1 - x0, cx = (x0 + x1) / 2, L = z1 - z0, cz = (z0 + z1) / 2;
  const side = o.side ?? Math.min(1.1, W * 0.28), mid = W - 2 * side - 0.24, P = o.parent;
  put(B, boxGeo(W, 0.03, L), K.recess, mtx(cx, y - 0.02, cz), P);                    // fond (vide technique sombre)
  for (const s of [-1, 1]) {
    // rive : panneau céramique chanfreiné, descendu
    const xs = cx + s * (W / 2 - side / 2);
    const n = Math.max(1, Math.round(L / 2.4)), l = L / n;
    for (let i = 0; i < n; i++) put(B, chamferPanel(side - 0.04, l - 0.04, 0.05, 0.05, true), o.edgeMat || K.graphite, mtx(xs, yc, z0 + (i + 0.5) * l, Math.PI / 2), P);
    // fente lumineuse continue entre rive et travée centrale
    const xf = cx + s * (W / 2 - side - 0.06);
    put(B, boxGeo(0.035, 0.02, L - 0.1), o.slotMat || K.cove, mtx(xf, yc + 0.06, cz), P);
    put(B, boxGeo(0.12, drop, L), K.graphite, mtx(xf + s * 0.06, y - drop / 2, cz), P);
  }
  // travée centrale : modules de 1,2 m ; un sur trois en caillebotis, avec réseaux et veilleuse au-dessus
  const n = Math.max(1, Math.round(L / 1.2)), l = L / n, grate = o.grateEvery ?? 3;
  for (let i = 0; i < n; i++) {
    const z = z0 + (i + 0.5) * l;
    if (grate && i % grate === 1) {
      put(B, boxGeo(mid - 0.02, 0.025, l - 0.04), K.grating, mtx(cx, yc + 0.03, z), P);
      for (const dx of [-mid * 0.28, 0, mid * 0.3]) put(B, boxGeo(0.12 + 0.05 * (dx > 0), 0.12, l), dx ? K.gunmetal : K.graphite, mtx(cx + dx, y - 0.1, z), P);
      put(B, boxGeo(mid * 0.5, 0.01, 0.03), o.slotMat || K.cove, mtx(cx, y - 0.04, z), P);
    } else put(B, chamferPanel(mid - 0.04, l - 0.04, 0.04, 0.04, true), o.fieldMat || K.acoustic, mtx(cx, yc + 0.01, z, Math.PI / 2), P);
  }
}

/** liseré lumineux au sol le long d'un segment (accent de zone), légèrement encastré, avec voile */
export function floorLine(B, K, a, b, y, color, parent) {
  const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz), ry = Math.atan2(dx, dz), x = (a[0] + b[0]) / 2, z = (a[1] + b[1]) / 2;
  put(B, boxGeo(0.07, 0.012, L + 0.06), K.graphite, mtx(x, y + 0.004, z, 0, ry), parent);
  put(B, boxGeo(0.02, 0.012, L), K.accent(color), mtx(x, y + 0.008, z, 0, ry), parent);
  const F = mtx(x, y, z, 0, ry);
  for (const s of [-1, 1]) {
    const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(s, 0, 0), new THREE.Vector3(0, s, 0)).setPosition(s * 0.135, 0.006, 0);
    put(B, planeGeo(L, 0.25), K.wash(color, 0.14), F.clone().multiply(m), parent);
  }
}

// ------------------------------------------------------------------ mobilier continu
function extrudeX(key, pts, w, bevel = 0.012) {
  let g = GEO.get(key);
  if (g) return g;
  const s = new THREE.Shape(); pts.forEach(([z, y], i) => (i ? s.lineTo(z, y) : s.moveTo(z, y))); s.closePath();
  g = new THREE.ExtrudeGeometry(s, { depth: w - 2 * bevel, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, curveSegments: 4 });
  g.translate(0, 0, -(w - 2 * bevel) / 2); g.rotateY(-Math.PI / 2);   // profil (z, y) → extrusion le long de x
  GEO.set(key, g);
  return g;
}
// profil de pupitre : pied en retrait, genouillère, plan incliné, écran redressé (opérateur côté +z)
// Indices communs : 5 = nez, 6 → 7 = plan tactile, 7 → 8 = écran, 9 = sommet.
export const DESK = [[-0.42, 0], [0.02, 0], [0.02, 0.1], [-0.08, 0.5], [0.4, 0.68], [0.44, 0.74], [0.34, 0.8], [-0.12, 0.96], [-0.26, 1.38], [-0.34, 1.42], [-0.42, 1.36]];
/** variante basse (poste de pilotage sous verrière : l'écran ne masque pas la vue) */
export const DESK_LOW = [[-0.4, 0], [0.0, 0], [0.0, 0.1], [-0.1, 0.42], [0.36, 0.6], [0.4, 0.66], [0.3, 0.71], [-0.08, 0.8], [-0.2, 1.02], [-0.28, 1.05], [-0.4, 0.98]];

/**
 * Pupitre intégré à profil continu (largeur w) en (x, y, z), orienté ry (l'opérateur est côté +z local).
 * Corps graphite, joues céramique, écran redressé + plan tactile, filet d'accent au nez, holo discret au-dessus.
 */
export function consoleDesk(B, K, x, y, z, ry, w, color, kinds = ['sys', 'nav'], parent, prof = DESK, holo = true) {
  const base = mtx(x, y, z, 0, ry), at = (m) => base.clone().multiply(m), pk = prof === DESK ? 'd' : 'l';
  put(B, extrudeX('desk' + pk + w, prof, w - 0.1), K.graphite, base, parent);
  for (const s of [-1, 1]) put(B, extrudeX('cheek' + pk, prof.map(([zz, yy]) => [zz * 1.04 + 0.01, yy * 1.02]), 0.05, 0.008), K.ceramic, at(mtx(s * (w / 2 - 0.02), 0, 0)), parent);
  const up = deskSeg(prof, 7, 8), tp = deskSeg(prof, 6, 7);
  // écran redressé, plan tactile (normale vers l'opérateur et vers le haut)
  put(B, planeGeo(w - 0.3, up.L * 0.9), K.screen(kinds[0], color), at(mtx(0, up.y + 0.01, up.z + 0.012, -(Math.PI / 2 - up.a))), parent);
  put(B, planeGeo(w - 0.4, tp.L * 0.8), K.screen(kinds[1], color, 0.7), at(mtx(0, tp.y + 0.008, tp.z + 0.004, -(Math.PI / 2 - tp.a))), parent);
  put(B, boxGeo(w - 0.16, 0.012, 0.012), K.accent(color), at(mtx(0, prof[5][1] - 0.025, prof[5][0] - 0.01)), parent);
  put(B, planeGeo(w - 0.2, 0.5), K.wash(color, 0.16), at(mtx(0, 0.006, 0.28, Math.PI / 2)), parent);
  // holo : feuillet vertical au-dessus de l'écran, très discret
  if (holo) put(B, planeGeo(w * 0.6, 0.3), K.holo(kinds[1], color, 0.55), at(mtx(0, prof[9][1] + 0.2, prof[9][0] + 0.1, -0.12)), parent);
}
/** milieu, longueur et inclinaison d'un segment de profil */
function deskSeg(prof, a, b) {
  const [z0, y0] = prof[a], [z1, y1] = prof[b];
  return { z: (z0 + z1) / 2, y: (y0 + y1) / 2, L: Math.hypot(z1 - z0, y1 - y0), a: Math.atan2(y1 - y0, z0 - z1) };
}

// profil de siège coque : dossier galbé + assise, un seul tenant
const SEAT = [[-0.3, 1.18], [-0.22, 1.2], [-0.18, 0.62], [-0.08, 0.52], [0.26, 0.5], [0.3, 0.44], [0.24, 0.4], [-0.12, 0.42], [-0.26, 0.52], [-0.33, 0.7]];
const PAD = [[-0.17, 1.12], [-0.14, 0.64], [-0.06, 0.56], [0.24, 0.54], [0.24, 0.5], [-0.08, 0.5], [-0.2, 0.6], [-0.22, 1.1]];
/** siège de poste à coque continue (face +z local), pied central et embase */
export function shellSeat(B, K, x, y, z, ry, mat, parent) {
  const base = mtx(x, y, z, 0, ry), at = (m) => base.clone().multiply(m);
  put(B, extrudeX('seat', SEAT, 0.56, 0.02), mat || K.ceramic, base, parent);
  put(B, extrudeX('seatpad', PAD, 0.46, 0.015), K.upholstery, at(mtx(0, 0, 0.012)), parent);
  let g = GEO.get('seatcol'); if (!g) { g = new THREE.CylinderGeometry(0.06, 0.08, 0.4, 10); GEO.set('seatcol', g); }
  put(B, g, K.gunmetal, at(mtx(0, 0.2, 0)), parent);
  let d = GEO.get('seatbase'); if (!d) { d = new THREE.CylinderGeometry(0.26, 0.3, 0.04, 8); GEO.set('seatbase', d); }
  put(B, d, K.graphite, at(mtx(0, 0.02, 0)), parent);
  for (const s of [-1, 1]) put(B, boxGeo(0.05, 0.05, 0.36), K.gunmetal, at(mtx(s * 0.31, 0.68, 0.04)), parent);   // accoudoirs
}

/** écran mural encastré : creux sombre, cadre chanfreiné, image, filet d'accent sous l'écran */
export function wallScreen(B, K, o, u, v, w, h, kind, color, parent) {
  put(B, chamferPanel(w + 0.16, h + 0.16, 0.06, 0.07, true), K.gunmetal, wallM(o, u, v, 0.03), parent);
  put(B, planeGeo(w, h), K.screen(kind, color), wallM(o, u, v, 0.03 + 0.06 + 0.032), parent);
  put(B, boxGeo(w * 0.6, 0.012, 0.012), K.accent(color), wallM(o, u, v - h / 2 - 0.12, 0.1), parent);
}
export { wallM };


// ------------------------------------------------------------------ porte à segments (instanciée)
// Les lames de toutes les portes d'un pont partagent quelques maillages instanciés (lame centrale + filet d'accent
// dans une géométrie à deux groupes, lames extérieures teintées par instance, voyants) : 3 à 4 maillages par pont
// au lieu de 9 objets par porte. La pose n'est recalculée que lorsque l'ouverture change.
const _lm = new THREE.Matrix4(), _lq = new THREE.Quaternion(), _lp = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _lc = new THREE.Color();
/**
 * Pose d'une lame (appelée par la mise à jour de la porte, aucune fermeture) : chaque lame rentre dans l'embrasure
 * avec un léger retard selon son rang (k = 0 : la plus centrale part en dernier).
 */
export function segLeafPose(l, e, axis) {
  if (l.e === e) return;
  l.e = e;
  const d = Math.min(1, Math.max(0, e * 1.5 - (l.n - 1 - l.k) * 0.25));
  const f = d * d * (3 - 2 * d), off = l.end * f;
  _lp.copy(l.base);
  if (axis === 'x') _lp.z += off; else _lp.x += off;
  l.im.setMatrixAt(l.idx, _lm.compose(_lp, _lq.setFromAxisAngle(_up, l.ry), _one));
  l.im.instanceMatrix.needsUpdate = true;
}
/** voyant de porte instancié : vert fermé, ambre ouvert (mis à jour seulement au changement d'état) */
export function segLamp(L, on) {
  if (L.on === on) return;
  L.on = on;
  L.im.setColorAt(L.idx, _lc.setRGB(on ? 3 : 0.4, on ? 2.2 : 3, on ? 0.5 : 0.6));
  L.im.instanceColor.needsUpdate = true;
}
/** géométrie d'une lame (chanfrein haut côté centre pour la lame centrale) */
export function segLeafGeo(w, h, t, chamferTop) {
  const k = `leaf${w.toFixed(3)}|${h.toFixed(3)}|${t}|${chamferTop}`;
  let g = GEO.get(k);
  if (g) return g;
  const s = new THREE.Shape(), x = w / 2, y = h / 2, c = chamferTop ? Math.min(0.25, w * 0.6) : 0.02;
  s.moveTo(-x, -y); s.lineTo(x, -y); s.lineTo(x, y - c); s.lineTo(x - c, y); s.lineTo(-x, y); s.closePath();
  g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, -t / 2);
  GEO.set(k, g);
  return g;
}
/** lame centrale + filet d'accent vertical : deux groupes (matériaux [lame, accent]) */
export function segCentralGeo(w, h, sw) {
  const k = `leafc${w.toFixed(3)}|${h.toFixed(3)}`;
  let g = GEO.get(k);
  if (g) return g;
  const seam = new THREE.BoxGeometry(0.014, h * 0.62, 0.062).toNonIndexed();
  seam.translate(sw / 2 - 0.05, -h * 0.08, 0);
  const leaf = segLeafGeo(w, h, 0.05, true).clone(); leaf.clearGroups();
  g = mergeGeometries([leaf, seam], true);
  GEO.set(k, g);
  return g;
}
/**
 * Crée les maillages instanciés des portes à segments. `leaves` : lames décrites par les portes
 * ({ deck, k, n, accent, sw, h, base, ry, end, axis }) ; `lamps` : voyants ({ deck, pos, axis }).
 * Renvoie les paires [pont, maillage] (à ranger dans le masquage par pont).
 */
export function segDoorMeshes(mats, leaves, lamps) {
  const K = interiorKit(mats), groups = new Map(), out = [];
  for (const l of leaves) {
    const key = l.deck + '|' + (l.k === 0 ? 'c' + l.accent : 'o') + '|' + l.sw.toFixed(3) + '|' + l.h;
    let g = groups.get(key); if (!g) groups.set(key, (g = [])); g.push(l);
  }
  for (const list of groups.values()) {
    const l0 = list[0], central = l0.k === 0;
    const im = new THREE.InstancedMesh(central ? segCentralGeo(l0.sw + 0.02, l0.h, l0.sw) : segLeafGeo(l0.sw + 0.02, l0.h, 0.05, false),
      central ? [K.ceramic, K.accent(l0.accent)] : K.gunmetal, list.length);
    list.forEach((l, i) => {
      l.im = im; l.idx = i; l.e = -1;
      if (!central) im.setColorAt(i, _lc.setScalar(l.k === 1 ? 1 : 0.42));
      segLeafPose(l, 0, l.axis);
    });
    out.push([l0.deck, im]);
  }
  const byDeck = new Map();
  for (const L of lamps) { let g = byDeck.get(L.deck); if (!g) byDeck.set(L.deck, (g = [])); g.push(L); }
  for (const [deck, list] of byDeck) {
    const im = new THREE.InstancedMesh(boxGeo(0.4, 0.08, 0.06), new THREE.MeshBasicMaterial({ color: 0xffffff }), list.length);
    list.forEach((L, i) => {
      L.im = im; L.idx = i; L.on = null;
      im.setMatrixAt(i, _lm.compose(L.pos, _lq.setFromAxisAngle(_up, L.axis === 'x' ? Math.PI / 2 : 0), _one));
      segLamp(L, false);
    });
    out.push([deck, im]);
  }
  for (const [, im] of out) { im.frustumCulled = false; im.castShadow = false; im.receiveShadow = true; im.instanceMatrix.needsUpdate = true; }
  return out;
}

// ------------------------------------------------------------------ pièces de vie (bois, tissu, gorges)
/**
 * Plafond à gorges : soffites périphériques sombres (lèvre qui cache un ruban émissif chaud), champ central
 * en retrait (panneaux acoustiques ou tissu), voile additif qui simule la lumière rasante de la gorge sur le
 * champ, liseuses ponctuelles (émissif) dans les soffites. Sous-face de la dalle à y.
 */
export function coveCeiling(B, K, x0, x1, z0, z1, y, o = {}) {
  const band = o.band ?? 0.6, drop = o.drop ?? 0.3, W = x1 - x0, L = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, P = o.parent;
  const bm = o.bandMat || K.graphite, fm = o.field || K.acoustic, cm = o.coveMat || K.coveWarm, wc = o.washColor ?? 0xffc890;
  const yb = y - drop, fw = W - 2 * band, fl = L - 2 * band;
  put(B, boxGeo(W, 0.03, L), K.recess, mtx(cx, y - 0.02, cz), P);
  // soffites : sous-face + retombée intérieure (lèvre) ; ruban émissif posé derrière la lèvre
  const sides = [[cx, z0 + band / 2, W, band, 0], [cx, z1 - band / 2, W, band, 0], [x0 + band / 2, cz, band, fl, 1], [x1 - band / 2, cz, band, fl, 1]];
  sides.forEach(([x, z, w, d, alongZ], i) => {
    put(B, boxGeo(w, 0.06, d), bm, mtx(x, yb, z), P);
    const s = i % 2 ? -1 : 1, len = alongZ ? fl : fw;
    const lx = alongZ ? x + s * (band / 2 - 0.02) : cx, lz = alongZ ? cz : z + s * (band / 2 - 0.02);
    put(B, alongZ ? boxGeo(0.03, 0.16, len) : boxGeo(len, 0.16, 0.03), bm, mtx(lx, yb + 0.05, lz), P);
    put(B, alongZ ? boxGeo(0.03, 0.012, len - 0.1) : boxGeo(len - 0.1, 0.012, 0.03), cm, mtx(lx - (alongZ ? s * 0.08 : 0), yb + 0.04, lz - (alongZ ? 0 : s * 0.08)), P);
    // liseuses dans la sous-face
    const n = Math.max(1, Math.floor((alongZ ? d : w - 2 * band) / 1.6));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n - 0.5;
      put(B, boxGeo(0.07, 0.01, 0.07), cm, mtx(alongZ ? x : x + t * (w - 2 * band), yb - 0.032, alongZ ? z + t * d : z), P);
    }
    // voile : lumière rasante de la gorge sur le champ central (opaque côté gorge)
    const ry = alongZ ? (s > 0 ? Math.PI / 2 : -Math.PI / 2) : (s > 0 ? 0 : Math.PI);
    const hh = Math.min(1.4, (alongZ ? fw : fl) / 2);
    const ex = alongZ ? lx + s * (0.015 + hh / 2) : cx, ez = alongZ ? cz : lz + s * (0.015 + hh / 2);
    put(B, planeGeo(len - 0.1, hh), K.wash(wc, 0.3), mtx(ex, y - 0.07, ez, Math.PI / 2, ry), P);
  });
  // champ central : grands panneaux (module ~2,4 m)
  const nx = Math.max(1, Math.round(fw / 2.4)), nz = Math.max(1, Math.round(fl / 2.4)), pw = fw / nx, pl = fl / nz;
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) put(B, chamferPanel(pw - 0.05, pl - 0.05, 0.03, 0.06, true), fm, mtx(x0 + band + (i + 0.5) * pw, y - 0.045, z0 + band + (j + 0.5) * pl, Math.PI / 2), P);
}

// profils (z, y) du mobilier continu : avant = +z local, extrusion le long de x
const BQ_SHELL = [[-0.46, 0.07], [0.34, 0.07], [0.38, 0.11], [0.38, 0.33], [-0.27, 0.33], [-0.27, 0.9], [-0.33, 0.95], [-0.46, 0.95]];
const BQ_SEAT = [[-0.27, 0.33], [0.36, 0.33], [0.4, 0.38], [0.38, 0.47], [0.33, 0.5], [-0.25, 0.5]];
const BQ_BACK = [[-0.27, 0.5], [-0.14, 0.5], [-0.08, 0.56], [-0.1, 0.84], [-0.17, 0.9], [-0.27, 0.9]];
const BENCH_SHELL = [[-0.3, 0.07], [0.27, 0.07], [0.31, 0.11], [0.31, 0.33], [-0.3, 0.33]];
const BENCH_SEAT = [[-0.3, 0.33], [0.29, 0.33], [0.33, 0.38], [0.31, 0.46], [0.26, 0.48], [-0.3, 0.48]];
/** point local (lx, lz) d'un meuble posé en (x, z) et tourné de ry → monde */
function localXZ(x, z, ry, lx, lz) { return [x + lx * Math.cos(ry) + lz * Math.sin(ry), z - lx * Math.sin(ry) + lz * Math.cos(ry)]; }

/**
 * Banquette continue de longueur `len` (coque bois, assise et dossier en tissu, socle en retrait avec liseré
 * chaud) ; assise à 0,5 m comme les canapés qu'elle remplace. `back: false` : banc sans dossier (devant une baie).
 */
export function banquette(B, K, x, y, z, ry, len, fabric, o = {}) {
  const base = mtx(x, y, z, 0, ry), at = (m) => base.clone().multiply(m), back = o.back !== false, f = fabric || K.fabric();
  put(B, extrudeX(`bqs${back}${len.toFixed(2)}`, back ? BQ_SHELL : BENCH_SHELL, len, 0.015), o.shell || K.wood, base);
  put(B, extrudeX(`bqa${back}${len.toFixed(2)}`, back ? BQ_SEAT : BENCH_SEAT, len - 0.04, 0.02), f, base);
  if (back) put(B, extrudeX(`bqb${len.toFixed(2)}`, BQ_BACK, len - 0.04, 0.02), f, base);
  const d0 = back ? -0.46 : -0.3, d1 = back ? 0.38 : 0.31;
  put(B, boxGeo(len - 0.12, 0.07, d1 - d0 - 0.12), K.graphite, at(mtx(0, 0.035, (d0 + d1) / 2 - 0.02)));
  put(B, boxGeo(len - 0.2, 0.01, 0.015), K.coveWarm, at(mtx(0, 0.012, d1 - 0.09)));
  const [cx, cz] = localXZ(x, z, ry, 0, (d0 + d1) / 2);
  B.colliderBox(len, 0.5, d1 - d0, [cx, y + 0.25, cz], [0, ry, 0]);
}

/** table basse : plateau bois chanfreiné, socle sombre en retrait, liseré chaud au pied */
export function lowTable(B, K, x, y, z, ry, w, d, h = 0.4) {
  const base = mtx(x, y, z, 0, ry), at = (m) => base.clone().multiply(m);
  put(B, chamferPanel(w, d, 0.05, 0.12), K.wood, at(mtx(0, h - 0.08, 0, -Math.PI / 2)));
  put(B, boxGeo(w - 0.3, h - 0.08, d - 0.24), K.graphite, at(mtx(0, (h - 0.08) / 2, 0)));
  put(B, boxGeo(w - 0.34, 0.01, 0.012), K.coveWarm, at(mtx(0, 0.01, d / 2 - 0.11)));
  B.colliderBox(w, h, d, [x, y + h / 2, z], [0, ry, 0]);
}

/** table de réfectoire : plateau octogonal bois sur fût sombre, embase (plateau à la hauteur h) */
export function diningTable(B, K, x, y, z, r, h = 0.738) {
  let top = GEO.get('dtop' + r); if (!top) { top = new THREE.CylinderGeometry(r, r * 0.97, 0.05, 8); GEO.set('dtop' + r, top); }
  let col = GEO.get('dcol'); if (!col) { col = new THREE.CylinderGeometry(0.11, 0.14, 1, 8); GEO.set('dcol', col); }
  let foot = GEO.get('dfoot'); if (!foot) { foot = new THREE.CylinderGeometry(0.36, 0.42, 0.05, 8); GEO.set('dfoot', foot); }
  put(B, top, K.wood, mtx(x, y + h - 0.025, z, 0, Math.PI / 8));
  put(B, col, K.graphite, new THREE.Matrix4().compose(new THREE.Vector3(x, y + h / 2, z), new THREE.Quaternion(), new THREE.Vector3(1, h - 0.05, 1)));
  put(B, foot, K.graphite, mtx(x, y + 0.025, z, 0, Math.PI / 8));
}

/**
 * Comptoir continu (cuisine, bar) de longueur `len`, profondeur `d`, plan à la hauteur `h` : corps en profil
 * (pied en retrait), plan débordant, filet d'accent sous le nez. Avant = +z local.
 */
export function counterRun(B, K, x, y, z, ry, len, d, h, o = {}) {
  const base = mtx(x, y, z, 0, ry), at = (m) => base.clone().multiply(m), z0 = -d / 2, z1 = d / 2 - 0.04;
  const prof = [[z0, 0], [z1 - 0.1, 0], [z1 - 0.1, 0.1], [z1, 0.14], [z1, h - 0.08], [z0, h - 0.08]];
  put(B, extrudeX(`ctr${len.toFixed(2)}|${d}|${h}`, prof, len, 0.012), o.body || K.wood, base);
  put(B, chamferPanel(len + 0.04, d + 0.04, 0.05, 0.06), o.top || K.ceramic, at(mtx(0, h - 0.08, 0.02, -Math.PI / 2)));
  put(B, boxGeo(len - 0.1, 0.012, 0.012), K.accent(o.accent ?? ZONE.equipage), at(mtx(0, h - 0.1, z1 + 0.005)));
  put(B, boxGeo(len - 0.3, 0.01, 0.012), K.coveWarm, at(mtx(0, 0.012, z1 - 0.12)));
  B.colliderBox(len, h, d, [x, y + h / 2, z], [0, ry, 0]);
}

/**
 * Bureau-étagère continu contre une paroi (cabines) : plan de travail (de u0d à u1), caisson, tablette haute
 * à liseuse et voile chaud sur la paroi (de u0 à u1). Paroi o = { axis, at, n }.
 */
export function wallDesk(B, K, o, u0, u1, y, u0d = u0) {
  const L = u1 - u0, Ld = u1 - u0d;
  put(B, boxGeo(Ld, 0.04, 0.56), K.wood, wallM(o, (u0d + u1) / 2, y + 0.74, 0.1 + 0.28));
  put(B, boxGeo(0.45, 0.68, 0.5), K.graphite, wallM(o, u1 - 0.3, y + 0.38, 0.1 + 0.27));
  put(B, boxGeo(L, 0.035, 0.3), K.wood, wallM(o, (u0 + u1) / 2, y + 1.95, 0.1 + 0.15));
  put(B, boxGeo(L - 0.1, 0.01, 0.015), K.coveWarm, wallM(o, (u0 + u1) / 2, y + 1.928, 0.1 + 0.26));
  put(B, planeGeo(L - 0.1, 0.9), K.wash(0xffc890, 0.2), wallM(o, (u0 + u1) / 2, y + 1.9 - 0.45, 0.115, Math.PI));
  const p = new THREE.Vector3().setFromMatrixPosition(wallM(o, (u0d + u1) / 2, y + 0.38, 0.38));
  B.colliderBox(o.axis === 'z' ? 0.56 : Ld, 0.76, o.axis === 'z' ? Ld : 0.56, [p.x, p.y, p.z]);
}

/** fenêtre-écran encastrée (cabines sans hublot réel) : cadre chanfreiné, ciel étoilé */
export function porthole(B, K, o, u, v, w, h) {
  put(B, chamferPanel(w + 0.18, h + 0.18, 0.07, 0.12, true), K.gunmetal, wallM(o, u, v, 0.03));
  put(B, planeGeo(w, h), K.porthole, wallM(o, u, v, 0.03 + 0.07 + 0.035));
}

/** garde-corps continu : poteaux fins, vitrage, main courante gunmetal à filet d'accent intégré, plinthe */
export function railRun(B, K, a, b, y, accent, glass) {
  const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz), ry = Math.atan2(dx, dz), x = (a[0] + b[0]) / 2, z = (a[1] + b[1]) / 2;
  const F = mtx(x, y, z, 0, ry), at = (m) => F.clone().multiply(m);
  put(B, boxGeo(0.12, 0.1, L), K.graphite, at(mtx(0, 0.05, 0)));
  put(B, boxGeo(0.02, 0.86, L - 0.04), glass, at(mtx(0, 0.55, 0)));
  put(B, boxGeo(0.09, 0.05, L + 0.04), K.gunmetal, at(mtx(0, 1.04, 0)));
  for (const s of [-1, 1]) put(B, boxGeo(0.012, 0.012, L - 0.1), K.accent(accent), at(mtx(s * 0.04, 1.012, 0)));
  const n = Math.max(1, Math.round(L / 1.6));
  for (let i = 0; i <= n; i++) put(B, boxGeo(0.05, 1.0, 0.05), K.gunmetal, at(mtx(0, 0.5, -L / 2 + (i * L) / n)));
  B.colliderBox(L, 1.1, 0.1, [x, y + 0.55, z], [0, ry + Math.PI / 2, 0]);
}
