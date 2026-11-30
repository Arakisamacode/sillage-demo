import * as THREE from 'three';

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
  K = {
    recess: new THREE.MeshStandardMaterial({ color: 0x15181b, roughness: 0.8, metalness: 0.3 }),
    ceramic: mats.smooth(0xc9ccc8, 0.55, 0.0, { grime: 0.25, scratch: 0.25, rust: 0 }),
    ceramicWarm: mats.smooth(0x8f8b84, 0.6, 0.0, { grime: 0.3, scratch: 0.3, rust: 0 }),
    gunmetal: mats.smooth(0x3a3f44, 0.38, 0.85, { grime: 0.35, scratch: 0.55, rust: 0 }),
    graphite: mats.smooth(0x1c1f23, 0.5, 0.35, { grime: 0.2, scratch: 0.3, rust: 0 }),
    acoustic: mats.plastic(0x2e3236, 0.96),
    floor: mats.smooth(0x17191c, 0.85, 0.0, { grime: 0.45, scratch: 0.3, rust: 0, floor: 0 }),
    floorInlay: mats.smooth(0x3a3f44, 0.5, 0.5, { grime: 0.3, scratch: 0.6, rust: 0, floor: 0 }),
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
  K.floor.envMapIntensity = 0.35; K.floorInlay.envMapIntensity = 0.5;
  KITS.set(mats, K);
  return K;
}

// ------------------------------------------------------------------ géométries partagées
/** panneau chanfreiné (face avant +z, dos en z = 0) : coins haut-gauche et bas-droit plus coupés */
export function chamferPanel(w, h, t = 0.04, c = 0.06) {
  const k = `p${w.toFixed(3)}|${h.toFixed(3)}|${t}|${c}`;
  let g = GEO.get(k);
  if (g) return g;
  const a = Math.min(c, w * 0.3, h * 0.3), b = a * 0.35, x = w / 2, y = h / 2;
  const s = new THREE.Shape();
  s.moveTo(-x + a, y); s.lineTo(x - b, y); s.lineTo(x, y - b); s.lineTo(x, -y + a); s.lineTo(x - a, -y); s.lineTo(-x + b, -y); s.lineTo(-x, -y + b); s.lineTo(-x, y - a); s.closePath();
  const bt = Math.min(0.015, t * 0.4);
  g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: true, bevelThickness: bt, bevelSize: Math.min(0.012, a * 0.4), bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, bt);
  GEO.set(k, g);
  return g;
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
      put(B, chamferPanel(wr, h, t), mat, wallM(o, u - ws / 2 - gap / 2, (v0 + v1) / 2, d0), parent);
      const us = u + wr / 2 + gap / 2;
      for (let k = 0; k < 4; k++) put(B, boxGeo(ws * (0.5 + 0.12 * (k % 3)), 0.09 + 0.05 * (k % 2), 0.05), k % 2 ? o.K.gunmetal : o.K.graphite, wallM(o, us, v0 + 0.25 + k * (h - 0.4) / 3.2, d0 + 0.02), parent);
      put(B, boxGeo(0.012, h * 0.7, 0.01), o.K.accent(o.accent), wallM(o, us - ws / 2 + 0.05, (v0 + v1) / 2, d0 + 0.03), parent);
      continue;
    }
    put(B, chamferPanel(w - gap, h, t), mat === o.K.ceramic && (i + Math.round(a0)) % 3 === 1 ? o.K.ceramicWarm : mat, wallM(o, u, (v0 + v1) / 2, d0), parent);
  }
}

/**
 * Habillage d'une paroi plane.
 * o = { axis, at, n, a0, a1, y, h, holes: [[a, b, hDoor]], accent, K, mid: matériau du registre central,
 *       cove: true (gorge lumineuse), plinth: true (liseré de sol), W: module, slot: tous les n modules, parent }
 */
export function cladWall(B, o) {
  const K = o.K, y = o.y, h = o.h, holes = o.holes || [], W = o.W ?? 1.25, P = o.parent;
  const vPl = 0.11, vLow = 0.92, vCove = o.coveAt ?? 2.66, vTop = h - 0.03;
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
    panelRow(B, o, a, b, y + vPl + 0.02, y + vLow, W * 1.3, K.gunmetal, 0.05, 0.03, P);
    if (!o.low) panelRow(B, o, a, b, y + vLow + 0.02, y + vCove, W, o.mid || K.ceramic, 0.04, 0.03, P, o.slot ?? 3);
  }
  if (o.low) return;
  // registre haut : corniche, ruban caché, voile montant, panneaux acoustiques (au-dessus des portes aussi)
  for (const [a, b] of spans(o.a0, o.a1, holes, vCove)) {
    if (o.cove !== false) {
      put(B, chamferPanel(b - a - 0.04, 0.1, 0.12, 0.03), K.ceramic, wallM(o, (a + b) / 2, y + vCove + 0.06, 0.03), P);
      put(B, boxGeo(b - a - 0.1, 0.012, 0.03), K.cove, wallM(o, (a + b) / 2, y + vCove + 0.12, 0.1), P);
      put(B, planeGeo(b - a - 0.1, Math.min(1.2, vTop - vCove - 0.1)), K.wash(0xffe2c0, 0.42), wallM(o, (a + b) / 2, y + vCove + 0.13 + Math.min(1.2, vTop - vCove - 0.1) / 2, 0.075), P);
    }
    panelRow(B, o, a, b, y + vCove + 0.16, y + vTop, W, K.acoustic, 0.03, 0.03, P);
  }
  for (const [a, b, hh] of holes) if (hh > vCove - 0.1 && hh + 0.5 < vTop) panelRow(B, o, a, b, y + hh + 0.26, y + vTop, W, K.acoustic, 0.03, 0.03, P);
  // encadrements des ouvertures : jambages chanfreinés gunmetal, linteau avec filet d'accent
  for (const [a, b, hh] of holes) {
    if (hh >= h) continue;
    for (const u of [a - 0.09, b + 0.09]) put(B, chamferPanel(0.18, hh + 0.04, 0.1, 0.05), K.gunmetal, wallM(o, u, y + (hh + 0.04) / 2, 0.02), P);
    put(B, chamferPanel(b - a + 0.36, 0.22, 0.1, 0.08), K.gunmetal, wallM(o, (a + b) / 2, y + hh + 0.11, 0.02), P);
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
    for (let i = 0; i < n; i++) put(B, chamferPanel(side - 0.04, l - 0.04, 0.05, 0.05), o.edgeMat || K.graphite, mtx(xs, yc, z0 + (i + 0.5) * l, Math.PI / 2), P);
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
    } else put(B, chamferPanel(mid - 0.04, l - 0.04, 0.04, 0.04), K.acoustic, mtx(cx, yc + 0.01, z, Math.PI / 2), P);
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
  put(B, chamferPanel(w + 0.16, h + 0.16, 0.06, 0.07), K.gunmetal, wallM(o, u, v, 0.03), parent);
  put(B, planeGeo(w, h), K.screen(kind, color), wallM(o, u, v, 0.03 + 0.06 + 0.032), parent);
  put(B, boxGeo(w * 0.6, 0.012, 0.012), K.accent(color), wallM(o, u, v - h / 2 - 0.12, 0.1), parent);
}
export { wallM };

// ------------------------------------------------------------------ porte à segments
/**
 * Pose de lame d'une porte à segments (appelée par la mise à jour de la porte, aucune fermeture) :
 * chaque lame rentre dans l'embrasure avec un léger retard selon son rang (k = 0 : la plus centrale part en dernier).
 */
export function segLeafPose(l, e, axis) {
  const d = Math.min(1, Math.max(0, e * 1.5 - (l.n - 1 - l.k) * 0.25));
  const f = d * d * (3 - 2 * d), off = l.end * f;
  l.g.position.copy(l.base);
  if (axis === 'x') l.g.position.z += off; else l.g.position.x += off;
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
