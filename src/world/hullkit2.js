import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { FONT, canvas as mkCanvas, erode, seed as seedRand } from './signage.js';

// =====================================================================================================
// HULLKIT 2 — coques lisses « used future » pour les vaisseaux (remplace la mosaïque de plaques de
// hullkit.js/platedHull pour les nouvelles coques ; platedHull reste disponible pour ses appelants).
//
// Conventions (toutes les fonctions) :
//  - repère local du vaisseau : X = tribord (droite), Y = haut, Z = arrière (le nez est vers -Z) ;
//  - unités en mètres ; les UV produites sont en mètres / texSize (texSize = 1 par défaut), donc les
//    matériaux doivent être créés avec `mats.paint(c, { kind: 'hull', uv: 1 })` (cf. kitMaterials) ;
//  - les fonctions renvoient des BufferGeometry (ou des listes de « pièces » {geo, role}) à poser avec
//    Builder.add / ShipCtx.add : tout est fusionné par matériau → peu d'appels de rendu, tableaux libérés.
//
// API principale :
//  skinHull(stations, opts)  → coque lissée (sections superellipse / trapèze chanfreiné-arrondi)
//      hull.geometry, hull.cap0, hull.cap1, hull.at(z), hull.point(z, angle, ds), hull.patch(...),
//      hull.band(...), hull.strip(...)  (décalcomanies conformes, verrières, nervures, cadres)
//  nozzle(opts)              → tuyère en cloche (LatheGeometry) : pièces outer/inner/lip/glow/mech/chrome
//  nozzleMaterials(mats, o)  → matériaux de tuyère, avec setThrust(k) pilotable à l'exécution
//  LiveryAtlas               → une texture canvas par vaisseau (bandes, immatriculation, chevrons)
//  kitMaterials(mats, o)     → palette réaliste (coque peinte blanc cassé, composite sombre, métal nu…)
//  détails : bevelBox, rcsBlock, antenna, radiator, lightPod, dockingClamp, landingStrut, ventPanel, wingPanel
//  addParts(add, parts, matSet, pos, rot) → pose une liste de pièces avec un jeu de matériaux
//  sootDecal(hull, region, o)  → trace de suie conforme (région dessinée par LiveryAtlas.soot / sootRegion)
//  bakeOcclusion(geo, boxes, o) → occlusion ambiante analytique (boîtes d'occultation) en couleurs de sommet
//  setKitDetail(k)           → finesse globale des tuyères / jambes de train (0,7 en qualité basse)
//
// Ombres : les petits détails (reliefs, bandes, nervures, décalcomanies, petites boîtes, tiges fines, pièces
// de moins de ~1 m posées par addParts) sont marqués `geo.userData.castShadow = false` ; Builder.add n'en fait
// pas projeter l'ombre (sauf opts.cast explicite). La peau principale et les grosses pièces projettent toujours.
// =====================================================================================================

const TAU = Math.PI * 2;
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** finesse globale des pièces tournées (tuyères, train) : 1 = nominal ; main.js passe 0,7 en qualité basse */
let DETAIL = 1;
export function setKitDetail(k) { DETAIL = Math.max(0.4, Math.min(1.5, k)); }
const segOf = (n, min = 8) => Math.max(min, Math.round(n * DETAIL));

/** marque une géométrie de détail : pas d'ombre portée (Builder.add respecte geo.userData.castShadow) */
export function noShadow(g) { g.userData.castShadow = false; return g; }

// ----------------------------------------------------------------------------------------- sections

const DENSE = 192; // points du contour dense avant ré-échantillonnage

/**
 * Paramètres d'une station (tous en mètres, demi-dimensions) :
 *  z      : position le long du vaisseau
 *  w, h   : demi-largeur (bas) et demi-hauteur (haut) ; hb : demi-hauteur sous le centre (défaut h)
 *  tw     : demi-largeur au sommet (défaut w) → sections trapézoïdales (flancs inclinés)
 *  x, y   : centre de la section
 *  mode superellipse : n (2 = ellipse, 3-4 = carré arrondi, 6+ = presque rectangle)
 *  mode polygone     : r (rayon d'arrondi des angles) et/ou c (chanfrein des 4 coins, en m) — dès que
 *                      r ou c est défini, la section est un trapèze chanfreiné puis arrondi : arêtes
 *                      « dures » biseautées comme une vraie tôle pliée.
 *  fb     : aplatissement du ventre (0..1, mode superellipse)
 */
function normStation(s) {
  return {
    z: s.z, w: s.w, h: s.h, hb: s.hb ?? s.h, tw: s.tw ?? s.w, x: s.x ?? 0, y: s.y ?? 0,
    n: s.n ?? 2.5, fb: s.fb ?? 0, r: s.r ?? 0, c: s.c ?? 0, poly: s.r !== undefined || s.c !== undefined,
  };
}
const KEYS = ['w', 'h', 'hb', 'tw', 'x', 'y', 'n', 'fb', 'r', 'c'];

/** contour dense fermé (CCW vu depuis +Z, départ au milieu du ventre), relatif au centre */
function denseContour(p) {
  const pts = [];
  if (!p.poly) {
    for (let i = 0; i < DENSE; i++) {
      const t = -Math.PI / 2 + (i / DENSE) * TAU;
      const c = Math.cos(t), s = Math.sin(t);
      const k = Math.max(0, s); // 0 en bas, 1 en haut : interpolation largeur bas→haut
      const hw = p.w + (p.tw - p.w) * k;
      const x = Math.sign(c) * Math.pow(Math.abs(c), 2 / p.n) * hw;
      let y = Math.sign(s) * Math.pow(Math.abs(s), 2 / p.n) * (s < 0 ? p.hb : p.h);
      if (s < 0) y *= 1 - p.fb;
      pts.push([x, y]);
    }
    return pts;
  }
  // trapèze : coins BD, HD, HG, BG
  const corners = [[p.w, -p.hb], [p.tw, p.h], [-p.tw, p.h], [-p.w, -p.hb]];
  // chanfrein : chaque coin devient deux sommets
  let poly = [];
  const cm = Math.max(0, Math.min(p.c, Math.min(p.w, p.tw, p.h, p.hb) * 0.9));
  for (let i = 0; i < 4; i++) {
    const P = corners[i], A = corners[(i + 3) % 4], B = corners[(i + 1) % 4];
    if (cm > 1e-4) {
      const da = Math.hypot(A[0] - P[0], A[1] - P[1]), db = Math.hypot(B[0] - P[0], B[1] - P[1]);
      poly.push([P[0] + (A[0] - P[0]) * cm / da, P[1] + (A[1] - P[1]) * cm / da]);
      poly.push([P[0] + (B[0] - P[0]) * cm / db, P[1] + (B[1] - P[1]) * cm / db]);
    } else poly.push(P);
  }
  // arrondi de chaque sommet (rayon limité par la longueur des arêtes)
  const out = [];
  const nArc = 10;
  for (let i = 0; i < poly.length; i++) {
    const P = poly[i], A = poly[(i + poly.length - 1) % poly.length], B = poly[(i + 1) % poly.length];
    const ax = A[0] - P[0], ay = A[1] - P[1], bx = B[0] - P[0], by = B[1] - P[1];
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    const ang = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
    const tanHalf = Math.tan(ang / 2);
    let r = p.r;
    let d = tanHalf > 1e-6 ? r / tanHalf : 0;
    const dmax = Math.min(la, lb) * 0.48;
    if (d > dmax) { d = dmax; r = d * tanHalf; }
    if (r < 1e-4 || d < 1e-4) { out.push(P); continue; }
    const p0 = [P[0] + ax / la * d, P[1] + ay / la * d], p1 = [P[0] + bx / lb * d, P[1] + by / lb * d];
    // arc de p0 à p1 (Bézier quadratique de contrôle P : assez proche d'un cercle pour un rendu lissé)
    for (let k = 0; k <= nArc; k++) {
      const t = k / nArc, u = 1 - t;
      out.push([u * u * p0[0] + 2 * u * t * P[0] + t * t * p1[0], u * u * p0[1] + 2 * u * t * P[1] + t * t * p1[1]]);
    }
  }
  // rotation du départ : milieu du ventre (x≈0, y<0), sens CCW
  let best = 0, bd = Infinity;
  for (let i = 0; i < out.length; i++) {
    const q = out[i];
    if (q[1] < 0 && Math.abs(q[0]) < bd && q[0] >= -1e-6) { bd = Math.abs(q[0]); best = i; }
  }
  const rot = out.slice(best).concat(out.slice(0, best));
  // départ exactement au milieu du ventre (le bas est horizontal en mode polygone)
  if (Math.abs(rot[0][0]) > 1e-4) rot.unshift([0, rot[0][1]]);
  // densification des longues arêtes droites (interpolation régulière)
  const dense = [];
  for (let i = 0; i < rot.length; i++) {
    const a = rot[i], b = rot[(i + 1) % rot.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(L / 0.15));
    for (let k = 0; k < n; k++) dense.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return dense;
}

/** contour dense + abscisses curvilignes + paramètre pondéré (longueur / courbure) */
function contourInfo(p, bias) {
  const pts = denseContour(p);
  const n = pts.length;
  const L = new Float64Array(n + 1), A = new Float64Array(n + 1);
  let prevAng = null;
  for (let i = 0; i <= n; i++) {
    const a = pts[i % n], b = pts[(i + 1) % n];
    if (i > 0) {
      const q = pts[i - 1];
      L[i] = L[i - 1] + Math.hypot(a[0] - q[0], a[1] - q[1]);
    }
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (i > 0) {
      let d = ang - prevAng;
      while (d > Math.PI) d -= TAU;
      while (d < -Math.PI) d += TAU;
      A[i] = A[i - 1] + Math.abs(d);
    }
    prevAng = ang;
  }
  const Lt = L[n], At = A[n] || 1;
  const P = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) P[i] = (1 - bias) * L[i] / Lt + bias * A[i] / At;
  return { pts, L, P, Lt, cx: p.x, cy: p.y };
}

function lerpIdx(arr, v) {
  // arr croissant ; renvoie (i, f) tel que arr[i] + f*(arr[i+1]-arr[i]) = v
  let lo = 0, hi = arr.length - 1;
  if (v <= arr[0]) return [0, 0];
  if (v >= arr[hi]) return [hi - 1, 1];
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m] <= v) lo = m; else hi = m; }
  const d = arr[hi] - arr[lo];
  return [lo, d > 1e-12 ? (v - arr[lo]) / d : 0];
}
function ptAt(info, arr, v) {
  const [i, f] = lerpIdx(arr, v), n = info.pts.length;
  const a = info.pts[i % n], b = info.pts[(i + 1) % n];
  return [info.cx + a[0] + (b[0] - a[0]) * f, info.cy + a[1] + (b[1] - a[1]) * f, info.L[i] + (info.L[i + 1] - info.L[i]) * f];
}
/** point et normale 2D à l'abscisse curviligne s (m, modulo le périmètre) */
function atArc(info, s) {
  s = ((s % info.Lt) + info.Lt) % info.Lt;
  const [x, y] = ptAt(info, info.L, s);
  const e = 0.02;
  const [x1, y1] = ptAt(info, info.L, Math.min(info.Lt, s + e)), [x0, y0] = ptAt(info, info.L, Math.max(0, s - e));
  const tx = x1 - x0, ty = y1 - y0, tl = Math.hypot(tx, ty) || 1;
  return { x, y, tx: tx / tl, ty: ty / tl, nx: ty / tl, ny: -tx / tl };
}
/** abscisse curviligne du point du contour vu sous l'angle polaire `ang` depuis le centre (0 = +X, π/2 = haut) */
function arcOfAngle(info, ang) {
  const n = info.pts.length;
  // angle polaire déroulé depuis -π/2 (départ du contour)
  let target = ang;
  while (target < -Math.PI / 2) target += TAU;
  while (target >= 3 * Math.PI / 2) target -= TAU;
  let prev = -Math.PI / 2;
  for (let i = 0; i < n; i++) {
    const a = info.pts[i], b = info.pts[(i + 1) % n];
    let ta = Math.atan2(a[1], a[0]), tb = Math.atan2(b[1], b[0]);
    while (ta < prev - 1e-6) ta += TAU;
    while (tb < ta - 1e-6) tb += TAU;
    if (i === n - 1) tb = 3 * Math.PI / 2;
    if (target >= ta && target <= tb) {
      const f = tb - ta > 1e-9 ? (target - ta) / (tb - ta) : 0;
      return info.L[i] + (info.L[i + 1] - info.L[i]) * f;
    }
    prev = ta;
  }
  return 0;
}

const cr = (p0, p1, p2, p3, t) => 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);

/**
 * Coque lissée.
 * stations : voir normStation (au moins 2, z croissant).
 * opts :
 *  radial (40)      : segments autour de la section (32-48 conseillé)
 *  steps (6)        : anneaux intermédiaires entre deux stations (ou station.steps)
 *  smooth (true)    : interpolation Catmull-Rom des paramètres (false : linéaire, tronçons droits)
 *  bias (0.45)      : répartition des sommets : 0 = longueur pure, 1 = courbure pure (angles plus fins)
 *  crease (0)       : angle (rad) au-delà duquel les normales sont cassées (arêtes biseautées nettes) ;
 *                     0 = normales entièrement lisses
 *  texSize (1)      : mètres par unité d'UV (u = périmètre, v = longueur)
 *  uvAnchor (π/2)   : angle polaire où u = 0 (π/2 = arête dorsale) : les joints longitudinaux de la texture
 *                     restent symétriques et parallèles au dos, même sur un nez qui s'effile (avant : mesuré
 *                     depuis le ventre → joints en diagonale). null = ancien comportement (u depuis le ventre).
 *  uvFit (0.35)     : 0 = u purement métrique ; 1 = u proportionnel au périmètre (les joints suivent l'effilement
 *                     du nez comme des fuseaux) ; entre les deux, compromis (densité de texture peu déformée).
 *                     Sans effet sur un tronçon prismatique.
 *  uvMode ('arc')   : 'planar' → UV projetées par facette selon l'axe dominant de la normale (z/y sur les flancs,
 *                     z/x dessus-dessous, x/y en bout) : bordés droits et horizontaux sur une proue facettée
 *                     (à utiliser avec `crease`) ; 'arc' = UV le long du contour (défaut).
 *  arc [a0, a1]     : ne génère qu'une portion de la section (angles polaires, CCW, ex. [-0.3, π+0.3] = dessus)
 *  cap0, cap1       : bouchons plats aux extrémités (true, ou { hole: [x0, y0, x1, y1] } en coordonnées locales)
 */
export function skinHull(stations, opts = {}) {
  const S = stations.map(normStation);
  const radial = opts.radial ?? 40, bias = opts.bias ?? 0.45, tex = opts.texSize ?? 1;
  const smooth = opts.smooth ?? true;
  const uvA = opts.uvAnchor === undefined ? Math.PI / 2 : opts.uvAnchor, uvFit = opts.uvFit ?? 0.35;
  // paramètres interpolés à une position z quelconque
  const at = (z) => {
    let i = 0;
    while (i < S.length - 2 && z > S[i + 1].z) i++;
    const b = S[i], c = S[i + 1];
    const t = Math.max(0, Math.min(1, (z - b.z) / ((c.z - b.z) || 1)));
    const a = S[Math.max(0, i - 1)], d = S[Math.min(S.length - 1, i + 2)];
    const r = { z, poly: b.poly || c.poly };
    for (const k of KEYS) r[k] = smooth ? cr(a[k], b[k], c[k], d[k], t) : b[k] + (c[k] - b[k]) * t;
    // Catmull-Rom peut dépasser : on borne aux valeurs des deux stations encadrantes (pas d'ondulation)
    for (const k of KEYS) { const lo = Math.min(b[k], c[k]), hi = Math.max(b[k], c[k]); r[k] = Math.max(lo, Math.min(hi, r[k])); }
    r.w = Math.max(r.w, 0.002); r.h = Math.max(r.h, 0.002); r.hb = Math.max(r.hb, 0.002); r.tw = Math.max(r.tw, 0.002);
    r.n = Math.max(r.n, 1.2);
    return r;
  };
  // contours déjà calculés, par z (comme avant) puis par jeu de paramètres : un tronçon prismatique a le même
  // contour à tout z, et les pièces conformes en demandent des milliers ; partager ces contours identiques évite
  // des centaines de Mo d'allocations éphémères pendant la construction de la frégate et des vaisseaux
  const cache = new Map(), byShape = new Map();
  const infoAt = (z) => {
    const key = z.toFixed(4);
    let inf = cache.get(key);
    if (!inf) {
      const p = at(z), shape = p.poly + KEYS.map((k) => p[k]).join(',');
      inf = byShape.get(shape);
      if (!inf) { inf = contourInfo(p, bias); if (byShape.size > 256) byShape.clear(); byShape.set(shape, inf); }
      if (cache.size > 4000) cache.clear();
      cache.set(key, inf);
    }
    return inf;
  };
  // anneaux
  const zs = [];
  const same = (a, b) => KEYS.every((k) => Math.abs(a[k] - b[k]) < 1e-6) && a.poly === b.poly;
  for (let i = 0; i < S.length - 1; i++) {
    // tronçon prismatique (deux stations identiques) sans pas imposé : la section ne varie pas, un seul pas suffit
    const st = stations[i].steps ?? opts.steps ?? (same(S[i], S[i + 1]) ? 1 : 6);
    for (let k = 0; k < st; k++) zs.push(S[i].z + (S[i + 1].z - S[i].z) * (k / st));
  }
  zs.push(S[S.length - 1].z);
  // ré-échantillonnage : soit tout le contour (paramètre pondéré), soit un arc entre deux angles
  const arcRange = (inf) => {
    if (!opts.arc) return null;
    let s0 = arcOfAngle(inf, opts.arc[0]), s1 = arcOfAngle(inf, opts.arc[1]);
    if (s1 <= s0) s1 += inf.Lt;
    return [s0, s1];
  };
  const ringPts = (z) => {
    const inf = infoAt(z), out = [];
    const ar = arcRange(inf);
    if (!ar) {
      for (let i = 0; i <= radial; i++) {
        const [x, y, s] = ptAt(inf, inf.P, i / radial);
        out.push([x, y, i === radial ? inf.Lt : s]);
      }
    } else {
      // arc : paramètre pondéré (longueur / courbure) restreint à l'intervalle, comme le contour complet
      const [s0, s1] = ar;
      const pOf = (s) => { const k = Math.floor(s / inf.Lt); const [i, f] = lerpIdx(inf.L, s - k * inf.Lt); return k + inf.P[i] + (inf.P[i + 1] - inf.P[i]) * f; };
      const p0 = pOf(s0), p1 = pOf(s1);
      let sPrev = s0;
      for (let i = 0; i <= radial; i++) {
        const pp = p0 + (p1 - p0) * (i / radial), k = Math.floor(pp);
        const [x, y, sl] = ptAt(inf, inf.P, pp - k);
        let s = sl + k * inf.Lt;
        if (i === 0) s = s0; else if (s < sPrev) s += inf.Lt;
        sPrev = s;
        out.push([x, y, s]);
      }
    }
    return out;
  };
  const pos = [], uv = [], idx = [];
  let vacc = 0, prevC = null;
  const ringsP = [];
  // périmètre de référence (plus grande station) pour uvFit
  let Lref = 0;
  if (uvA !== null && uvFit > 0) for (const st of S) Lref = Math.max(Lref, infoAt(st.z).Lt);
  const uMap = uvMapper(uvA, uvFit, Lref);
  for (let j = 0; j < zs.length; j++) {
    const z = zs[j], r = ringPts(z), inf = infoAt(z);
    const c = [inf.cx, inf.cy, z];
    if (prevC) vacc += Math.hypot(c[0] - prevC[0], c[1] - prevC[1], c[2] - prevC[2]);
    prevC = c;
    ringsP.push(r);
    const um = uMap(inf, r.length ? (r[0][2] + r[r.length - 1][2]) / 2 : 0, !opts.arc);
    for (const [x, y, s] of r) { pos.push(x, y, z); uv.push(um(s) / tex, vacc / tex); }
  }
  const cols = radial + 1;
  for (let j = 0; j < zs.length - 1; j++) {
    for (let i = 0; i < radial; i++) {
      const a = j * cols + i, b = j * cols + i + 1, c = (j + 1) * cols + i, d = (j + 1) * cols + i + 1;
      // faces vers l'extérieur : (b - a) × (c - a) = tangente × Z pointe hors de la coque
      idx.push(a, b, c, b, d, c);
    }
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // couture du contour fermé (u=0 et u=Lt) : normales moyennées pour éviter une arête visible
  if (!opts.arc) {
    const n = g.attributes.normal;
    for (let j = 0; j < zs.length; j++) {
      const a = j * cols, b = j * cols + radial;
      const nx = n.getX(a) + n.getX(b), ny = n.getY(a) + n.getY(b), nz = n.getZ(a) + n.getZ(b), l = Math.hypot(nx, ny, nz) || 1;
      n.setXYZ(a, nx / l, ny / l, nz / l); n.setXYZ(b, nx / l, ny / l, nz / l);
    }
  }
  if (opts.crease) g = creased(g, opts.crease);
  if (opts.uvMode === 'planar') g = planarUV(g, tex);
  const hull = { geometry: g, zs, rings: ringsP, at, info: infoAt, texSize: tex, cap0: null, cap1: null, uMap };
  // bouchons
  const cap = (z, spec, front) => {
    const inf = infoAt(z);
    const shape = new THREE.Shape(inf.pts.map(([x, y]) => new THREE.Vector2(inf.cx + x, inf.cy + y)));
    if (spec && spec.hole) {
      const [x0, y0, x1, y1] = spec.hole;
      shape.holes.push(new THREE.Path([new THREE.Vector2(x0, y0), new THREE.Vector2(x0, y1), new THREE.Vector2(x1, y1), new THREE.Vector2(x1, y0)]));
    }
    const cg = new THREE.ShapeGeometry(shape, 1);
    const p = cg.attributes.position, u = cg.attributes.uv;
    for (let i = 0; i < p.count; i++) { u.setXY(i, p.getX(i) / tex, p.getY(i) / tex); p.setZ(i, z); }
    if (front) { // face vers -Z
      const ix = cg.index.array;
      for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
      const nn = cg.attributes.normal;
      for (let i = 0; i < nn.count; i++) nn.setXYZ(i, 0, 0, -1);
    }
    return cg;
  };
  if (opts.cap0) hull.cap0 = cap(S[0].z, opts.cap0, true);
  if (opts.cap1) hull.cap1 = cap(S[S.length - 1].z, opts.cap1, false);

  // --------------------------------------------------- évaluation de surface (décals, nervures…)
  /** point de surface à z, ancré à l'angle polaire `angle`, décalé de `ds` mètres le long du contour */
  hull.point = (z, angle, ds = 0) => {
    const inf = infoAt(z);
    const s = arcOfAngle(inf, angle) + ds;
    return surf(z, s, inf);
  };
  const surf = (z, s, inf = infoAt(z)) => {
    const p = atArc(inf, s);
    // pente longitudinale : même angle polaire relatif à z ± e
    const e = 0.05;
    const sa = s / inf.Lt;
    const ia = infoAt(z - e), ib = infoAt(z + e);
    const pa = atArc(ia, sa * ia.Lt), pb = atArc(ib, sa * ib.Lt);
    const tz = V3(pb.x - pa.x, pb.y - pa.y, 2 * e).normalize();
    const ts = V3(p.tx, p.ty, 0);
    const n = new THREE.Vector3().crossVectors(ts, tz).normalize();
    if (n.x * p.nx + n.y * p.ny < 0) n.negate();
    return { p: V3(p.x, p.y, z), n, ts, tz, s, Lt: inf.Lt };
  };
  hull.surf = surf;
  /**
   * Pièce conforme à la coque (décalcomanie, verrière, panneau rapporté).
   * o : { z0, z1, angle (centre, rad) , height (m le long du contour) | a0,a1 (angles ; constantes ou fonctions de z),
   *       off (décalage le long de la normale, 0.012), segZ, segS, uv:[u0,v0,u1,v1], flipU, flipV,
   *       readable (true : oriente u/v pour que le texte se lise depuis l'extérieur, `up` = [0,1,0]) }
   */
  hull.patch = (o) => {
    const segZ = o.segZ ?? Math.max(2, Math.ceil(Math.abs(o.z1 - o.z0) / 0.5));
    const segS = o.segS ?? Math.max(2, Math.ceil((o.height ?? 2) / 0.35));
    const off = o.off ?? 0.012;
    const P = [], N = [], UV = [], SV = [];
    const [u0, v0, u1, v1] = o.uv ?? [0, 0, 1, 1];
    // a0, a1, angle : constantes, ou fonctions de z (pièces à bords obliques : montants de verrière inclinés)
    const fz = (v, z) => (typeof v === 'function' ? v(z) : v);
    const sRange = (z) => {
      const inf = infoAt(z);
      if (o.a0 !== undefined) { const s0 = arcOfAngle(inf, fz(o.a0, z)); let s1 = arcOfAngle(inf, fz(o.a1, z)); if (s1 < s0 - 1e-6) s1 += inf.Lt; return [s0, Math.max(s0, s1)]; }
      const sc = arcOfAngle(inf, fz(o.angle ?? 0, z)) + (o.shift ?? 0);
      return [sc - o.height / 2, sc + o.height / 2];
    };
    // orientation lisible
    let fu = !!o.flipU, fv = !!o.flipV;
    if (o.readable) {
      const zc = (o.z0 + o.z1) / 2, [s0, s1] = sRange(zc), c = surf(zc, (s0 + s1) / 2);
      const up = V3(...(o.up ?? [0, 1, 0]));
      const vDir = c.ts.clone(); // v croissant = s croissant
      fv = vDir.dot(up) < 0;
      if (fv) vDir.negate();
      const uDir = V3(0, 0, 1); // u croissant = z croissant
      // droite × haut doit pointer vers l'extérieur
      fu = new THREE.Vector3().crossVectors(uDir, vDir).dot(c.n) < 0;
    }
    for (let j = 0; j <= segZ; j++) {
      const z = o.z0 + (o.z1 - o.z0) * j / segZ;
      const [s0, s1] = sRange(z);
      const um = o.metric ? uMap(infoAt(z), (s0 + s1) / 2, false) : null;
      for (let i = 0; i <= segS; i++) {
        const s = s0 + (s1 - s0) * i / segS, q = surf(z, s);
        if (um) SV.push(um(s));
        P.push(q.p.x + q.n.x * off, q.p.y + q.n.y * off, q.p.z + q.n.z * off);
        N.push(q.n.x, q.n.y, q.n.z);
        const tu = fu ? 1 - j / segZ : j / segZ, tv = fv ? 1 - i / segS : i / segS;
        UV.push(u0 + (u1 - u0) * tu, v0 + (v1 - v0) * tv);
      }
    }
    const idx2 = [], cs = segS + 1;
    for (let j = 0; j < segZ; j++) for (let i = 0; i < segS; i++) {
      const a = j * cs + i, b = a + 1, c = a + cs, d = c + 1;
      idx2.push(a, b, c, b, d, c);
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    pg.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    pg.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
    pg.setIndex(idx2);
    if (o.metric) metricPatchUV(pg, segZ, segS, tex, uvA !== null ? SV : null);
    // pièce rapportée (décalcomanie, panneau, verrière posés au-dessus de la peau) : pas d'ombre portée
    if (off > 0.004 || o.shadow === false) pg.userData.castShadow = false;
    return pg;
  };
  /**
   * Relief conforme : dessus décalé de `depth` + 4 flancs (cadre de verrière, nervure, panneau en saillie).
   * Même options que patch + depth (0.06) et base (décalage du pied, 0.0).
   */
  hull.raised = (o) => {
    const depth = o.depth ?? 0.06, base = o.base ?? -0.01;
    const top = hull.patch({ ...o, off: base + depth, metric: true });
    const segZ = o.segZ ?? Math.max(2, Math.ceil(Math.abs(o.z1 - o.z0) / 0.5));
    const segS = o.segS ?? Math.max(2, Math.ceil((o.height ?? 2) / 0.35));
    const bot = hull.patch({ ...o, off: base, segZ, segS });
    const tp = top.attributes.position, bp = bot.attributes.position, cs = segS + 1;
    const walls = [];
    const edge = (ids) => {
      const P = [];
      let len = 0;
      for (let k = 0; k < ids.length - 1; k++) {
        const a = ids[k], b = ids[k + 1];
        const A0 = V3().fromBufferAttribute(bp, a), B0 = V3().fromBufferAttribute(bp, b);
        const A1 = V3().fromBufferAttribute(tp, a), B1 = V3().fromBufferAttribute(tp, b);
        const l = A0.distanceTo(B0);
        P.push([A0, B0, B1, A1, len, len + l]);
        len += l;
      }
      const pos = [], uvs = [];
      for (const [A0, B0, B1, A1, la, lb] of P) {
        pos.push(...A0.toArray(), ...A1.toArray(), ...B0.toArray(), ...B0.toArray(), ...A1.toArray(), ...B1.toArray());
        uvs.push(la / tex, 0, la / tex, depth / tex, lb / tex, 0, lb / tex, 0, la / tex, depth / tex, lb / tex, depth / tex);
      }
      const w = new THREE.BufferGeometry();
      w.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      w.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      return w;
    };
    const rowA = [], rowB = [], colA = [], colB = [];
    for (let i = 0; i <= segS; i++) { rowA.push(i); rowB.push(segZ * cs + i); }
    for (let j = 0; j <= segZ; j++) { colA.push(j * cs); colB.push(j * cs + segS); }
    // sens de parcours : faces vers l'extérieur de la pièce (corrigé ensuite par orientation)
    walls.push(edge(rowA), edge(rowB.slice().reverse()), edge(colA.slice().reverse()), edge(colB));
    const wg = mergeGeometries(walls, false);
    wg.computeVertexNormals();
    fixOutward(wg, top);
    const t2 = top.toNonIndexed();
    const out = mergeGeometries([t2, wg], false);
    // relief de quelques centimètres : son ombre est invisible, on ne la calcule pas (o.shadow: true pour forcer)
    if (o.shadow !== true) out.userData.castShadow = false;
    return out;
  };
  /** nervure / cadre transversal à z (largeur le long de Z = width), entre les angles a0 et a1 */
  hull.band = (o) => hull.raised({ z0: o.z - o.width / 2, z1: o.z + o.width / 2, a0: o.a0 ?? -Math.PI / 2 + 0.001, a1: o.a1 ?? 3 * Math.PI / 2 - 0.001, depth: o.depth ?? 0.06, segZ: 1, segS: o.segS ?? radial, base: o.base });
  /** nervure longitudinale à l'angle polaire `angle`, de z0 à z1, largeur `width` */
  hull.strip = (o) => hull.raised({ z0: o.z0, z1: o.z1, angle: o.angle, height: o.width, shift: o.shift, depth: o.depth ?? 0.05, segS: 1, segZ: o.segZ, base: o.base });
  return hull;
}

/**
 * Abscisse de texture u le long du contour, ancrée à l'angle polaire `anchor` (u = 0 sur l'ancre) et
 * éventuellement proportionnelle au périmètre (fit). Renvoie (inf, sMid, closed) → (s → u) ; sMid sert à
 * choisir le tour (±Lt) pour qu'un arc ne soit jamais coupé par un saut d'UV.
 */
function uvMapper(anchor, fit, Lref) {
  return (inf, sMid, closed) => {
    if (anchor === null) return (s) => s;
    const sA = arcOfAngle(inf, anchor), Lt = inf.Lt;
    const k = fit > 0 && Lref > 0 ? Math.pow(Lref / Lt, fit) : 1;
    // contour complet : la couture reste au milieu du ventre (u continu de -sA à Lt - sA)
    let shift = 0;
    if (!closed) { const d = sMid - sA; shift = -Math.round(d / Lt) * Lt; }
    return (s) => (s - sA + shift) * k;
  };
}

/** UV métriques d'une grille de patch (u le long de Z, v le long du contour ; sv : abscisses ancrées) */
function metricPatchUV(g, segZ, segS, tex, sv = null) {
  const p = g.attributes.position, uv = g.attributes.uv, cs = segS + 1;
  const a = V3(), b = V3();
  for (let j = 0; j <= segZ; j++) {
    let s = 0;
    for (let i = 0; i <= segS; i++) {
      const k = j * cs + i;
      if (i > 0) { a.fromBufferAttribute(p, k - 1); b.fromBufferAttribute(p, k); s += a.distanceTo(b); }
      uv.setXY(k, p.getZ(k) / tex, (sv ? sv[k] : s) / tex);
    }
  }
}

/** retourne les faces de `g` qui pointent vers le centre de `ref` (flancs d'un relief) */
function fixOutward(g, ref) {
  ref.computeBoundingBox();
  const c = ref.boundingBox.getCenter(V3());
  // centre « intérieur » : légèrement sous le dessus, le long de la normale moyenne
  const nAvg = V3();
  const rn = ref.attributes.normal;
  for (let i = 0; i < rn.count; i++) nAvg.x += rn.getX(i), nAvg.y += rn.getY(i), nAvg.z += rn.getZ(i);
  nAvg.normalize();
  const p = g.attributes.position, uv = g.attributes.uv;
  const A = V3(), B = V3(), C = V3(), n = V3(), m = V3();
  for (let i = 0; i < p.count; i += 3) {
    A.fromBufferAttribute(p, i); B.fromBufferAttribute(p, i + 1); C.fromBufferAttribute(p, i + 2);
    n.crossVectors(B.clone().sub(A), C.clone().sub(A));
    m.copy(A).add(B).add(C).multiplyScalar(1 / 3).sub(c);
    m.addScaledVector(nAvg, -m.dot(nAvg)); // composante dans le plan de la pièce
    if (n.dot(m) < 0) {
      for (const at of [p, uv]) {
        const s = at.itemSize;
        for (let k = 0; k < s; k++) { const t = at.array[(i + 1) * s + k]; at.array[(i + 1) * s + k] = at.array[(i + 2) * s + k]; at.array[(i + 2) * s + k] = t; }
      }
    }
  }
  g.computeVertexNormals();
}

/** UV planaires par triangle (axe dominant de la normale de face) : géométrie non indexée */
function planarUV(g, tex = 1) {
  if (g.index) g = g.toNonIndexed();
  const p = g.attributes.position, uv = g.attributes.uv, A = V3(), B = V3(), C = V3(), n = V3();
  for (let i = 0; i < p.count; i += 3) {
    A.fromBufferAttribute(p, i); B.fromBufferAttribute(p, i + 1); C.fromBufferAttribute(p, i + 2);
    n.crossVectors(B.clone().sub(A), C.clone().sub(A));
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    for (let k = 0; k < 3; k++) {
      const x = p.getX(i + k), y = p.getY(i + k), z = p.getZ(i + k);
      if (ax >= ay && ax >= az) uv.setXY(i + k, z / tex, y / tex);
      else if (ay >= az) uv.setXY(i + k, x / tex, z / tex);
      else uv.setXY(i + k, x / tex, y / tex);
    }
  }
  uv.needsUpdate = true;
  return g;
}

/** normales cassées au-delà d'un angle (garde les UV) */
function creased(g, angle) {
  const r = toCreasedNormals(g, angle);
  return r;
}

// ------------------------------------------------------------------------------------- matériaux

/**
 * Palette réaliste d'un vaisseau (matériaux mis en cache par Materials : appeler plusieurs fois est gratuit).
 * o : { hull (blanc cassé 0xc4c2b8), dark (composite 0x34383b), accent (0xd86a1c), service, bare, wear (1), uv (1) }
 * Options ajoutées (toutes facultatives, défauts compatibles) :
 *  floor (null)     : salissure « pied de mur » (y monde < 1,1 m). null = réglages historiques par rôle
 *                     (0,5 coque…) ; 0 pour un vaisseau qui n'est jamais posé (frégate dans l'espace).
 *  albedoMax (0.71) : plafond de la composante sRGB la plus forte des peintures claires (hull, accent) : les
 *                     blancs cassés ne saturent plus sous les rampes du hangar (0xc8c5bb → 0xb5b2a9). 1 = aucun.
 *  rough (0.45)     : rugosité minimale des peintures (hull, hullDark, accent, service) : pas de reflet brûlé.
 *  top (0.35)       : crasse supplémentaire sur les surfaces horizontales tournées vers le haut (dépôts).
 *  scale (null)     : échelle de la crasse procédurale (addWear.scale, 0,33 par défaut ; 0,06 → taches de
 *                     15-20 m pour un grand vaisseau).
 *  grime (1)        : multiplicateur de crasse des peintures.
 *  vertexColors     : matériaux distincts qui lisent la couleur de sommet (occlusion précalculée, bakeOcclusion).
 *  key ('')         : suffixe de cache (palette propre à un vaisseau).
 * Rôles : hull, hullDark, service, accent, bare (métal nu), mech (mécanique sombre), chrome, black,
 *         frame (cadres de verrière), glass (verrière opaque), glassClear (vitrage voyant : intérieur modélisé),
 *         rubber, vent, hazard (jaune), lensWhite
 */
export function kitMaterials(mats, o = {}) {
  const wear = o.wear ?? 1, uv = o.uv ?? 1, F = o.floor ?? null, gm = o.grime ?? 1;
  const vc = !!o.vertexColors, key = (o.key ?? '') + (vc ? '|vc' : '');
  const fl = (d) => (F === null ? d : F);
  const amax = o.albedoMax ?? 0.71, rmin = o.rough ?? 0.45, top = o.top ?? 0.35;
  const ext = { k: key || undefined, scale: o.scale ?? undefined, r: rmin, t: top };
  const paint = (c, opts, light = false) => finishPaint(mats.paint(light ? capAlbedo(c, amax) : c, { ...opts, ...ext }), { vc, rough: rmin, top, scale: o.scale });
  const smooth = (c, r, m, w) => finishPaint(mats.smooth(c, r, m, { ...w, k: key || undefined }), { vc });
  return {
    hull: paint(o.hull ?? 0xc4c2b8, { kind: 'hull', uv, grime: 0.75 * wear * gm, scratch: 0.7 * wear, rust: 0.04 * wear, floor: fl(0.5), ns: 0.8 }, true),
    hullDark: paint(o.dark ?? 0x34383b, { kind: 'wide', uv, grime: 0.8 * wear * gm, scratch: 0.8 * wear, rust: 0.02, floor: fl(0.6), ns: 0.8 }),
    service: paint(o.service ?? 0x5d6266, { kind: 'service', uv, grime: 0.9 * wear * gm, scratch: 0.8 * wear, rust: 0.08 * wear, floor: fl(0.6) }),
    accent: paint(o.accent ?? 0xd86a1c, { kind: 'hull', uv, grime: 0.8 * wear * gm, scratch: 0.9 * wear, rust: 0.03, floor: fl(0.5) }, true),
    bare: smooth(o.bare ?? 0x8a8c8d, 0.42, 1.0, { grime: 0.7 * wear, scratch: 1.0, rust: 0.05, floor: fl(0.3) }),
    mech: smooth(0x2e3134, 0.6, 0.85, { grime: 0.8, scratch: 0.6, rust: 0.05, floor: fl(0.4) }),
    chrome: smooth(0xcfd3d5, 0.16, 1.0, { grime: 0.3, floor: fl(0.2), rust: 0 }),
    black: smooth(0x111315, 0.7, 0.3, { grime: 0.4, rust: 0, floor: fl(0.2) }),
    frame: smooth(0x23262a, 0.5, 0.7, { grime: 0.6, rust: 0, floor: fl(0.2) }),
    glass: canopyGlass(mats),
    glassClear: canopyGlass(mats, { clear: true }),
    rubber: vc ? vcClone(mats, 'rubber', () => mats.rubber()) : mats.rubber(),
    vent: vc ? vcClone(mats, 'vent', () => mats.vent()) : mats.vent(),
    hazard: finishPaint(mats.paint(0xc9961c, { plain: true, rough: 0.6, k: key || undefined }), { vc }),
    lensWhite: mats.emissive(0xfff4e0, 5),
  };
}

/** plafonne la composante sRGB la plus forte d'une couleur (hex) à `max` (0..1), teinte conservée */
export function capAlbedo(hex, max = 0.71) {
  const r = (hex >> 16) & 255, g = (hex >> 8) & 255, b = hex & 255, m = Math.max(r, g, b) / 255;
  if (m <= max) return hex;
  const k = max / m, q = (v) => Math.round(v * k);
  return (q(r) << 16) | (q(g) << 8) | q(b);
}

/**
 * Réglages complémentaires d'une peinture de Materials (une fois par matériau mis en cache) :
 * rugosité minimale, crasse des dessus, échelle de crasse, couleurs de sommet. Les uniformes d'usure
 * (addWear) sont conservés ; le shader est complété à la compilation.
 */
function finishPaint(m, o = {}) {
  if (m.userData.kitDone) return m;
  m.userData.kitDone = true;
  if (o.vc) m.vertexColors = true;
  if (o.scale && m.userData.wear) m.userData.wear.uWear.value.w = o.scale;
  const rough = o.rough ?? 0, top = o.top ?? 0;
  if (!rough && !top) return m;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    prev?.call(m, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      {
        float up_ = smoothstep(0.6, 0.95, normalize(vWNrm).y);
        diffuseColor.rgb *= 1.0 - ${top.toFixed(3)} * up_ * (0.35 + 0.65 * gr_.r);
        roughnessFactor = max(roughnessFactor, ${rough.toFixed(3)} + 0.15 * up_ * ${top.toFixed(3)});
      }`);
  };
  const ck = `wear_kit${rough.toFixed(2)}_${top.toFixed(2)}`;
  m.customProgramCacheKey = () => ck;
  m.needsUpdate = true;
  return m;
}

/** clone « couleurs de sommet » d'un matériau de base de Materials (caoutchouc, grille), usure comprise */
function vcClone(mats, name, make) {
  const key = 'kit_vc_' + name;
  if (mats.cache[key]) return mats.cache[key];
  const base = make(), m = base.clone();
  m.vertexColors = true;
  if (base.userData.wear) { const w = base.userData.wear; mats.addWear(m, { grime: w.uWear.value.x, floor: w.uWear.value.y, scratch: w.uWear.value.z, scale: w.uWear.value.w, paint: w.uWear2.value.x, floorH: w.uWear2.value.y, rust: w.uWear2.value.z }); }
  return (mats.cache[key] = m);
}

/**
 * Verre de verrière unique (tous les vaisseaux) : diélectrique (Fresnel) avec vernis, au lieu d'un miroir
 * métallique qui recopiait la charpente du hangar en taches « camouflage ». Opaque par défaut (pas de tri de
 * transparence) ; { clear: true } : vitrage voyant (opacité 0,3) quand l'intérieur est modélisé.
 */
export function canopyGlass(mats, o = {}) {
  const key = 'kit_canopy' + (o.clear ? '_clear' : '');
  if (mats.cache[key]) return mats.cache[key];
  const m = new THREE.MeshPhysicalMaterial({
    color: 0x0e1418, metalness: 0, roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.04,
    specularIntensity: 1, envMapIntensity: o.clear ? 1.4 : 0.8, ior: 1.5,
    emissive: 0x060a0c, emissiveIntensity: 1,
    // vitrage posé en patch à quelques millimètres de la peau : il gagne toujours le test de profondeur
    // (le « camouflage » du pare-brise du Mulet venait en partie de ce conflit à off 0,004)
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    ...(o.clear ? { transparent: true, opacity: 0.3, depthWrite: false } : {}),
  });
  return (mats.cache[key] = m);
}

// ----------------------------------------------------------------------------------- tuyères

function gradTex(stops, h = 128) {
  const c = mkCanvas(4, h), g = c.getContext('2d');
  // v = 0 en bas du canvas (flipY), on dessine donc de bas en haut
  const gr = g.createLinearGradient(0, h, 0, 0);
  for (const [t, col] of stops) gr.addColorStop(t, col);
  g.fillStyle = gr; g.fillRect(0, 0, 4, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

/**
 * Matériaux de tuyère (partagés par toutes les tuyères d'un vaisseau → un appel de rendu par rôle).
 * o : { glow (couleur du col, 0x8fb8ff), idle (0.25 : intensité au repos), key (suffixe de cache),
 *       temper (1 : force des teintes de revenu — paille, bronze, bleu acier — désaturées ; 0 = acier gris),
 *       rough (0.5 : rugosité de l'acier réfractaire ; l'ancien 0,38 sur métal pur sortait rose et lavande) }
 * Renvoie { outer, inner, lip, glow, mech, chrome, setThrust(k) } ; setThrust(0..1) règle la lueur.
 */
export function nozzleMaterials(mats, o = {}) {
  const key = 'kit_nozzle_' + (o.key ?? '') + (o.glow ?? 0x8fb8ff);
  if (mats.cache[key]) return mats.cache[key];
  const glowCol = new THREE.Color(o.glow ?? 0x8fb8ff);
  // extérieur : acier réfractaire, teintes de revenu près du col (paille → bronze → bleu), suie à la lèvre
  // teintes de revenu désaturées (acier vu sous la lumière du hangar) : mélange vers le gris de même valeur
  const tk = Math.max(0, Math.min(1.5, o.temper ?? 1));
  const tint = (hex) => { const c = new THREE.Color(hex), l = (c.r + c.g + c.b) / 3; c.r = l + (c.r - l) * tk; c.g = l + (c.g - l) * tk; c.b = l + (c.b - l) * tk; return '#' + c.getHexString(); };
  const outerMap = gradTex([[0, '#4e4d4b'], [0.12, '#64625e'], [0.22, tint('#7c7562')], [0.32, tint('#6a6052')], [0.42, tint('#545a63')], [0.55, '#585b60'], [0.8, '#5c5f62'], [1, '#33322f']]);
  const outer = new THREE.MeshStandardMaterial({ color: 0xffffff, map: outerMap, metalness: 0.92, roughness: o.rough ?? 0.5 });
  mats.addWear(outer, { grime: 0.6, scratch: 0.6, floor: 0, rust: 0, paint: 0 });
  // intérieur : sombre, suie ; émissif croissant vers le col (dégradé)
  const innerEm = gradTex([[0, '#000000'], [0.55, '#05070a'], [0.85, '#2a3a55'], [1, '#ffffff']]);
  const inner = new THREE.MeshStandardMaterial({ color: 0x2c2a28, roughness: 0.6, metalness: 0.75, emissive: glowCol.clone(), emissiveMap: innerEm, emissiveIntensity: 0.6 });
  const lip = mats.smooth(0x5d5f61, 0.35, 1.0, { grime: 0.8, scratch: 0.6, rust: 0, floor: 0 });
  const glow = new THREE.MeshBasicMaterial({ color: glowCol.clone().multiplyScalar(2), toneMapped: true });
  const set = {
    outer, inner, lip, glow,
    mech: mats.smooth(0x2e3134, 0.55, 0.85, { grime: 0.8, scratch: 0.6, rust: 0.05, floor: 0 }),
    chrome: mats.smooth(0xcfd3d5, 0.16, 1.0, { grime: 0.3, floor: 0, rust: 0 }),
    thrust: 0,
    /** k : 0 = veille (lueur résiduelle), 1 = pleine poussée */
    setThrust(k) {
      this.thrust = k;
      const idle = o.idle ?? 0.25;
      const e = idle + (1 - idle) * k;
      glow.color.copy(glowCol).multiplyScalar(0.25 + e * 9);
      inner.emissiveIntensity = 0.04 + e * 3.5;
    },
  };
  set.setThrust(0);
  return (mats.cache[key] = set);
}

/**
 * Tuyère en cloche (axe +Z : le col est en z = 0, la sortie en z = len).
 * o : { rt (rayon au col, 0.45), re (rayon de sortie, 1.2), len (1.8), wall (épaisseur à la lèvre, 0.06),
 *       seg (40), bands (2 : anneaux raidisseurs), gimbal (true), actuators (2), mount (longueur du carter
 *       de pompe devant le col, 0.5) }
 * Renvoie une liste de pièces [{ geo, role }] (rôles : outer, inner, lip, glow, mech, chrome) — voir addParts.
 */
export function nozzle(o = {}) {
  const rt = o.rt ?? 0.45, re = o.re ?? 1.2, L = o.len ?? 1.8, wall = o.wall ?? 0.06, seg = segOf(o.seg ?? 40, 12);
  const prof = (t) => rt + (re - rt) * (1 - Math.pow(1 - t, 1.9)) * (0.85 + 0.15 * t); // cloche parabolique
  // profil : anneaux répartis plus serrés près du col (courbure), anneaux raidisseurs en marches franches
  // (4 points chacun) → ~40 % de triangles en moins qu'un échantillonnage uniforme fin, même silhouette
  const N = o.rings ?? segOf(14, 8);
  const outerPts = [], innerPts = [];
  const bands = o.bands ?? 2, bw = 0.027;
  const tbs = []; for (let b = 1; b <= bands; b++) tbs.push(b / (bands + 1) * 0.8 + 0.05);
  const base = (t) => prof(t) + wall + (1 - t) * wall * 1.5;
  const ts = new Set();
  for (let i = 0; i <= N; i++) { const u = i / N; ts.add(+(u * u * 0.35 + u * 0.65).toFixed(5)); }
  for (const tb of tbs) for (const t of [tb - bw, tb + bw]) ts.add(+t.toFixed(5));
  const tl = [...ts].filter((t) => !tbs.some((tb) => t > tb - bw + 1e-4 && t < tb + bw - 1e-4)).sort((a, b) => a - b);
  for (const t of tl) {
    const hit = tbs.find((tb) => Math.abs(t - (tb - bw)) < 1e-4), out = tbs.find((tb) => Math.abs(t - (tb + bw)) < 1e-4);
    if (hit !== undefined) { outerPts.push(new THREE.Vector2(base(t), t * L)); outerPts.push(new THREE.Vector2(base(t) + wall * 0.9, t * L + 0.001)); }
    else if (out !== undefined) { outerPts.push(new THREE.Vector2(base(t) + wall * 0.9, t * L - 0.001)); outerPts.push(new THREE.Vector2(base(t), t * L)); }
    else outerPts.push(new THREE.Vector2(base(t), t * L));
  }
  for (let i = N; i >= 0; i--) { const u = i / N, t = u * u * 0.35 + u * 0.65; innerPts.push(new THREE.Vector2(prof(t), t * L)); }
  const parts = [];
  const rot = (g) => { g.rotateX(Math.PI / 2); return g; }; // axe Y → +Z
  // v = position le long de l'axe (dégradés de revenu et de lueur indépendants de la répartition des anneaux)
  const vAxis = (g, flip) => { const p = g.attributes.position, uv = g.attributes.uv; for (let i = 0; i < p.count; i++) { const v = p.getY(i) / L; uv.setY(i, flip ? 1 - v : v); } return g; };
  parts.push({ geo: rot(vAxis(new THREE.LatheGeometry(outerPts, seg), false)), role: 'outer' });
  parts.push({ geo: rot(vAxis(new THREE.LatheGeometry(innerPts, seg), true)), role: 'inner' });
  // lèvre : demi-tore entre extérieur et intérieur à la sortie
  {
    const ro = outerPts[outerPts.length - 1].x, ri = innerPts[0].x, rm = (ro + ri) / 2, rr = (ro - ri) / 2, lip = [];
    for (let k = 0; k <= 5; k++) { const a = (k / 5) * Math.PI; lip.push(new THREE.Vector2(rm + Math.cos(a) * rr, L + Math.sin(a) * rr * 0.9)); }
    parts.push({ geo: rot(new THREE.LatheGeometry(lip, seg)), role: 'lip' });
  }
  // col : disque lumineux (injecteurs) légèrement en retrait + cône central
  {
    const d = new THREE.CircleGeometry(rt * 1.01, seg); // face +Z après rotation
    d.translate(0, 0, 0.02);
    parts.push({ geo: d, role: 'glow' });
    const cone = new THREE.ConeGeometry(rt * 0.35, rt * 0.5, 16, 1, true);
    cone.rotateX(Math.PI / 2); cone.translate(0, 0, rt * 0.27);
    parts.push({ geo: cone, role: 'glow' });
  }
  // carter de pompe et cardan
  const mount = o.mount ?? 0.5;
  if (mount > 0) {
    const pts = [new THREE.Vector2(0.001, -mount), new THREE.Vector2(rt * 1.25, -mount), new THREE.Vector2(rt * 1.32, -mount * 0.6),
      new THREE.Vector2(rt * 1.25, -mount * 0.2), new THREE.Vector2(rt * 1.1, 0.02)];
    parts.push({ geo: rot(new THREE.LatheGeometry(pts, segOf(24, 10))), role: 'mech' });
  }
  if (o.gimbal !== false) {
    const ring = new THREE.TorusGeometry(rt * 1.42, rt * 0.09, 6, segOf(28, 12));
    ring.translate(0, 0, -mount * 0.35);
    parts.push({ geo: ring, role: 'mech' });
    // vérins d'orientation : du cadre (en avant) vers le premier anneau de la cloche
    const na = o.actuators ?? 2;
    for (let k = 0; k < na; k++) {
      // 2 vérins : en haut à 90° l'un de l'autre (tangage + lacet) ; sinon répartis régulièrement
      const ang = na === 2 ? Math.PI * (0.25 + 0.5 * k) : Math.PI / 4 + k * TAU / na;
      const r1 = prof(0.3) + wall * 2.5, r0 = rt * 1.7;
      const A = V3(Math.cos(ang) * r0, Math.sin(ang) * r0, -mount * 1.1), B = V3(Math.cos(ang) * r1, Math.sin(ang) * r1, L * 0.3);
      parts.push({ geo: rodBetween(A, A.clone().lerp(B, 0.55), rt * 0.09, 10), role: 'mech' });
      parts.push({ geo: rodBetween(A.clone().lerp(B, 0.5), B, rt * 0.05, 8), role: 'chrome' });
      const cl = new THREE.SphereGeometry(rt * 0.1, 8, 6); cl.translate(B.x, B.y, B.z);
      parts.push({ geo: cl, role: 'mech' });
    }
  }
  return parts;
}

/** cylindre entre deux points */
export function rodBetween(A, B, r, seg = 8, r2 = r) {
  const d = B.clone().sub(A), L = d.length();
  const g = new THREE.CylinderGeometry(r2, r, L, seg, 1, false);
  g.translate(0, L / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(V3(0, 1, 0), d.normalize());
  g.applyQuaternion(q); g.translate(A.x, A.y, A.z);
  if (Math.max(r, r2) < 0.12) g.userData.castShadow = false;   // tige fine : pas d'ombre portée
  return g;
}

/**
 * Pose une liste de pièces. add(geo, mat, pos, rot, opts) : typiquement (g, m, p, r, o) => S.add(g, m, p, r, o)
 * matSet : { role: material } ; une pièce sans matériau dans matSet est ignorée.
 * Les pièces d'un même rôle sont fusionnées avant l'ajout (moins de géométries temporaires).
 * Ombres : sans opts.cast explicite, un lot de moins de opts.shadowMin (1,8 m de diagonale) ou de rôle
 * lumineux (glow, inner, lens…) ne projette pas d'ombre (RCS, feux, antennes, grilles, tiges) ; les grosses
 * pièces (cloches de tuyère, jambes de train) en projettent toujours.
 */
const NO_SHADOW_ROLES = new Set(['glow', 'inner', 'lens', 'lensWhite', 'glass', 'glassClear', 'vent']);
export function addParts(add, parts, matSet, pos = [0, 0, 0], rot = null, opts = {}) {
  const byRole = new Map();
  for (const p of parts) {
    if (!matSet[p.role]) continue;
    let g = p.geo.index ? p.geo.toNonIndexed() : p.geo;
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    if (!g.attributes.normal) g.computeVertexNormals();
    (byRole.get(p.role) || byRole.set(p.role, []).get(p.role)).push(g);
  }
  const lim = opts.shadowMin ?? 1.8;
  for (const [role, geos] of byRole) {
    const g = geos.length > 1 ? mergeGeometries(geos, false) : geos[0];
    let o = opts;
    if (opts.cast === undefined) {
      if (!g.boundingBox) g.computeBoundingBox();
      if (NO_SHADOW_ROLES.has(role) || g.boundingBox.max.distanceTo(g.boundingBox.min) < lim) o = { ...opts, cast: false };
    }
    add(g, matSet[role], pos, rot, o);
  }
}

// ------------------------------------------------------------------------------------ détails

/** boîte aux arêtes chanfreinées (UV métriques projetées) : w, h, d, b = chanfrein */
export function bevelBox(w, h, d, b = 0.04, tex = 1) {
  b = Math.min(b, w * 0.45, h * 0.45, d * 0.45);
  const shape = new THREE.Shape();
  const x = w / 2 - b, y = h / 2 - b;
  shape.moveTo(-x, -h / 2); shape.lineTo(x, -h / 2); shape.lineTo(w / 2, -y); shape.lineTo(w / 2, y); shape.lineTo(x, h / 2);
  shape.lineTo(-x, h / 2); shape.lineTo(-w / 2, y); shape.lineTo(-w / 2, -y); shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: d - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: 0, bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, -(d - 2 * b) / 2);
  const ng = g.index ? g.toNonIndexed() : g; ng.computeVertexNormals();
  // petite boîte (< 1,2 m de diagonale) : détail, pas d'ombre portée
  if (Math.hypot(w, h, d) < 1.2) ng.userData.castShadow = false;
  return projUV(ng, tex);
}

/** UV planaires selon la normale dominante (mètres / tex) */
export function projUV(g, tex = 1) {
  const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    let u, v;
    if (ay >= ax && ay >= az) { u = p.getX(i); v = p.getZ(i); } else if (ax >= az) { u = p.getZ(i); v = p.getY(i); } else { u = p.getX(i); v = p.getY(i); }
    uv[i * 2] = u / tex; uv[i * 2 + 1] = v / tex;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

const tr = (g, x, y, z, rx = 0, ry = 0, rz = 0) => {
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z); return g;
};

/**
 * Bloc RCS (contrôle d'attitude) : boîtier biseauté + tuyères coniques sur les faces listées.
 * o : { size (0.45), dirs (['+x','+y','-y','+z']) } — repère local du bloc (le poser sur la coque).
 * Rôles : 'service' (boîtier), 'mech' (tuyères), 'inner' (fond des tuyères)
 */
export function rcsBlock(o = {}) {
  const s = o.size ?? 0.45, parts = [];
  parts.push({ geo: bevelBox(s, s * 0.8, s, s * 0.12), role: 'service' });
  const dirs = o.dirs ?? ['+x', '+y', '-y', '+z', '-z'];
  const R = { '+x': [0, 0, -Math.PI / 2], '-x': [0, 0, Math.PI / 2], '+y': [0, 0, 0], '-y': [Math.PI, 0, 0], '+z': [Math.PI / 2, 0, 0], '-z': [-Math.PI / 2, 0, 0] };
  const off = { '+x': [s / 2, 0, 0], '-x': [-s / 2, 0, 0], '+y': [0, s * 0.4, 0], '-y': [0, -s * 0.4, 0], '+z': [0, 0, s / 2], '-z': [0, 0, -s / 2] };
  for (const d of dirs) {
    const c = new THREE.CylinderGeometry(s * 0.16, s * 0.09, s * 0.22, 12, 1, true);
    c.translate(0, s * 0.11, 0); tr(c, off[d][0], off[d][1], off[d][2], ...R[d]);
    parts.push({ geo: c, role: 'mech' });
    const f = new THREE.CircleGeometry(s * 0.1, 10); f.rotateX(-Math.PI / 2); f.translate(0, s * 0.18, 0);
    tr(f, off[d][0], off[d][1], off[d][2], ...R[d]);
    parts.push({ geo: f, role: 'inner' });
  }
  return parts;
}

/**
 * Antenne. o.type : 'whip' (fouet), 'blade' (lame), 'dish' (parabole orientée +Y puis inclinée), 'mast' (mât + barres)
 * o : { h (1.2), r (0.35 pour la parabole) } ; base en y = 0. Rôles : 'mech', 'chrome', 'service'
 */
export function antenna(o = {}) {
  const h = o.h ?? 1.2, parts = [];
  const type = o.type ?? 'whip';
  parts.push({ geo: tr(new THREE.CylinderGeometry(0.07, 0.1, 0.12, 10), 0, 0.06, 0), role: 'mech' });
  if (type === 'whip') parts.push({ geo: tr(new THREE.CylinderGeometry(0.008, 0.018, h, 6), 0, h / 2 + 0.1, 0), role: 'chrome' });
  if (type === 'blade') {
    const sh = new THREE.Shape([new THREE.Vector2(-0.25, 0), new THREE.Vector2(0.2, 0), new THREE.Vector2(0.05, h), new THREE.Vector2(-0.05, h)]);
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.03, bevelEnabled: false }); g.translate(0, 0, -0.015); g.rotateY(Math.PI / 2);
    g.computeVertexNormals();
    parts.push({ geo: projUV(g, 1), role: 'service' });
  }
  if (type === 'mast') {
    parts.push({ geo: tr(new THREE.CylinderGeometry(0.025, 0.035, h, 8), 0, h / 2, 0), role: 'mech' });
    for (const [y, l] of [[0.6, 0.5], [0.8, 0.35], [0.95, 0.22]]) parts.push({ geo: tr(new THREE.CylinderGeometry(0.01, 0.01, l, 5), 0, h * y, 0, 0, 0, Math.PI / 2), role: 'chrome' });
  }
  if (type === 'dish') {
    const r = o.r ?? 0.35, pts = [];
    for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push(new THREE.Vector2(r * t, r * 0.35 * t * t)); }
    const dish = new THREE.LatheGeometry(pts, 20);
    const back = new THREE.LatheGeometry(pts.slice().reverse().map((p) => new THREE.Vector2(p.x, p.y - 0.01)), 20);
    const feed = new THREE.CylinderGeometry(0.008, 0.008, r * 0.5, 5); feed.translate(0, r * 0.25, 0);
    const g = mergeGeometries([dish.toNonIndexed(), back.toNonIndexed(), feed.toNonIndexed()].map((x) => { x.deleteAttribute('uv'); x.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(x.attributes.position.count * 2), 2)); return x; }), false);
    g.rotateX(o.tilt ?? 0.6); g.translate(0, h * 0.35 + 0.1, 0);
    parts.push({ geo: g, role: 'service' });
    parts.push({ geo: tr(new THREE.CylinderGeometry(0.03, 0.04, h * 0.35, 8), 0, h * 0.175 + 0.1, 0), role: 'mech' });
  }
  return parts;
}

/**
 * Radiateur à ailettes (dissipation thermique) : n ailettes fines sur un socle.
 * o : { len (le long de Z, 3), h (hauteur des ailettes, 0.5), n (10), w (largeur du socle, 1.2), t (0.03) }
 * Rôles : 'service' (socle), 'fin' (ailettes — utiliser un métal clair/peint), 'mech' (tubes)
 */
export function radiator(o = {}) {
  const L = o.len ?? 3, h = o.h ?? 0.5, n = o.n ?? 10, w = o.w ?? 1.2, t = o.t ?? 0.03, parts = [];
  parts.push({ geo: tr(bevelBox(w, 0.12, L, 0.03), 0, 0.06, 0), role: 'service' });
  const fins = [];
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + 0.08 + (w - 0.16) * (i / Math.max(1, n - 1));
    fins.push(tr(bevelBox(t, h, L - 0.2, 0.01), x, 0.12 + h / 2, 0));
  }
  parts.push({ geo: mergeGeometries(fins, false), role: 'fin' });
  for (const z of [-L / 2 + 0.2, L / 2 - 0.2]) parts.push({ geo: tr(new THREE.CylinderGeometry(0.05, 0.05, w + 0.1, 8), 0, 0.2, z, 0, 0, Math.PI / 2), role: 'mech' });
  return parts;
}

/** Feu de position : boîtier + lentille. Rôles 'mech' et 'lens' (fournir un matériau émissif). */
export function lightPod(o = {}) {
  const r = o.r ?? 0.08;
  const housing = new THREE.CylinderGeometry(r * 1.3, r * 1.6, r * 1.2, 10); housing.translate(0, r * 0.6, 0);
  const lens = new THREE.SphereGeometry(r, 10, 6, 0, TAU, 0, Math.PI / 2); lens.translate(0, r * 1.2, 0);
  return [{ geo: housing, role: 'mech' }, { geo: lens, role: 'lens' }];
}

/** Grille d'aération / prise d'air en saillie (cadre biseauté + grille). Rôles 'service' et 'vent'. */
export function ventPanel(w = 1, h = 0.5, d = 0.08) {
  const frame = bevelBox(w, d, h, 0.02);
  const grille = new THREE.PlaneGeometry(w - 0.1, h - 0.1); grille.rotateX(-Math.PI / 2); grille.translate(0, d / 2 + 0.003, 0);
  projUV(grille, 0.5);
  return [{ geo: frame, role: 'service' }, { geo: grille, role: 'vent' }];
}

/** Pince d'amarrage (dessus de coque) : socle + deux mâchoires. Rôles 'service', 'mech', 'hazard'. */
export function dockingClamp(o = {}) {
  const s = o.size ?? 1, parts = [];
  parts.push({ geo: tr(bevelBox(1.2 * s, 0.25 * s, 1.2 * s, 0.06 * s), 0, 0.125 * s, 0), role: 'service' });
  for (const sx of [-1, 1]) {
    parts.push({ geo: tr(bevelBox(0.18 * s, 0.55 * s, 0.7 * s, 0.04 * s), sx * 0.42 * s, 0.5 * s, 0, 0, 0, sx * 0.12), role: 'mech' });
    parts.push({ geo: tr(bevelBox(0.3 * s, 0.1 * s, 0.7 * s, 0.03 * s), sx * 0.3 * s, 0.75 * s, 0), role: 'hazard' });
  }
  parts.push({ geo: tr(new THREE.CylinderGeometry(0.22 * s, 0.26 * s, 0.12 * s, 16), 0, 0.31 * s, 0), role: 'mech' });
  return parts;
}

/**
 * Train d'atterrissage lourd : carter, amortisseur chromé, compas, contrefiche, patin articulé.
 * Le pied repose en y = 0 ; le haut du carter en y = h. o : { h (2), r (0.2), pad (1.4 : côté du patin), brace ('+z'|'-z') }
 * Rôles : 'service', 'mech', 'chrome', 'rubber', 'hazard'
 */
export function landingStrut(o = {}) {
  const h = o.h ?? 2, r = o.r ?? 0.2, pad = o.pad ?? 1.4, parts = [];
  const bs = o.brace === '-z' ? -1 : 1;
  // patin : plaque biseautée + semelle caoutchouc + rotule
  parts.push({ geo: tr(bevelBox(pad, 0.16, pad * 1.2, 0.05), 0, 0.12, 0), role: 'service' });
  parts.push({ geo: tr(bevelBox(pad * 1.04, 0.05, pad * 1.24, 0.015), 0, 0.025, 0), role: 'rubber' });
  const sg = segOf(16, 10);
  parts.push({ geo: tr(new THREE.SphereGeometry(r * 0.9, segOf(12, 8), 8), 0, 0.32, 0), role: 'mech' });
  // jambe : tige chromée (bas) + fourreau (haut)
  parts.push({ geo: tr(new THREE.CylinderGeometry(r * 0.62, r * 0.62, h * 0.5, sg), 0, 0.3 + h * 0.25, 0), role: 'chrome' });
  parts.push({ geo: tr(new THREE.CylinderGeometry(r, r * 1.05, h * 0.62, sg), 0, h * 0.65, 0), role: 'mech' });
  parts.push({ geo: tr(new THREE.CylinderGeometry(r * 1.15, r * 1.15, 0.1, sg), 0, h * 0.36, 0), role: 'mech' });
  parts.push({ geo: tr(new THREE.CylinderGeometry(r * 1.12, r * 1.12, 0.08, sg), 0, h * 0.7, 0), role: 'hazard' });
  // carter supérieur (dans la coque)
  parts.push({ geo: tr(bevelBox(r * 3.4, h * 0.25, r * 3.4, 0.04), 0, h - h * 0.12, 0), role: 'service' });
  // contrefiche oblique + compas
  const A = V3(0, h * 0.95, bs * h * 0.55), B = V3(0, h * 0.42, 0);
  parts.push({ geo: rodBetween(A, B, r * 0.35, 10), role: 'mech' });
  parts.push({ geo: rodBetween(V3(r * 0.9, 0.42, 0), V3(r * 0.9, h * 0.33, bs * r * 1.6), 0.035, 6), role: 'mech' });
  parts.push({ geo: rodBetween(V3(r * 0.9, h * 0.33, bs * r * 1.6), V3(r * 0.9, h * 0.62, 0), 0.035, 6), role: 'mech' });
  // flexible hydraulique
  const hose = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([V3(-r * 1.1, h * 0.9, 0), V3(-r * 1.5, h * 0.55, 0.05), V3(-r * 0.75, h * 0.32, 0)]), 10, 0.025, 5);
  parts.push({ geo: hose, role: 'rubber' });
  return parts;
}

/**
 * Panneau d'aile / de dérive à section hexagonale (bords d'attaque et de fuite biseautés, arêtes nettes),
 * effilé en corde et en épaisseur. Envergure le long de +X (x = 0 à la racine, x = span au saumon),
 * corde le long de Z (bord d'attaque vers -Z), épaisseur selon Y.
 * o : { span (4), root: [zLE, zTE, t], tip: [zLE, zTE, t] (t = demi-épaisseur), dihedral (montée en y au
 *       saumon, 0), le (biseau d'attaque, fraction de corde, 0.16), te (biseau de fuite, 0.1),
 *       under (épaisseur relative de l'intrados, 1), seg (tranches en envergure, 1), tex (1) }
 * Renvoie { geometry (non indexée, normales à facettes, UV métriques planaires), at(x) → { zle, zte, t, y } }.
 * Pour une dérive : construire puis tourner (ex. rotateZ(π/2 - devers)) ; pour l'aile gauche : rotateY(π)
 * après avoir inversé la corde (ou construire avec scale(-1) puis retourner les faces).
 */
export function wingPanel(o = {}) {
  const span = o.span ?? 4, r = o.root ?? [-1, 2, 0.12], t = o.tip ?? [0.5, 1.6, 0.05];
  const le = o.le ?? 0.16, te = o.te ?? 0.1, under = o.under ?? 1, seg = o.seg ?? 1, dih = o.dihedral ?? 0;
  const at = (x) => {
    const k = Math.max(0, Math.min(1, x / span));
    return { zle: r[0] + (t[0] - r[0]) * k, zte: r[1] + (t[1] - r[1]) * k, t: r[2] + (t[2] - r[2]) * k, y: dih * k };
  };
  const sec = (x) => {
    const a = at(x), c = a.zte - a.zle;
    return [[a.zle, a.y], [a.zle + c * le, a.y + a.t], [a.zte - c * te, a.y + a.t], [a.zte, a.y], [a.zte - c * te, a.y - a.t * under], [a.zle + c * le, a.y - a.t * under]];
  };
  const pos = [];
  const tri = (A, B, C, ref) => {
    const n = new THREE.Vector3().crossVectors(B.clone().sub(A), C.clone().sub(A));
    const m = A.clone().add(B).add(C).multiplyScalar(1 / 3).sub(ref);
    if (n.dot(m) < 0) pos.push(...A.toArray(), ...C.toArray(), ...B.toArray()); else pos.push(...A.toArray(), ...B.toArray(), ...C.toArray());
  };
  for (let i = 0; i < seg; i++) {
    const x0 = span * i / seg, x1 = span * (i + 1) / seg, s0 = sec(x0), s1 = sec(x1);
    const a0 = at(x0), a1 = at(x1);
    for (let k = 0; k < 6; k++) {
      const A = V3(x0, s0[k][1], s0[k][0]), B = V3(x0, s0[(k + 1) % 6][1], s0[(k + 1) % 6][0]);
      const C = V3(x1, s1[(k + 1) % 6][1], s1[(k + 1) % 6][0]), D = V3(x1, s1[k][1], s1[k][0]);
      const xm = (x0 + x1) / 2, am = at(xm);
      const ref = V3(xm, (a0.y + a1.y) / 2, (am.zle + am.zte) / 2);
      tri(A, B, C, ref); tri(A, C, D, ref);
    }
  }
  // bouchons (racine et saumon)
  for (const [x, dir] of [[0, -1], [span, 1]]) {
    const sc = sec(x), a = at(x), c = V3(x, a.y, (a.zle + a.zte) / 2), ref = c.clone().add(V3(-dir, 0, 0));
    for (let k = 0; k < 6; k++) tri(c, V3(x, sc[k][1], sc[k][0]), V3(x, sc[(k + 1) % 6][1], sc[(k + 1) % 6][0]), ref);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return { geometry: projUV(g, o.tex ?? 1), at };
}

// --------------------------------------------------------------------------------------- livrée

/**
 * Atlas de livrée : une seule texture canvas par vaisseau, découpée en régions (une par décalcomanie
 * conforme). Toutes les décalcomanies d'un vaisseau partagent donc un matériau (un appel de rendu).
 *
 *   const L = new LiveryAtlas({ ppm: 48, accent: '#d86a1c' });
 *   const r = L.region(10, 0.6, (d) => { d.stripe(0, 0.6, d.accent); d.text('MULET H4', 0.2, 0.1, 0.4) });
 *   const geo = hull.patch({ z0, z1, angle, height: 0.6, uv: r.uv, readable: true });
 *   S.add(geo, L.material(), …)   // après avoir déclaré toutes les régions
 *
 * Primitives de dessin (coordonnées en mètres, origine en BAS à gauche de la région) :
 *   d.rect(x, y, w, h, color) · d.stripe(y, h, color) · d.text(str, x, y, size, { color, align, weight, spacing, fit, stroke })
 *   d.chevrons(x, y, w, h, { a, b, pitch, dir }) · d.wear(amount) · d.ctx / d.px (accès canvas brut)
 *   d.soot(cx, cy, r, { dir, len, spread, alpha, color }) : suie (dégradé radial, ou panache orienté si len > 0)
 *
 * Usure automatique (érosion à la construction) : réglable par région avec region(w, h, draw, { wear }).
 * Une région qui contient un texte plus petit que `smallText` (0,25 m, option du constructeur) n'est pas érodée
 * (marquages réglementaires lisibles : « SIÈGE ÉJECTABLE », « RCS »…) ; { wear: x } impose la valeur.
 *   sootRegion(w, h, o) : région prête à l'emploi contenant une trace de suie (à poser avec sootDecal).
 */
export class LiveryAtlas {
  constructor(o = {}) {
    this.W = o.width ?? 1024;
    this.ppm = o.ppm ?? 48;
    this.accent = o.accent ?? '#d86a1c';
    this.wearAmount = o.wear ?? 0.7;
    this.regions = [];
    this.y = 0;
    this.x = 0;
    this.rowH = 0;
    this._mat = null;
    this.seed = o.seed ?? 4242;
    this.smallText = o.smallText ?? 0.25;
  }

  /**
   * Réserve une région wm × hm mètres ; draw(d) est appelé lors de la construction de la texture.
   * opts (facultatif) : { wear } — usure de cette région (0 = aucune), à la place de l'usure globale ;
   *   { res } — multiplicateur de densité (2-3 pour les marquages réglementaires de moins de 0,2 m).
   */
  region(wm, hm, draw, opts = {}) {
    // opts.res : densité de texels multipliée (petits marquages : traits d'au moins 2-3 texels, sinon le texte
    // antialiasé n'a qu'une couverture partielle et devient un voile gris sur la coque)
    const res = opts.res ?? 1;
    let pw = Math.ceil(wm * this.ppm * res), ph = Math.ceil(hm * this.ppm * res);
    let scale = res;
    if (pw > this.W - 4) { const k = (this.W - 4) / pw; scale *= k; pw = this.W - 4; ph = Math.ceil(ph * k); }
    if (this.x + pw + 2 > this.W) { this.x = 0; this.y += this.rowH + 2; this.rowH = 0; }
    const r = { x: this.x + 1, y: this.y + 1, pw, ph, wm, hm, scale, draw, uv: null, wear: opts.wear, minText: Infinity };
    this.x += pw + 2; this.rowH = Math.max(this.rowH, ph);
    this.regions.push(r);
    return r;
  }

  build() {
    const H = Math.max(64, THREE.MathUtils.ceilPowerOfTwo(this.y + this.rowH + 2));
    const c = mkCanvas(this.W, H), ctx = c.getContext('2d');
    seedRand(this.seed);
    for (const r of this.regions) {
      // uv : v=0 en bas du canvas (flipY)
      r.uv = [r.x / this.W, 1 - (r.y + r.ph) / H, (r.x + r.pw) / this.W, 1 - r.y / H];
      // sous-canvas pour que l'érosion reste dans la région
      const sc = mkCanvas(r.pw, r.ph), sx = sc.getContext('2d');
      const k = this.ppm * r.scale;
      const Y = (y) => r.ph - y * k; // y depuis le bas
      const d = {
        ctx: sx, px: k, accent: this.accent, w: r.wm, h: r.hm,
        rect: (x, y, w, h, color) => { sx.fillStyle = color; sx.fillRect(x * k, Y(y + h), w * k, h * k); },
        stripe: (y, h, color) => { sx.fillStyle = color; sx.fillRect(0, Y(y + h), r.pw, h * k); },
        text: (str, x, y, size, o = {}) => {
          r.minText = Math.min(r.minText, size);
          sx.font = `${o.weight ?? 700} ${Math.round(size * k)}px ${FONT}`;
          sx.fillStyle = o.color ?? '#1d1f21';
          sx.textBaseline = 'bottom';
          sx.textAlign = o.align ?? 'left';
          if (sx.letterSpacing !== undefined) sx.letterSpacing = ((o.spacing ?? 0.04) * size * k) + 'px';
          // o.fit (m) : largeur maximale — la police est réduite pour que le texte tienne dans la région
          if (o.fit) {
            const tw = sx.measureText(str).width;
            if (tw > o.fit * k) {
              const sz = size * (o.fit * k) / tw;
              sx.font = `${o.weight ?? 700} ${Math.round(sz * k)}px ${FONT}`;
              if (sx.letterSpacing !== undefined) sx.letterSpacing = ((o.spacing ?? 0.04) * sz * k) + 'px';
            }
          }
          sx.fillText(str, x * k, Y(y) + size * k * 0.12);
          // o.stroke (m) : contour de même couleur (graisse le pochoir ; traits lisibles de loin)
          if (o.stroke) { sx.lineWidth = o.stroke * k; sx.strokeStyle = sx.fillStyle; sx.lineJoin = 'round'; sx.strokeText(str, x * k, Y(y) + size * k * 0.12); }
        },
        chevrons: (x, y, w, h, o = {}) => {
          sx.save();
          sx.beginPath(); sx.rect(x * k, Y(y + h), w * k, h * k); sx.clip();
          sx.fillStyle = o.a ?? '#d9a21b'; sx.fillRect(x * k, Y(y + h), w * k, h * k);
          sx.fillStyle = o.b ?? '#151515';
          const p = (o.pitch ?? 0.3) * k, hh = h * k, x0 = x * k, y0 = Y(y + h), dir = o.dir ?? 1;
          for (let xx = x0 - hh - p; xx < x0 + w * k + hh; xx += p * 2) {
            sx.beginPath();
            if (dir > 0) { sx.moveTo(xx, y0 + hh); sx.lineTo(xx + hh, y0); sx.lineTo(xx + hh + p, y0); sx.lineTo(xx + p, y0 + hh); }
            else { sx.moveTo(xx, y0); sx.lineTo(xx + hh, y0 + hh); sx.lineTo(xx + hh + p, y0 + hh); sx.lineTo(xx + p, y0); }
            sx.fill();
          }
          sx.restore();
        },
        wear: (a) => erode(sx, r.pw, r.ph, a),
        soot: (cx, cy, rad, o = {}) => drawSoot(sx, cx * k, Y(cy), rad * k, { ...o, len: (o.len ?? 0) * k }),
      };
      r.draw(d);
      const wa = r.wear ?? (r.minText < this.smallText ? 0 : this.wearAmount);
      if (wa > 0) erode(sx, r.pw, r.ph, wa * Math.min(1.5, (r.pw * r.ph) / 60000 + 0.2));
      ctx.drawImage(sc, r.x, r.y);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    this.tex = t;
    return t;
  }

  /**
   * matériau unique des décalcomanies (peinture mate, décalage de profondeur) — construit l'atlas.
   * o : { rough (0.7), env (1 : intensité du reflet d'environnement ; < 1 pour qu'un marquage sombre sur une
   *       surface tournée vers le plafond éclairé ne soit pas délavé par le reflet) }
   */
  material(o = {}) {
    if (this._mat) return this._mat;
    if (!this.tex) this.build();
    this._mat = new THREE.MeshStandardMaterial({
      map: this.tex, transparent: true, depthWrite: false, alphaTest: 0.02, roughness: o.rough ?? 0.7, metalness: 0, envMapIntensity: o.env ?? 1,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    return this._mat;
  }

  /**
   * Région de suie (sans usure) : traînée en éventail dans le sens +X de la région (souffle d'une tuyère ou
   * d'un RCS vers la droite de la région), ou tache radiale si o.radial. o : { alpha (0.8), color, spread (0.55) }
   * À poser avec sootDecal(hull, région, { z0, z1, angle, shift }) : z croissant = sens du souffle.
   */
  sootRegion(wm, hm, o = {}) {
    return this.region(wm, hm, (d) => {
      if (o.radial) d.soot(wm / 2, hm / 2, Math.min(wm, hm) / 2, { alpha: o.alpha ?? 0.8, color: o.color });
      else d.soot(hm * 0.35, hm / 2, hm * 0.5, { dir: 0, len: wm - hm * 0.45, spread: o.spread ?? 0.55, alpha: o.alpha ?? 0.8, color: o.color });
    }, { wear: 0 });
  }

  /** uv d'une région (disponibles avant build : calculées à la volée) */
  uvOf(r) {
    const H = Math.max(64, THREE.MathUtils.ceilPowerOfTwo(this.y + this.rowH + 2));
    return [r.x / this.W, 1 - (r.y + r.ph) / H, (r.x + r.pw) / this.W, 1 - r.y / H];
  }
}

/**
 * Suie au pinceau (canvas) : tache radiale douce et mouchetée, ou panache orienté (dir en radians, len en px)
 * qui s'évase de `spread` (rapport largeur / longueur) en s'éloignant de la source.
 */
function drawSoot(c, x, y, r, o = {}) {
  const a = o.alpha ?? 0.8, col = o.color ?? '20,18,16', len = o.len ?? 0;
  c.save();
  c.translate(x, y);
  c.rotate(-(o.dir ?? 0));   // canvas : y vers le bas
  const blob = (bx, by, br, ba, sy = 1) => {
    c.save(); c.translate(bx, by); c.scale(1, sy);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, br);
    g.addColorStop(0, `rgba(${col},${ba})`); g.addColorStop(0.45, `rgba(${col},${ba * 0.55})`); g.addColorStop(1, `rgba(${col},0)`);
    c.fillStyle = g; c.fillRect(-br, -br, br * 2, br * 2); c.restore();
  };
  if (len > 0) {
    // panache : chapelet de taches qui s'élargissent et pâlissent
    const n = Math.max(6, Math.round(len / (r * 0.35)));
    for (let i = 0; i <= n; i++) { const t = i / n; blob(t * len, 0, r * (0.55 + t * (o.spread ?? 0.55) * len / r * 0.9), a * (1 - t * 0.85) * 0.55, 0.85); }
  }
  blob(0, 0, r, a);
  // mouchetures et stries (dépôt irrégulier)
  c.globalCompositeOperation = 'destination-out';
  let sd = Math.floor(Math.abs(x * 7 + y * 13)) + 11;
  const rnd = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 90; i++) {
    const t = rnd(), ang = (rnd() - 0.5) * Math.PI * 2, rr = r * (0.3 + rnd() * 0.8);
    const px = len > 0 ? t * len : Math.cos(ang) * rr, py = len > 0 ? (rnd() - 0.5) * r * (1 + t * 2) : Math.sin(ang) * rr;
    c.fillStyle = `rgba(0,0,0,${0.15 + rnd() * 0.35})`;
    c.fillRect(px, py, 1 + rnd() * r * 0.08, 1 + rnd() * r * 0.04);
  }
  c.restore();
}

/**
 * Trace de suie conforme à une coque (région d'atlas de LiveryAtlas.sootRegion ou dessinée avec d.soot).
 * o : { z0, z1, angle (rad), shift (m le long du contour), height (m, défaut : hauteur de la région),
 *       off (0.008), flip (true : souffle vers -Z) }. Renvoie la géométrie (à poser avec le matériau de l'atlas).
 */
export function sootDecal(hull, region, o = {}) {
  const uv = region.uv ?? [0, 0, 1, 1];
  const g = hull.patch({ z0: o.z0, z1: o.z1, angle: o.angle ?? 0, shift: o.shift ?? 0, height: o.height ?? region.hm,
    off: o.off ?? 0.008, segZ: o.segZ ?? Math.max(2, Math.ceil(Math.abs(o.z1 - o.z0) / 0.6)), segS: o.segS ?? 3,
    uv: o.flip ? [uv[2], uv[1], uv[0], uv[3]] : uv });
  g.userData.castShadow = false;
  return g;
}

/**
 * Occlusion ambiante analytique, précalculée dans les couleurs de sommet (attribut `color`), sans lancer de
 * rayons : chaque boîte d'occultation assombrit les sommets proches dont la normale la regarde, plus un dégradé
 * de hauteur (ventre plus sombre). Coût : ~O(sommets × boîtes proches), quelques dizaines de ms pour 200 000
 * sommets. Matériaux : `vertexColors: true` (kitMaterials({ vertexColors: true })).
 * boxes : [{ min: [x,y,z], max: [x,y,z], r (portée, m), k (force, 0..1), id }] ; une géométrie dont
 *         userData.aoId vaut `id` n'est pas occultée par cette boîte (pas d'auto-occlusion).
 * o : { y0, y1 (dégradé de hauteur), floor (0.55 : valeur au bas du dégradé), strength (0.75), min (0.35),
 *       tint ([r,g,b] multiplicateur final), tone ((x, y, z) → multiplicateur : variation de ton à grande échelle) }
 */
export function bakeOcclusion(geo, boxes, o = {}) {
  const p = geo.attributes.position, n = geo.attributes.normal, cnt = p.count;
  const col = new Float32Array(cnt * 3);
  const y0 = o.y0 ?? 0, y1 = o.y1 ?? 10, fl = o.floor ?? 0.55, st = o.strength ?? 0.75, mn = o.min ?? 0.35;
  const tint = o.tint ?? [1, 1, 1], self = geo.userData.aoId;
  geo.computeBoundingBox();
  const gb = geo.boundingBox;
  const near = boxes.filter((b) => b.id === undefined || b.id !== self).filter((b) => {
    const r = b.r ?? 3;
    return !(gb.max.x < b.min[0] - r || gb.min.x > b.max[0] + r || gb.max.y < b.min[1] - r || gb.min.y > b.max[1] + r || gb.max.z < b.min[2] - r || gb.min.z > b.max[2] + r);
  });
  for (let i = 0; i < cnt; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i);
    let occ = 0;
    for (const b of near) {
      const r = b.r ?? 3;
      const qx = Math.max(b.min[0], Math.min(b.max[0], x)), qy = Math.max(b.min[1], Math.min(b.max[1], y)), qz = Math.max(b.min[2], Math.min(b.max[2], z));
      const dx = qx - x, dy = qy - y, dz = qz - z, d = Math.hypot(dx, dy, dz);
      if (d >= r) continue;
      if (d < 0.02) { occ += (b.k ?? 0.6) * 0.5; continue; }   // sommet au contact de la boîte (raccord)
      const facing = (nx * dx + ny * dy + nz * dz) / d;          // la normale regarde-t-elle l'occultant ?
      if (facing <= -0.2) continue;
      const f = 1 - d / r;
      occ += (b.k ?? 0.6) * f * f * (0.35 + 0.65 * Math.max(0, facing + 0.2) / 1.2);
    }
    const h = Math.max(0, Math.min(1, (y - y0) / (y1 - y0)));
    const hv = fl + (1 - fl) * h * h * (3 - 2 * h);
    const v = Math.max(mn, (1 - st * Math.min(1, occ)) * hv) * (o.tone ? o.tone(x, y, z) : 1);
    col[i * 3] = v * tint[0]; col[i * 3 + 1] = v * tint[1]; col[i * 3 + 2] = v * tint[2];
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/**
 * Décalcomanie plane (faces planes : bouchons, cadres, rampes) : rectangle w × h dans le plan XY, face +Z,
 * UV remappées sur une région d'atlas (r.uv de LiveryAtlas.region, ou atlas.uvOf(r)).
 */
export function planeDecal(w, h, uv) {
  const g = new THREE.PlaneGeometry(w, h);
  const a = g.attributes.uv, [u0, v0, u1, v1] = uv;
  for (let i = 0; i < a.count; i++) a.setXY(i, u0 + (u1 - u0) * a.getX(i), v0 + (v1 - v0) * a.getY(i));
  g.userData.castShadow = false;
  return g;
}

// =====================================================================================================
// CHARTE DA — langage « blindage superposé » de la flotte (charte visuelle : scratchpad/look/da/CHARTE.md)
//
// Grandes surfaces calmes en céramique, quelques plaques épaisses chanfreinées séparées de la peau par un
// joint sombre, liserés fins sur les arêtes, propulseurs encastrés à anneaux émissifs, verre fumé affleurant.
// Tout est au niveau du module (aucune fermeture conservée par les fonctions de build) et compatible avec
// l'existant : les pièces sont des listes [{ geo, role }] à poser avec addParts / ShipCtx.parts, les matériaux
// sont mis en cache par Materials.
//
//  FLEET                         → palette de référence (hex)
//  ceramicMaterial(mats, c, o)   → céramique claire mate (panneaux lisses, joints très fins, usure faible)
//  gunmetalMaterial(mats, c, o)  → gunmetal métallique sombre (plaques secondaires, ventres, carénages)
//  fleetMaterials(mats, o)       → jeu complet par rôle : ceramic, gunmetal, recess, trim, signal, glass,
//                                  glassWarm, ring, core (+ thrusters : setThrust(k) pour S.engines)
//  thrusterMaterials(mats, o)    → anneaux / cœur émissifs des propulseurs encastrés, setThrust(0..1)
//  armorPlate(o)                 → plaque plane chanfreinée posée en surcouche (repère local, normale +Z)
//  hullArmorPlate(hull, o)       → plaque qui épouse une coque skinHull (chanfrein, coins coupés, biseau,
//                                  joint sombre, liseré optionnel sur une arête)
//  hullInlay(hull, o)            → panneau plat conforme au même contour (verre fumé affleurant, joint, aplat)
//  edgeTrim(points, normals, o)  → liseré fin (ruban en léger relief) le long d'une polyligne
//  hullTrim(hull, o)             → liseré conforme à une coque skinHull, le long de Z
//  recessedThruster(o)           → propulseur encastré : carter facetté, cavité sombre, 2-3 anneaux émissifs
// =====================================================================================================

/** palette de la flotte (cf. CHARTE.md §1) */
/**
 * Finition des plaques (retour joueur : les plaques épaisses « posées » faisaient rapporté).
 * Les plaques sont désormais AFFLEURANTES : relief et joint plafonnés ici, quelles que soient les options
 * passées par les vaisseaux. Le découpage reste lisible par les joints fins et les deux tons céramique/gunmetal.
 */
export const PLATE_FINISH = { tMax: 0.014, bMax: 0.006, gapMax: 0.012 };

export const FLEET = {
  ceramic: 0xc9ccc8, ceramicWarm: 0xd6d4cc, ceramicCool: 0xb8bdbf,
  gunmetal: 0x3a3f44, recess: 0x15181b,
  trim: 0xe0662a, trimRed: 0xc8322b,
  thrust: 0x4fe0d2, signal: 0xffb347, navRed: 0xff3b30, navGreen: 0x3be07a,
  glass: 0x0e1418,
};

/**
 * Céramique claire : panneaux laqués lisses (kind 'smooth' : joints très fins, pas de rivets), mate,
 * peu salie. UV métriques (géométries hullkit2). o : { wear (0.6), uv (1), floor (0.35), albedoMax (0.74), key }
 */
export function ceramicMaterial(mats, color = FLEET.ceramic, o = {}) {
  const wear = o.wear ?? 0.6;
  const m = mats.paint(capAlbedo(color, o.albedoMax ?? 0.74), {
    kind: 'smooth', uv: o.uv ?? 1, grime: 0.45 * wear, scratch: 0.35 * wear, rust: 0, floor: o.floor ?? 0.35, ns: 0.45,
    k: 'ceramic' + (o.key ?? ''),
  });
  return finishPaint(m, { rough: 0.55, top: 0.18 });
}

/** Gunmetal : métal sombre satiné, rayures sur les arêtes. o : { wear (0.8), rough (0.38), metal (0.85) } */
export function gunmetalMaterial(mats, color = FLEET.gunmetal, o = {}) {
  const wear = o.wear ?? 0.8;
  return mats.smooth(color, o.rough ?? 0.38, o.metal ?? 0.85, { grime: 0.5 * wear, scratch: 0.9 * wear, rust: 0, floor: o.floor ?? 0.3 });
}

/** liseré semi-émissif (peinture réfléchissante : lisible dans l'ombre, pas un néon) */
function trimMaterial(mats, color, k) {
  const key = 'fleet_trim' + color + '_' + k;
  if (mats.cache[key]) return mats.cache[key];
  const c = new THREE.Color(color);
  const m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.45, metalness: 0.1, emissive: c.clone(), emissiveIntensity: k });
  return (mats.cache[key] = m);
}

/** verre fumé affleurant (même verre que canopyGlass ; `warm` : lueur chaude de cabine derrière la teinte) */
function fleetGlass(mats, warm = 0) {
  if (!warm) return canopyGlass(mats);
  const key = 'fleet_glass_warm' + warm;
  if (mats.cache[key]) return mats.cache[key];
  const m = canopyGlass(mats).clone();
  m.emissive = new THREE.Color(0x3a2612).multiplyScalar(warm);
  return (mats.cache[key] = m);
}

/**
 * Matériaux des propulseurs encastrés (partagés par vaisseau : un appel de rendu par rôle).
 * o : { glow (FLEET.thrust), idle (0.35 : intensité au repos), key }
 * Renvoie { ring, core, setThrust(k) } — même contrat que nozzleMaterials (S.engines.setThrust).
 */
export function thrusterMaterials(mats, o = {}) {
  const key = 'fleet_thruster_' + (o.key ?? '') + (o.glow ?? FLEET.thrust);
  if (mats.cache[key]) return mats.cache[key];
  const glowCol = new THREE.Color(o.glow ?? FLEET.thrust);
  const set = {
    ring: new THREE.MeshBasicMaterial({ color: glowCol.clone(), toneMapped: true }),
    core: new THREE.MeshBasicMaterial({ color: glowCol.clone(), toneMapped: true }),
    thrust: 0,
    setThrust(k) {
      this.thrust = k;
      const idle = o.idle ?? 0.35, e = idle + (1 - idle) * k;
      this.ring.color.copy(glowCol).multiplyScalar(0.6 + e * 6);
      this.core.color.copy(glowCol).multiplyScalar(0.08 + e * e * 5);
    },
  };
  set.setThrust(0);
  return (mats.cache[key] = set);
}

/**
 * Jeu de matériaux de la charte, par rôle (à passer à addParts / ShipCtx.parts).
 * o : { ceramic (FLEET.ceramic), gunmetal, trim (FLEET.trim), trimGlow (0.6), glow (FLEET.thrust), warm (0 : lueur
 *       de cabine derrière le verre), wear (1), key }
 * Rôles : ceramic, gunmetal, housing (= gunmetal), recess, trim, signal, glass, glassWarm, plate (= ceramic), ring, core ; `thrusters`
 * est l'objet de thrusterMaterials (S.engines).
 */
export function fleetMaterials(mats, o = {}) {
  const wear = o.wear ?? 1, key = o.key ?? '';
  const ceramic = ceramicMaterial(mats, o.ceramic ?? FLEET.ceramic, { wear: 0.6 * wear, key });
  const thrusters = thrusterMaterials(mats, { glow: o.glow ?? FLEET.thrust, key });
  return {
    ceramic, plate: ceramic,
    gunmetal: gunmetalMaterial(mats, o.gunmetal ?? FLEET.gunmetal, { wear: 0.8 * wear }),
    housing: gunmetalMaterial(mats, o.gunmetal ?? FLEET.gunmetal, { wear: 0.8 * wear }),
    recess: mats.smooth(FLEET.recess, 0.8, 0.3, { grime: 0.2, scratch: 0, rust: 0, floor: 0 }),
    trim: trimMaterial(mats, o.trim ?? FLEET.trim, o.trimGlow ?? 0.6),
    signal: mats.emissive(FLEET.signal, 4),
    glass: fleetGlass(mats, 0),
    glassWarm: fleetGlass(mats, o.warm ?? 1),
    ring: thrusters.ring, core: thrusters.core, thrusters,
  };
}

// ------------------------------------------------------------------------------- plaques de blindage

/** décalage d'un polygone convexe CCW (d > 0 : vers l'extérieur) — intersection des arêtes décalées */
function offsetPoly(pts, d) {
  const n = pts.length, out = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n];
    const e0 = [p1[0] - p0[0], p1[1] - p0[1]], e1 = [p2[0] - p1[0], p2[1] - p1[1]];
    const l0 = Math.hypot(...e0) || 1, l1 = Math.hypot(...e1) || 1;
    const n0 = [e0[1] / l0, -e0[0] / l0], n1 = [e1[1] / l1, -e1[0] / l1]; // normales extérieures (CCW)
    const bx = n0[0] + n1[0], by = n0[1] + n1[1], bl = Math.hypot(bx, by) || 1;
    const k = d / Math.max(0.35, (bx / bl) * n0[0] + (by / bl) * n0[1]);
    out.push([p1[0] + (bx / bl) * k, p1[1] + (by / bl) * k]);
  }
  return out;
}

/** contour de plaque : rectangle w × h centré, coins coupés (cut : nombre ou [bg, bd, hd, hg]), skew (décalage x du haut) */
function plateOutline(o) {
  if (o.points) return o.points;
  const w = o.w ?? 1, h = o.h ?? 1, sk = o.skew ?? 0;
  const c = Array.isArray(o.cut) ? o.cut : [o.cut ?? 0.12, o.cut ?? 0.12, o.cut ?? 0.12, o.cut ?? 0.12];
  const X = w / 2, Y = h / 2, pts = [];
  const corner = (x, y, cc, dx1, dy1, dx2, dy2) => { if (cc > 1e-4) { pts.push([x + dx1 * cc, y + dy1 * cc]); pts.push([x + dx2 * cc, y + dy2 * cc]); } else pts.push([x, y]); };
  corner(-X, -Y, c[0], 0, 1, 1, 0);
  corner(X, -Y, c[1], -1, 0, 0, 1);
  corner(X + sk, Y, c[2], 0, -1, -1, 0);
  corner(-X + sk, Y, c[3], 1, 0, 0, -1);
  return pts;
}

/**
 * Plaque de blindage plane, en surcouche (repère local : plaque dans le plan XY, dessous en z = 0, épaisseur
 * vers +Z ; à orienter avec pos/rot de addParts pour que +Z sorte de la coque).
 * o : { w (1), h (1), t (épaisseur 0.08), b (chanfrein, 0.35·t), cut (coins coupés 0.12 ou [4]), skew (0),
 *       points (contour CCW [[x,y]…] à la place de w/h/cut), gap (joint sombre 0.04), tex (1) }
 * Renvoie [{ geo, role: 'plate' }, { geo, role: 'recess' }] : la plaque chanfreinée et l'ombre de retrait
 * (aplat sombre débordant de `gap` sous la plaque : le joint visible tout autour).
 */
export function armorPlate(o = {}) {
  const t = Math.min(o.t ?? 0.08, PLATE_FINISH.tMax), b = Math.min(o.b ?? t * 0.35, t * 0.45, PLATE_FINISH.bMax), gap = Math.min(o.gap ?? 0.04, PLATE_FINISH.gapMax);
  const out = plateOutline(o);
  const inner = offsetPoly(out, -b);
  const shape = new THREE.Shape(inner.map(([x, y]) => new THREE.Vector2(x, y)));
  let g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.001, t - 2 * b), bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, b);
  g = g.toNonIndexed(); g.computeVertexNormals(); projUV(g, o.tex ?? 1);
  const rs = new THREE.Shape(offsetPoly(out, gap).map(([x, y]) => new THREE.Vector2(x, y)));
  const r = new THREE.ShapeGeometry(rs, 1); r.translate(0, 0, 0.003);
  const small = Math.hypot(o.w ?? 1, o.h ?? 1) < 1.2;
  if (small) noShadow(g);
  return [{ geo: g, role: 'plate' }, { geo: noShadow(r), role: 'recess' }];
}

/**
 * Plaque de blindage conforme à une coque skinHull : grille qui suit la courbure, dessus en retrait de `b`
 * (chanfrein à ~45°), flancs plats, coins coupés, bords biseautés, joint sombre autour.
 * Repère du contour : z (le long du vaisseau) × s (mètres le long du contour, relatifs à l'angle polaire `angle`).
 * o : { z0, z1, angle, s0, s1 (bornes en s ; ou height centré sur angle), t (0.07), b (0.4·t), base (0),
 *       cut (0.15) | cuts [c(z0,s0), c(z0,s1), c(z1,s0), c(z1,s1)] (coins coupés à 45°, en m),
 *       taper { lo: [d0, d1], hi: [d0, d1] } (décalage des bords s0 / s1 en z0 et z1 : plaque en coin),
 *       gap (joint sombre 0.04 ; 0 = aucun), segZ, segS, tex (1),
 *       trim ('lo' | 'hi' | 'z0' | 'z1' | liste) : liseré sur l'arête haute de ce bord, trimWidth (0.03) }
 * Renvoie [{ geo, role: 'plate' }, { geo, role: 'recess' }, ({ geo, role: 'trim' })].
 */
export function hullArmorPlate(hull, o) {
  const { plan, T, M, ang, L, wMax } = plateLayout(o);
  const t = Math.min(o.t ?? 0.07, PLATE_FINISH.tMax), b = Math.min(o.b ?? t * 0.4, L * 0.2, PLATE_FINISH.bMax), base = o.base ?? 0, gap = Math.min(o.gap ?? 0.04, PLATE_FINISH.gapMax), tex = o.tex ?? 1;
  // grilles : dessous (contour complet), dessus (contour rentré de b), joint (contour élargi de gap)
  const bot = plateGrid(hull, ang, plan, T, M, 0, base);
  const top = plateGrid(hull, ang, plan, T, M, b, base + t);
  const topG = gridGeo(top, T.length, M, tex);
  const walls = loopWalls(bot, top, T.length, M, tex);
  fixOutward(walls, topG);
  const plate = mergeGeometries([topG.toNonIndexed(), walls], false);
  if (Math.hypot(L, wMax) < 1.2) noShadow(plate);
  const parts = [{ geo: plate, role: 'plate' }];
  if (gap > 0) parts.push({ geo: noShadow(gridGeo(plateGrid(hull, ang, plan, T, M, -gap, base + 0.004), T.length, M, tex)), role: 'recess' });
  // liseré : sur l'arête du dessus (côté chanfrein), légèrement rentré
  const tw = o.trimWidth ?? 0.03;
  for (const side of [].concat(o.trim ?? [])) {
    const ids = edgeIds(side, T.length, M);
    const P = ids.map((k) => top.P[k]), N = ids.map((k) => top.N[k]);
    const inward = side === 'lo' || side === 'z0' ? 1 : -1;
    // rentre le liseré de sa demi-largeur vers l'intérieur de la plaque
    const Q = P.map((p, i) => { const k = ids[i], o2 = side === 'lo' || side === 'hi' ? k + inward : k + inward * (M + 1); return p.clone().lerp(top.P[o2], Math.min(0.5, (tw * 0.7) / Math.max(1e-3, p.distanceTo(top.P[o2])))); });
    parts.push({ geo: edgeTrim(Q, N, { width: tw, h: 0.004, lift: 0.002 }), role: 'trim' });
  }
  return parts;
}

/**
 * Panneau plat conforme (même contour que hullArmorPlate : coins coupés, biseau) posé à `off` de la peau :
 * verre fumé affleurant, joint sombre, aplat. o : options de hullArmorPlate + off (0.012), grow (élargit le
 * contour de `grow` m : joint autour d'une verrière). Renvoie une BufferGeometry sans ombre portée.
 */
export function hullInlay(hull, o) {
  const { plan, T, M, ang } = plateLayout(o);
  return noShadow(gridGeo(plateGrid(hull, ang, plan, T, M, -(o.grow ?? 0), o.off ?? 0.012), T.length, M, o.tex ?? 1));
}

/** contour et grille d'une plaque conforme (rangées sur les plis des coins coupés) */
function plateLayout(o) {
  const z0 = o.z0, z1 = o.z1, L = z1 - z0, ang = o.angle ?? 0;
  const s0 = o.s0 ?? -(o.height ?? 1) / 2 + (o.shift ?? 0), s1 = o.s1 ?? (o.height ?? 1) / 2 + (o.shift ?? 0);
  const cs = o.cuts ?? [o.cut ?? 0.15, o.cut ?? 0.15, o.cut ?? 0.15, o.cut ?? 0.15];
  const tl = o.taper?.lo ?? [0, 0], th = o.taper?.hi ?? [0, 0];
  const plan = { z0, z1, L, s0, s1, cs, tl, th };
  const ts = new Set([0, 1]);
  const nz = o.segZ ?? Math.max(2, Math.ceil(L / 0.6));
  for (let j = 1; j < nz; j++) ts.add(+(j / nz).toFixed(5));
  for (const c of [cs[0], cs[1]]) if (c > 0 && c < L) ts.add(+(c / L).toFixed(5));
  for (const c of [cs[2], cs[3]]) if (c > 0 && c < L) ts.add(+(1 - c / L).toFixed(5));
  const T = [...ts].sort((a, b) => a - b);
  const wMax = s1 - s0 + Math.abs(th[0] - tl[0]) + Math.abs(th[1] - tl[1]);
  const M = o.segS ?? Math.max(2, Math.ceil(wMax / 0.35));
  return { plan, T, M, ang, L, wMax };
}

/** bornes s du contour de plaque à la fraction u (0..1 le long de z), rentrées de `ins` (négatif : élargies) */
function plateSpan(pl, u, ins) {
  const dz0 = u * pl.L, dz1 = (1 - u) * pl.L;
  const lo = pl.s0 + pl.tl[0] + (pl.tl[1] - pl.tl[0]) * u + Math.max(0, pl.cs[0] - dz0, pl.cs[2] - dz1);
  const hi = pl.s1 + pl.th[0] + (pl.th[1] - pl.th[0]) * u - Math.max(0, pl.cs[1] - dz0, pl.cs[3] - dz1);
  return [lo + ins, Math.max(lo + ins + 1e-3, hi - ins)];
}

/** grille de points de surface (dessus ou dessous d'une plaque) : P, N, Z, S (coordonnées métriques) */
function plateGrid(hull, ang, pl, T, M, ins, off) {
  const P = [], N = [], UV = [];
  const zA = pl.z0 + ins, zB = pl.z1 - ins;
  for (const u of T) {
    const z = zA + (zB - zA) * u, [lo, hi] = plateSpan(pl, u, ins);
    for (let i = 0; i <= M; i++) {
      const s = lo + (hi - lo) * (i / M), q = hull.point(z, ang, s);
      P.push(q.p.clone().addScaledVector(q.n, off)); N.push(q.n.clone()); UV.push(z, q.s);
    }
  }
  return { P, N, UV };
}

/** géométrie indexée d'une grille (faces vers l'extérieur de la coque, comme hull.patch) */
function gridGeo(gr, rows, M, tex) {
  const pos = [], nrm = [], uv = [], idx = [], cs = M + 1;
  gr.P.forEach((p, k) => { pos.push(p.x, p.y, p.z); nrm.push(gr.N[k].x, gr.N[k].y, gr.N[k].z); uv.push(gr.UV[2 * k] / tex, gr.UV[2 * k + 1] / tex); });
  for (let j = 0; j < rows - 1; j++) for (let i = 0; i < M; i++) { const a = j * cs + i, b = a + 1, c = a + cs, d = c + 1; idx.push(a, b, c, b, d, c); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** indices du bord d'une grille (rows × M+1) : 'lo' (i = 0), 'hi' (i = M), 'z0' (j = 0), 'z1' (dernière rangée) */
function edgeIds(side, rows, M) {
  const cs = M + 1, ids = [];
  if (side === 'lo' || side === 'hi') for (let j = 0; j < rows; j++) ids.push(j * cs + (side === 'hi' ? M : 0));
  else for (let i = 0; i <= M; i++) ids.push((side === 'z1' ? rows - 1 : 0) * cs + i);
  return ids;
}

/** flancs chanfreinés entre le contour du dessous et celui du dessus (non indexé, faces orientées ensuite) */
function loopWalls(bot, top, rows, M, tex) {
  const cs = M + 1, loop = [];
  for (let i = 0; i <= M; i++) loop.push(i);
  for (let j = 1; j < rows; j++) loop.push(j * cs + M);
  for (let i = M - 1; i >= 0; i--) loop.push((rows - 1) * cs + i);
  for (let j = rows - 2; j >= 0; j--) loop.push(j * cs);
  const pos = [], uv = [];
  let acc = 0;
  for (let k = 0; k < loop.length - 1; k++) {
    const A0 = bot.P[loop[k]], B0 = bot.P[loop[k + 1]], A1 = top.P[loop[k]], B1 = top.P[loop[k + 1]];
    const l = A0.distanceTo(B0), h = A0.distanceTo(A1);
    pos.push(...A0.toArray(), ...A1.toArray(), ...B0.toArray(), ...B0.toArray(), ...A1.toArray(), ...B1.toArray());
    uv.push(acc / tex, 0, acc / tex, h / tex, (acc + l) / tex, 0, (acc + l) / tex, 0, acc / tex, h / tex, (acc + l) / tex, h / tex);
    acc += l;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

// ----------------------------------------------------------------------------------------- liserés

/**
 * Liseré fin le long d'une polyligne : barre plate de section width × h, posée à `lift` au-dessus de la
 * surface (normales `normals`, une par point). o : { width (0.03), h (0.006), lift (0.002) }
 * Renvoie une BufferGeometry non indexée, sans ombre portée.
 */
export function edgeTrim(points, normals, o = {}) {
  const w = (o.width ?? 0.03) / 2, h = o.h ?? 0.006, lift = o.lift ?? 0.002, n = points.length;
  const L = [], R = [], LT = [], RT = [];
  const tng = V3(), side = V3();
  for (let k = 0; k < n; k++) {
    tng.copy(points[Math.min(n - 1, k + 1)]).sub(points[Math.max(0, k - 1)]).normalize();
    const nn = normals[k];
    side.crossVectors(nn, tng).normalize();
    const base = points[k].clone().addScaledVector(nn, lift);
    L.push(base.clone().addScaledVector(side, -w)); R.push(base.clone().addScaledVector(side, w));
    LT.push(L[k].clone().addScaledVector(nn, h)); RT.push(R[k].clone().addScaledVector(nn, h));
  }
  const pos = [], uv = [];
  const quad = (A, B, C, D, u0, u1) => { pos.push(...A.toArray(), ...B.toArray(), ...C.toArray(), ...C.toArray(), ...B.toArray(), ...D.toArray()); uv.push(u0, 0, u0, 1, u1, 0, u1, 0, u0, 1, u1, 1); };
  let acc = 0;
  for (let k = 0; k < n - 1; k++) {
    const l = points[k].distanceTo(points[k + 1]);
    quad(LT[k], RT[k], LT[k + 1], RT[k + 1], acc, acc + l);   // dessus
    quad(L[k], LT[k], L[k + 1], LT[k + 1], acc, acc + l);     // flanc gauche
    quad(RT[k], R[k], RT[k + 1], R[k + 1], acc, acc + l);     // flanc droit
    acc += l;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  // orientation : chaque face vers l'extérieur de la surface (normale moyenne)
  const p = g.attributes.position, A = V3(), B = V3(), C = V3(), fn = V3(), nAvg = V3();
  for (const nn of normals) nAvg.add(nn);
  nAvg.normalize();
  for (let i = 0; i < p.count; i += 3) {
    A.fromBufferAttribute(p, i); B.fromBufferAttribute(p, i + 1); C.fromBufferAttribute(p, i + 2);
    fn.crossVectors(B.clone().sub(A), C.clone().sub(A));
    if (fn.dot(nAvg) < -1e-9) { for (let k = 0; k < 3; k++) { const t = p.array[(i + 1) * 3 + k]; p.array[(i + 1) * 3 + k] = p.array[(i + 2) * 3 + k]; p.array[(i + 2) * 3 + k] = t; } }
  }
  g.computeVertexNormals();
  return noShadow(g);
}

/**
 * Liseré conforme à une coque skinHull, de z0 à z1 à l'angle polaire `angle`, décalé de `shift` mètres le
 * long du contour (nombre ou fonction de z). o : { z0, z1, angle, shift (0), width (0.03), h (0.006),
 * off (0.004), seg (≈ 1 point / 0,4 m) }
 */
export function hullTrim(hull, o) {
  const seg = o.seg ?? Math.max(2, Math.ceil(Math.abs(o.z1 - o.z0) / 0.4));
  const P = [], N = [];
  for (let k = 0; k <= seg; k++) {
    const z = o.z0 + (o.z1 - o.z0) * (k / seg);
    const sh = typeof o.shift === 'function' ? o.shift(z) : o.shift ?? 0;
    const q = hull.point(z, o.angle ?? 0, sh);
    P.push(q.p.clone().addScaledVector(q.n, o.off ?? 0.004)); N.push(q.n.clone());
  }
  return edgeTrim(P, N, { width: o.width ?? 0.03, h: o.h ?? 0.006, lift: 0 });
}

// --------------------------------------------------------------------------- propulseurs encastrés

/**
 * Propulseur encastré (axe +Z : face avant de la coque en z = 0, la cavité s'enfonce vers -Z).
 * Carter facetté (gunmetal), cavité sombre légèrement conique, 2 à 3 anneaux émissifs concentriques à des
 * profondeurs croissantes, cœur faiblement lumineux et quatre aubes au fond (greebles dans le creux).
 * o : { r (rayon de cavité 0.4), depth (0.4), rim (largeur du carter 0.08), proud (saillie du carter 0.04),
 *       sides (8 : facettes du carter), rings (3), ringW (0.022), vanes (4), seg (32) }
 * Rôles : housing, recess, ring, core (cf. fleetMaterials / thrusterMaterials).
 */
export function recessedThruster(o = {}) {
  const r = o.r ?? 0.4, D = o.depth ?? 0.4, rim = o.rim ?? 0.08, pr = o.proud ?? 0.04, sides = o.sides ?? 8;
  const seg = segOf(o.seg ?? 32, 16), taper = 0.88, fac = Math.cos(Math.PI / sides);
  const V2 = (x, y) => new THREE.Vector2(x, y);
  const lathe = (pts, n) => { const g = new THREE.LatheGeometry(pts, n, Math.PI / n); g.rotateX(Math.PI / 2); return g; };
  const R = (r + rim) / fac;
  const parts = [];
  // carter : jupe, chanfrein, face avant, lèvre intérieure (profil montant → faces extérieures)
  parts.push({ geo: lathe([V2(R, -0.08), V2(R, 0), V2(R - rim * 0.45, pr), V2(r / fac + 0.012, pr), V2(r / fac, 0)], sides), role: 'housing' });
  // cavité : paroi facettée rentrante (profil descendant → faces vers l'axe) et fond
  parts.push({ geo: lathe([V2(r / fac, 0), V2((r * taper) / fac, -D)], sides), role: 'recess' });
  const back = new THREE.CircleGeometry((r * taper) / fac, sides, Math.PI / sides); back.translate(0, 0, -D);
  parts.push({ geo: back, role: 'recess' });
  // anneaux émissifs (disques annulaires face +Z), de plus en plus petits vers le fond
  const nR = o.rings ?? 3, rw = o.ringW ?? 0.022;
  for (let k = 0; k < nR; k++) {
    const f = (k + 0.6) / (nR + 0.2), z = -D * f, rad = r * (1 - (1 - taper) * f) * 0.96;
    const ring = new THREE.RingGeometry(rad - rw, rad, seg, 1); ring.translate(0, 0, z + 0.002);
    parts.push({ geo: ring, role: 'ring' });
  }
  const core = new THREE.CircleGeometry(r * 0.32, seg); core.translate(0, 0, -D + 0.006);
  parts.push({ geo: core, role: 'core' });
  // aubes radiales au fond (greebles dans le creux)
  const nv = o.vanes ?? 4;
  for (let k = 0; k < nv; k++) {
    const a = (k / nv) * TAU + Math.PI / 4, len = r * taper * 0.62;
    const v = new THREE.BoxGeometry(len, 0.025, D * 0.18);
    v.translate(r * 0.34 + len / 2, 0, -D + D * 0.09 + 0.004); v.rotateZ(a);
    parts.push({ geo: v, role: 'housing' });
  }
  for (const p of parts) noShadow(p.geo);
  return parts;
}
