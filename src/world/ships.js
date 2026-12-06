import * as THREE from 'three';
import { Builder } from './builder.js';
import { metricBox } from './materials.js';
import { flipFaces } from './shipkit.js';
import { platedHull } from './hullkit.js';
import {
  skinHull, nozzle as bellNozzle, nozzleMaterials, kitMaterials, LiveryAtlas, planeDecal, addParts, bevelBox, rodBetween,
  rcsBlock, antenna, radiator, lightPod, ventPanel, dockingClamp, landingStrut, projUV, wingPanel, noShadow, capAlbedo,
  FLEET, fleetMaterials, hullArmorPlate, hullInlay, hullTrim, recessedThruster,
} from './hullkit2.js';
import { PADS } from './layout.js';
import { paintedText, decalMaterial, FONT } from './signage.js';
import { interiorKit, ZONE, cladWall, consoleDesk, shellSeat, floorLine, chamferPanel, DESK_LOW } from './interiorkit.js';

// Nouveau langage d'intérieur (prototype : poste de pilotage du Héron). `?oldint=1` rétablit l'ancien.
const NEW_INT = typeof location === 'undefined' || !/[?&]oldint=1/.test(location.search);
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Quatre vaisseaux originaux, modélisés en code :
//  - « Héron » (corvette du joueur, aire 02) avec intérieur accessible par la rampe arrière
//  - « Mulet H4 » (cargo lourd, aire 03), soute ouverte, chargement en cours
//  - « Faucon » (chasseur léger, aire 04), en maintenance
//  - « Navette ST-40 » (aire 05), débarquement de passagers

class ShipCtx {
  constructor(ctx, pad, name, dynamic = false) {
    this.ctx = ctx;
    // dynamic : géométrie dans un lot propre (déplaçable en vol) ; collisions toujours dans le lot global
    this.CB = ctx.builder;
    this.B = dynamic ? new Builder(null) : ctx.builder;
    // lot mobile : une seule cellule (un appel de rendu par matériau, le vaisseau est petit et se déplace)
    if (dynamic) this.B.cellSize = Infinity;
    this.dynamic = dynamic;
    this.mats = ctx.mats;
    this.heading = pad.heading;
    this.origin = new THREE.Vector3(pad.x, 0, pad.z);
    this.M = new THREE.Matrix4().compose(this.origin, new THREE.Quaternion().setFromEuler(new THREE.Euler(0, pad.heading, 0)), new THREE.Vector3(1, 1, 1));
    this.name = name;
    // root : transformation de vol (identité au repos) ; group : repère local de l'aire ; worldGroup : maillages en coordonnées monde
    this.root = new THREE.Group();
    this.root.matrixAutoUpdate = false;
    ctx.scene.add(this.root);
    this.group = new THREE.Group();
    this.group.position.copy(this.origin);
    this.group.rotation.y = pad.heading;
    this.root.add(this.group);
    this.worldGroup = new THREE.Group();
    this.root.add(this.worldGroup);
    this.navLights = [];
  }
  add(geo, mat, pos = [0, 0, 0], rot = null, opts = {}) {
    // budget : triangles posés par ce vaisseau (lecture : __app.ships.<nom>.tris)
    this.tris = (this.tris ?? 0) + (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
    return this.B.add(geo, mat, Builder.matrix(pos, rot), { ...opts, parent: this.M });
  }
  box(w, h, d, mat, pos, rot, opts = {}) { return this.add(metricBox(w, h, d, opts.tex ?? 2), mat, pos, rot, opts); }
  cyl(rt, rb, h, mat, pos, rot, opts = {}) { return this.add(new THREE.CylinderGeometry(rt, rb, h, opts.seg ?? 16, 1, opts.open ?? false), mat, pos, rot, opts); }
  /** coque blindée : sous-structure + plaques (+ plaques alternées), ajoutée aussi aux collisions */
  plated(stations, opts, m) {
    const h = platedHull(stations, opts);
    this.add(h.under, m.under, [0, 0, 0], null, { cast: true });
    this.add(h.plates, m.plate, [0, 0, 0], null, { cast: true });
    this.add(h.alt, m.alt || m.plate, [0, 0, 0], null, { cast: true });
    if (opts.collide !== false) { const c = h.under.clone(); c.applyMatrix4(this.M); this.CB.addCollider(c); }
    return h;
  }
  /** pose une liste de pièces hullkit2 ({geo, role}) avec un jeu de matériaux par rôle */
  parts(list, matSet, pos = [0, 0, 0], rot = null, opts = {}) {
    addParts((g, m, p, r, o) => this.add(g, m, p, r, o), list, matSet, pos, rot, opts);
  }
  /** boîte de collision en coordonnées locales */
  cbox(w, h, d, pos) {
    const p = new THREE.Vector3(...pos).applyMatrix4(this.M);
    this.CB.colliderBox(w, h, d, [p.x, p.y, p.z], [0, this.heading, 0]);
  }
  /** empreinte au sol pour l'évitement des PNJ */
  footprint(hw, hd, cx = 0, cz = 0) {
    const p = new THREE.Vector3(cx, 0, cz).applyMatrix4(this.M);
    this.CB.addObstacle(p.x, p.z, hw, hd, this.heading);
  }
  local(x, y, z) { return new THREE.Vector3(x, y, z).applyMatrix4(this.M); }
  navLight(pos, color, blink = 0) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(8) }));
    m.position.set(...pos);
    this.group.add(m);
    this.navLights.push({ m, blink, base: m.material.color.clone() });
  }
  decal(lines, width, pos, rotY, opts = {}) {
    const { tex, aspect } = paintedText(lines, { size: 140, wear: 0.6, ...opts });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(width, width / aspect), decalMaterial(tex, { rough: 0.5 }));
    m.position.set(...pos); m.rotation.y = rotY;
    if (opts.rotX) m.rotation.x = opts.rotX;
    this.group.add(m);
    return m;
  }
  gear(x, z, h, mats, opts = {}) {
    const strut = mats.smooth(0x3a3d40, 0.55, 0.9);
    const chrome = mats.smooth(0xd0d4d6, 0.15, 1.0, { grime: 0.3, floor: 0.2 });
    const r = opts.r ?? 0.14;
    this.cyl(r * 1.3, r * 1.3, h * 0.55, strut, [x, h * 0.72, z]);
    this.cyl(r * 0.8, r * 0.8, h * 0.5, chrome, [x, h * 0.32, z], null, { seg: 12 });
    this.box(0.9 * (opts.pad ?? 1), 0.18, 1.2 * (opts.pad ?? 1), strut, [x, 0.09, z]);
    this.box(0.5, 0.25, 0.6, strut, [x, 0.25, z]);
    // bras de compas
    this.box(0.08, h * 0.5, 0.08, strut, [x, h * 0.55, z + 0.35], [0.35, 0, 0]);
    // flexibles hydrauliques
    this.B.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
      new THREE.Vector3(x + r * 1.4, h, z), new THREE.Vector3(x + r * 1.8, h * 0.6, z + 0.1), new THREE.Vector3(x + r * 1.1, h * 0.3, z),
    ]), 10, 0.025, 5), mats.rubber(), new THREE.Matrix4(), { parent: this.M, cast: false });
    // cales de roue jaunes
    if (opts.chocks !== false) {
      const y = mats.plastic(0xd4a017, 0.6);
      this.box(0.25, 0.2, 0.3, y, [x + 0.62, 0.1, z]);
      this.box(0.25, 0.2, 0.3, y, [x - 0.62, 0.1, z]);
    }
  }
}

/** section interpolée linéairement entre stations (pour poser des éléments sur la coque) */
// eslint-disable-next-line no-unused-vars
function interpStation(st, z) {
  for (let i = 0; i < st.length - 1; i++) {
    const a = st[i], b = st[i + 1];
    if (z >= a.z && z <= b.z) {
      const t = (z - a.z) / (b.z - a.z), o = {};
      for (const k of ['w', 'h', 'y', 'n']) o[k] = (a[k] ?? 2.5) + ((b[k] ?? 2.5) - (a[k] ?? 2.5)) * t;
      return o;
    }
  }
  return { n: 2.5, ...st[st.length - 1] };
}

const ds = (m) => { const c = m.clone(); c.side = THREE.DoubleSide; c.onBeforeCompile = m.onBeforeCompile; c.customProgramCacheKey = m.customProgramCacheKey; return c; };

/**
 * Verre de verrière (Fresnel + vernis, sans métal) partagé par le Héron et le Mulet.
 * see : variante transparente (l'intérieur existe derrière) ; sinon verre fumé opaque.
 */
function shipGlass(mats, see = false) {
  const key = 'ship_glass_' + (see ? 'see' : 'opaque');
  if (mats.cache[key]) return mats.cache[key];
  const m = new THREE.MeshPhysicalMaterial({
    color: see ? 0x5f7884 : 0x0e1418, metalness: 0, roughness: see ? 0.03 : 0.06, clearcoat: 1, clearcoatRoughness: 0.05,
    envMapIntensity: see ? 1.4 : 0.9, specularIntensity: 1, transparent: see, opacity: see ? 0.3 : 1,
    side: see ? THREE.DoubleSide : THREE.FrontSide, depthWrite: !see,
  });
  return (mats.cache[key] = m);
}

function rover(S, mats, x, y, z, ry) {
  const body = mats.paint(0xd6d2c8, { grime: 0.6, scratch: 0.7, plain: true, rough: 0.5 });
  const dark = mats.paint(0x24282b, { plain: true, rough: 0.6 });
  const tire = mats.rubber();
  const M = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(1, 1, 1));
  const put = (g, m, p, r, opts = {}) => S.B.add(g, m, Builder.matrix(p, r), { ...opts, parent: new THREE.Matrix4().multiplyMatrices(S.M, M) });
  put(metricBox(1.9, 0.45, 3.4, 1.5), body, [0, 0.75, 0]);
  put(metricBox(1.7, 0.35, 1.2, 1.5), body, [0, 1.1, -1.05], [0.25, 0, 0]);
  put(metricBox(1.95, 0.12, 3.5, 1), dark, [0, 0.5, 0]);
  for (const sx of [-1, 1]) {
    for (const sz of [-1.15, 0, 1.15]) {
      put(new THREE.CylinderGeometry(0.36, 0.36, 0.32, 16), tire, [sx * 1.05, 0.36, sz], [0, 0, Math.PI / 2]);
      put(new THREE.CylinderGeometry(0.2, 0.2, 0.34, 10), mats.smooth(0x8a8e90, 0.35, 0.9), [sx * 1.05, 0.36, sz], [0, 0, Math.PI / 2], { cast: false });
    }
    // arceau de sécurité
    put(metricBox(0.07, 1.0, 0.07, 1), dark, [sx * 0.85, 1.45, 0.35]);
    put(metricBox(0.07, 1.0, 0.07, 1), dark, [sx * 0.85, 1.45, 1.3]);
    put(metricBox(0.07, 0.07, 1.0, 1), dark, [sx * 0.85, 1.95, 0.82]);
    put(new THREE.BoxGeometry(0.22, 0.1, 0.05), mats.emissive(0xfff2dd, 4), [sx * 0.65, 0.95, -1.72], null, { cast: false });
  }
  put(metricBox(1.77, 0.07, 0.07, 1), dark, [0, 1.95, 0.35]);
  put(metricBox(1.77, 0.07, 0.07, 1), dark, [0, 1.95, 1.3]);
  for (const sx of [-0.4, 0.4]) {
    put(metricBox(0.5, 0.12, 0.5, 1), mats.plastic(0x2a2a2a, 0.7), [sx, 1.05, 0.85]);
    put(metricBox(0.5, 0.55, 0.1, 1), mats.plastic(0x2a2a2a, 0.7), [sx, 1.35, 1.12], [-0.15, 0, 0]);
  }
  put(metricBox(1.4, 0.4, 0.8, 1), mats.paint(0x5c6b4a, { plain: true, rough: 0.7 }), [0, 1.15, 1.85]);
  S.footprint(1.1, 1.9, x, z);
  S.cbox(2.1, 1.6, 3.6, [x, y + 0.8, z]);
}

// =============================================================================== Héron HL-0907 : coque extérieure
// Transport polyvalent de 37 m, prototype de refonte du look selon la charte DA (scratchpad look/da/CHARTE.md) :
//  - volume architecturé : sections octogonales à arêtes vives (trapèze chanfreiné), avant en coin facetté bas ;
//  - peau céramique calme en haut, gunmetal en bas (≈ 65 / 35), et 5 grandes plaques par flanc, chanfreinées à
//    45° (6 à 12 cm d'épaisseur), chacune cernée d'un joint de retrait sombre de 4 cm ;
//  - verrière fumée affleurante d'un seul tenant (pare-brise + joues), « cadres » réduits à des joints de retrait ;
//  - nacelles moteur sur pylônes, propulseurs encastrés à 3 anneaux turquoise (S.engines.setThrust) ;
//  - liseré orange semi-émissif sur les arêtes basses des plaques, greebles seulement dans les creux (gorge de
//    flanc, tranchée dorsale, baies de soute, fond de pylône), marquages fonctionnels petits.
// Repère local de l'aire : nez vers -Z. Contrats conservés : S.engines / S.vtolEngines (setThrust), S.thrusters,
// S.gear, collisions ; emplacements d'armes (shipgear.js HERON_MOUNTS) : ailes (±8,4 ; 3,05 ; 0,4),
// menton (0 ; 2,3 ; -14), dos (0 ; 8,95 ; 2,4), ventre (0 ; 1,45 ; -9,6).
export const HERON_REG = 'HL-0907';

const HPI = Math.PI;

/**
 * Arêtes d'une section trapèze chanfreinée (mode polygone de skinHull), côté tribord, du ventre au dos :
 * [0 milieu du ventre, 1 ventre|chanfrein bas, 2 chanfrein bas|flanc, 3 flanc|chanfrein haut, 4 chanfrein haut|toit,
 *  5 milieu du toit] en angles polaires autour du centre de la section.
 */
function hCorners(H, z) {
  const p = H.at(z);
  const cm = Math.max(0, Math.min(p.c, Math.min(p.w, p.tw, p.h, p.hb) * 0.9));
  const L = Math.hypot(p.tw - p.w, p.h + p.hb), ux = (p.tw - p.w) / L, uy = (p.h + p.hb) / L;
  return [-HPI / 2, Math.atan2(-p.hb, p.w - cm), Math.atan2(-p.hb + uy * cm, p.w + ux * cm),
    Math.atan2(p.h - uy * cm, p.tw - ux * cm), Math.atan2(p.h, p.tw - cm), HPI / 2];
}
const mval = (m, z) => (typeof m === 'function' ? m(z) : m ?? 0);
/** angle polaire du point situé à m mètres de l'arête k, le long du contour (m > 0 : vers le dos) */
function hAng(H, z, k, m) {
  const a = hCorners(H, z)[k];
  if (!m) return a;
  const p = H.at(z), q = H.point(z, a, m).p;
  return Math.atan2(q.y - p.y, q.x - p.x);
}
/** bornes angulaires (fonctions de z) d'une bande [(kA, mA) → (kB, mB)] ; s = -1 : miroir bâbord */
function hRange(H, s, kA, mA, kB, mB) {
  const a0 = (z) => hAng(H, z, kA, mval(mA, z)), a1 = (z) => hAng(H, z, kB, mval(mB, z));
  return s > 0 ? { a0, a1 } : { a0: (z) => HPI - a1(z), a1: (z) => HPI - a0(z) };
}
/** découpe une bande en tronçons d'une seule facette (arêtes vives exactes, segS = 1) ; renvoie [kA, mA, kB, mB, facette] */
function hSpans(kA, mA, kB, mB, zm) {
  const fs = mval(mA, zm) < 0 ? kA - 1 : kA, fe = mval(mB, zm) > 0 ? kB : kB - 1;
  if (fs >= fe) return [[kA, mA, kB, mB, fs]];
  const out = [[kA, mA, fs + 1, 0, fs]];
  for (let k = fs + 1; k < fe; k++) out.push([k, 0, k + 1, 0, k]);
  out.push([fe, 0, kB, mB, fe]);
  return out;
}
/** peau (ou doublure, off < 0) d'une bande, des deux côtés ; mat : matériau ou tableau par facette */
function hSkin(S, H, z0, z1, kA, mA, kB, mB, mat, o = {}) {
  const segZ = Math.max(1, Math.ceil((z1 - z0) / (o.dz ?? 0.4)));
  for (const s of o.sides ?? [1, -1]) {
    for (const [ka, ma, kb, mb, f] of hSpans(kA, mA, kB, mB, (z0 + z1) / 2)) {
      const g = H.patch({ z0, z1, ...hRange(H, s, ka, ma, kb, mb), off: o.off ?? 0, segZ, segS: 1, metric: true });
      S.add(g, Array.isArray(mat) ? mat[f] : mat, [0, 0, 0], null, o.opts ?? {});
    }
  }
}
const _pa = new THREE.Vector3(), _pb = new THREE.Vector3(), _pc = new THREE.Vector3(), _pd = new THREE.Vector3(), _pn = new THREE.Vector3(), _pm = new THREE.Vector3();
/**
 * Plaque de blindage sur une facette : dessus en retrait de 35 % de l'épaisseur (chants à 45°, normales
 * vives), pied cerné d'un joint de retrait sombre. o : { z0, z1, kA, mA, kB, mB (bornes, mètres depuis les
 * arêtes), across (plaque à cheval sur le milieu du toit : bornes miroir), depth, mat, joint (matériau), lise }
 */
function hBevelPlate(S, H, o) {
  const depth = o.depth ?? 0.08, b = depth * 0.35, segZ = Math.max(1, Math.ceil((o.z1 - o.z0) / (o.dz ?? 0.6)));
  const range = (s, d) => {
    if (o.across) { const f = (z) => hAng(H, z, o.kA, mval(o.mA, z) + d); return { a0: f, a1: (z) => HPI - f(z) }; }
    return hRange(H, s, o.kA, (z) => mval(o.mA, z) + d, o.kB, (z) => mval(o.mB, z) - d);
  };
  for (const s of o.across ? [1] : o.sides ?? [1, -1]) {
    const topI = H.patch({ z0: o.z0 + b, z1: o.z1 - b, ...range(s, b), off: depth - 0.005, segZ, segS: 1, metric: true });
    const bot = H.patch({ z0: o.z0, z1: o.z1, ...range(s, 0), off: -0.005, segZ, segS: 1 });
    // chants : quadrilatères entre le contour du pied et celui du dessus (grille (segZ + 1) × 2)
    const tp = topI.attributes.position, bp = bot.attributes.position, top = topI.toNonIndexed();
    const loop = [];
    for (let j = 0; j <= segZ; j++) loop.push(j * 2 + 1);
    for (let j = segZ; j >= 0; j--) loop.push(j * 2);
    _pm.set(0, 0, 0);
    for (let i = 0; i < bp.count; i++) _pm.add(_pa.fromBufferAttribute(bp, i));
    _pm.multiplyScalar(1 / bp.count);
    const pos = [];
    for (let i = 0; i < loop.length; i++) {
      const ia = loop[i], ib = loop[(i + 1) % loop.length];
      _pa.fromBufferAttribute(bp, ia); _pb.fromBufferAttribute(bp, ib); _pc.fromBufferAttribute(tp, ib); _pd.fromBufferAttribute(tp, ia);
      _pn.subVectors(_pb, _pa).cross(_pd.clone().sub(_pa));
      const out = _pc.clone().add(_pa).multiplyScalar(0.5).sub(_pm);
      const quad = _pn.dot(out) >= 0 ? [_pa, _pb, _pc, _pa, _pc, _pd] : [_pa, _pc, _pb, _pa, _pd, _pc];
      for (const v of quad) pos.push(v.x, v.y, v.z);
    }
    const w = new THREE.BufferGeometry();
    w.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    w.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2));
    w.computeVertexNormals();
    const g = mergeGeometries([top, w], false);
    g.userData.castShadow = false;
    S.add(g, o.mat);
    // joint de retrait sombre (4 cm) autour du pied
    if (o.joint) S.add(H.patch({ z0: o.z0 - 0.04, z1: o.z1 + 0.04, ...range(s, -0.04), off: 0.004, segZ, segS: 1 }), o.joint, [0, 0, 0], null, { cast: false });
    // liseré fin sur l'arête basse (bord A), posé sur le chanfrein haut de la plaque
    if (o.lise) {
      const ang = (z) => hAng(H, z, o.kA, mval(o.mA, z) + b + 0.035);
      S.add(H.strip({ z0: o.z0 + b + 0.04, z1: o.z1 - b - 0.04, angle: s > 0 ? ang : (z) => HPI - ang(z), width: 0.03, depth: 0.008, base: depth - 0.008, segZ }), o.lise);
    }
  }
}
/** filet longitudinal (joint de verrière, nervure) le long de l'arête k décalée de m, des deux côtés */
function hLine(S, H, o) {
  const segZ = Math.max(1, Math.ceil((o.z1 - o.z0) / (o.dz ?? 0.4)));
  const ang = (z) => hAng(H, z, o.k, mval(o.m, z));
  for (const s of [1, -1]) S.add(H.strip({ z0: o.z0, z1: o.z1, angle: s > 0 ? ang : (z) => HPI - ang(z), width: o.w ?? 0.05, depth: o.depth ?? 0.05, base: o.base ?? -0.01, segZ }), o.mat);
}
/** cadre transversal à z sur une bande [(kA, mA) → (kB, mB)] */
function hBand(S, H, o) {
  for (const s of [1, -1]) {
    for (const [ka, ma, kb, mb] of hSpans(o.kA, o.mA, o.kB, o.mB, o.z)) {
      S.add(H.raised({ z0: o.z - o.w / 2, z1: o.z + o.w / 2, ...hRange(H, s, ka, ma, kb, mb), depth: o.depth ?? 0.05, base: o.base ?? -0.01, segZ: 1, segS: 1 }), o.mat);
    }
  }
}
/** pose sur la coque : position + rotation (Y local → normale) à l'arête k décalée de m, côté s */
function hOn(H, z, s, k, m, lift = 0) {
  const a = hAng(H, z, k, m), q = H.point(z, s > 0 ? a : HPI - a);
  const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), q.n));
  return { pos: q.p.clone().addScaledVector(q.n, lift).toArray(), rot: [e.x, e.y, e.z], p: q.p, n: q.n };
}
/** dalle en plan (x, z) extrudée verticalement de y0 à y0 + t, chants chanfreinés (aile, pylône, plaque d'aile) */
function planSlab(pts, y0, t, bev = 0.015) {
  const sh = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
  const g = new THREE.ExtrudeGeometry(sh, { depth: Math.max(0.002, t - 2 * bev), bevelEnabled: bev > 0, bevelThickness: bev, bevelSize: bev, bevelSegments: 1 });
  g.translate(0, 0, bev);
  g.rotateX(-HPI / 2);
  g.translate(0, y0, 0);
  return g;
}
/** verre fumé affleurant (vitrage voyant teinté : le poste est modélisé derrière) */
function heronSmoke(mats) {
  const key = 'heron_smoke';
  if (mats.cache[key]) return mats.cache[key];
  return (mats.cache[key] = new THREE.MeshPhysicalMaterial({
    color: 0x0e1418, metalness: 0, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.6,
    specularIntensity: 1, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false,
  }));
}
/** liseré orange brûlé semi-émissif (lu comme une peinture réfléchissante) */
function heronTrim(mats) {
  const key = 'heron_trim';
  if (mats.cache[key]) return mats.cache[key];
  return (mats.cache[key] = new THREE.MeshStandardMaterial({ color: 0xe0662a, emissive: 0xe0662a, emissiveIntensity: 0.6, roughness: 0.45, metalness: 0 }));
}

/** anneaux émissifs turquoise des propulseurs : setThrust(0..1) (contrat de Flight : S.engines / S.vtolEngines) */
class HeronGlow {
  constructor(color, idle, gain) {
    this.base = new THREE.Color(color); this.idle = idle; this.gain = gain;
    this.ring = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: true });
    this.setThrust(0);
  }
  setThrust(k) { this.ring.color.copy(this.base).multiplyScalar(this.idle + this.gain * k); }
}

/** propulseur encastré : manchon, fond sombre, 3 anneaux émissifs, stator à aubes, ogive (face vers +Z) */
function heronThruster(S, G, M, pos, rot, r, len = 0.5) {
  const add = (g, m) => S.add(g, m, pos, rot, { cast: false });
  const sleeve = new THREE.CylinderGeometry(r, r, len, 32, 1, true); sleeve.rotateX(HPI / 2); sleeve.translate(0, 0, len / 2);
  add(sleeve, M.sleeve);
  add(new THREE.CircleGeometry(r, 32), M.recess);
  for (const [a, b] of [[0.86, 0.93], [0.64, 0.7], [0.42, 0.47]]) { const g = new THREE.RingGeometry(r * a, r * b, 40); g.translate(0, 0, 0.012); add(g, G.ring); }
  const cone = new THREE.ConeGeometry(r * 0.3, r * 0.42, 16); cone.rotateX(HPI / 2); cone.translate(0, 0, r * 0.21 + 0.02);
  add(cone, M.mech);
  for (let k = 0; k < 4; k++) { const v = new THREE.BoxGeometry(0.035, r * 1.9, Math.min(0.18, len * 0.8)); v.rotateZ(k * HPI / 4 + HPI / 8); v.translate(0, 0, 0.1); add(v, M.mech); }
  const lip = new THREE.TorusGeometry(r, 0.035, 6, 36); lip.translate(0, 0, len); add(lip, M.lip);
}

function heronExterior(S, ctx) {
  const { mats } = ctx;
  // ---------------------------------------------------------------- matériaux (palette de la charte DA)
  // céramique #C9CCC8 ramenée à 0xA8AAA7 (sinon brûlée sous les rampes du hangar) : laque mate sans motif de tôle ;
  // gunmetal #3A3F44 éclairci et moins métallique (lu comme du noir dans le hangar avec métal 0,85)
  const CER = mats.paint(0xa8aaa7, { plain: true, rough: 0.6, grime: 0.6, scratch: 0.55, rust: 0.01, floor: 0.4 });
  const GUN = mats.smooth(0x4b5158, 0.42, 0.6, { grime: 0.6, scratch: 0.9, rust: 0.02, floor: 0.45 });
  const GUN2 = mats.smooth(0x596067, 0.45, 0.55, { grime: 0.6, scratch: 0.8, rust: 0.02, floor: 0.4 });
  const REC = mats.smooth(0x15181b, 0.8, 0.3, { grime: 0.4, scratch: 0.2, rust: 0, floor: 0.2 });
  const TRIM = heronTrim(mats);
  const K = kitMaterials(mats, { hull: 0xb4b6b3, dark: 0x3a3f44, accent: 0xe0662a, wear: 1.0 });
  const G = new HeronGlow(0x4fe0d2, 3.2, 3.2), GV = new HeronGlow(0x4fe0d2, 2.4, 3.0);
  const RECds = ds(REC);
  const M = { ...K, fin: GUN2, lens: K.lensWhite, sleeve: ds(GUN), recess: REC, lip: GUN2 };
  const liner = ds(mats.paint(0x6a7076, { plain: true, rough: 0.6, grime: 0.3 }));
  const glass = heronSmoke(mats);
  const amber = mats.emissive(0xffb347, 4);
  const collide = (g) => { const c = (g.index ? g.toNonIndexed() : g.clone()); c.applyMatrix4(S.M); S.CB.addCollider(c); };

  // ---------------------------------------------------------------- marquages (petits, fonctionnels)
  const L = new LiveryAtlas({ ppm: 64, accent: '#e0662a', wear: 0.4, seed: 907 });
  const rReg = L.region(1.6, 0.2, (d) => d.text(HERON_REG, 0.01, 0.02, 0.17, { color: '#2a2d30', weight: 500, spacing: 0.08 }));
  const rRegD = L.region(1.6, 0.2, (d) => d.text(HERON_REG, 0.01, 0.02, 0.17, { color: '#c6c8c4', weight: 500, spacing: 0.08 }));
  const rWalk = L.region(1.1, 0.08, (d) => d.text('NE PAS MARCHER', 0.01, 0.01, 0.06, { color: '#3a3e42', weight: 500, fit: 1.08 }), { res: 2 });
  const rPyl = L.region(1.1, 0.08, (d) => d.text('EMPORT 1 200 KG', 0.01, 0.01, 0.06, { color: '#c6c8c4', weight: 500, fit: 1.08 }), { res: 2 });
  const rBay = L.region(1.5, 0.08, (d) => d.text('ARRIMAGE · 4 T ▸', 0.01, 0.01, 0.06, { color: '#c6c8c4', weight: 500, fit: 1.48 }), { res: 2 });
  const rBlast = L.region(0.9, 0.08, (d) => d.text('SOUFFLE', 0.01, 0.01, 0.06, { color: '#e0662a', weight: 500, fit: 0.88 }), { res: 2 });
  const rCrew = L.region(1.3, 0.08, (d) => d.text('ACCÈS ÉQUIPAGE ▸', 0.01, 0.01, 0.06, { color: '#2a2d30', weight: 500, fit: 1.28 }), { res: 2 });
  const rLift = L.region(0.5, 0.08, (d) => d.text('LEVAGE', 0.01, 0.01, 0.06, { color: '#c6c8c4', weight: 500, fit: 0.48 }), { res: 2 });
  L.build();
  const LM = L.material({ env: 0.5 });
  const decal = (geo) => S.add(geo, LM, [0, 0, 0], null, { cast: false, receive: true });

  // ---------------------------------------------------------------- fuselage : stations (octogone à arêtes vives)
  // corps : flancs à peine rentrants, gros chanfreins haut et bas ; enveloppe intérieure inchangée
  // (soute et pont x ±3,6 ; y 1,9 → 8,0) ; avant en coin bas et large (pointe y 3,95), sans bulbe
  const MAIN = { w: 4.6, tw: 4.2, h: 3.7, hb: 3.15, y: 5.0, c: 0.9, r: 0.06 };
  const ST = [
    { z: -22.4, w: 0.95, tw: 0.3, h: 0.1, hb: 0.12, y: 3.95, c: 0.06, r: 0.02 },
    { z: -21.2, w: 1.95, tw: 0.85, h: 0.55, hb: 0.42, y: 4.0, c: 0.25, r: 0.04 },
    { z: -19.6, w: 2.95, tw: 1.65, h: 1.3, hb: 0.85, y: 4.25, c: 0.5, r: 0.05 },
    { z: -17.6, w: 3.8, tw: 2.65, h: 2.25, hb: 1.42, y: 4.7, c: 0.75, r: 0.06 },
    { z: -15.4, w: 4.38, tw: 3.65, h: 3.2, hb: 2.05, y: 5.05, c: 0.9, r: 0.06 },
    { z: -13.0, w: 4.6, tw: 4.15, h: 3.62, hb: 2.65, y: 5.05, c: 0.9, r: 0.06 },
    { z: -10.0, ...MAIN },
    { z: 12.5, ...MAIN },
    { z: 15.0, w: 4.6, tw: 4.1, h: 3.6, hb: 3.1, y: 5.05, c: 0.9, r: 0.06 },
  ];
  const zN = ST[0].z, zT = ST[ST.length - 1].z;
  const hold = { x: 3.62, y0: 2.02, y1: 4.98 };
  const H = skinHull(ST, { radial: 8, steps: 2, cap0: true, cap1: { hole: [-hold.x, hold.y0, hold.x, hold.y1] } });
  const belly = (z) => H.point(z, -HPI / 2).p.y;

  // ---------------------------------------------------------------- peau, verrière, doublure du poste
  // verrière fumée affleurante : pare-brise (toit + chanfreins + haut des flancs) de GB à GT, puis joues jusqu'à GS ;
  // ligne basse en biais (plus basse à l'avant) ; ni montant central ni « yeux »
  const GB = -20.6, GT = -16.2, GS = -12.9, NOSE_END = -8.8;
  const gl = (z) => -(0.95 - 0.6 * Math.min(1, Math.max(0, (z - GB) / (GS - GB))));
  const CH = -2.42, CW = 0.09;   // gorge de flanc (repère : arête 3, en mètres vers le ventre) et sa demi-largeur
  const LOW = [GUN, GUN];        // ventre et chanfrein bas
  const cuts = [zN, GB, GT, GS, -10.0, NOSE_END, 12.5, 14.6, zT];
  for (let i = 0; i < cuts.length - 1; i++) {
    const za = cuts[i], zb = cuts[i + 1], dz = za < -10 ? 0.35 : 3;
    const lin = { off: -0.07, dz, opts: { cast: false } };
    hSkin(S, H, za, zb, 0, 0, 2, 0, LOW, { dz });
    if (za < GB) {
      hSkin(S, H, za, zb, 2, 0, 5, 0, CER, { dz });
      hSkin(S, H, za, zb, 0, 0, 5, 0, liner, lin);
    } else if (zb <= GS) {
      const roofGlass = zb <= GT;
      hSkin(S, H, za, zb, 2, 0, 3, gl, CER, { dz });
      hSkin(S, H, za, zb, 3, gl, roofGlass ? 5 : 4, 0, glass, { off: -0.012, dz: 0.3, opts: { cast: false } });
      if (!roofGlass) { hSkin(S, H, za, zb, 4, 0, 5, 0, CER, { dz }); hSkin(S, H, za, zb, 4, 0, 5, 0, liner, lin); }
      hSkin(S, H, za, zb, 0, 0, 3, gl, liner, lin);
    } else {
      const trench = za >= -10 - 1e-6;
      hSkin(S, H, za, zb, 2, 0, 3, CH - CW, GUN, { dz });
      hSkin(S, H, za, zb, 3, CH - CW, 3, CH + CW, REC, { dz });
      hSkin(S, H, za, zb, 3, CH + CW, 5, trench ? -0.22 : 0, CER, { dz });
      if (trench) hSkin(S, H, za, zb, 5, -0.22, 5, 0, REC, { dz });
      if (zb <= NOSE_END + 1e-6) hSkin(S, H, za, zb, 0, 0, 5, 0, liner, lin);
    }
  }
  S.add(H.cap0, GUN);
  S.add(H.cap1, GUN);
  collide(H.patch({ z0: zN, z1: NOSE_END, a0: -HPI / 2 + 1e-3, a1: 3 * HPI / 2 - 1e-3, segZ: 16, segS: 28 }));
  // joints de verrière : retraits sombres de 4-5 cm affleurants (pas de montants), sur les arêtes et le pourtour
  const FR = { mat: REC, depth: 0.018, base: -0.015 };
  hLine(S, H, { z0: GB, z1: GS, k: 3, m: gl, w: 0.05, ...FR });
  hLine(S, H, { z0: GB, z1: GS, k: 3, m: 0, w: 0.04, ...FR });
  hLine(S, H, { z0: GB, z1: GS, k: 4, m: 0, w: 0.04, ...FR });
  hBand(S, H, { z: GB, w: 0.05, kA: 3, mA: gl(GB), kB: 5, mB: 0, ...FR });
  hBand(S, H, { z: GT, w: 0.045, kA: 4, mA: 0, kB: 5, mB: 0, ...FR });
  hBand(S, H, { z: GS, w: 0.05, kA: 3, mA: gl(GS), kB: 4, mB: 0, ...FR });

  // ---------------------------------------------------------------- plaques de blindage (5 par flanc + dos)
  const P = (o) => hBevelPlate(S, H, { joint: REC, ...o });
  // joue du nez : longe la verrière (ligne basse parallèle), liseré sur l'arête basse
  P({ z0: -21.2, z1: -13.3, kA: 2, mA: 0.22, kB: 3, mB: (z) => gl(z) - 0.16, mat: CER, depth: 0.1, dz: 0.35, lise: TRIM });
  // flanc haut, en deux plaques décalées ; flanc bas gunmetal ; chanfrein haut ; dos (deux demi-plaques, tranchée)
  P({ z0: -12.4, z1: 2.4, kA: 3, mA: CH + CW + 0.16, kB: 3, mB: -0.32, mat: CER, depth: 0.1, lise: TRIM });
  P({ z0: 2.8, z1: 14.2, kA: 3, mA: CH + CW + 0.16, kB: 3, mB: -0.32, mat: CER, depth: 0.1, lise: TRIM });
  P({ z0: -9.6, z1: 4.9, kA: 2, mA: 0.3, kB: 3, mB: CH - CW - 0.16, mat: GUN2, depth: 0.08 });
  P({ z0: -8.2, z1: 11.6, kA: 3, mA: 0.2, kB: 4, mB: -0.2, mat: CER, depth: 0.07 });
  P({ z0: -9.6, z1: 0.9, kA: 4, mA: 0.4, kB: 5, mB: -0.42, mat: CER, depth: 0.07 });
  P({ z0: 3.9, z1: 13.8, kA: 4, mA: 0.4, kB: 5, mB: -0.42, mat: CER, depth: 0.07 });
  P({ z0: GT + 0.4, z1: -11.2, kA: 4, mA: 0.25, across: true, mat: CER, depth: 0.06, dz: 0.4 });
  // baies de soute en retrait gunmetal (flanc bas arrière) : panneau en creux, points de levage, consigne d'arrimage
  for (const s of [1, -1]) {
    const bz0 = 6.0, bz1 = 13.6, m0 = 0.3, m1 = CH - CW - 0.16;
    hSkin(S, H, bz0, bz1, 2, m0, 3, m1, REC, { off: 0.003, dz: 8, sides: [s] });
    S.add(H.raised({ z0: bz0 + 0.12, z1: bz1 - 0.12, ...hRange(H, s, 2, m0 + 0.12, 3, m1 - 0.12), depth: 0.025, base: -0.01, segZ: 1, segS: 1 }), GUN);
    for (const z of [bz0 + 0.45, bz1 - 0.45]) for (const m of [m0 + 0.4, m1 - 0.4]) {
      const q = hOn(H, z, s, m > 0 ? 2 : 3, m, 0.03);
      S.add(new THREE.CylinderGeometry(0.06, 0.07, 0.05, 8), K.hazard, q.pos, q.rot, { cast: false });
    }
    const ang = (z) => hAng(H, z, 3, m1 - 0.3), a = s > 0 ? ang : (z) => HPI - ang(z);
    decal(H.patch({ z0: bz0 + 0.7, z1: bz0 + 2.2, angle: a, height: 0.08, off: 0.03, uv: rBay.uv, readable: true, segZ: 1, segS: 1 }));
    const al = (z) => hAng(H, z, 2, m0 + 0.62), a2 = s > 0 ? al : (z) => HPI - al(z);
    decal(H.patch({ z0: bz0 + 0.2, z1: bz0 + 0.7, angle: a2, height: 0.08, off: 0.03, uv: rLift.uv, readable: true, segZ: 1, segS: 1 }));
  }
  // collier de poupe : cadre épais autour de la porte de soute
  hBand(S, H, { z: 14.8, w: 0.36, kA: 0, mA: 0, kB: 5, mB: 0, mat: GUN2, depth: 0.12, base: -0.01 });

  // ---------------------------------------------------------------- détails dans les creux
  // gorge de flanc : deux conduites, colliers, boîtiers, purges (sur le retrait sombre)
  for (const s of [1, -1]) {
    for (const [dm, r] of [[-0.035, 0.032], [0.035, 0.022]]) {
      const A = hOn(H, -12.3, s, 3, CH + dm, 0.04).pos, B = hOn(H, -10.0, s, 3, CH + dm, 0.04).pos, C = hOn(H, 14.5, s, 3, CH + dm, 0.04).pos;
      S.add(rodBetween(new THREE.Vector3(...A), new THREE.Vector3(...B), r, 6), K.mech, [0, 0, 0], null, { cast: false });
      S.add(rodBetween(new THREE.Vector3(...B), new THREE.Vector3(...C), r, 6), dm < 0 ? K.mech : K.bare, [0, 0, 0], null, { cast: false });
    }
    for (let z = -11.5; z < 14.2; z += 1.6) { const q = hOn(H, z, s, 3, CH, 0.04); S.add(bevelBox(0.13, 0.06, 0.08, 0.01), GUN2, q.pos, q.rot, { cast: false }); }
    for (const [z, w] of [[-7.4, 0.6], [-1.0, 0.9], [4.4, 0.5], [9.6, 0.8], [12.6, 0.4]]) { const q = hOn(H, z, s, 3, CH, 0.05); S.add(bevelBox(0.13, 0.08, w, 0.015), K.service, q.pos, q.rot, { cast: false }); }
    for (const z of [-5.2, 7.1]) { const q = hOn(H, z, s, 3, CH, 0.06); S.add(new THREE.BoxGeometry(0.05, 0.02, 0.05), amber, q.pos, q.rot, { cast: false }); }
  }
  // tranchée dorsale : conduites, boîtiers, capteur affleurant
  for (const x of [-0.09, 0.09]) S.add(rodBetween(new THREE.Vector3(x, 8.74, -9.9), new THREE.Vector3(x, 8.74, 14.4), 0.04, 6), x < 0 ? K.mech : K.bare, [0, 0, 0], null, { cast: false });
  for (const [x, z, l] of [[0.07, -8.2, 0.7], [-0.07, -6.1, 0.4], [0.07, -1.6, 0.5], [-0.07, 5.4, 0.9], [0.07, 8.8, 0.4], [-0.07, 11.6, 0.6], [0.07, 13.2, 0.5]]) S.add(bevelBox(0.2, 0.12, l, 0.02), z > 9 ? GUN2 : K.service, [x, 8.75, z], null, { cast: false });
  S.add(new THREE.CylinderGeometry(0.17, 0.18, 0.06, 8), REC, [0, 8.73, -3.9]);
  S.add(new THREE.SphereGeometry(0.14, 12, 6, 0, HPI * 2, 0, HPI / 2), mats.smooth(0x1b2228, 0.12, 0.3), [0, 8.74, -3.9], null, { cast: false });
  // couronne de tourelle : socle octogonal à facettes, anneau, capot
  S.add(new THREE.CylinderGeometry(1.42, 1.58, 0.16, 8), GUN, [0, 8.76, 2.4], [0, HPI / 8, 0]);
  S.add(new THREE.CylinderGeometry(1.28, 1.36, 0.1, 40), K.mech, [0, 8.89, 2.4]);
  S.add(new THREE.TorusGeometry(1.2, 0.045, 6, 40), REC, [0, 8.95, 2.4], [HPI / 2, 0, 0]);
  S.add(new THREE.CylinderGeometry(1.08, 1.12, 0.06, 40), GUN2, [0, 8.96, 2.4]);
  // antennes (lame avant, mât arrière), feux (balises rouges dessus/dessous, feu de poupe blanc)
  S.parts(antenna({ type: 'blade', h: 0.36 }), M, [0, 8.74, -9.2]);
  S.parts(antenna({ type: 'blade', h: 0.42 }), M, [0.95, 8.77, 13.0]);
  S.parts(antenna({ type: 'blade', h: 0.32 }), M, [0, 1.85, -3.0], [HPI, 0, 0]);
  S.parts(lightPod({ r: 0.07 }), M, [0, 8.74, -4.9]);
  S.navLight([0, 8.9, -4.9], 0xff3018, 0.3);
  S.parts(lightPod({ r: 0.07 }), M, [0, 1.84, 0.4], [HPI, 0, 0]);
  S.navLight([0, 1.68, 0.4], 0xff3018, 0.95);
  S.parts(lightPod({ r: 0.07 }), M, [0, 1.84, 7.2], [HPI, 0, 0]);
  S.navLight([0, 1.68, 7.2], 0xff3018, 0.45);
  S.parts(lightPod({ r: 0.06 }), M, [0, 8.74, 14.2]);
  S.navLight([0, 8.88, 14.2], 0xffffff, 1.1);
  // RCS avant logés dans le chanfrein bas du nez
  for (const s of [1, -1]) {
    const q = hOn(H, -15.6, s, 2, -0.3, 0.1);
    S.parts(rcsBlock({ size: 0.28, dirs: ['+y', '-z'] }), M, q.pos, q.rot);
  }

  // ---------------------------------------------------------------- nez : capteur, phares, berceau de menton
  {
    const z = -17.9, q = H.point(z, -HPI / 2, -0.75), y = q.p.y;
    S.add(new THREE.CylinderGeometry(0.26, 0.3, 0.08, 8), REC, [q.p.x, y - 0.03, z]);
    S.add(new THREE.SphereGeometry(0.19, 14, 7, 0, HPI * 2, 0, HPI / 2), mats.smooth(0x1b2228, 0.12, 0.3), [q.p.x, y - 0.07, z], [HPI, 0, 0]);
  }
  for (const s of [-1, 1]) {
    const q0 = H.point(-19.0, -HPI / 2, s * 0.55);
    S.add(new THREE.BoxGeometry(0.42, 0.02, 0.16), REC, [q0.p.x, q0.p.y - 0.01, -19.0], null, { cast: false });
    S.add(new THREE.BoxGeometry(0.36, 0.01, 0.1), K.lensWhite, [q0.p.x, q0.p.y - 0.022, -19.0], null, { cast: false });
  }
  S.add(bevelBox(1.5, 0.22, 2.4, 0.07), GUN2, [0, belly(-14.0) - 0.02, -14.0], [-0.17, 0, 0]);
  for (const s of [-1, 1]) S.add(bevelBox(0.12, 0.3, 1.9, 0.03), K.mech, [s * 0.5, belly(-14.0) - 0.12, -14.0], [-0.17, 0, 0]);

  // ---------------------------------------------------------------- poupe : porte de soute, cloison
  S.add(bevelBox(7.9, 0.3, 0.3, 0.06), GUN2, [0, hold.y1 + 0.15, zT + 0.05]);
  for (const s of [-1, 1]) {
    S.add(bevelBox(0.3, hold.y1 - hold.y0 + 0.3, 0.3, 0.06), GUN2, [s * (hold.x + 0.15), (hold.y0 + hold.y1) / 2 + 0.1, zT + 0.05]);
    S.add(bevelBox(0.06, hold.y1 - hold.y0, 0.62, 0.02), K.mech, [s * (hold.x - 0.03), (hold.y0 + hold.y1) / 2, 14.7]);
    // cloison : deux grandes plaques céramique (joint sombre), grilles et trappe dans le creux central
    S.add(bevelBox(2.08, 2.68, 0.02, 0.005), REC, [s * 2.4, 6.9, zT + 0.012]);
    S.add(bevelBox(2.0, 2.6, 0.08, 0.025), CER, [s * 2.4, 6.9, zT + 0.04]);
    S.parts(ventPanel(0.56, 0.44, 0.05), M, [s * 0.95, 7.62, zT], [HPI / 2, 0, 0]);
    S.add(new THREE.BoxGeometry(0.07, 0.07, 0.03), amber, [s * 3.7, 6.0, zT + 0.02], null, { cast: false });
    S.add(bevelBox(0.03, 2.5, 0.015, 0.005), TRIM, [s * 1.43, 6.9, zT + 0.085], null, { cast: false });
  }
  S.add(bevelBox(7.24, 0.06, 0.62, 0.02), K.mech, [0, hold.y1 - 0.03, 14.7]);
  S.add(bevelBox(1.2, 1.4, 0.06, 0.02), GUN, [0, 6.6, zT + 0.04]);
  S.add(bevelBox(0.3, 0.04, 0.06, 0.01), amber, [0, 7.36, zT + 0.07], null, { cast: false });
  { const d = planeDecal(1.3, 0.08, rCrew.uv); d.translate(-2.4, 5.75, zT + 0.082); decal(d); }
  { const d = planeDecal(1.4, 0.175, rReg.uv); d.translate(2.6, 5.8, zT + 0.082); decal(d); }

  // ---------------------------------------------------------------- immatriculation : une par flanc, près d'une arête
  for (const s of [1, -1]) {
    const side = (z) => hAng(H, z, 3, CH + CW + 0.16 + 0.07 + 0.14), ang = s > 0 ? side : (z) => HPI - side(z);
    decal(H.patch({ z0: -11.9, z1: -10.3, angle: ang, height: 0.2, off: 0.101, uv: rReg.uv, readable: true, segZ: 1, segS: 1 }));
  }

  // ---------------------------------------------------------------- ailes basses en caisson, pylônes d'emport, nacelles VTOL
  const WY = 3.75, WR = 4.3, SPAN = 5.7;
  for (const s of [-1, 1]) {
    const W = wingPanel({ span: SPAN, root: [-3.4, 7.4, 0.22], tip: [-0.5, 5.9, 0.22], le: 0.2, te: 0.12, seg: 1 });
    const wg = W.geometry;
    if (s < 0) { wg.scale(-1, 1, 1); flipFaces(wg); }
    wg.translate(s * WR, WY, 0);
    S.add(wg, GUN, [0, 0, 0], null, { cast: true });
    collide(wg);
    // plaque céramique d'extrados (épaisseur visible, joint au bord d'attaque et au bord de fuite), liseré
    const a0 = W.at(0.25), a1 = W.at(SPAN - 0.55);
    const fl = (a) => [a.zle + (a.zte - a.zle) * 0.2 + 0.1, a.zte - (a.zte - a.zle) * 0.12 - 0.1];
    const [r0, r1] = fl(a0), [t0, t1] = fl(a1);
    const pts = [[WR + 0.25, r0], [WR + SPAN - 0.55, t0], [WR + SPAN - 0.55, t1 - 0.6], [WR + SPAN - 1.15, t1], [WR + 0.25, r1]].map(([x, z]) => [s * x, z]);
    S.add(planSlab(pts, WY + 0.215, 0.08, 0.025), CER, [0, 0, 0], null, { cast: false });
    const lp = [[WR + 0.3, r0 + 0.06], [WR + SPAN - 0.6, t0 + 0.06], [WR + SPAN - 0.6, t0 + 0.09], [WR + 0.3, r0 + 0.09]].map(([x, z]) => [s * x, z]);
    S.add(planSlab(lp, WY + 0.29, 0.008, 0), TRIM, [0, 0, 0], null, { cast: false });
    { const d = planeDecal(1.1, 0.08, rWalk.uv); d.rotateX(-HPI / 2); d.translate(s * (WR + 1.2), WY + 0.297, 4.4); decal(d); }
    // pylône d'emport (point d'accrochage d'arme sous l'aile), noyé dans l'intrados
    S.add(bevelBox(0.36, 0.34, 2.3, 0.06), GUN2, [s * 8.4, WY - 0.22 - 0.12, 0.6]);
    S.add(bevelBox(0.5, 0.06, 1.5, 0.02), K.mech, [s * 8.4, WY - 0.22 - 0.31, 0.6]);
    for (const z of [0.05, 1.15]) S.add(new THREE.CylinderGeometry(0.05, 0.05, 0.12, 8), K.mech, [s * 8.4, WY - 0.22 - 0.36, z]);
    { const d = planeDecal(1.1, 0.08, rPyl.uv); d.rotateY(s > 0 ? HPI / 2 : -HPI / 2); d.translate(s * (8.4 + 0.185), WY - 0.34, 0.6); decal(d); }
    // nacelle VTOL de saumon : caisson facetté, propulseur encastré vers le bas
    const vx = s * 10.35;
    const PH = skinHull([
      { z: -0.9, w: 0.3, tw: 0.16, h: 0.12, hb: 0.16, x: vx, y: WY, c: 0.05, r: 0.02 },
      { z: 0.5, w: 0.74, tw: 0.56, h: 0.45, hb: 0.56, x: vx, y: WY, c: 0.2, r: 0.03 },
      { z: 6.9, w: 0.74, tw: 0.56, h: 0.45, hb: 0.56, x: vx, y: WY, c: 0.2, r: 0.03 },
      { z: 8.1, w: 0.48, tw: 0.36, h: 0.28, hb: 0.36, x: vx, y: WY, c: 0.13, r: 0.02 },
    ], { radial: 8, steps: 3, cap0: true, cap1: true });
    hSkin(S, PH, -0.9, 8.1, 0, 0, 2, 0, GUN, { dz: 0.4 });
    hSkin(S, PH, -0.9, 8.1, 2, 0, 5, 0, CER, { dz: 0.4 });
    S.add(PH.cap0, CER); S.add(PH.cap1, GUN);
    hBevelPlate(S, PH, { z0: 1.2, z1: 7.6, kA: 2, mA: 0.12, kB: 3, mB: -0.1, mat: GUN2, depth: 0.06, joint: REC, lise: TRIM });
    collide(skinHull([{ z: -0.9, w: 0.3, h: 0.16, x: vx, y: WY }, { z: 0.5, w: 0.76, h: 0.58, x: vx, y: WY }, { z: 8.1, w: 0.5, h: 0.38, x: vx, y: WY }], { radial: 10, steps: 2 }).geometry);
    heronThruster(S, GV, M, [vx, WY - 0.57, 3.8], [HPI / 2, 0, 0], 0.42, 0.12);
    S.parts(lightPod({ r: 0.06 }), M, [s * 11.09, WY, 3.8], [0, 0, -s * HPI / 2]);
    S.navLight([s * 11.2, WY, 3.8], s < 0 ? 0xff3b30 : 0x3be07a, 0);
    S.parts(lightPod({ r: 0.05 }), M, [vx, WY, 8.12], [HPI / 2, 0, 0]);
  }

  // ---------------------------------------------------------------- nacelles moteur sur pylônes
  const EX = 6.95, EY = 7.0, NZ0 = 3.4, NZE = 16.0, NZF = 15.3;
  for (const s of [-1, 1]) {
    const nx = s * EX;
    const sec = { w: 1.2, tw: 0.98, h: 1.0, hb: 1.2, x: nx, y: EY, c: 0.4, r: 0.05 };
    const N = skinHull([
      { z: NZ0, w: 0.3, tw: 0.2, h: 0.22, hb: 0.3, x: nx, y: EY, c: 0.08, r: 0.03 },
      { z: 4.7, w: 0.95, tw: 0.74, h: 0.76, hb: 0.95, x: nx, y: EY, c: 0.3, r: 0.04 },
      { z: 6.4, ...sec },
      { z: NZE, ...sec },
    ], { radial: 8, steps: 3, cap0: true });
    hSkin(S, N, NZ0, NZE, 0, 0, 2, 0, GUN, { dz: 0.4 });
    hSkin(S, N, NZ0, NZE, 2, 0, 3, 0, CER, { dz: 0.4 });
    hSkin(S, N, NZ0, NZE, 3, 0, 5, 0, CER, { dz: 0.4 });
    S.add(N.cap0, CER);
    // manchon arrière : doublure sombre (vue depuis l'arrière), fond du logement des propulseurs
    hSkin(S, N, NZF, NZE, 0, 0, 5, 0, RECds, { off: -0.05, dz: 1, opts: { cast: false } });
    S.add(skinHull([{ z: NZF - 1, ...sec }, { z: NZF, ...sec }], { radial: 8, steps: 1, cap1: true }).cap1, REC);
    // plaques : dos céramique d'un tenant (à cheval), chanfreins hauts (liseré), flanc gunmetal
    hBevelPlate(S, N, { z0: 6.6, z1: 14.9, kA: 4, mA: 0.12, across: true, mat: CER, depth: 0.07, joint: REC });
    hBevelPlate(S, N, { z0: 7.4, z1: 15.2, kA: 3, mA: 0.1, kB: 4, mB: -0.1, mat: CER, depth: 0.08, joint: REC, lise: TRIM });
    hBevelPlate(S, N, { z0: 8.2, z1: 14.6, kA: 2, mA: 0.15, kB: 3, mB: -0.15, mat: GUN, depth: 0.06, joint: REC });
    // propulseur encastré (contrat : S.thrusters.main) ; consigne de souffle sur le flanc extérieur
    heronThruster(S, G, M, [nx, EY - 0.08, NZF], null, 0.88);
    {
      const sd = (z) => hAng(N, z, 2, 0.4), ang = s > 0 ? sd : (z) => HPI - sd(z);
      decal(N.patch({ z0: 14.9, z1: 15.8, angle: ang, height: 0.08, off: 0.008, uv: rBlast.uv, readable: true, segZ: 1, segS: 1 }));
    }
    { const q = hOn(N, 15.6, s, 1, -0.05, 0.08); S.parts(rcsBlock({ size: 0.28, dirs: ['-y', s > 0 ? '+x' : '-x'] }), M, q.pos, q.rot); }
    // pylône : dalle balayée entre le flanc et la nacelle, plaque céramique, liseré, greebles dans le creux dessous
    const pX0 = 4.1, pX1 = EX - 1.05;
    S.add(planSlab([[pX0, 5.4], [pX1, 7.6], [pX1, 14.6], [pX0, 14.6]].map(([x, z]) => [s * x, z]), 6.25, 0.78, 0.04), GUN, [0, 0, 0], null, { cast: true });
    S.add(planSlab([[pX0 + 0.32, 6.25], [pX1 - 0.05, 8.3], [pX1 - 0.05, 14.25], [pX0 + 0.32, 14.25]].map(([x, z]) => [s * x, z]), 7.0, 0.08, 0.025), CER, [0, 0, 0], null, { cast: false });
    S.add(planSlab([[pX0 + 0.36, 6.33], [pX1 - 0.1, 8.37], [pX1 - 0.1, 8.41], [pX0 + 0.36, 6.37]].map(([x, z]) => [s * x, z]), 7.076, 0.008, 0), TRIM, [0, 0, 0], null, { cast: false });
    for (const z of [9.4, 11.2, 13.0]) S.add(bevelBox(0.9, 0.12, 0.3, 0.02), K.service, [s * 5.0, 6.2, z], null, { cast: false });
    S.add(rodBetween(new THREE.Vector3(s * 4.4, 6.18, 8.0), new THREE.Vector3(s * 4.4, 6.18, 14.4), 0.035, 6), K.mech, [0, 0, 0], null, { cast: false });
    S.cbox(2.6, 2.4, 12.6, [nx, EY - 0.1, 9.7]);
    S.cbox(pX1 - pX0, 0.8, 8.0, [s * (pX0 + pX1) / 2, 6.65, 10.6]);
  }
  S.engines = G;           // anneaux des propulseurs principaux : setThrust(0..1), piloté par Flight
  S.vtolEngines = GV;      // propulseurs VTOL de saumon
  S.thrusters = { main: [[-EX, EY - 0.08, NZF + 0.3], [EX, EY - 0.08, NZF + 0.3]], vtol: [[-10.35, WY - 0.6, 3.8], [10.35, WY - 0.6, 3.8]] };

  // ---------------------------------------------------------------- ventre : berceau minier, trappes, purges
  S.add(bevelBox(1.9, 0.12, 2.9, 0.04), GUN2, [0, belly(-9.4) - 0.02, -9.4]);
  for (const s of [-1, 1]) S.add(bevelBox(0.1, 0.1, 2.6, 0.02), K.mech, [s * 0.8, belly(-9.4) - 0.1, -9.4]);
  S.add(bevelBox(2.4, 0.04, 5.2, 0.015), GUN2, [0, 1.85, 4.0]);
  for (const s of [-1, 1]) S.parts(ventPanel(1.0, 0.5, 0.05), M, [s * 1.7, 1.84, 7.6], [HPI, 0, 0]);
  { const d = planeDecal(1.4, 0.175, rRegD.uv); d.rotateX(HPI / 2); d.translate(0, 1.83, -6.0); decal(d); }

  // ---------------------------------------------------------------- train d'atterrissage escamotable (inchangé)
  // lot propre (S.gear.group) : Flight le remonte dans la coque en vol ; cales au sol visibles posé seulement.
  // Train télescopique : Flight écrase chaque jambe vers le plafond de son puits (S.gear.legs[].pivot), puis la
  // masque et affiche les trappes fermées (S.gear.doors), affleurantes au ventre.
  const GB2 = { f: new Builder(null), r: new Builder(null) }, CB = new Builder(null), DB = new Builder(null);
  const gadd = (Bd) => (gg, m, p, r, o = {}) => Bd.add(gg, m, Builder.matrix(p, r), { ...o, parent: S.M });
  const chock = mats.plastic(0xd4a017, 0.6);
  const GEAR = [[2.4, -11.0, '+z', 'f'], [3.2, 9.5, '-z', 'r']];
  for (const s of [-1, 1]) {
    for (const [x, z, br, key] of GEAR) {
      const by = belly(z), h = by + 0.12, tilt = -Math.atan2(belly(z + 0.8) - belly(z - 0.8), 1.6);
      addParts(gadd(GB2[key]), landingStrut({ h, r: 0.19, pad: 1.25, brace: br }), M, [s * x, 0, z]);
      for (const k of [-1, 1]) gadd(CB)(metricBox(0.25, 0.2, 0.3, 1), chock, [s * x + k * 0.85, 0.1, z]);
      for (const k of [-1, 1]) gadd(GB2[key])(bevelBox(0.05, 0.75, 1.5, 0.015), GUN, [s * x + k * 0.62, by - 0.4, z], [0, 0, k * 0.12]);
      S.add(bevelBox(1.3, 0.05, 1.6, 0.02), K.black, [s * x, by + 0.005, z], [tilt, 0, 0]);
      for (const k of [-1, 1]) gadd(DB)(bevelBox(0.64, 0.04, 1.58, 0.012), GUN, [s * x + k * 0.33, by - 0.012, z], [tilt, 0, 0]);
    }
  }
  const gearGroup = new THREE.Group(), chocks = new THREE.Group(), doors = new THREE.Group();
  const legs = GEAR.map(([, z, , key]) => { const gg = new THREE.Group(); GB2[key].finalize(gg); gearGroup.add(gg); return { group: gg, pivot: belly(z) - 0.03 }; });
  CB.finalize(chocks); DB.finalize(doors);
  doors.visible = false;
  S.worldGroup.add(gearGroup, chocks, doors);
  S.gear = { group: gearGroup, legs, doors, chocks, k: 1, travel: 1.5 };
}

/**
 * Poste de pilotage du Héron, nouveau langage (prototype) : pupitres bas à profil continu (la vue sous la verrière
 * reste dégagée), sièges coque, îlot de navigation à plateau-écran et holo, soubassements habillés, sol composite
 * à liserés. Les repères d'interaction (siège, sortie, déclencheur) et les collisions ne changent pas.
 */
function heronCockpit(S, ctx, bf, hw) {
  const K = interiorKit(ctx.mats), acc = ZONE.commandement, B = S.B, P = S.M;
  const at = (x, y, z, rx = 0, ry = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, 0, 'YXZ')), new THREE.Vector3(1, 1, 1));
  S.box(hw * 2 - 0.62, 0.02, 7.4, K.floor, [0, bf + 0.012, -12.6], null, { cast: false });
  floorLine(B, K, [-hw + 0.5, -9.15], [hw - 0.5, -9.15], bf, acc, P);
  for (const x of [-1.1, 1.1]) {
    consoleDesk(B, K, x, bf, -14.0, 0, 1.25, acc, x < 0 ? ['nav', 'sys'] : ['sys', 'comms'], P, DESK_LOW, false);
    shellSeat(B, K, x, bf, -12.6, Math.PI, x < 0 ? K.gunmetal : K.ceramicWarm, P);
    // mini-manche sur l'accoudoir droit
    B.add(new THREE.CylinderGeometry(0.025, 0.03, 0.2, 8), K.graphite, at(x - 0.31, bf + 0.8, -12.62), { cast: false, parent: P });
    floorLine(B, K, [x, -11.3], [x, -13.3], bf, acc, P);
  }
  // îlot de navigation (même emprise que l'ancien socle) : bloc chanfreiné, plateau-écran, holo discret
  B.add(chamferPanel(2.4, 0.86, 0.56, 0.14), K.graphite, at(0, bf + 0.43, -10.68), { cast: false, parent: P });
  B.add(new THREE.PlaneGeometry(1.9, 0.42), K.screen('map', acc, 1.1), at(0, bf + 0.875, -10.4, -Math.PI / 2), { cast: false, parent: P });
  B.add(new THREE.PlaneGeometry(1.2, 0.5), K.holo('nav', acc, 0.6), at(0, bf + 1.25, -10.4, -0.2), { cast: false, parent: P });
  // soubassements latéraux habillés (sous la verrière)
  for (const sx of [-1, 1]) cladWall(B, { K, axis: 'z', at: sx * (hw - 0.31), n: -sx, a0: -16.2, a1: -9.05, y: bf, h: 0.9, accent: acc, low: true, parent: P });
}

function buildHeron(ctx) {
  const pad = PADS.p2;
  const c0 = ctx.builder.colliders.length;
  const S = new ShipCtx(ctx, pad, 'heron', true);
  const { mats } = ctx;
  // -------------------------------------------------- matériaux
  const metal = mats.metal(0x55595c);
  const chrome = mats.smooth(0xc8ccce, 0.25, 1.0, { grime: 0.3, floor: 0.2 });
  // intérieur
  const deckM = mats.diamond(0x8c9093);
  const floorUp = mats.paint(0x3a3f44, { plain: true, rough: 0.55, grime: 0.3, floor: 0 });
  const wallIn = mats.paint(0xc9c7c0, { plain: true, rough: 0.6, grime: 0.35 });
  const wallDark = mats.paint(0x2a2f33, { plain: true, rough: 0.55 });
  const holdWall = mats.metal(0x6a6e70, { rough: 0.6 });
  const yellow = mats.paint(0xd0a01c, { plain: true, rough: 0.5, grime: 0.6 });
  const fabric = mats.plastic(0x3b4650, 0.85);
  const leather = mats.plastic(0x5a2f1f, 0.6);
  const light = mats.emissive(0xfff1de, 2.2);
  const blue = mats.emissive(0x3ec7ff, 2.0);
  // -------------------------------------------------- coque extérieure (hullkit2)
  heronExterior(S, ctx);

  // -------------------------------------------------- pont inférieur : soute
  const fy = 2.0, cy = 4.85, hw = 3.55;   // plancher, plafond, demi-largeur
  const hz0 = -6, hz1 = 14.4;             // étendue de la soute
  S.box(hw * 2, 0.14, hz1 - hz0, deckM, [0, fy - 0.07, (hz0 + hz1) / 2], null, { tex: 2 });
  for (const sx of [-1, 1]) {
    S.box(0.12, cy - fy, hz1 - hz0, holdWall, [sx * hw, (fy + cy) / 2, (hz0 + hz1) / 2], null, { tex: 3 });
    // rails d'arrimage, nervures, lampes
    S.box(0.08, 0.06, hz1 - hz0 - 0.4, yellow, [sx * (hw - 0.08), fy + 1.0, (hz0 + hz1) / 2], null, { cast: false });
    for (let z = hz0 + 1; z < hz1; z += 2.2) {
      S.box(0.25, cy - fy, 0.22, wallDark, [sx * (hw - 0.12), (fy + cy) / 2, z], null, { cast: false });
      S.box(0.06, 0.35, 0.6, light, [sx * (hw - 0.07), cy - 0.6, z + 1.1], null, { cast: false });
    }
  }
  // plafond de soute avec trémie au-dessus de l'escalier (x -3,55..-2,3 ; z -4,4..0,4)
  const holeX = -2.3, hzA = -4.4, hzB = 0.4;
  S.box(hw - holeX, 0.15, hz1 - hz0, wallDark, [(hw + holeX) / 2, cy + 0.07, (hz0 + hz1) / 2], null, { cast: false });
  S.box(holeX + hw, 0.15, hzA - hz0, wallDark, [(holeX - hw) / 2, cy + 0.07, (hz0 + hzA) / 2], null, { cast: false });
  S.box(holeX + hw, 0.15, hz1 - hzB, wallDark, [(holeX - hw) / 2, cy + 0.07, (hzB + hz1) / 2], null, { cast: false });
  for (let z = hz0 + 2; z < hz1; z += 3) S.box(1.6, 0.04, 0.3, light, [0, cy - 0.02, z], null, { cast: false });
  // cloison avant de soute (porte de la baie machines)
  S.box(hw * 2, cy - fy, 0.18, wallDark, [0, (fy + cy) / 2, hz0]);
  S.box(1.2, 2.1, 0.05, mats.paint(0x6a6e70, { plain: true }), [1.4, fy + 1.05, hz0 + 0.1], null, { cast: false });
  S.box(0.25, 0.08, 0.04, mats.emissive(0xff5040, 3), [1.4, fy + 2.25, hz0 + 0.12], null, { cast: false });
  // grille de fret (marquages) et caisses arrimées
  for (let i = 0; i <= 4; i++) S.box(0.05, 0.01, 9.6, yellow, [-1.2 + i * 1.2 - 0.0, fy + 0.005, 8.2], null, { cast: false, receive: true });
  for (let k = 0; k <= 8; k++) S.box(4.85, 0.01, 0.05, yellow, [1.2, fy + 0.005, 3.4 + k * 1.2], null, { cast: false, receive: true });
  // (la grille est vide : les caisses des contrats de fret y sont arrimées, voir game/cargo.js)
  // rover garé côté bâbord
  rover(S, mats, -2.3, fy, 9.0, Math.PI);
  // escalier vers le pont supérieur (bâbord avant, monte vers l'avant)
  const sx0 = -2.9, sw = 1.2, sBot = 0.4, sTop = -4.4; // z
  const upY = 5.2;
  const nSteps = 14, rise = (upY - fy) / nSteps, run = (sBot - sTop) / nSteps;
  for (let i = 0; i < nSteps; i++) {
    S.box(sw, 0.06, run + 0.04, deckM, [sx0, fy + (i + 1) * rise - 0.03, sBot - (i + 0.5) * run], null, { cast: false, tex: 1 });
    S.box(sw, rise, 0.03, wallDark, [sx0, fy + (i + 0.5) * rise, sBot - i * run], null, { cast: false });
  }
  const sAng = Math.atan2(upY - fy, sBot - sTop), sLen = Math.hypot(upY - fy, sBot - sTop);
  S.box(0.05, 0.05, sLen, yellow, [sx0 + sw / 2 + 0.05, (fy + upY) / 2 + 0.95, (sBot + sTop) / 2], [sAng, 0, 0], { cast: false });
  for (const k of [0.15, 0.5, 0.85]) S.box(0.04, 0.95, 0.04, metal, [sx0 + sw / 2 + 0.05, fy + (upY - fy) * k + 0.47, sBot - (sBot - sTop) * k], null, { cast: false });

  // -------------------------------------------------- pont supérieur
  const ty = 7.85;                       // plafond
  const uz0 = -9.0, uz1 = 12.6;          // du pied de la passerelle au fond
  // plancher avec trémie de l'escalier
  const slab = (x0, x1, z0, z1, m = floorUp) => S.box(x1 - x0, 0.2, z1 - z0, m, [(x0 + x1) / 2, upY - 0.1, (z0 + z1) / 2], null, { tex: 2 });
  slab(-hw, hw, uz0, sTop);
  slab(sx0 + sw / 2, hw, sTop, sBot);
  slab(-hw, hw, sBot, uz1);
  // plafond, lampes, parois latérales intérieures
  S.box(hw * 2, 0.15, uz1 - uz0, wallIn, [0, ty, (uz0 + uz1) / 2], null, { cast: false });
  for (let z = uz0 + 1; z < uz1; z += 2.4) S.box(0.3, 0.03, 1.4, light, [0, ty - 0.08, z], null, { cast: false });
  for (const sx of [-1, 1]) S.box(0.12, ty - upY, uz1 - uz0, wallIn, [sx * hw, (upY + ty) / 2, (uz0 + uz1) / 2], null, { tex: 2 });
  // habillage des coursives : plinthe sombre, main courante lumineuse, corniche
  for (const sx of [-1, 1]) {
    const x = sx * 0.94;
    S.box(0.04, 0.9, uz1 - uz0 - 0.4, wallDark, [x, upY + 0.45, (uz0 + uz1) / 2], null, { cast: false });
    S.box(0.05, 0.035, uz1 - uz0 - 0.4, mats.emissive(0x9fdcff, 1.6), [x, upY + 0.92, (uz0 + uz1) / 2], null, { cast: false });
    S.box(0.06, 0.12, uz1 - uz0 - 0.4, wallDark, [x, ty - 0.25, (uz0 + uz1) / 2], null, { cast: false });
  }
  S.box(hw * 2, ty - upY, 0.15, wallIn, [0, (upY + ty) / 2, uz1]);
  // garde-corps autour de la trémie
  S.box(0.05, 0.05, sBot - sTop, yellow, [sx0 + sw / 2 + 0.05, upY + 1.0, (sTop + sBot) / 2], null, { cast: false });
  S.box(sw, 0.05, 0.05, yellow, [sx0, upY + 1.0, sBot + 0.02], null, { cast: false });
  for (const z of [sTop + 0.1, (sTop + sBot) / 2, sBot]) S.box(0.04, 1.0, 0.04, metal, [sx0 + sw / 2 + 0.05, upY + 0.5, z], null, { cast: false });
  // cloisons : couloir central x ∈ [-1, 1], pièces de part et d'autre
  const wall = (x, z0, z1, doorZ) => {
    if (doorZ === undefined) { S.box(0.1, ty - upY, z1 - z0, wallIn, [x, (upY + ty) / 2, (z0 + z1) / 2], null, { tex: 2 }); S.cbox(0.12, ty - upY, z1 - z0, [x, (upY + ty) / 2, (z0 + z1) / 2]); return; }
    wall(x, z0, doorZ - 0.5); wall(x, doorZ + 0.5, z1);
    S.box(0.1, ty - upY - 2.1, 1.0, wallIn, [x, (upY + 2.1 + ty) / 2, doorZ]);
    S.box(0.12, 2.1, 0.06, wallDark, [x, upY + 1.05, doorZ - 0.5], null, { cast: false });
    S.box(0.12, 2.1, 0.06, wallDark, [x, upY + 1.05, doorZ + 0.5], null, { cast: false });
  };
  const xwall = (z, x0, x1) => { S.box(x1 - x0, ty - upY, 0.1, wallIn, [(x0 + x1) / 2, (upY + ty) / 2, z], null, { tex: 2 }); S.cbox(x1 - x0, ty - upY, 0.12, [(x0 + x1) / 2, (upY + ty) / 2, z]); };
  // tribord (x > 0) : cabine 1 (z -9..-4), salon (z -4..4), baie technique (z 6.5..12.6)
  wall(1.0, uz0, -4, -6.5); xwall(-4, 1.0, hw);
  wall(1.0, 4, 6.5); wall(1.0, 6.5, uz1, 9.5); xwall(6.5, 1.0, hw);
  // bâbord (x < 0) : cabine 2 (z -9..-4.6), cuisine (z 0.8..6.5), infirmerie / baie (6.5..12.6)
  wall(-1.0, uz0, sTop - 1.4, -7.4); xwall(sTop - 1.4, -hw, -1.0);   // palier d'arrivée de l'escalier
  wall(-1.0, sBot + 0.4, 6.5, 3.6); xwall(6.5, -hw, -1.0); wall(-1.0, 6.5, uz1, 9.5);
  // cabine 1 (tribord avant) : couchette, casier, écran
  S.box(1.9, 0.45, 0.9, wallDark, [2.55, upY + 0.22, -8.0]);
  S.box(1.9, 0.18, 0.85, fabric, [2.55, upY + 0.54, -8.0]);
  S.box(0.5, 0.15, 0.35, mats.plastic(0xe8e4dc, 0.8), [3.2, upY + 0.7, -8.0]);
  S.box(0.6, 1.9, 0.5, wallDark, [3.2, upY + 0.95, -4.4]);
  S.box(0.7, 0.4, 0.03, blue, [2.3, upY + 1.6, -8.9], null, { cast: false });
  // cabine 2 (bâbord avant) : lits superposés
  for (const yy of [0.35, 1.45]) { S.box(1.9, 0.12, 0.85, wallDark, [-2.55, upY + yy, -7.9]); S.box(1.85, 0.15, 0.8, fabric, [-2.55, upY + yy + 0.13, -7.9]); }
  S.box(0.05, 1.7, 0.05, metal, [-1.6, upY + 0.85, -7.5], null, { cast: false });
  // salon (tribord) : banquette en L, table basse, écran mural
  S.box(0.75, 0.42, 5.0, leather, [3.05, upY + 0.21, 0.2]);
  S.box(0.2, 0.55, 5.0, leather, [3.4, upY + 0.65, 0.2]);
  S.box(1.8, 0.42, 0.75, leather, [2.2, upY + 0.21, 2.45]);
  S.cyl(0.55, 0.55, 0.05, mats.smooth(0x2a2e31, 0.25, 0.4), [2.0, upY + 0.42, 0.0], null, { seg: 24 });
  S.cyl(0.08, 0.1, 0.4, metal, [2.0, upY + 0.2, 0.0], null, { seg: 8 });
  S.box(1.8, 1.0, 0.04, mats.emissive(0x86c8ff, 1.2), [2.3, upY + 1.5, -3.9], null, { cast: false });
  S.cbox(0.9, 0.6, 5.0, [3.1, upY + 0.3, 0.2]);
  // cuisine (bâbord) : plan de travail, éléments hauts, table et bancs
  S.box(0.65, 0.95, 4.8, wallIn, [-3.2, upY + 0.47, 3.7]);
  S.box(0.68, 0.05, 4.8, mats.smooth(0x5a5f63, 0.25, 0.6), [-3.2, upY + 0.97, 3.7], null, { cast: false });
  S.box(0.4, 0.6, 4.8, wallIn, [-3.35, upY + 2.0, 3.7]);
  S.box(0.3, 0.2, 0.3, mats.smooth(0xb8bcbe, 0.2, 1), [-3.2, upY + 1.1, 2.4], null, { cast: false });
  S.box(0.05, 0.03, 4.6, light, [-3.1, upY + 1.68, 3.7], null, { cast: false });
  S.box(1.0, 0.05, 1.8, mats.smooth(0x3a2a1e, 0.4, 0), [-1.95, upY + 0.75, 3.6]);
  S.cyl(0.06, 0.08, 0.72, metal, [-1.95, upY + 0.36, 3.6], null, { seg: 8 });
  S.box(0.35, 0.42, 1.8, fabric, [-1.3, upY + 0.21, 3.6]);
  S.cbox(0.7, 1.0, 4.8, [-3.2, upY + 0.5, 3.7]);
  S.cbox(1.0, 0.8, 1.8, [-1.95, upY + 0.4, 3.6]);
  // baie technique (arrière) : armoires, écrans, réservoirs
  for (const sx of [-1, 1]) {
    for (let z = 7.2; z < 12.3; z += 1.1) {
      S.box(0.6, 1.9, 1.0, wallDark, [sx * 3.15, upY + 0.95, z]);
      S.box(0.03, 0.12, 0.6, sx < 0 ? mats.emissive(0x50ff80, 2) : mats.emissive(0xffa030, 2), [sx * 2.84, upY + 1.4, z], null, { cast: false });
    }
    S.cbox(0.6, 2, 5.4, [sx * 3.15, upY + 1, 9.7]);
  }
  S.cyl(0.35, 0.35, 1.6, mats.smooth(0x7a7e80, 0.35, 0.9), [0, upY + 0.8, 11.6], null, { seg: 18 });
  // passerelle de commandement (sous la verrière) : plancher surélevé, sièges, consoles
  const bf = upY + 0.25;
  S.box(hw * 2 - 0.6, 0.2, 7.5, floorUp, [0, bf - 0.1, -12.6], null, { tex: 2 });
  S.box(hw * 2 - 0.6, 0.25, 0.15, wallDark, [0, upY + 0.12, -8.9], null, { cast: false });
  if (NEW_INT) heronCockpit(S, ctx, bf, hw);
  else for (const x of [-1.1, 1.1]) {
    const seat = mats.plastic(0x222426, 0.7);
    S.box(0.62, 0.15, 0.62, seat, [x, bf + 0.48, -12.6]);
    S.box(0.62, 1.0, 0.16, seat, [x, bf + 1.0, -12.25], [-0.15, 0, 0]);
    S.box(0.22, 0.25, 0.2, seat, [x, bf + 1.6, -12.15], null, { cast: false });
    S.cyl(0.08, 0.1, 0.42, metal, [x, bf + 0.21, -12.6]);
    S.box(1.0, 0.7, 0.7, wallDark, [x, bf + 0.55, -14.3], [0.45, 0, 0]);
    S.box(0.5, 0.3, 0.02, blue, [x - 0.22, bf + 0.9, -14.08], [-0.65, 0, 0], { cast: false });
    S.box(0.4, 0.28, 0.02, mats.emissive(0xffa040, 1.8), [x + 0.25, bf + 0.9, -14.08], [-0.65, 0, 0], { cast: false });
    S.cyl(0.03, 0.03, 0.35, metal, [x + 0.35, bf + 0.68, -13.2], [0.2, 0, 0], { seg: 6 });
  }
  if (!NEW_INT) {
    S.box(2.4, 0.9, 0.6, wallDark, [0, bf + 0.45, -10.4]);
    S.box(1.6, 0.03, 0.4, mats.emissive(0x66d0ff, 0.25), [0, bf + 0.92, -10.4], null, { cast: false });
  }
  // rampe arrière (soute)
  const rampLen = Math.hypot(fy, 4.6), rAng = Math.atan2(fy, 4.6);
  // rampe mobile : pivot à la charnière (haut de la rampe), relevée en vol
  const rampPivot = new THREE.Group();
  rampPivot.position.set(0, fy, hz1);
  S.group.add(rampPivot);
  const rampMesh = (geo, mat, p, cast = true) => { const m = new THREE.Mesh(geo, mat); m.position.set(p[0], p[1] - fy, p[2] - hz1); m.rotation.x = rAng; m.castShadow = cast; m.receiveShadow = true; rampPivot.add(m); return m; };
  rampMesh(metricBox(hw * 2 - 0.3, 0.16, rampLen, 1), mats.metal(0x5a5e60, { rough: 0.5 }), [0, fy / 2 + 0.02, hz1 + 2.3]);
  // vérins : fût fixé en haut de la paroi de soute (B), tige articulée sur une chape au bord du tablier (A,
  // repère de la charnière) ; S.ramp.update() les réaligne à chaque pas de la rampe (les deux pièces coulissent)
  const barrelGeo = new THREE.CylinderGeometry(0.09, 0.09, 2.6, 12); barrelGeo.translate(0, 1.3, 0);
  const rodGeo = new THREE.CylinderGeometry(0.05, 0.05, 2.6, 10); rodGeo.translate(0, 1.3, 0);
  const rDir = new THREE.Vector3(0, -Math.sin(rAng), Math.cos(rAng)), rNrm = new THREE.Vector3(0, Math.cos(rAng), Math.sin(rAng));
  const jacks = [];
  for (const sx of [-1, 1]) {
    rampMesh(metricBox(0.08, 0.28, rampLen, 2), yellow, [sx * (hw - 0.25), fy / 2 + 0.2, hz1 + 2.3], false);
    const x = sx * (hw - 0.19);
    const A = rDir.clone().multiplyScalar(1.3).addScaledVector(rNrm, 0.12).setX(x), B = new THREE.Vector3(x, 4.5, 11.8);
    const barrel = new THREE.Mesh(barrelGeo, metal), rod = new THREE.Mesh(rodGeo, chrome);
    for (const m of [barrel, rod]) { m.castShadow = true; S.group.add(m); }
    jacks.push({ A, B, barrel, rod });
    // ferrures : chape murale (fixe) et chape de tablier (suit la rampe)
    S.add(bevelBox(0.14, 0.3, 0.34, 0.03), metal, [sx * (hw - 0.09), 4.5, 11.8]);
    rampMesh(bevelBox(0.1, 0.22, 0.3, 0.03), metal, [x, A.y + fy, A.z + hz1]);
    S.cbox(0.3, 2.4, 3.0, [sx * (hw - 0.12), 3.5, 13.0]);
  }
  const _ja = new THREE.Vector3(), _jd = new THREE.Vector3(), UPY = new THREE.Vector3(0, 1, 0);
  S.ramp = {
    pivot: rampPivot, closed: -(rAng + Math.PI / 2), k: 0,
    update() {
      for (const j of jacks) {
        _ja.copy(j.A).applyEuler(rampPivot.rotation).add(rampPivot.position);
        _jd.subVectors(_ja, j.B).normalize();
        j.barrel.position.copy(j.B); j.barrel.quaternion.setFromUnitVectors(UPY, _jd);
        j.rod.position.copy(_ja); j.rod.quaternion.setFromUnitVectors(UPY, _jd.negate());
      }
    },
  };
  S.ramp.update();

  // -------------------------------------------------- collisions
  const plane = (w, d, pos, rot) => { const g = new THREE.PlaneGeometry(w, d).toNonIndexed(); g.rotateX(-Math.PI / 2); g.applyMatrix4(Builder.matrix(pos, rot)); g.applyMatrix4(S.M); ctx.builder.addCollider(g); };
  plane(hw * 2, hz1 - hz0, [0, fy, (hz0 + hz1) / 2]);
  plane(hw * 2 - 0.4, rampLen + 0.1, [0, fy / 2 + 0.1, hz1 + 2.3], [rAng, 0, 0]);
  plane(sw, sLen + 0.1, [sx0, (fy + upY) / 2 + 0.03, (sBot + sTop) / 2], [sAng, 0, 0]);
  plane(hw * 2, sTop - uz0, [0, upY, (uz0 + sTop) / 2]);
  plane(hw - (sx0 + sw / 2), sBot - sTop, [(hw + sx0 + sw / 2) / 2, upY, (sTop + sBot) / 2]);
  plane(hw * 2, uz1 - sBot, [0, upY, (sBot + uz1) / 2]);
  plane(hw * 2 - 0.6, 7.5, [0, bf, -12.6]);
  S.cbox(hw * 2, 0.3, 4, [0, upY + 0.1, -8.95 - 0.0]); // marche vers la passerelle (rebord bas)
  // ventre : seulement là où il descend sous ~2 m (z ≥ -10,5) ; sous le nez relevé, seules les jambes avant bloquent
  S.cbox(9.4, fy, 24.5, [0, fy / 2, 1.75]);
  for (const sx of [-1, 1]) S.cbox(0.7, 2.3, 1.0, [sx * 2.4, 1.15, -11.0]);
  // joues du pied de rampe (on ne passe plus sous le tablier par le côté)
  for (const sx of [-1, 1]) S.cbox(0.3, 2.0, 1.6, [sx * (hw - 0.2), 1.0, hz1 + 0.8]);
  for (const sx of [-1, 1]) {
    S.cbox(0.4, cy - fy, hz1 - hz0, [sx * (hw + 0.2), (fy + cy) / 2, (hz0 + hz1) / 2]);
    S.cbox(0.4, ty - upY, 22, [sx * (hw + 0.2), (upY + ty) / 2, 1.5]);
    S.cbox(6.5, 1.0, 9, [sx * 7.6, 3.75, 2.0]);                     // ailes
    S.cbox(0.3, 1.1, sBot - sTop, [sx0 + sw / 2 + 0.12, upY + 0.55, (sTop + sBot) / 2]);
  }
  S.cbox(hw * 2, 0.3, 30, [0, ty + 0.15, 0]);
  S.cbox(hw * 2, cy - fy, 0.3, [0, (fy + cy) / 2, hz0]);
  S.cbox(hw - holeX, 0.3, hz1 - hz0, [(hw + holeX) / 2, cy + 0.15, (hz0 + hz1) / 2]);
  S.cbox(holeX + hw, 0.3, hzA - hz0, [(holeX - hw) / 2, cy + 0.15, (hz0 + hzA) / 2]);
  S.cbox(holeX + hw, 0.3, hz1 - hzB, [(holeX - hw) / 2, cy + 0.15, (hzB + hz1) / 2]);
  S.cbox(hw * 2 + 1, ty - upY, 0.3, [0, (upY + ty) / 2, uz1 + 0.1]);
  S.cbox(8, 4, 0.4, [0, bf + 1.5, -15.6]);
  for (const sx of [-1, 1]) S.cbox(0.4, 3, 7, [sx * 3.4, bf + 1.4, -12.4]);
  // le joueur ne passe pas sous la soute ouverte entre la rampe et les moteurs
  S.footprint(4.8, 17.5, 0, -1.5);
  S.footprint(10.8, 4.6, 0, 2.0);

  // -------------------------------------------------- lumières intérieures
  const lights = ctx.quality.name === 'low' ? [[0, 4.4, 6, 10]] : [[0, 4.4, 2, 9], [0, 4.4, 10, 9], [0, 7.4, -3, 7], [0, 7.4, 6, 7]];
  for (const [x, y, z, i] of lights) { const l = new THREE.PointLight(0xffe4c4, i, 11, 2); l.position.copy(S.local(x, y, z)); S.worldGroup.add(l); }
  const bl = new THREE.PointLight(0xd8e6f2, 7, 7.5, 2); bl.position.copy(S.local(0, bf + 2.0, -12.4)); S.worldGroup.add(bl);

  const seatPos = S.local(-1.1, bf + 0.3, -12.6);
  S.interior = {
    floorY: fy, cockpitFloor: bf, rampTop: S.local(0, fy, hz1), rampBottom: S.local(0, 0, hz1 + 4.8),
    seat: { pos: seatPos, yaw: pad.heading + Math.PI, eye: S.local(-1.1, bf + 1.45, -12.75), exit: S.local(-1.1, bf + 0.05, -11.2) },
    seatTrigger: S.local(-1.1, bf, -11.8),
  };
  // géométrie du vaisseau : lot propre, attaché au groupe mobile
  S.B.finalize(S.worldGroup);
  S.colliderRange = [c0, ctx.builder.colliders.length];
  return S;
}

// =============================================================================== Mulet H4 (cargo)

// Cargo lourd de 33 m : cabine émoussée à verrière cerclée, poutre de soute biseautée (soute arrière
// ouverte, rampe), berceau dorsal à conteneurs, deux nacelles à tuyères en cloche, train lourd, livrée.
// Coque lisse hullkit2 (UV en mètres → tôles « hull » à l'échelle), tout fusionné par le Builder.
function buildMulet(ctx) {
  const pad = PADS.p3;
  const S = new ShipCtx(ctx, pad, 'mulet');
  const { mats } = ctx;
  // « utilitaire industriel moderne » (charte DA : gunmetal dominant 60/40, plaques épaisses de 12 cm vissées
  // par 4 points, joint de retrait sombre, liseré ambre semi-émissif, propulseurs noyés à 2 anneaux turquoise)
  const K = kitMaterials(mats, { hull: 0x4a5056, dark: 0x2a2f33, accent: 0xe8962a, service: 0x3a3f44, key: 'mulet2' });
  K.hull = mats.paint(0x4a5056, { kind: 'wide', uv: 1, grime: 0.95, scratch: 0.9, rust: 0.06, floor: 0.5, ns: 0.7, k: 'mulet2skin' });
  K.black = mats.cache.mulet2_recess || (mats.cache.mulet2_recess = new THREE.MeshStandardMaterial({ color: 0x15181b, roughness: 0.8, metalness: 0.3 }));
  K.accent = mats.cache.mulet2_trim || (mats.cache.mulet2_trim = new THREE.MeshStandardMaterial({ color: 0xe8962a, roughness: 0.45, metalness: 0.1, emissive: 0xe8962a, emissiveIntensity: 0.6 }));
  const plateO = mats.paint(0xc9ccc8, { kind: 'smooth', uv: 1, grime: 0.9, scratch: 0.9, rust: 0.04, floor: 0.5, ns: 0.6, k: 'mulet2C' });   // céramique
  const plateG = mats.paint(0x3a3f44, { kind: 'smooth', uv: 1, grime: 0.9, scratch: 0.9, rust: 0.04, floor: 0.5, ns: 0.6, k: 'mulet2G' });   // gunmetal
  const teal = mats.emissive(0x4fe0d2, 3.0), tealDim = mats.emissive(0x4fe0d2, 1.6);   // anneaux de propulseur (veille)
  // nez de cabine en céramique lisse (M-4) ; verre Fresnel sans métal (M-2) ; tuyères éteintes au sol (M-9)
  const noseM = mats.paint(0xc9c6be, { kind: 'smooth', uv: 1, grime: 0.6, scratch: 0.5, rust: 0.0, floor: 0.5, ns: 0.8 });
  const glass = shipGlass(mats, false);
  const NZ = nozzleMaterials(mats, { glow: 0x9cc4ff, idle: 0.0, key: 'mulet' });
  NZ.glow.color.setRGB(0.02, 0.025, 0.03); NZ.inner.emissiveIntensity = 0; // moteurs coupés : col sombre
  const M = { ...K, ...NZ, fin: mats.smooth(0x9a9c9e, 0.45, 0.9, { grime: 0.7, rust: 0.05, floor: 0 }), lens: K.lensWhite, mech: K.mech, chrome: K.chrome };
  const fy = 2.3, iw = 3.6, cy = 7.6;
  const RX = Math.PI;

  // ---------------------------------------------------------------- livrée (régions déclarées d'abord)
  const L = new LiveryAtlas({ ppm: 40, accent: '#d0601a', wear: 0.55, seed: 2207 });
  const rStripe = L.region(22.5, 0.5, (d) => { d.stripe(0.2, 0.06, d.accent); });
  const rReg = L.region(8.5, 0.9, (d) => d.text('MULET H4 · HT-2207', 0.05, 0.2, 0.5, { color: '#d8d5cc', weight: 500, spacing: 0.2 }));
  const rOp = L.region(7, 0.34, (d) => d.text('SILLAGE ORBITAL LOGISTICS — HALDEN-7', 0.05, 0.05, 0.24, { color: '#9da2a6', weight: 600, spacing: 0.1 }));
  const rCab = L.region(2.6, 1.5, (d) => {
    const c = d.ctx, k = d.px, H = 1.5 * k;
    c.fillStyle = d.accent; c.beginPath(); c.moveTo(0, H); c.lineTo(2.6 * k, H); c.lineTo(2.6 * k, 0.25 * k); c.lineTo(2.2 * k, 0); c.lineTo(0, 0); c.fill();
    d.text('03', 0.2, 0.42, 0.95, { color: '#e9e4d6', weight: 700 });
    d.rect(0.2, 0.32, 2.0, 0.05, '#26292c');
    d.text('AIRE 03 · HALDEN', 0.2, 0.08, 0.2, { color: '#26292c', weight: 600, fit: 2.1 });
  });
  const rCrew = L.region(2.2, 0.28, (d) => d.text('ACCÈS ÉQUIPAGE ▸', 0.03, 0.04, 0.2, { color: '#e2b83a', weight: 700, fit: 2.14 }));
  const rChev = L.region(7.6, 0.36, (d) => d.chevrons(0, 0, 7.6, 0.36, { pitch: 0.22 }));
  const rChevV = L.region(5.6, 0.3, (d) => d.chevrons(0, 0, 5.6, 0.3, { pitch: 0.2 }));
  const rBlast = L.region(3.6, 0.55, (d) => { d.chevrons(0, 0, 3.6, 0.14, { pitch: 0.12 }); d.text('DANGER · SOUFFLE', 0.04, 0.17, 0.3, { color: '#e7c23a', weight: 700 }); });
  const rCharge = L.region(3.2, 0.42, (d) => d.text('CHARGE MAX 120 T', 0.04, 0.06, 0.32, { color: '#e2b83a', weight: 700 }));
  const rNo = L.region(1.4, 0.9, (d) => d.text('H4', 0.05, 0.08, 0.8, { color: '#26292c', weight: 700 }));
  L.build();
  const LM = L.material();
  const decal = (geo) => S.add(geo, LM, [0, 0, 0], null, { cast: false, receive: true });

  // ---------------------------------------------------------------- poutre de soute (deux tons)
  const spineSt = [
    { z: -10.2, w: 4.3, tw: 3.9, h: 2.9, hb: 3.1, y: 5.1, c: 0.5, r: 0.16, steps: 3 },
    { z: -8.0, w: 5.0, tw: 4.6, h: 3.4, hb: 3.4, y: 5.0, c: 0.55, r: 0.18, steps: 8 },
    { z: 14.9, w: 5.0, tw: 4.6, h: 3.4, hb: 3.4, y: 5.0, c: 0.55, r: 0.18, steps: 1 },
    { z: 15.5, w: 4.85, tw: 4.45, h: 3.28, hb: 3.28, y: 5.0, c: 0.6, r: 0.18 },
  ];
  const WAIST = 0.32; // ligne de séparation peinture claire / composite sombre (angle sous l'horizontale)
  const spineTop = skinHull(spineSt, { radial: 40, smooth: false, arc: [-WAIST, RX + WAIST] });
  const spineBot = skinHull(spineSt, { radial: 20, smooth: false, arc: [RX + WAIST, 2 * RX - WAIST], cap0: true, cap1: { hole: [-3.68, 2.22, 3.68, 7.68] } });
  S.add(spineTop.geometry, K.hull);
  S.add(spineBot.geometry, K.hullDark);
  S.add(spineBot.cap0, K.service);
  S.add(spineBot.cap1, K.service);
  const sp = spineTop; // surface de référence (patchs)
  // nervures structurelles (cadres) et liston de flanc
  // plaques de blindage étagées (remplacent les nervures régulières) : orange en haut de flanc à l'arrière,
  // gunmetal à l'avant (sous l'immatriculation), joint d'ombre noir, liseré orange, second gradin
  for (const s of [1, -1]) {
    const side = s > 0 ? 0 : RX;
    const plate = (z0, z1, shift, height, m, o = {}) => {
      const d = o.depth ?? 0.12;
      S.add(sp.patch({ z0: z0 - 0.05, z1: z1 + 0.05, angle: side, shift: s * shift, height: height + 0.1, off: 0.004, segZ: 1, segS: 3 }), K.black);
      S.add(sp.raised({ z0, z1, angle: side, shift: s * shift, height, depth: d, segZ: 2, segS: 3 }), m);
      // quatre vis apparentes (charte : plaques vissées, pas de rivets en ligne)
      for (const zz of [z0 + 0.22, z1 - 0.22]) for (const k of [-1, 1]) { const q = hullPose(sp, zz, side, s * (shift + k * (height / 2 - 0.2)), d); S.add(new THREE.CylinderGeometry(0.055, 0.055, 0.04, 6), K.mech, q.pos, q.rot, { cast: false }); }
      if (o.lis) S.add(sp.raised({ z0: z0 + 0.5, z1: z1 - 0.5, angle: side, shift: s * (shift + o.lis * (height / 2 - 0.06)), height: 0.05, base: d, depth: 0.015, segZ: 2, segS: 1 }), K.accent);
    };
    plate(3.0, 8.4, 1.75, 2.0, plateO, { lis: -1 });
    plate(8.9, 14.4, 1.75, 2.0, plateO, { lis: -1 });
    plate(-8.6, 2.4, 2.75, 0.8, plateG);
    plate(-8.6, -2.0, -1.05, 1.0, plateG, { depth: 0.1 });
    plate(-1.4, 2.4, -1.05, 1.0, plateG, { depth: 0.1 });
    plate(11.4, 14.2, -1.05, 1.0, plateG, { depth: 0.1 });
  }
  for (const z of [-9.2, 15.15]) S.add(sp.band({ z, width: 0.5, depth: 0.09, a0: -0.75, a1: RX + 0.75 }), K.service);
  for (const a of [-WAIST + 0.02, RX + WAIST - 0.02]) S.add(sp.strip({ z0: -8.6, z1: 14.9, angle: a, width: 0.22, depth: 0.08 }), K.service);
  // trappes et panneaux composites rapportés
  // gaines de train sous le ventre
  for (const s of [-1, 1]) S.add(spineBot.raised({ z0: 8.7, z1: 11.3, angle: -RX / 2, height: 1.2, shift: s * 3.8, depth: 0.05, segZ: 2, segS: 2 }), K.service);

  // ---------------------------------------------------------------- cabine (nez émoussé, verrière cerclée)
  const cabSt = [
    { z: -17.6, w: 2.7, tw: 1.7, h: 0.55, hb: 1.25, y: 3.95, c: 0.3, r: 0.18, steps: 3 },
    { z: -17.1, w: 3.45, tw: 2.35, h: 1.05, hb: 1.95, y: 4.3, c: 0.4, r: 0.22, steps: 5 },
    { z: -16.0, w: 3.95, tw: 2.75, h: 2.3, hb: 2.85, y: 5.0, c: 0.45, r: 0.25, steps: 5 },
    { z: -14.8, w: 4.15, tw: 3.05, h: 2.75, hb: 3.2, y: 5.2, c: 0.5, r: 0.25, steps: 3 },
    { z: -12.6, w: 4.15, tw: 3.05, h: 2.8, hb: 3.3, y: 5.2, c: 0.5, r: 0.25, steps: 3 },
    { z: -9.6, w: 4.15, tw: 3.05, h: 2.8, hb: 3.3, y: 5.2, c: 0.5, r: 0.25 },
  ];
  const cab = skinHull(cabSt, { radial: 48, cap0: true });
  // peau posée en deux patchs conformes sur la même surface : nez laqué (peu de joints), caisson en tôles
  S.add(cab.patch({ z0: -17.6, z1: -14.8, a0: -RX / 2 + 1e-3, a1: 3 * RX / 2 - 1e-3, off: 0, segZ: 13, segS: 48, metric: true }), noseM);
  S.add(cab.patch({ z0: -14.8, z1: -9.6, a0: -RX / 2 + 1e-3, a1: 3 * RX / 2 - 1e-3, off: 0, segZ: 6, segS: 48, metric: true }), K.hull);
  S.add(cab.cap0, K.hullDark);
  // joints explicites du nez (sous le pare-brise et derrière lui)
  for (const [a0, a1] of [[-0.4, 0.56], [RX - 0.56, RX + 0.4]]) S.add(cab.band({ z: -16.0, width: 0.04, depth: 0.012, a0, a1, segS: 8 }), K.service);
  S.add(cab.band({ z: -14.75, width: 0.04, depth: 0.012, a0: -0.4, a1: RX + 0.4, segS: 36 }), K.service);
  // ventre de la cabine en composite (patch conforme)
  S.add(cab.patch({ z0: -17.3, z1: -9.7, a0: RX + 0.45, a1: 2 * RX - 0.35, off: 0.006, segZ: 14, segS: 10, metric: true }), K.hullDark);
  // collier cabine / poutre
  S.add(cab.band({ z: -9.85, width: 0.45, depth: 0.1 }), K.service);
  // verrière : vitrage conforme + cadre (meneaux et traverses en relief)
  const gz0 = -16.95, gz1 = -15.6, ga0 = 0.62, ga1 = RX - 0.62;
  S.add(cab.patch({ z0: gz0, z1: gz1, a0: ga0, a1: ga1, off: 0.012, segZ: 5, segS: 16 }), glass, [0, 0, 0], null, { cast: false });
  for (const z of [gz0, gz1]) S.add(cab.raised({ z0: z - 0.08, z1: z + 0.08, a0: ga0 - 0.04, a1: ga1 + 0.04, depth: 0.08, segZ: 1, segS: 16 }), K.frame);
  for (const a of [ga0, 1.18, RX - 1.18, ga1]) S.add(cab.strip({ z0: gz0, z1: gz1, angle: a, width: 0.12, depth: 0.08, segZ: 5 }), K.frame);
  // deux petits vitrages de plafond séparés (le toit reste opaque)
  for (const sh of [-0.42, 0.42]) {
    S.add(cab.patch({ z0: -15.35, z1: -14.95, angle: RX / 2, shift: sh, height: 0.5, off: 0.012, segZ: 1, segS: 2 }), glass, [0, 0, 0], null, { cast: false });
    S.add(cab.raised({ z0: -15.43, z1: -14.87, angle: RX / 2, shift: sh, height: 0.66, depth: 0.03, segZ: 1, segS: 2, base: -0.02 }), K.frame);
  }
  // hublots latéraux
  for (const s of [1, -1]) {
    const a = s > 0 ? 0.42 : RX - 0.42;
    for (const [z0, z1] of [[-14.5, -13.5], [-13.2, -12.2]]) {
      S.add(cab.patch({ z0, z1, angle: a, height: 0.55, off: 0.012, segZ: 2, segS: 2 }), glass, [0, 0, 0], null, { cast: false });
      S.add(cab.raised({ z0: z0 - 0.06, z1: z1 + 0.06, angle: a, height: 0.69, depth: 0.03, segZ: 2, segS: 2, base: -0.02 }), K.frame);
    }
  }
  // ---------------------------------------------------------------- porte d'équipage bâbord + échelle escamotable (M-1)
  {
    const dz0 = -11.9, dz1 = -10.6, da = RX + 0.05, zc = (dz0 + dz1) / 2;
    S.add(cab.patch({ z0: dz0 - 0.08, z1: dz1 + 0.08, angle: da, height: 2.16, off: 0.012, segZ: 2, segS: 4 }), K.black);
    S.add(cab.raised({ z0: dz0, z1: dz1, angle: da, height: 2.0, depth: 0.06, base: 0.0, segZ: 2, segS: 4 }), K.hullDark);
    S.add(cab.patch({ z0: zc - 0.15, z1: zc + 0.15, angle: da, shift: -0.45, height: 0.3, off: 0.075, segZ: 1, segS: 1 }), glass, [0, 0, 0], null, { cast: false });
    const hp = hullPose(cab, dz1 - 0.22, da, 0.15, 0.09);
    S.add(bevelBox(0.25, 0.05, 0.08, 0.015), K.hazard, hp.pos, [0, 0, Math.PI / 2]);
    decal(cab.patch({ z0: -14.4, z1: -12.2, angle: RX, shift: 1.45, height: 0.28, uv: rCrew.uv, readable: true, segZ: 3, segS: 1 }));
    // échelle : seuil de la porte → sol, légèrement inclinée vers l'extérieur ; mains courantes au-dessus du seuil
    const sill = cab.point(zc, da, 1.0).p, V = (x, y, z) => new THREE.Vector3(x, y, z);
    const top = V(sill.x - 0.12, sill.y - 0.02, 0), foot = V(sill.x - 1.0, 0.02, 0);
    for (const dz of [-0.26, 0.26]) {
      S.add(rodBetween(V(top.x, top.y, zc + dz), V(foot.x, foot.y, zc + dz), 0.035, 8), K.service);
      S.add(rodBetween(V(top.x, top.y, zc + dz), V(top.x + 0.06, top.y + 0.95, zc + dz), 0.03, 8), K.hazard);
      S.add(bevelBox(0.16, 0.06, 0.12, 0.02), K.rubber, [foot.x, 0.03, zc + dz]);
    }
    const n = Math.round(top.y / 0.3);
    for (let i = 1; i < n; i++) {
      const t = i / n;
      S.add(new THREE.CylinderGeometry(0.025, 0.025, 0.52, 6), K.bare, [foot.x + (top.x - foot.x) * t, foot.y + (top.y - foot.y) * t, zc], [Math.PI / 2, 0, 0]);
    }
    S.cbox(1.0, 4.2, 0.8, [(top.x + foot.x) / 2, 2.1, zc]);
  }
  // capteur de menton + pare-chocs du nez
  S.add(new THREE.SphereGeometry(0.32, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), K.black, [0, 2.35, -16.2], [Math.PI, 0, 0]);
  S.add(bevelBox(4.4, 0.32, 0.36, 0.1), K.service, [0, 3.35, -17.62]);
  for (const s of [-1, 1]) {
    S.add(bevelBox(1.0, 0.4, 0.14, 0.05), K.frame, [s * 1.55, 4.05, -17.58]);
    for (const k of [-1, 1]) S.add(new THREE.CircleGeometry(0.12, 16), K.lensWhite, [s * 1.55 + k * 0.24, 4.05, -17.66], [0, Math.PI, 0], { cast: false });
  }

  // ---------------------------------------------------------------- berceau dorsal : conteneurs
  const contCol = [0x7a3a2c, 0x2f4d66, 0x6a6a5c, 0x7d6a34];
  const yTop = 8.4;
  for (let b = 0; b < 3; b++) {
    const zc = -4.4 + b * 6.0;
    for (const s of [-1, 1]) {
      if (b === 2 && s > 0) continue; // emplacement vide : pinces visibles
      const cm = mats.cladding(contCol[(b * 2 + (s > 0 ? 1 : 0)) % 4], { grime: 0.8, rust: 0.25 });
      S.box(2.44, 2.44, 5.7, cm, [s * 1.33, yTop + 0.06 + 1.22, zc], null, { tex: 2 });
      // cadres d'extrémité du conteneur
      for (const e of [-1, 1]) S.add(bevelBox(2.5, 2.5, 0.12, 0.03), K.mech, [s * 1.33, yTop + 0.06 + 1.22, zc + e * 2.86]);
      // pièces de coin ISO, barres de verrouillage et poignées sur la face porte (+z)
      for (const e of [-1, 1]) for (const cx of [-1.13, 1.13]) for (const cyy of [0.14, 2.3]) S.add(bevelBox(0.18, 0.18, 0.18, 0.02), K.mech, [s * 1.33 + cx, yTop + 0.06 + cyy, zc + e * 2.88]);
      for (const bx of [-0.85, -0.35, 0.35, 0.85]) {
        S.add(new THREE.CylinderGeometry(0.025, 0.025, 2.3, 6), K.bare, [s * 1.33 + bx, yTop + 0.06 + 1.22, zc + 2.96]);
        S.add(bevelBox(0.05, 0.3, 0.05, 0.01), K.hazard, [s * 1.33 + bx + 0.07, yTop + 0.06 + 0.95, zc + 2.98], [0, 0, 0.3]);
      }
    }
    if (b === 2) for (const e of [-1, 1]) for (const x of [0.6, 2.1]) S.parts(dockingClamp({ size: 0.55 }), M, [x, yTop, zc + e * 2.2]);
  }
  // gaines techniques le long des flancs (sur le composite sombre), colliers tous les 2 m
  for (const s of [-1, 1]) {
    for (const [y, r] of [[3.05, 0.09], [2.8, 0.06]]) {
      const x = s * (5.0 + r + 0.02);
      S.add(rodBetween(new THREE.Vector3(x, y, -7.6), new THREE.Vector3(x, y, 14.4), r, 10), K.mech);
    }
    for (let z = -7; z <= 14; z += 2) S.add(bevelBox(0.16, 0.48, 0.12, 0.03), K.service, [s * 5.12, 2.93, z]);
  }
  // rails du berceau + poteaux aux nervures
  for (const s of [-1, 1]) S.add(bevelBox(0.3, 0.14, 18.4, 0.04), K.service, [s * 2.75, yTop + 0.07, 1.6]);
  for (const z of [-7.4, -1.4, 4.6, 10.6]) for (const s of [-1, 1]) {
    S.add(bevelBox(0.3, 1.5, 0.34, 0.05), K.service, [s * 2.85, yTop + 0.75, z]);
    S.add(bevelBox(0.32, 0.12, 0.36, 0.02), K.hazard, [s * 2.85, yTop + 1.56, z]);
  }

  // ---------------------------------------------------------------- nacelles + pylônes + tuyères
  for (const s of [-1, 1]) {
    const nx = s * 7.5, ny = 5.4;
    const nacSt = [
      { z: 1.55, w: 0.22, h: 0.22, x: nx, y: ny, n: 2.1, steps: 3 },
      { z: 2.4, w: 1.12, h: 1.08, x: nx, y: ny, n: 2.25, steps: 3 },
      { z: 3.0, w: 1.42, h: 1.38, x: nx, y: ny, n: 2.3, steps: 2 },
      { z: 3.6, w: 1.5, h: 1.45, x: nx, y: ny, n: 2.35, steps: 4 },
      { z: 10.6, w: 1.5, h: 1.45, x: nx, y: ny, n: 2.35, steps: 5 },
      { z: 12.6, w: 0.95, h: 0.92, x: nx, y: ny, n: 2.1 },
    ];
    const cowl = skinHull(nacSt.slice(0, 4), { radial: 40, cap0: true });
    const nac = skinHull(nacSt.slice(3), { radial: 40, cap1: true });
    S.add(cowl.geometry, K.hull);
    S.add(cowl.cap0, K.hullDark);
    S.add(nac.geometry, K.hull);
    S.add(nac.cap1, K.mech);
    // bande orange de livrée, radôme de capteur et prise de radiateur latérale
    S.add(cowl.band({ z: 3.05, width: 0.1, depth: 0.025 }), K.accent);
    S.add(new THREE.SphereGeometry(0.2, 14, 8), K.hullDark, [nx, ny, 1.62]);
    { const q = hullPose(cowl, 2.75, s > 0 ? 0.15 : RX - 0.15, 0, 0.0); S.parts(ventPanel(0.55, 0.35, 0.05), M, q.pos, q.rot); }
    // cerclages, panneau composite inférieur, trappes de maintenance
    S.add(nac.patch({ z0: 3.85, z1: 10.45, angle: RX / 2, height: 1.9, off: 0.004, segZ: 1, segS: 4 }), K.black);
    S.add(nac.raised({ z0: 4.0, z1: 10.3, angle: RX / 2, height: 1.7, depth: 0.12, segZ: 3, segS: 4 }), plateO);
    S.add(nac.raised({ z0: 4.2, z1: 10.1, angle: s > 0 ? 0.62 : RX - 0.62, height: 0.05, depth: 0.12, segZ: 2, segS: 1 }), K.accent);
    S.add(nac.patch({ z0: 3.7, z1: 10.9, a0: RX + 0.5, a1: 2 * RX - 0.5, off: 0.006, segZ: 12, segS: 8, metric: true }), K.hullDark);
    S.add(nac.raised({ z0: 5.0, z1: 6.6, angle: s > 0 ? 0.2 : RX - 0.2, height: 0.9, depth: 0.03, segZ: 2, segS: 3 }), K.hullDark);
    S.parts(ventPanel(0.9, 1.4, 0.07), M, [nx, ny + 1.42, 8.8]);
    // pylône (biseauté, carénage incliné) + radiateur
    const px = s * 6.05;
    S.add(bevelBox(2.4, 1.0, 7.2, 0.18), K.hull, [px, 5.7, 7.2]);
    S.add(bevelBox(2.2, 0.5, 7.0, 0.12), K.hullDark, [px, 5.0, 7.2]);
    S.parts(radiator({ len: 5.2, h: 0.42, n: 8, w: 1.2 }), M, [s * 5.6, 6.2, 7.4]);
    // tuyère principale
    // propulseur noyé : jupe gunmetal prolongeant la nacelle, tuyère courte en retrait, deux anneaux turquoise
    S.add(new THREE.CylinderGeometry(1.02, 0.98, 0.9, 32, 1, true).rotateX(Math.PI / 2), K.hullDark, [nx, ny, 12.95]);
    S.add(new THREE.TorusGeometry(1.0, 0.07, 5, 32), K.frame, [nx, ny, 13.4]);
    S.parts(bellNozzle({ rt: 0.45, re: 0.82, len: 0.75, wall: 0.05, seg: 28, rings: 4, mount: 0, bands: 0, gimbal: false }).filter((p) => p.role !== 'glow'), M, [nx, ny, 12.55]);
    S.add(new THREE.TorusGeometry(0.9, 0.04, 5, 32), teal, [nx, ny, 13.36], null, { cast: false });
    S.add(new THREE.TorusGeometry(0.5, 0.035, 4, 28), tealDim, [nx, ny, 12.9], null, { cast: false });
    // livrée nacelle
    decal(nac.patch({ z0: 7.6, z1: 11.1, angle: s > 0 ? 0.35 : RX - 0.35, height: 0.55, uv: rBlast.uv, readable: true, segZ: 6, segS: 2 }));
    // feux de position (bâbord rouge, tribord vert) en bout de nacelle
    S.parts(lightPod({ r: 0.08 }), M, [s * 9.0, ny, 4.2], [0, 0, -s * Math.PI / 2]);
    S.navLight([s * 9.14, ny, 4.2], s < 0 ? 0xff2010 : 0x20ff40, 0);
    // RCS
    S.parts(rcsBlock({ size: 0.42, dirs: ['+y', '-y', s > 0 ? '+x' : '-x'] }), M, [nx + s * 1.25, ny + 0.75, 11.2], [0, 0, -s * 0.5]);
  }
  // RCS aux quatre coins de la poutre
  for (const s of [-1, 1]) for (const z of [-7.0, 14.2]) S.parts(rcsBlock({ size: 0.46, dirs: ['+y', s > 0 ? '+x' : '-x', z < 0 ? '-z' : '+z'] }), M, [s * 4.46, 8.26, z], [0, 0, -s * Math.PI / 4]);

  // ---------------------------------------------------------------- antennes, feux, détails cabine
  S.parts(antenna({ type: 'dish', h: 1.1, r: 0.42, tilt: 0.7 }), M, [-1.4, 7.97, -11.2]);
  S.parts(antenna({ type: 'whip', h: 1.6 }), M, [1.6, 7.97, -12.6]);
  S.parts(antenna({ type: 'blade', h: 0.45 }), M, [0.3, 7.99, -13.6]);
  S.parts(antenna({ type: 'mast', h: 1.2 }), M, [3.4, 8.4, 14.0]);
  S.parts(lightPod({ r: 0.09 }), M, [0, 7.98, -10.6]);
  S.navLight([0, 8.17, -10.6], 0xff3018, 0.3);
  S.parts(lightPod({ r: 0.09 }), M, [0, 8.4, 15.0]);
  S.navLight([0, 8.6, 15.0], 0xffffff, 0.9);
  S.parts(lightPod({ r: 0.08 }), M, [0, 1.62, 2.0], [Math.PI, 0, 0]);
  S.navLight([0, 1.42, 2.0], 0xff3018, 0.75);
  // phares d'atterrissage sous le nez
  for (const s of [-1, 1]) {
    S.add(new THREE.CylinderGeometry(0.16, 0.2, 0.14, 16), K.mech, [s * 1.1, 2.06, -15.6]);
    S.add(new THREE.CircleGeometry(0.14, 16), K.lensWhite, [s * 1.1, 1.985, -15.6], [Math.PI / 2, 0, 0], { cast: false });
  }

  // ---------------------------------------------------------------- livrée (décalcomanies conformes)
  for (const s of [1, -1]) {
    const side = s > 0 ? 0 : RX;
    decal(sp.patch({ z0: -7.9, z1: 2.3, angle: side, shift: s * 2.05, height: 0.5, uv: rStripe.uv, readable: true, segZ: 8, segS: 2 }));
    decal(sp.patch({ z0: -6.6, z1: 1.9, angle: side, shift: s * 1.2, height: 0.9, uv: rReg.uv, readable: true, segZ: 6, segS: 2 }));
    decal(sp.patch({ z0: -6.6, z1: 0.4, angle: side, shift: s * 0.45, height: 0.34, uv: rOp.uv, readable: true, segZ: 6, segS: 2 }));
    decal(cab.patch({ z0: -14.9, z1: -12.3, angle: side, shift: s * -0.55, height: 1.5, uv: rCab.uv, readable: true, segZ: 8, segS: 4 }));
  }
  decal(cab.patch({ z0: -12.4, z1: -11.0, angle: RX / 2, height: 0.9, uv: rNo.uv, readable: true, up: [0, 0, -1], segZ: 3, segS: 3 }));
  // chevrons autour de l'ouverture de soute (face arrière plane)
  {
    const g = planeDecal(7.6, 0.36, rChev.uv); g.translate(0, 7.95, 15.53); decal(g);
    for (const s of [-1, 1]) { const v = planeDecal(5.6, 0.3, rChevV.uv); v.rotateZ(Math.PI / 2); v.translate(s * 3.95, 4.95, 15.53); decal(v); }
    const c = planeDecal(3.2, 0.42, rCharge.uv); c.translate(0, 6.9, -9.88); decal(c);
  }
  // cadre de l'ouverture
  S.add(bevelBox(8.1, 0.5, 0.3, 0.08), K.service, [0, 7.93, 15.4]);
  for (const s of [-1, 1]) S.add(bevelBox(0.5, 5.8, 0.3, 0.08), K.service, [s * 3.93, 5.0, 15.4]);

  // ---------------------------------------------------------------- soute : plancher, parois, plafond, éclairage
  const floorM = mats.metal(0x55595b, { rough: 0.65 });
  const wallM = mats.paint(0x6c716f, { kind: 'wide', uv: 3, grime: 0.7, scratch: 0.5, rust: 0.1 });
  S.box(iw * 2, 0.15, 25.5, floorM, [0, fy - 0.07, 2.75], null, { tex: 2 });
  for (const s of [-1, 1]) {
    S.box(0.15, cy - fy, 25.5, wallM, [s * iw, (fy + cy) / 2, 2.75], null, { tex: 3 });
    for (let z = -9; z < 15; z += 2) S.box(0.25, cy - fy, 0.2, K.mech, [s * (iw - 0.1), (fy + cy) / 2, z], null, { cast: false });
    S.box(0.1, 0.06, 23, K.hazard, [s * (iw - 0.2), fy + 1.0, 2.5], null, { cast: false });
  }
  S.box(iw * 2, 0.15, 25.5, wallM, [0, cy, 2.75]);
  for (let z = -8; z < 14; z += 4) S.box(1.2, 0.05, 0.3, mats.emissive(0xfff2dd, 3.5), [0, cy - 0.1, z], null, { cast: false });
  S.box(iw * 2, cy - fy, 0.2, wallM, [0, (fy + cy) / 2, -10]);
  // rampe arrière : tablier, longerons, charnière, vérins
  const rampLen = Math.hypot(fy, 5.2), ang = Math.atan2(fy, 5.2);
  S.box(iw * 2 - 0.2, 0.18, rampLen, mats.metal(0x5a5e60, { rough: 0.5 }), [0, fy / 2 + 0.02, 15.5 + 2.6], [ang, 0, 0], { tex: 2 });
  S.add(new THREE.CylinderGeometry(0.16, 0.16, iw * 2 - 0.3, 16), K.mech, [0, fy - 0.05, 15.5], [0, 0, Math.PI / 2]);
  for (const s of [-1, 1]) {
    S.box(0.16, 0.3, rampLen, K.hazard, [s * (iw - 0.15), fy / 2 + 0.2, 15.5 + 2.6], [ang, 0, 0], { cast: false });
    const xa = s * (iw - 0.15), A = new THREE.Vector3(xa, fy + 0.3, 14.8), Bp = new THREE.Vector3(xa, 2.05, 16.4);
    S.add(rodBetween(A, A.clone().lerp(Bp, 0.62), 0.1, 12), K.mech);
    S.add(rodBetween(A.clone().lerp(Bp, 0.5), Bp, 0.055, 10), K.chrome);
    S.add(bevelBox(0.16, 0.2, 0.3, 0.03), K.mech, [xa, fy + 0.12, 14.8]);
    // câbles de retenue (linteau → bout de rampe)
    S.add(rodBetween(new THREE.Vector3(s * (iw - 0.3), 7.45, 15.35), new THREE.Vector3(s * (iw - 0.3), 0.22, 20.55), 0.015, 5), K.mech);
  }
  // train d'atterrissage
  const chock = mats.plastic(0xd4a017, 0.6);
  for (const s of [-1, 1]) {
    for (const [x, z, h, br] of [[3.4, -12.0, 1.95, '+z'], [3.8, 10.0, 1.65, '-z']]) {
      S.parts(landingStrut({ h, r: 0.3, pad: 1.7, brace: br }), M, [s * x, 0, z]);
      // contrefiche doublée, plafond de puits noir, trappes ouvertes
      const bs = br === '-z' ? -1 : 1, by = h - 0.05;
      for (const k of [-1, 1]) S.add(rodBetween(new THREE.Vector3(s * x + k * 0.32, h * 0.95, z + bs * h * 0.5), new THREE.Vector3(s * x + k * 0.12, h * 0.45, z), 0.075, 8), K.mech);
      S.add(bevelBox(1.5, 0.05, 1.8, 0.02), K.black, [s * x, by + 0.03, z]);
      for (const k of [-1, 1]) S.add(bevelBox(0.05, 0.9, 1.7, 0.015), K.hullDark, [s * x + k * 0.8, by - 0.45, z], [0, 0, k * 0.12]);
      S.box(0.25, 0.2, 0.3, chock, [s * x + 0.95, 0.1, z]);
      S.box(0.25, 0.2, 0.3, chock, [s * x - 0.95, 0.1, z]);
    }
  }
  S.engines = NZ; // S.engines.setThrust(0..1) : lueur des tuyères (veille par défaut)

  // collisions
  // ventre : arrêté au train avant (le nez relevé laisse passer) et aligné sur le bas visible des flancs (±4,55)
  S.cbox(9.1, fy, 27.5, [0, fy / 2, 1.75]);
  for (const s of [-1, 1]) S.cbox(0.8, 2.0, 1.2, [s * 3.4, 1.0, -12.0]);
  for (const s of [-1, 1]) S.cbox(0.4, cy - fy, 26, [s * (iw + 0.2), (fy + cy) / 2, 2.5]);
  for (const s of [-1, 1]) S.cbox(1.1, 6.8, 25.5, [s * 4.0, 5.0, 2.75]);
  for (const s of [-1, 1]) S.cbox(3.0, 2.9, 12.5, [s * 7.5, 5.4, 8.4]);
  S.cbox(iw * 2, 0.3, 26, [0, cy + 0.15, 2.5]);
  S.cbox(9.6, 3.0, 18.5, [0, 9.7, 1.6]);
  S.cbox(8.4, 6.6, 7.8, [0, 5.2, -13.4]);
  {
    const g = new THREE.PlaneGeometry(iw * 2 - 0.2, rampLen + 0.1).toNonIndexed(); g.rotateX(-Math.PI / 2);
    g.applyMatrix4(Builder.matrix([0, fy / 2 + 0.11, 15.5 + 2.6], [ang, 0, 0])); g.applyMatrix4(S.M); ctx.builder.addCollider(g);
    const f = new THREE.PlaneGeometry(iw * 2, 25).toNonIndexed(); f.rotateX(-Math.PI / 2);
    f.applyMatrix4(Builder.matrix([0, fy, 2.5])); f.applyMatrix4(S.M); ctx.builder.addCollider(f);
  }
  S.footprint(8.4, 16, 0, -0.5);
  if (ctx.quality.name !== 'low') {
    const l = new THREE.PointLight(0xfff0d8, 10, 14, 2);
    l.position.copy(S.local(0, 6.8, 8));
    ctx.scene.add(l);
  }
  S.cargo = { floorY: fy, rampTop: S.local(0, fy, 15.5), rampBottom: S.local(0, 0, 20.7), slots: [] };
  for (let z = 12; z >= -6; z -= 2.6) for (const x of [-1.6, 1.6]) S.cargo.slots.push(S.local(x, fy, z));
  return S;
}

// ---------------------------------------------------------------- aides communes (Faucon, Navette)

/**
 * Peau d'une coque skinHull posée par morceaux conformes (UV métriques) : bandes angulaires de matériaux
 * (ex. peinture au-dessus de la ceinture, composite dessous), percées de trous rectangulaires [z0,z1]×[a0,a1]
 * (angles polaires, π/2 = dessus, dans [-π/2, 3π/2]). o : { cuts (z de découpe), bands [{a0,a1,mat}],
 * holes [{z0,z1,a0,a1}], dz(z) (pas longitudinal), ds (pas le long du contour, 0.12) }
 */
function skinPieces(S, H, o) {
  const holes = o.holes ?? [];
  const cuts = [...new Set([...o.cuts, ...holes.flatMap((h) => [h.z0, h.z1])])].sort((a, b) => a - b);
  const arcLen = (z, a0, a1) => { const p0 = H.point(z, a0), p1 = H.point(z, a1); let d = p1.s - p0.s; if (d <= 0) d += p0.Lt; return d; };
  for (let i = 0; i < cuts.length - 1; i++) {
    const za = cuts[i], zb = cuts[i + 1], zm = (za + zb) / 2;
    const inH = holes.filter((h) => h.z0 <= za + 1e-6 && h.z1 >= zb - 1e-6);
    for (const b of o.bands) {
      let segs = [[b.a0, b.a1]];
      for (const h of inH) {
        segs = segs.flatMap(([u, v]) => {
          if (h.a1 <= u || h.a0 >= v) return [[u, v]];
          const r = [];
          if (h.a0 > u + 1e-4) r.push([u, h.a0]);
          if (h.a1 < v - 1e-4) r.push([h.a1, v]);
          return r;
        });
      }
      for (const [u, v] of segs) {
        const len = Math.max(arcLen(za, u, v), arcLen(zb, u, v), arcLen(zm, u, v));
        const segS = Math.max(2, Math.ceil(len / (b.ds ?? o.ds ?? 0.12)));
        const segZ = Math.max(1, Math.ceil((zb - za) / (o.dz ? o.dz(za) : 0.5)));
        S.add(H.patch({ z0: za, z1: zb, a0: u, a1: v, off: 0, segZ, segS, metric: true }), b.mat);
      }
    }
  }
}

/** position + rotation (euler) d'une pièce posée sur la coque à (z, angle), axe +Y le long de la normale */
function hullPose(H, z, a, dsh = 0, lift = 0) {
  const q = H.point(z, a, dsh);
  const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), q.n));
  return { pos: q.p.clone().addScaledVector(q.n, lift).toArray(), rot: [e.x, e.y, e.z], n: q.n, p: q.p };
}

/** oriente une décalcomanie plane (plan XY, face +Z) : X → u, Y → v, Z → u × v, centrée en c */
function orientDecal(g, u, v, c) {
  const n = new THREE.Vector3().crossVectors(u, v).normalize();
  g.applyMatrix4(new THREE.Matrix4().makeBasis(u.clone().normalize(), v.clone().normalize(), n).setPosition(c));
  return g;
}

/** collision : géométrie (repère du vaisseau) ajoutée telle quelle au lot de collisions */
function shipCollide(S, g) {
  const c = g.index ? g.toNonIndexed() : g.clone();
  c.applyMatrix4(S.M);
  S.CB.addCollider(c);
}

// =============================================================================== aides locales (Faucon, Navette)

const TAU = Math.PI * 2;

/** dessin de région avec usure locale : amount = 0 garde les petits marquages nets (textes réglementaires) */
function worn(amount, draw) {
  return (d) => {
    draw(d);
    if (amount > 0) { const c = d.ctx.canvas; d.wear(amount * Math.min(1.5, (c.width * c.height) / 60000 + 0.2)); }
  };
}

/** traces d'usage (suie, coulures) dessinées dans l'atlas de livrée : ni matériau ni appel de rendu en plus */
function grimeRegions(L) {
  const hash = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  // tache radiale : suie autour d'une tuyère ou d'un orifice
  const blot = L.region(0.9, 0.9, (d) => {
    const c = d.ctx, r = 0.45 * d.px;
    const g = c.createRadialGradient(r, r, r * 0.05, r, r, r);
    g.addColorStop(0, 'rgba(12,11,10,0.92)'); g.addColorStop(0.4, 'rgba(16,14,12,0.62)'); g.addColorStop(0.72, 'rgba(22,20,18,0.22)'); g.addColorStop(1, 'rgba(24,22,20,0)');
    c.fillStyle = g; c.fillRect(0, 0, 2 * r, 2 * r);
  });
  // coulure (sous un RCS, une grille) : dense en haut, filets qui s'estompent vers le bas (patch « readable »)
  const streak = L.region(0.5, 1.0, (d) => {
    const c = d.ctx, k = d.px, w = 0.5 * k, h = 1.0 * k;
    const g = c.createRadialGradient(w / 2, 0, 0, w / 2, 0, w * 0.62);
    g.addColorStop(0, 'rgba(14,12,10,0.85)'); g.addColorStop(1, 'rgba(14,12,10,0)');
    c.fillStyle = g; c.fillRect(0, 0, w, h * 0.45);
    for (let i = 0; i < 16; i++) {
      const x = w * (0.18 + 0.64 * hash(i)), len = h * (0.3 + 0.65 * hash(i + 40)), lw = k * (0.006 + 0.018 * hash(i + 80));
      const lg = c.createLinearGradient(0, 0, 0, len);
      lg.addColorStop(0, `rgba(16,14,12,${(0.3 + 0.4 * hash(i + 9)).toFixed(2)})`); lg.addColorStop(1, 'rgba(16,14,12,0)');
      c.fillStyle = lg; c.fillRect(x - lw / 2, 0, lw, len);
    }
  });
  // rampe : nulle à gauche, dense à droite (bout de nacelle, u = z croissant vers l'arrière, patch non « readable »)
  const ramp = L.region(1.0, 0.6, (d) => {
    const c = d.ctx, k = d.px, w = 1.0 * k, h = 0.6 * k;
    const g = c.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, 'rgba(18,16,14,0)'); g.addColorStop(0.5, 'rgba(18,16,14,0.3)'); g.addColorStop(1, 'rgba(12,11,10,0.85)');
    c.fillStyle = g; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 26; i++) {
      const y = h * hash(i + 200), x0 = w * (0.25 + 0.45 * hash(i + 300));
      c.fillStyle = `rgba(10,9,8,${(0.12 + 0.2 * hash(i + 400)).toFixed(2)})`; c.fillRect(x0, y, w - x0, Math.max(1, k * 0.01));
    }
  });
  // couronne : suie autour d'un trou de tuyère (le centre, masqué par la tuyère, reste vide)
  const ring = L.region(0.9, 0.9, (d) => {
    const c = d.ctx, r = 0.45 * d.px;
    const g = c.createRadialGradient(r, r, 0, r, r, r);
    g.addColorStop(0, 'rgba(12,11,10,0)'); g.addColorStop(0.5, 'rgba(12,11,10,0.9)'); g.addColorStop(0.74, 'rgba(16,14,12,0.5)'); g.addColorStop(1, 'rgba(22,20,18,0)');
    c.fillStyle = g; c.fillRect(0, 0, 2 * r, 2 * r);
  });
  return { blot, streak, ramp, ring };
}

/** double face par duplication inversée (pièces de révolution vues des deux côtés, sans DoubleSide) */
function twoSided(g) {
  const a = g.index ? g.toNonIndexed() : g;
  const b = a.clone();
  flipFaces(b);
  a.computeVertexNormals();
  return mergeGeometries([a, b], false);
}

/** bouchon plat d'une coque à z (dernière station) percé de trous ronds [{ x, y, r }], face +Z */
function capWithHoles(H, z, holes) {
  const inf = H.info(z);
  const shape = new THREE.Shape(inf.pts.map(([x, y]) => new THREE.Vector2(inf.cx + x, inf.cy + y)));
  for (const h of holes) { const p = new THREE.Path(); p.absarc(h.x, h.y, h.r, 0, TAU, true); shape.holes.push(p); }
  const g = new THREE.ShapeGeometry(shape, 24);
  g.translate(0, 0, z);
  return g;
}

/** quad de collision (4 coins, repère du vaisseau) */
function quadGeo(a, b, c, d) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c, ...a, ...c, ...d], 3));
  return g;
}

// =============================================================================== aides locales (Faucon « haute techno »)
// Vague 3 « formes neuves, finition propre » : coque gunmetal en coin facetté, panneaux céramique AFFLEURANTS
// (relief ≤ 1,2 cm, joints fins de 1 cm), liserés orange sur les arêtes d'attaque, tuyères à volets d'avant la
// refonte. Helpers au niveau du module (aucune fermeture conservée après la construction).

/** angle polaire interpolé de (z0, a0) à (z1, a1), borné : bord de plaque oblique (fonction temporaire de z) */
function slopeA(z0, a0, z1, a1) { return (z) => a0 + (a1 - a0) * Math.min(1, Math.max(0, (z - z0) / (z1 - z0))); }
/** angle constant ou fonction de z, évalué à z */
const angAt = (a, z) => (typeof a === 'function' ? a(z) : a);
/** symétrique bâbord ↔ tribord d'une plage d'angles [a0, a1] (constantes ou fonctions) → [π − a1, π − a0] */
function mirrorRange(a0, a1) {
  return [typeof a1 === 'function' ? (z) => Math.PI - a1(z) : Math.PI - a1, typeof a0 === 'function' ? (z) => Math.PI - a0(z) : Math.PI - a0];
}
/** rayon équivalent de la section à z (conversion approchée mètres → angle polaire) */
const hullRad = (H, z) => Math.max(0.1, H.info(z).Lt / TAU);

/** plage {z0, z1, a0, a1} rentrée de d mètres (d < 0 : élargie) */
function insetSpec(H, o, d) {
  const A0 = o.a0, A1 = o.a1;
  return {
    z0: o.z0 + d, z1: o.z1 - d,
    a0: (z) => angAt(A0, z) + d / hullRad(H, z),
    a1: (z) => angAt(A1, z) - d / hullRad(H, z),
  };
}

/** flancs biseautés entre le contour du pied (bot) et celui du dessus (top) de deux grilles patch identiques */
function loopWalls(bot, top, segZ, segS) {
  const cs = segS + 1, ids = [];
  for (let i = 0; i < segS; i++) ids.push(i);
  for (let j = 0; j < segZ; j++) ids.push(j * cs + segS);
  for (let i = segS; i > 0; i--) ids.push(segZ * cs + i);
  for (let j = segZ; j > 0; j--) ids.push(j * cs);
  ids.push(0);
  const bp = bot.attributes.position, tp = top.attributes.position, pos = [];
  const c = new THREE.Vector3();
  for (let i = 0; i < tp.count; i++) c.x += tp.getX(i) / tp.count, c.y += tp.getY(i) / tp.count, c.z += tp.getZ(i) / tp.count;
  const v = (a, k) => new THREE.Vector3().fromBufferAttribute(a, k);
  let sum = 0;
  for (let k = 0; k < ids.length - 1; k++) {
    const A0 = v(bp, ids[k]), B0 = v(bp, ids[k + 1]), A1 = v(tp, ids[k]), B1 = v(tp, ids[k + 1]);
    for (const [p, q, r] of [[A0, B0, B1], [A0, B1, A1]]) {
      const n = new THREE.Vector3().crossVectors(q.clone().sub(p), r.clone().sub(p));
      sum += n.dot(p.clone().add(q).add(r).multiplyScalar(1 / 3).sub(c));
      pos.push(p.x, p.y, p.z, q.x, q.y, q.z, r.x, r.y, r.z);
    }
  }
  if (sum < 0) for (let i = 0; i < pos.length; i += 9) for (let k = 0; k < 3; k++) { const t = pos[i + 3 + k]; pos[i + 3 + k] = pos[i + 6 + k]; pos[i + 6 + k] = t; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return projUV(g, 1);
}

/**
 * Panneau affleurant (« carrosserie », vague 3) conforme à une coque skinHull : dessus à `rise` (1,2 cm) de la peau,
 * flancs droits plongeant sous la peau (aucun jour à la base), joint sombre fin (`gap`, 1 cm) autour. Échantillonnage
 * fin en travers (≈ 6 cm) : les arêtes vives de la coque ne percent pas le panneau.
 * o : { z0, z1, a0, a1 (constantes ou fonctions de z), rise (0.012), gap (0.01), ds (0.06), segZ, segS }
 * Renvoie { panel, joint } (géométries, sans ombre portée : le relief est trop faible pour en projeter une).
 */
function flushPanel(H, o) {
  const rise = o.rise ?? 0.012, gap = o.gap ?? 0.01, zm = (o.z0 + o.z1) / 2;
  const arc = (angAt(o.a1, zm) - angAt(o.a0, zm)) * hullRad(H, zm);
  const segZ = o.segZ ?? Math.max(2, Math.ceil((o.z1 - o.z0) / 0.4)), segS = o.segS ?? Math.max(2, Math.ceil(arc / (o.ds ?? 0.06)));
  const panel = noShadow(H.raised({ ...insetSpec(H, o, 0), depth: rise + 0.02, base: -0.02, segZ, segS }));
  const joint = noShadow(H.patch({ ...insetSpec(H, o, -gap), off: 0.003, segZ, segS: Math.max(2, Math.ceil(segS / 2)) }));
  return { panel, joint };
}

/** dalle plane chanfreinée : polygone convexe [(x, z)…] extrudé vers +Y sur l'épaisseur th (aile, dérive) */
function slab(pts, th, b = 0.015) {
  const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.002, th - 2 * b), bevelEnabled: b > 0, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 1, curveSegments: 1 });
  g.rotateX(-Math.PI / 2); // extrusion +Z → +Y ; y de la forme → z
  g.translate(0, b, 0);
  const ng = g.index ? g.toNonIndexed() : g; ng.computeVertexNormals();
  return projUV(ng, 1);
}

/** barre fine de A à B (liseré d'arête d'attaque), section w × h, « haut » de la section selon up */
function edgeBar(A, B, w, h, up = new THREE.Vector3(0, 1, 0)) {
  const d = B.clone().sub(A), L = d.length();
  const zA = d.normalize(), xA = new THREE.Vector3().crossVectors(up, zA).normalize(), yA = new THREE.Vector3().crossVectors(zA, xA);
  const g = new THREE.BoxGeometry(w, h, L);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(xA, yA, zA).setPosition(A.clone().add(B).multiplyScalar(0.5)));
  return noShadow(projUV(g.toNonIndexed(), 1));
}

/**
 * Tuyère convergente-divergente à volets (turboréacteur, version d'avant la refonte v54) : axe +Z, départ en z = 0.
 * o : { n (16 volets), r0 (rayon d'entrée), r1 (rayon de sortie), len, rt (col) } ; rôles de nozzleMaterials
 * (outer, inner, lip, glow, mech, chrome) pour que setThrust pilote toujours la lueur.
 */
function petalNozzle(o = {}) {
  const n = o.n ?? 16, r0 = o.r0 ?? 0.4, r1 = o.r1 ?? 0.34, L = o.len ?? 0.75, rt = o.rt ?? 0.24, parts = [];
  const tilt = Math.atan2(r0 - r1, L), pl = Math.hypot(L, r0 - r1);
  const petals = [];
  for (let k = 0; k < n; k++) {
    const a = (k / n) * TAU, rr = k % 2 ? 0.013 : 0; // volets primaires / secondaires en recouvrement
    const w0 = ((TAU * (r0 + rr)) / n) * 1.1, w1 = ((TAU * (r1 + rr)) / n) * 1.1;
    const g = new THREE.BoxGeometry(1, 0.016, pl);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const t = p.getZ(i) / pl + 0.5; p.setX(i, p.getX(i) * (w0 + (w1 - w0) * t)); p.setZ(i, t * pl); }
    g.rotateX(tilt); g.translate(0, r0 + rr, 0); g.rotateZ(a);
    const ng = g.toNonIndexed(); ng.computeVertexNormals();
    petals.push(ng);
  }
  parts.push({ geo: projUV(mergeGeometries(petals, false), 1), role: 'outer' });
  // paroi interne : sortie → col (v = 1 au col, là où l'émissif est maximal)
  const inner = [new THREE.Vector2(r1 - 0.022, L), new THREE.Vector2(rt + 0.05, L * 0.55), new THREE.Vector2(rt, L * 0.18)];
  parts.push({ geo: new THREE.LatheGeometry(inner, 32).rotateX(Math.PI / 2), role: 'inner' });
  const lip = new THREE.RingGeometry(r1 - 0.026, r1 + 0.012, 32); lip.translate(0, 0, L);
  parts.push({ geo: lip, role: 'lip' });
  const disc = new THREE.CircleGeometry(rt * 1.02, 24); disc.translate(0, 0, L * 0.18);
  parts.push({ geo: disc, role: 'glow' });
  // cône de sortie de turbine (sombre) : la lueur ne se voit qu'en couronne, comme sur un vrai réacteur au repos
  const cone = new THREE.ConeGeometry(rt * 0.62, rt * 1.5, 20); cone.rotateX(Math.PI / 2); cone.translate(0, 0, L * 0.18 + rt * 0.75);
  parts.push({ geo: cone, role: 'mech' });
  // anneau de synchronisation et vérins d'ouverture des volets
  parts.push({ geo: new THREE.TorusGeometry(r0 + 0.035, 0.024, 6, 32).translate(0, 0, 0.05), role: 'mech' });
  for (let k = 0; k < n / 2; k++) {
    const a = ((k + 0.5) / (n / 2)) * TAU, ca = Math.cos(a), sa = Math.sin(a);
    const A = new THREE.Vector3(ca * (r0 + 0.06), sa * (r0 + 0.06), 0.02), B = new THREE.Vector3(ca * ((r0 + r1) / 2 + 0.035), sa * ((r0 + r1) / 2 + 0.035), L * 0.55);
    parts.push({ geo: rodBetween(A, A.clone().lerp(B, 0.58), 0.016, 6), role: 'mech' });
    parts.push({ geo: rodBetween(A.clone().lerp(B, 0.5), B, 0.009, 6), role: 'chrome' });
  }
  return parts;
}

/**
 * Bande dorsale d'une coque skinHull (angles π/2 ± dw), en pièces conformes fines, percée d'une ouverture
 * { z0, z1, half(z) } (demi-largeur angulaire) : complète exactement une coque `arc` [π/2 + dw, π/2 − dw] bâtie
 * sur les mêmes stations (Hlo) — les bords des pièces sont recalés sur les cordes des anneaux de Hlo (aucune fente).
 * Renvoie la liste des géométries.
 */
function dorsalStrip(H, Hlo, dw, hole) {
  const out = [], zs = Hlo.zs, lo = Math.PI / 2 - dw, hi = Math.PI / 2 + dw;
  const ringPt = (j, end) => { const r = Hlo.rings[j], q = end ? r[r.length - 1] : r[0]; return [q[0], q[1], zs[j]]; };
  // recale la colonne i d'une pièce [za, zb] ⊂ [zs[j], zs[j+1]] sur la corde de l'anneau j à j+1
  const snap = (g, segZ, segS, i, j, end, za, zb) => {
    const A = ringPt(j, end), B = ringPt(j + 1, end), p = g.attributes.position, L = zs[j + 1] - zs[j];
    for (let r = 0; r <= segZ; r++) {
      const z = za + ((zb - za) * r) / segZ, t = (z - zs[j]) / L;
      p.setXYZ(r * (segS + 1) + i, A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, z);
    }
  };
  for (let j = 0; j < zs.length - 1; j++) {
    const cuts = [zs[j], ...[hole.z0, hole.z1].filter((z) => z > zs[j] + 1e-4 && z < zs[j + 1] - 1e-4), zs[j + 1]];
    for (let k = 0; k < cuts.length - 1; k++) {
      const za = cuts[k], zb = cuts[k + 1], zm = (za + zb) / 2, open = zm > hole.z0 && zm < hole.z1;
      const segZ = Math.max(1, Math.ceil((zb - za) / (open ? 0.2 : 0.5)));
      const R = hullRad(H, zm);
      const pieces = open ? [[lo, (z) => Math.PI / 2 - hole.half(z), 'lo'], [(z) => Math.PI / 2 + hole.half(z), hi, 'hi']] : [[lo, hi, 'both']];
      for (const [a0, a1, side] of pieces) {
        const segS = Math.max(2, Math.ceil(((angAt(a1, zm) - angAt(a0, zm)) * R) / 0.07));
        const g = H.patch({ z0: za, z1: zb, a0, a1, off: 0, segZ, segS, metric: true });
        // bord π/2 − dw = dernier point de l'arc de Hlo ; bord π/2 + dw = premier point
        if (side !== 'hi') snap(g, segZ, segS, 0, j, true, za, zb);
        if (side !== 'lo') snap(g, segZ, segS, segS, j, false, za, zb);
        out.push(g);
      }
    }
  }
  return out;
}

/** liseré orange semi-émissif (peinture réfléchissante, lisible dans l'ombre : pas un néon) */
function faucTrimMaterial(mats) {
  const key = 'faucon_trim';
  if (mats.cache[key]) return mats.cache[key];
  const c = new THREE.Color(0xe0662a);
  return (mats.cache[key] = new THREE.MeshStandardMaterial({ color: c, roughness: 0.45, metalness: 0.1, emissive: c.clone(), emissiveIntensity: 0.6 }));
}

// =============================================================================== Faucon (chasseur)

function buildFaucon(ctx) {
  const pad = PADS.p4;
  const S = new ShipCtx(ctx, pad, 'faucon');
  const { mats } = ctx;
  const RX = Math.PI, V = (x, y, z) => new THREE.Vector3(x, y, z);
  // « haute techno », finition propre (vague 3) : peau gunmetal facettée, grands panneaux de céramique froide
  // affleurants à joints fins, liserés orange sur les arêtes d'attaque, verrière fumée d'un seul tenant (poste visible),
  // tuyères convergentes-divergentes à volets (celles d'avant la refonte)
  const K = kitMaterials(mats, { dark: 0x3a3f44, accent: 0xe0662a, wear: 0.7, key: 'faucon2' });
  const P = {
    cer: mats.paint(capAlbedo(0xb8bdbf, 0.6), { kind: 'smooth', uv: 1, grime: 0.3, scratch: 0.3, rust: 0, floor: 0.35, ns: 0.4 }),
    gun: mats.smooth(0x50575d, 0.38, 0.85, { grime: 0.4, scratch: 0.75, rust: 0, floor: 0.3 }),
    core: mats.smooth(0x3a3f44, 0.42, 0.8, { grime: 0.5, scratch: 0.6, rust: 0, floor: 0.3 }),
    recess: mats.smooth(0x15181b, 0.8, 0.3, { grime: 0.2, scratch: 0, rust: 0, floor: 0 }),
    trim: faucTrimMaterial(mats),
    vent: mats.emissive(0x4fe0d2, 0.9),
  };
  // tuyères d'avant la refonte : acier réfractaire, lueur blanc bleuté au col (rien à l'arrêt, setThrust)
  const NZ = nozzleMaterials(mats, { glow: 0xa8c8ff, idle: 0.0, key: 'faucon' });
  const M = { ...K, ...NZ, mech: K.mech, chrome: K.chrome };
  const ML = { ...K, service: P.gun, mech: K.mech }; // train, feux
  const TOP = 0.012; // dessus des panneaux affleurants (décalcomanies juste au-dessus)
  /** pose un panneau affleurant (céramique par défaut) et son joint fin */
  const panel = (Hh, o) => { const r = flushPanel(Hh, o); S.add(r.panel, o.mat ?? P.cer); S.add(r.joint, P.recess); };

  // ---------------------------------------------------------------- livrée sobre : petits marquages fonctionnels
  const L = new LiveryAtlas({ ppm: 64, accent: '#e0662a', wear: 0, seed: 3112 });
  const INK = '#2a2e33';
  const rNum = L.region(0.6, 0.3, (d) => d.text('31', 0.02, 0.04, 0.22, { color: INK, weight: 500, spacing: 0.02, fit: 0.56 }), { res: 2 });
  const rUnit = L.region(1.4, 0.1, (d) => d.text('ESC. DE SÛRETÉ 12 · HALDEN-7', 0.01, 0.02, 0.06, { color: INK, weight: 500, spacing: 0.08, fit: 1.36 }), { res: 3 });
  const rEject = L.region(0.8, 0.12, (d) => {
    const c = d.ctx, k = d.px;
    c.fillStyle = '#e0662a'; c.beginPath(); c.moveTo(0.01 * k, 0.1 * k); c.lineTo(0.11 * k, 0.1 * k); c.lineTo(0.06 * k, 0.015 * k); c.fill();
    d.text('ÉJECTION', 0.15, 0.025, 0.07, { color: INK, weight: 500, spacing: 0.08, fit: 0.62 });
  }, { res: 3 });
  const rTail = L.region(0.8, 0.2, (d) => d.text('FC-31', 0.02, 0.03, 0.15, { color: '#b8bdbf', weight: 500, spacing: 0.1, fit: 0.76 }), { res: 2 });
  const rWalk = L.region(0.9, 0.22, (d) => {
    d.rect(0, 0, 0.9, 0.012, '#e0662a'); d.rect(0, 0.208, 0.9, 0.012, '#e0662a');
    d.text('NE PAS MARCHER', 0.45, 0.07, 0.08, { color: INK, weight: 500, align: 'center', spacing: 0.1, fit: 0.86 });
  }, { res: 3 });
  const rFuel = L.region(0.7, 0.1, (d) => { d.rect(0, 0, 0.02, 0.1, '#e0662a'); d.text('H2 · RAVITAILLEMENT', 0.04, 0.025, 0.06, { color: '#c9ccc8', weight: 500, fit: 0.64 }); }, { res: 3 });
  const rBlast = L.region(0.9, 0.1, (d) => { d.rect(0, 0, 0.02, 0.1, '#e0662a'); d.text('SOUFFLE · 15 M', 0.04, 0.025, 0.06, { color: '#c9ccc8', weight: 500, fit: 0.84 }); }, { res: 3 });
  const rWeld = L.region(0.9, 0.18, (d) => d.text('INSP. 06/12 · RÉPARÉ', 0.02, 0.03, 0.12, { color: '#5a1a14', weight: 700, fit: 0.85 }), { res: 3 });
  const rFlag = L.region(0.4, 2.4, (d) => {
    const c = d.ctx, k = d.px;
    c.fillStyle = '#b0201a'; c.fillRect(0, 0, 0.4 * k, 2.4 * k);
    c.fillStyle = '#ece8de'; c.fillRect(0.03 * k, 0.03 * k, 0.34 * k, 0.04 * k); c.fillRect(0.03 * k, 2.33 * k, 0.34 * k, 0.04 * k);
    c.save(); c.translate(0.27 * k, 1.2 * k); c.rotate(-Math.PI / 2);
    c.font = `700 ${Math.round(0.2 * k)}px ${FONT}`; c.textAlign = 'center'; c.fillText('RETIRER AVANT VOL', 0, 0);
    c.restore();
  });
  L.build();
  const LM = L.material({ rough: 0.92, env: 0.3 });
  const decal = (geo) => S.add(geo, LM, [0, 0, 0], null, { cast: false, receive: true });

  // ---------------------------------------------------------------- fuselage : coin facetté (peau gunmetal)
  // sections trapézoïdales à grands chanfreins et arêtes vives (crease) : le nez est un coin plat, pas un tube
  const ST = [
    { z: -8.7, w: 0.05, tw: 0.03, h: 0.03, hb: 0.03, y: 2.04, c: 0.01, r: 0.004 },
    { z: -7.4, w: 0.46, tw: 0.24, h: 0.2, hb: 0.17, y: 2.08, c: 0.1, r: 0.015 },
    { z: -5.4, w: 0.84, tw: 0.44, h: 0.42, hb: 0.32, y: 2.16, c: 0.18, r: 0.02 },
    { z: -3.2, w: 1.06, tw: 0.56, h: 0.78, hb: 0.46, y: 2.24, c: 0.26, r: 0.02 },
    { z: -1.0, w: 1.14, tw: 0.64, h: 0.84, hb: 0.5, y: 2.3, c: 0.28, r: 0.02 },
    { z: 2.0, w: 1.1, tw: 0.64, h: 0.7, hb: 0.5, y: 2.36, c: 0.24, r: 0.02 },
    { z: 5.0, w: 0.96, tw: 0.56, h: 0.56, hb: 0.44, y: 2.4, c: 0.2, r: 0.02 },
    { z: 6.7, w: 0.8, tw: 0.46, h: 0.44, hb: 0.38, y: 2.42, c: 0.16, r: 0.02 },
  ];
  const H = skinHull(ST, { radial: 24, steps: 2, cap1: true, crease: 0.5 });
  shipCollide(S, H.patch({ z0: -8.7, z1: 6.7, a0: -RX / 2 + 1e-3, a1: 3 * RX / 2 - 1e-3, segZ: 18, segS: 14 }));

  // verrière en goutte : une facette du dos devient du verre fumé d'un seul tenant, sans montant ; le poste se devine dessous
  const CZ0 = -5.0, CZ1 = -1.55;
  const cw = (z) => { const t = Math.min(1, Math.max(0, (z - CZ0) / (CZ1 - CZ0))); return 0.03 + 0.5 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.62)), 0.75); };
  // peau : coque gunmetal hors bande dorsale (arc), bande dorsale en pièces conformes percée sous la verrière
  const DW = 0.68;
  const Hlo = skinHull(ST, { radial: 22, steps: 2, crease: 0.5, arc: [RX / 2 + DW, RX / 2 - DW] });
  S.add(Hlo.geometry, P.core, [0, 0, 0], null, { cast: true });
  for (const g of dorsalStrip(H, Hlo, DW, { z0: CZ0, z1: CZ1, half: cw })) S.add(g, P.core, [0, 0, 0], null, { cast: true });
  {
    // cuve du poste : bord = ouverture de la verrière, fond plat 55 cm plus bas, parois rentrées
    const cut = { z0: CZ0, z1: CZ1, a0: (z) => RX / 2 - cw(z), a1: (z) => RX / 2 + cw(z), segZ: 14, segS: 8 };
    const rim = H.patch({ ...cut, off: 0 });
    const floor = rim.clone(), fp = floor.attributes.position;
    for (let i = 0; i < fp.count; i++) fp.setXYZ(i, fp.getX(i) * 0.82, H.point(fp.getZ(i), RX / 2).p.y - 0.55, fp.getZ(i));
    floor.computeVertexNormals();
    const pit = ds(K.frame);
    S.add(projUV(floor.toNonIndexed(), 1), pit, [0, 0, 0], null, { cast: false });
    S.add(loopWalls(floor, rim, cut.segZ, cut.segS), pit, [0, 0, 0], null, { cast: false });
    // joint fin autour de la verrière (2,5 cm), verre fumé translucide
    for (const sd of [-1, 1]) S.add(H.patch({ z0: CZ0 - 0.025, z1: CZ1 + 0.025, a0: (z) => RX / 2 + sd * cw(z) - (sd < 0 ? 0.004 : 0.03), a1: (z) => RX / 2 + sd * cw(z) + (sd < 0 ? 0.03 : 0.004), off: 0.006, segZ: 14, segS: 1 }), P.recess, [0, 0, 0], null, { cast: false });
    for (const z of [CZ0, CZ1]) S.add(H.patch({ z0: z - (z < -3 ? 0.025 : -0.004), z1: z + (z < -3 ? 0.004 : 0.025), a0: RX / 2 - 0.06, a1: RX / 2 + 0.06, off: 0.006, segZ: 1, segS: 2 }), P.recess, [0, 0, 0], null, { cast: false });
    S.add(H.patch({ ...cut, off: 0.016, segZ: 14, segS: 10 }), K.glassClear, [0, 0, 0], null, { cast: false });
  }

  // ---------------------------------------------------------------- poste de pilotage (vu à travers la verrière) : siège, pupitre, écrans
  {
    const fy = (z) => H.point(z, RX / 2).p.y - 0.55; // fond de cuve
    const scr = mats.emissive(0x8fc4dc, 0.55);
    // siège incliné : assise, dossier, appui-tête, poignée d'éjection
    S.add(bevelBox(0.42, 0.08, 0.42, 0.02), K.frame, [0, fy(-2.6) + 0.12, -2.62]);
    S.add(bevelBox(0.42, 0.5, 0.08, 0.02), K.frame, [0, fy(-2.3) + 0.36, -2.3], [0.5, 0, 0]);
    S.add(bevelBox(0.26, 0.14, 0.09, 0.03), K.mech, [0, fy(-2.1) + 0.6, -2.14], [0.5, 0, 0]);
    S.add(bevelBox(0.12, 0.04, 0.05, 0.01), K.hazard, [0, fy(-2.9) + 0.18, -2.88]);
    // consoles latérales, manche
    for (const s of [-1, 1]) S.add(bevelBox(0.1, 0.12, 0.62, 0.02), K.frame, [s * 0.26, fy(-2.9) + 0.14, -2.95]);
    S.add(rodBetween(V(0, fy(-3.05) + 0.05, -3.05), V(0, fy(-3.1) + 0.3, -3.12), 0.014, 6), K.mech);
    // pupitre incliné face au pilote, deux écrans, auvent
    const cz = -3.72, cy = fy(cz) + 0.27, tilt = -0.55;
    S.add(bevelBox(0.6, 0.32, 0.1, 0.02), K.frame, [0, cy, cz], [tilt, 0, 0]);
    const n = V(0, -Math.sin(tilt), Math.cos(tilt));
    for (const x of [-0.15, 0.15]) {
      const g = new THREE.PlaneGeometry(0.22, 0.16); g.rotateX(tilt); g.translate(x + n.x * 0.052, cy + n.y * 0.052, cz + n.z * 0.052);
      S.add(g, scr, [0, 0, 0], null, { cast: false });
    }
    S.add(bevelBox(0.62, 0.04, 0.2, 0.015), K.frame, [0, cy + 0.2, cz - 0.1]);
  }

  // panneaux du fuselage (tribord, puis miroir bâbord) : peu de panneaux, grands, qui suivent les arêtes du coin ;
  // joint dorsal commun à π/2 ; bande gunmetal nue entre épaule et dos (évents à l'arrière)
  const ridge = RX / 2 - 0.006;
  const FP = [
    { z0: -7.95, z1: -5.12, a0: -0.2, a1: ridge, segZ: 8 },                                              // nez (joue + dos)
    { z0: -5.04, z1: -1.45, a0: -0.24, a1: (z) => RX / 2 - Math.max(0.09, cw(z) + 0.045), segZ: 10 },    // joue du poste
    { z0: -1.42, z1: 6.45, a0: slopeA(-1.42, 0.04, 6.45, 0.08), a1: slopeA(-1.42, 0.62, 6.45, 0.8) },   // épaule
    { z0: -1.42, z1: 6.45, a0: slopeA(-1.42, 0.94, 6.45, 1.18), a1: ridge },                            // dos
    { z0: -3.7, z1: 1.2, a0: -0.62, a1: -0.255, mat: P.gun },                                           // trappe basse (gunmetal)
  ];
  const WELD = { z: -3.2, a: RX + 0.4 }; // flanc bas bâbord : trappe gunmetal déposée, tôle neuve en apprêt
  for (const o of FP) {
    panel(H, o);
    const [a0, a1] = mirrorRange(o.a0, o.a1);
    const z0 = o.mat === P.gun ? -2.45 : o.z0; // bâbord : la trappe basse avant est déposée (soudure)
    panel(H, { ...o, z0, a0, a1 });
  }
  // liserés d'arête d'attaque (nez, épaule) : bande peinte affleurante
  for (const s of [1, -1]) {
    const tr = (z0, z1, a0, a1) => { const [m0, m1] = s > 0 ? [a0, a1] : mirrorRange(a0, a1); S.add(H.patch({ z0, z1, a0: m0, a1: m1, off: TOP + 0.002, segZ: 1, segS: 10 }), P.trim, [0, 0, 0], null, { cast: false }); };
    tr(-7.93, -7.89, -0.18, 0.62);
    tr(-1.4, -1.36, 0.06, 0.6);
  }
  // baies d'évents de dissipation dans la bande gunmetal entre épaule et dos (greebles dans le creux seulement)
  for (const s of [1, -1]) {
    const lo = (z) => 0.62 + 0.18 * (z + 1.42) / 7.87 + 0.04, hi = (z) => 0.94 + 0.24 * (z + 1.42) / 7.87 - 0.04;
    const [m0, m1] = s > 0 ? [lo, hi] : mirrorRange(lo, hi);
    S.add(H.patch({ z0: 2.6, z1: 5.9, a0: m0, a1: m1, off: 0.004, segZ: 3, segS: 2 }), P.recess);
    for (let i = 0; i < 11; i++) {
      const z = 2.75 + i * 0.29;
      S.add(H.raised({ z0: z, z1: z + 0.05, a0: m0, a1: m1, depth: 0.012, base: -0.004, segZ: 1, segS: 2 }), P.gun);
    }
    const mid = (z) => (m0(z) + m1(z)) / 2;
    S.add(H.patch({ z0: 2.7, z1: 5.8, a0: (z) => mid(z) - 0.012, a1: (z) => mid(z) + 0.012, off: 0.006, segZ: 3, segS: 1 }), P.vent, [0, 0, 0], null, { cast: false });
  }

  // nez : capteur affleurant (verre fumé) et pointe gunmetal
  S.add(H.patch({ z0: -8.35, z1: -7.85, angle: -RX / 2, height: 0.22, off: 0.008, segZ: 2, segS: 2 }), K.glass, [0, 0, 0], null, { cast: false });
  S.add(rodBetween(V(0, 2.04, -8.65), V(0, 2.04, -9.05), 0.012, 6, 0.006), P.gun);

  // marquages fuselage (un seul numéro par flanc, près d'une arête de plaque)
  for (const s of [1, -1]) {
    const side = s > 0 ? 0.12 : RX - 0.12;
    decal(H.patch({ z0: -6.9, z1: -6.3, angle: side, shift: s * 0.02, height: 0.3, uv: rNum.uv, readable: true, off: TOP + 0.008, segZ: 2, segS: 1 }));
    decal(H.patch({ z0: -4.7, z1: -3.3, angle: side, shift: s * 0.0, height: 0.1, uv: rUnit.uv, readable: true, off: TOP + 0.008, segZ: 3, segS: 1 }));
    decal(H.patch({ z0: -2.7, z1: -1.9, angle: s > 0 ? 0.5 : RX - 0.5, height: 0.12, uv: rEject.uv, readable: true, off: TOP + 0.008, segZ: 2, segS: 1 }));
  }

  // ---------------------------------------------------------------- nacelles propulsives : coins facettés, tuyères à volets
  const NX = 1.56, NY = 2.26, NZE = 6.9, nac = {};
  const NOZ = { n: 16, r0: 0.36, r1: 0.31, len: 0.72, rt: 0.22 }; // tuyère à volets (v54), ramenée à la section de la nacelle
  for (const s of [-1, 1]) {
    const nx = s * NX;
    const NS = [
      { z: -1.75, w: 0.3, tw: 0.2, h: 0.1, hb: 0.06, x: nx, y: NY - 0.06, c: 0.05, r: 0.01, steps: 2 },
      { z: -0.6, w: 0.52, tw: 0.38, h: 0.42, hb: 0.42, x: nx, y: NY, c: 0.16, r: 0.02, steps: 3 },
      { z: 4.2, w: 0.56, tw: 0.4, h: 0.46, hb: 0.44, x: nx, y: NY, c: 0.17, r: 0.02, steps: 2 },
      { z: NZE, w: 0.5, tw: 0.36, h: 0.42, hb: 0.4, x: nx, y: NY, c: 0.16, r: 0.02 },
    ];
    const N = skinHull(NS, { radial: 20, steps: 2, crease: 0.5 });
    nac[s] = N;
    S.add(N.geometry, P.core, [0, 0, 0], null, { cast: true });
    S.add(capWithHoles(N, NZE, [{ x: nx, y: NY, r: NOZ.r0 - 0.012 }]), P.gun);
    shipCollide(S, N.patch({ z0: -1.75, z1: NZE, a0: -RX / 2 + 1e-3, a1: 3 * RX / 2 - 1e-3, segZ: 8, segS: 12 }));
    // panneaux affleurants : grand panneau dorsal (du biseau avant à la baie d'évents), deux panneaux arrière de part
    // et d'autre de la baie, flanc céramique puis flanc arrière gunmetal (zone chaude, devant la tuyère)
    const NP = [
      { z0: -1.6, z1: 4.32, a0: 0.4, a1: RX - 0.4, segZ: 12 },
      { z0: 4.42, z1: 6.76, a0: 0.48, a1: 1.3 },
      { z0: 4.42, z1: 6.76, a0: 1.84, a1: RX - 0.48 },
      { z0: -0.35, z1: 3.36, a0: -0.26, a1: 0.32 },
      { z0: 3.42, z1: 6.76, a0: -0.26, a1: 0.32, mat: P.gun },
    ];
    for (const o of NP) {
      const flank = o.a1 < 0.5;
      const [a0, a1] = flank && s < 0 ? mirrorRange(o.a0, o.a1) : [o.a0, o.a1];
      panel(N, { ...o, a0, a1 });
    }
    // liserés d'arête d'attaque (biseau avant du dos, avant du flanc)
    S.add(N.patch({ z0: -1.58, z1: -1.54, a0: 0.42, a1: RX - 0.42, off: TOP + 0.002, segZ: 1, segS: 12 }), P.trim, [0, 0, 0], null, { cast: false });
    { const [f0, f1] = s < 0 ? mirrorRange(-0.24, 0.3) : [-0.24, 0.3]; S.add(N.patch({ z0: -0.33, z1: -0.29, a0: f0, a1: f1, off: TOP + 0.002, segZ: 1, segS: 8 }), P.trim, [0, 0, 0], null, { cast: false }); }
    // baie d'évents dorsale arrière : fond sombre, ailettes affleurantes, fente turquoise
    S.add(N.patch({ z0: 4.6, z1: 6.55, a0: 1.3, a1: 1.84, off: 0.004, segZ: 2, segS: 2 }), P.recess);
    for (let i = 0; i < 7; i++) S.add(N.raised({ z0: 4.72 + i * 0.26, z1: 4.77 + i * 0.26, a0: 1.32, a1: 1.82, depth: 0.012, base: -0.004, segZ: 1, segS: 2 }), P.gun);
    S.add(N.patch({ z0: 4.7, z1: 6.45, a0: RX / 2 - 0.02, a1: RX / 2 + 0.02, off: 0.006, segZ: 2, segS: 1 }), P.vent, [0, 0, 0], null, { cast: false });
    // tuyère convergente-divergente à volets (celle d'avant la refonte), à l'arrière de la nacelle en coin
    S.parts(petalNozzle(NOZ), M, [nx, NY, NZE - 0.01]);
    // marquage de souffle
    const out = s > 0 ? 0.05 : RX - 0.05;
    decal(N.patch({ z0: 4.9, z1: 5.8, angle: out, height: 0.1, uv: rBlast.uv, readable: true, off: TOP + 0.008, segZ: 2, segS: 1 }));
  }
  // retrait sombre à l'arrière du fuselage, fente de dissipation turquoise entre les nacelles
  S.add(H.cap1, P.gun);
  {
    const g = new THREE.PlaneGeometry(0.62, 0.04); g.translate(0, 2.3, 6.705);
    S.add(g, P.vent, [0, 0, 0], null, { cast: false });
    const f = new THREE.PlaneGeometry(0.7, 0.12); f.translate(0, 2.3, 6.702);
    S.add(f, P.recess, [0, 0, 0], null, { cast: false });
  }
  S.engines = NZ;
  S.thrusters = { main: [[-NX, NY, NZE + NOZ.len + 0.13], [NX, NY, NZE + NOZ.len + 0.13]] };

  // prise de ravitaillement (nacelle tribord, chanfrein bas extérieur) : trappe affleurante gunmetal
  const fuel = hullPose(nac[1], 4.6, -0.62, 0, 0.0);
  {
    S.add(nac[1].patch({ z0: 4.35, z1: 4.85, angle: -0.62, height: 0.3, off: 0.005, segZ: 1, segS: 1 }), P.recess);
    S.add(new THREE.CylinderGeometry(0.06, 0.07, 0.08, 10), K.hazard, fuel.pos, fuel.rot);
    decal(nac[1].patch({ z0: 3.6, z1: 4.3, angle: -0.62, height: 0.1, uv: rFuel.uv, readable: true, off: 0.012, segZ: 2, segS: 1 }));
  }
  // baie de maintenance ouverte (nacelle bâbord, chanfrein bas extérieur) : S.service.panel ; câbles de diagnostic
  const BAY = { z: 1.8, a: RX + 0.8 };
  {
    const N = nac[-1], a = BAY.a;
    S.add(N.patch({ z0: 1.15, z1: 2.45, angle: a, height: 0.44, off: 0.004, segZ: 2, segS: 2 }), P.recess);
    for (const [z, dd] of [[1.45, -0.08], [1.85, 0.07], [2.2, -0.04]]) {
      const q = hullPose(N, z, a, dd, 0.03);
      S.add(bevelBox(0.16, 0.08, 0.2, 0.02), K.mech, q.pos, q.rot);
    }
    // trappe déposée : rabattue vers le bas (pas de vérin apparent)
    const hp = N.point(1.8, a, 0.24).p;
    const dir = V(-0.3, -0.95, 0).normalize();
    S.add(bevelBox(0.04, 0.44, 1.3, 0.012), P.gun, hp.clone().addScaledVector(dir, 0.23).toArray(), [0, 0, Math.atan2(-dir.x, dir.y)]);
  }
  for (let k = 0; k < 5; k++) ctx.builder.cable(S.local(-1.95, 1.85 + k * 0.06, 1.4 + k * 0.2).toArray(), S.local(-2.8, 0.02, 0.6 + k * 0.5).toArray(), 0.15, 0.02, k % 2 ? mats.rubber() : mats.plastic(0x2a6fbd));
  // panneau déposé au sol (le mécanicien y travaille à genoux)
  const PANEL = { x: -3.2, z: 0.4, ry: 0.4 };
  S.add(bevelBox(1.3, 0.04, 0.5, 0.012), P.cer, [PANEL.x, 0.02, PANEL.z], [0, PANEL.ry, 0]);
  // zone de soudure : plaque basse déposée sur le flanc bâbord, tôle neuve en apprêt
  S.add(H.patch({ z0: WELD.z - 0.5, z1: WELD.z + 0.5, angle: WELD.a, height: 0.34, off: 0.012, segZ: 2, segS: 2, metric: true }), K.service);
  decal(H.patch({ z0: WELD.z - 1.4, z1: WELD.z - 0.6, angle: WELD.a, height: 0.16, uv: rWeld.uv, readable: true, segZ: 2, segS: 1 }));
  const torch = hullPose(H, WELD.z, WELD.a, 0, 0.03);

  // ---------------------------------------------------------------- ailes en flèche : peau gunmetal, panneau céramique affleurant, liseré d'attaque
  const WY = 2.16, WR = 1.95, WS = 4.35;
  const wp = wingPanel({ span: WS, root: [-0.7, 6.1, 0.12], tip: [4.5, 5.75, 0.035], le: 0.08, te: 0.06, under: 0.7 });
  const wTop = (x) => { const a = wp.at(x - WR); return WY + a.y + a.t; };
  const wSlope = Math.atan((0.035 - 0.12) / WS);
  // panneau de céramique affleurant sur l'extrados (bords parallèles au bord d'attaque) : 1,2 cm, joint fin de 1 cm
  const sx0 = WR + 0.2, sx1 = WR + 3.25, le = (x) => wp.at(x - WR).zle;
  const slabPts = [[sx0, le(sx0) + 0.55], [sx1, le(sx1) + 0.45], [sx1, 5.25], [sx0, 5.55]];
  for (const s of [-1, 1]) {
    const mir = (g) => { if (s < 0) { g.scale(-1, 1, 1); flipFaces(g); projUV(g, 1); } return g; };
    const g = wp.geometry.clone(); g.translate(WR, WY, 0);
    S.add(mir(g), P.gun, [0, 0, 0], null, { cast: true });
    const sl = slab(slabPts, 0.016, 0.003);
    sl.rotateZ(wSlope); sl.translate(0, wTop(WR) - 0.004 - WR * Math.sin(wSlope), 0);
    S.add(mir(noShadow(sl)), P.cer);
    // joint fin sous le panneau (élargi de 1 cm)
    const jp = slab([[sx0 - 0.01, slabPts[0][1] - 0.012], [sx1 + 0.01, slabPts[1][1] - 0.012], [sx1 + 0.01, 5.26], [sx0 - 0.01, 5.56]], 0.006, 0);
    jp.rotateZ(wSlope); jp.translate(0, wTop(WR) - 0.003 - WR * Math.sin(wSlope), 0);
    S.add(mir(noShadow(jp)), P.recess);
    // liserés : bord d'attaque de l'aile (bande fine), arête avant du panneau (peinte)
    const a0 = wp.at(0.05), a1 = wp.at(WS - 0.05);
    S.add(edgeBar(V(s * (WR + 0.05), WY + a0.y, a0.zle + 0.008), V(s * (WR + WS - 0.05), WY + a1.y, a1.zle + 0.008), 0.02, 0.012), P.trim);
    const yA = wTop(sx0) + 0.0125, yB = wTop(sx1) + 0.0125;
    S.add(edgeBar(V(s * (sx0 + 0.02), yA, slabPts[0][1] + 0.03), V(s * (sx1 - 0.02), yB, slabPts[1][1] + 0.03), 0.03, 0.002), P.trim);
    // zone « NE PAS MARCHER » : petit marquage sur la dalle, lisible depuis le bord de fuite
    { const xc = WR + 2.2, g2 = planeDecal(0.9, 0.22, rWalk.uv); g2.rotateX(-Math.PI / 2); g2.rotateZ(s * wSlope); g2.translate(s * xc, wTop(xc) + 0.014, 4.75); decal(g2); }
    // armement intégré : carénage facetté sous l'emplanture, bouche sombre en retrait, canon à peine saillant
    const gx = s * (WR + 1.15), gy = WY - 0.17;
    const pod = skinHull([
      { z: -0.55, w: 0.15, tw: 0.12, h: 0.09, hb: 0.1, x: gx, y: gy, c: 0.05, r: 0.01, steps: 1 },
      { z: 0.4, w: 0.17, tw: 0.15, h: 0.12, hb: 0.12, x: gx, y: gy, c: 0.06, r: 0.01, steps: 1 },
      { z: 3.6, w: 0.17, tw: 0.15, h: 0.12, hb: 0.12, x: gx, y: gy, c: 0.06, r: 0.01, steps: 1 },
      { z: 4.6, w: 0.06, tw: 0.06, h: 0.05, hb: 0.03, x: gx, y: gy + 0.05, c: 0.02, r: 0.01 },
    ], { radial: 14, cap0: true, smooth: false, crease: 0.5 });
    S.add(pod.geometry, P.gun, [0, 0, 0], null, { cast: true });
    S.add(pod.cap0, P.recess);
    panel(pod, { z0: -0.4, z1: 3.3, a0: -0.3, a1: RX + 0.3, segZ: 6 });
    S.add(new THREE.CylinderGeometry(0.045, 0.045, 0.2, 8), K.mech, [gx, gy, -0.6], [Math.PI / 2, 0, 0]);
    // obturateur de bouche et flamme « RETIRER AVANT VOL »
    S.add(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 10), K.accent, [gx, gy, -0.72], [Math.PI / 2, 0, 0]);
    { const f = planeDecal(0.06, 0.32, rFlag.uv); f.rotateY(s > 0 ? Math.PI / 2 : -Math.PI / 2); f.translate(gx + s * 0.065, gy - 0.2, -0.72); decal(f); }
    // saumon : feu de position (rouge bâbord, vert tribord)
    const tx = s * (WR + WS), ty = WY + wp.at(WS).y;
    S.parts(lightPod({ r: 0.05 }), ML, [tx + s * 0.02, ty, 4.9], [0, 0, -s * Math.PI / 2]);
    S.navLight([tx + s * 0.09, ty, 4.9], s < 0 ? 0xff3b30 : 0x3be07a, 0);
  }

  // ---------------------------------------------------------------- dérives jumelles très inclinées (gunmetal, liseré d'attaque)
  const FC = 0.42, FY = NY + 0.44;
  const fp = wingPanel({ span: 1.5, root: [3.7, 6.75, 0.06], tip: [5.95, 6.95, 0.025], le: 0.25, te: 0.08 });
  for (const s of [-1, 1]) {
    const Mf = new THREE.Matrix4().makeTranslation(s * NX, FY, 0).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2 - s * FC));
    const g = fp.geometry.clone(); g.applyMatrix4(Mf); projUV(g, 1);
    S.add(g, P.gun, [0, 0, 0], null, { cast: true });
    const r0 = fp.at(0.05), r1 = fp.at(1.48);
    S.add(edgeBar(V(0.05, 0, r0.zle + 0.01).applyMatrix4(Mf), V(1.48, 0, r1.zle + 0.01).applyMatrix4(Mf), 0.026, 0.026), P.trim);
    // immatriculation discrète sur la face extérieure
    const span = V(1, 0, 0).transformDirection(Mf), outN = V(0, -s, 0).transformDirection(Mf);
    const a = fp.at(0.75), c = V(0.75, -s * (a.t + 0.006), (a.zle + a.zte) / 2 + 0.15).applyMatrix4(Mf);
    const u = new THREE.Vector3().crossVectors(span, outN);
    decal(orientDecal(planeDecal(0.8, 0.2, rTail.uv), u, span, c));
    // pied de dérive : carénage gunmetal
    S.add(bevelBox(0.16, 0.1, 3.0, 0.04), P.gun, [s * (NX + 0.02), FY - 0.05, 5.3], [0, 0, -s * FC]);
  }
  // feu de queue (blanc), balise anticollision dans le joint dorsal, antennes affleurantes
  S.parts(lightPod({ r: 0.05 }), ML, [0, 2.3, 6.72], [Math.PI / 2, 0, 0]);
  S.navLight([0, 2.3, 6.84], 0xffffff, 0.9);
  const yTop = H.point(1.93, RX / 2).p.y;
  S.parts(lightPod({ r: 0.05 }), ML, [0, yTop - 0.01, 1.93]);
  S.navLight([0, yTop + 0.09, 1.93], 0xff3018, 0.4);
  S.parts(antenna({ type: 'blade', h: 0.22 }), M, [0, H.point(-1.6, -RX / 2).p.y + 0.01, -1.6], [Math.PI, 0, 0]);

  // ---------------------------------------------------------------- train d'atterrissage (trappes ouvertes)
  const belly = (h, z) => h.point(z, -RX / 2).p.y;
  const gears = [[0, -4.5, belly(H, -4.5), 0.1, 0.72, '+z'], [-NX, 2.5, belly(nac[-1], 2.5), 0.12, 0.8, '-z'], [NX, 2.5, belly(nac[1], 2.5), 0.12, 0.8, '-z']];
  for (const [x, z, by, r, padS, br] of gears) {
    S.parts(landingStrut({ h: by + 0.06, r, pad: padS, brace: br }), ML, [x, 0, z]);
    S.add(bevelBox(0.5, 0.04, 1.0, 0.015), P.recess, [x, by + 0.004, z]);
    for (const k of [-1, 1]) S.add(bevelBox(0.03, 0.5, 1.0, 0.01), P.gun, [x + k * 0.3, by - 0.26, z], [0, 0, k * 0.1]);
    for (const k of [-1, 1]) S.box(0.25, 0.2, 0.3, K.hazard, [x + k * (padS * 0.5 + 0.2), 0.1, z]);
  }

  // ---------------------------------------------------------------- collisions, empreinte, points de service
  S.cbox(4.3, 3.2, 11.9, [0, 1.6, 1.25]);
  S.cbox(0.7, 1.9, 0.9, [0, 0.95, -4.5]);
  S.cbox(12.6, 0.6, 5, [0, 2.15, 3.3]);
  S.footprint(2.3, 8, 0, 0);
  S.footprint(6.6, 2.5, 0, 3.5);
  const liftZ = WELD.z, liftX = -2.05;
  const torchY = torch.p.y + torch.n.y * 0.03;
  S.service = {
    panel: S.local(-2.45, 0, BAY.z), bay: S.local(...nac[-1].point(BAY.z, BAY.a).p.toArray()),
    panelGround: S.local(PANEL.x + 0.15, 0, PANEL.z + 0.62), panelPart: S.local(PANEL.x, 0.02, PANEL.z),
    weld: S.local(...torch.pos),
    weldLift: S.local(liftX, 0, liftZ), weldStand: S.local(liftX + 0.48, 0, liftZ), weldBoard: S.local(liftX, 0, liftZ + 1.75),
    weldHeight: Math.max(0.6, torchY - 1.25), // plateau : torche à hauteur de poitrine
    fuelPort: S.local(...fuel.p.toArray()), nose: S.local(0, 0, -8),
  };
  return S;
}

// =============================================================================== Navette ST-40

function buildNavette(ctx) {
  const pad = PADS.p5;
  const S = new ShipCtx(ctx, pad, 'navette');
  const { mats } = ctx;
  const RX = Math.PI, V = (x, y, z) => new THREE.Vector3(x, y, z);
  // charte DA « luxe épuré », finition propre (vague 3) : céramique chaude (85 %), ventre gunmetal, panneaux
  // affleurants à joints fins, un seul liseré orange, verre fumé, tuyères en cloche d'origine, bandeau ambre sur la porte
  const F = fleetMaterials(mats, { ceramic: FLEET.ceramicWarm, key: 'navette', warm: 0.55, wear: 0.7 });
  const K0 = kitMaterials(mats, { hull: 0xd6d5cd, dark: 0x3a3f43, accent: 0x1f4f7a, wear: 0.85 });
  const K = { ...K0, hull: F.ceramic, hullDark: F.gunmetal, accent: F.trim };
  const NZ = nozzleMaterials(mats, { glow: 0x9cc4ff, idle: 0.0, key: 'navette' });
  const M = { ...K, ...NZ, mech: K.mech, chrome: K.chrome };
  const winLit = mats.emissive(0xffd6a0, 1.1);
  const fy = 1.55; // seuil de porte (plancher cabine)
  const INK = '#3a3f44';

  // ---------------------------------------------------------------- livrée (régions déclarées d'abord)
  const L = new LiveryAtlas({ ppm: 44, accent: '#e0662a', wear: 0, seed: 4040 });
  const WA = 0.05; // compagnie soignée : usure à peine visible, jamais sur les petits textes
  // charte : marquages sobres et petits (pas de bande de livrée, un seul numéro par flanc, près d'une arête)
  const rBand = L.region(2.6, 0.14, (d) => d.text('LIGNE HALDEN · TERMINUS', 0.02, 0.025, 0.1, { color: INK, weight: 500, spacing: 0.14, fit: 2.56 }));
  const rNose = L.region(0.8, 0.2, worn(WA, (d) => d.text('ST-40', 0.02, 0.03, 0.16, { color: INK, weight: 500, spacing: 0.1, fit: 0.76 })));
  const rDoor = L.region(1.5, 0.2, (d) => d.text('PORTE 1 · PASSAGERS', 0.02, 0.03, 0.15, { color: INK, weight: 700, fit: 1.45 }));
  const rExit = L.region(1.3, 0.2, (d) => d.text('ISSUE DE SECOURS', 0.02, 0.03, 0.15, { color: '#a02418', weight: 700, fit: 1.25 }));
  const rBag = L.region(1.5, 0.2, (d) => d.text('SOUTE À BAGAGES', 0.02, 0.03, 0.15, { color: '#e8e6dc', weight: 700, fit: 1.45 }));
  const rOp = L.region(2.0, 0.16, (d) => d.text('HALDEN TRANSIT · 40 PLACES · HT-0440', 0.02, 0.03, 0.1, { color: '#3a3e42', weight: 500, spacing: 0.08, fit: 1.96 }));
  const rFin = L.region(2.2, 1.05, worn(WA, (d) => d.text('HT-0440', 0.9, 0.7, 0.13, { color: INK, weight: 500, spacing: 0.1, fit: 1.2 })));
  const rTop = L.region(1.6, 0.4, worn(WA, (d) => d.text('ST-40', 0.05, 0.06, 0.3, { color: INK, weight: 500, spacing: 0.1, fit: 1.5 })));
  const rBlast = L.region(1.6, 0.3, (d) => { d.chevrons(0, 0, 1.6, 0.08, { pitch: 0.07 }); d.text('DANGER · SOUFFLE', 0.02, 0.1, 0.15, { color: INK, weight: 700, fit: 1.55 }); });
  const rStep = L.region(1.0, 0.16, (d) => d.chevrons(0, 0, 1.0, 0.16, { pitch: 0.1 }));
  const rHatch = L.region(1.2, 0.3, (d) => { d.rect(0, 0, 1.2, 0.04, '#a02418'); d.rect(0, 0.26, 1.2, 0.04, '#a02418'); d.text('SORTIE · TIRER', 0.6, 0.07, 0.15, { color: '#a02418', weight: 700, align: 'center', fit: 1.1 }); });
  const rInfo = L.region(1.0, 0.7, (d) => {
    d.rect(0, 0, 1.0, 0.7, '#1b2a36'); d.rect(0, 0.58, 1.0, 0.12, '#3a3f44');
    d.text('BIENVENUE À BORD', 0.5, 0.6, 0.08, { color: '#e8e6dc', weight: 700, align: 'center', fit: 0.9 });
    d.text('LIGNE HALDEN · TERMINUS', 0.5, 0.42, 0.06, { color: '#c8d4dc', weight: 600, align: 'center', fit: 0.9 });
    d.text('RANGS 1-5 ▸ AVANT', 0.08, 0.24, 0.06, { color: '#e8e6dc', weight: 600, fit: 0.84 });
    d.text('RANGS 6-10 ▸ ARRIÈRE', 0.08, 0.1, 0.06, { color: '#e8e6dc', weight: 600, fit: 0.84 });
  });
  const G = grimeRegions(L);
  L.build();
  const LM = L.material();
  const decal = (geo) => S.add(geo, LM, [0, 0, 0], null, { cast: false, receive: true });

  // ---------------------------------------------------------------- fuselage (section bus : flancs droits, arêtes arrondies)
  // charte : coque en coin et facettée — sections à arêtes vives (grands chanfreins, rayon faible), nez en
  // ciseau bas et plat qui file vers l'avant, poupe relevée ; la section courante (porte, sas) garde ses cotes
  const B = { w: 2.45, tw: 2.0, h: 1.8, hb: 1.8, y: 2.95, c: 0.66, r: 0.07 };
  const ST = [
    { z: -10.6, w: 0.42, tw: 0.26, h: 0.05, hb: 0.08, y: 2.3, c: 0.03, r: 0.02 },
    { z: -10.25, w: 0.95, tw: 0.55, h: 0.18, hb: 0.28, y: 2.33, c: 0.12, r: 0.03 },
    { z: -9.5, w: 1.55, tw: 0.9, h: 0.45, hb: 0.55, y: 2.45, c: 0.3, r: 0.04 },
    { z: -8.55, w: 2.02, tw: 1.25, h: 0.82, hb: 1.0, y: 2.6, c: 0.45, r: 0.05 },
    { z: -7.4, w: 2.35, tw: 1.6, h: 1.2, hb: 1.45, y: 2.75, c: 0.58, r: 0.06 },
    { z: -6.4, w: 2.45, tw: 1.9, h: 1.52, hb: 1.7, y: 2.86, c: 0.64, r: 0.07 },
    { z: -5.6, ...B },
    { z: 5.4, ...B },
    { z: 7.6, w: 2.3, tw: 1.8, h: 1.65, hb: 1.45, y: 3.1, c: 0.6, r: 0.06 },
    { z: 9.6, w: 1.6, tw: 1.25, h: 1.28, hb: 0.86, y: 3.34, c: 0.42, r: 0.05 },
    { z: 10.4, w: 1.38, tw: 1.1, h: 0.64, hb: 0.64, y: 3.28, c: 0.3, r: 0.04 },
  ];
  const ZE = 10.4; // poupe : bouchon percé des deux tuyères
  const H = skinHull(ST, { radial: 8, steps: 2, cap0: true });
  const WAIST = 0.45;
  // angle polaire (flanc droit) du point de coque à la hauteur y
  const angAtY = (z, y) => { let lo = -RX / 2 + 0.01, hi = RX / 2 - 0.01; for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (H.point(z, m).p.y < y) lo = m; else hi = m; } return (lo + hi) / 2; };
  const DOOR = { z0: -3.65, z1: -2.35, a0: angAtY(-3.0, fy), a1: angAtY(-3.0, fy + 2.0) };
  skinPieces(S, H, {
    cuts: ST.map((t) => t.z), holes: [DOOR],
    bands: [
      { a0: -WAIST, a1: RX + WAIST, mat: K.hull },
      { a0: RX + WAIST, a1: 3 * RX / 2 - 1e-3, mat: K.hullDark, ds: 0.2 },
      { a0: -RX / 2 + 1e-3, a1: -WAIST, mat: K.hullDark, ds: 0.2 },
    ],
    dz: (z) => (z < -6.4 ? 0.25 : z < 5.4 ? 0.9 : 0.4), ds: 0.11,
  });
  shipCollide(S, skinHull(ST.map((t) => ({ ...t, steps: 2 })), { radial: 16, smooth: true }).geometry);
  // radôme de nez (composite) et joint cerclé
  S.add(H.cap0, K.hullDark);
  S.add(H.patch({ z0: ST[0].z, z1: ST[0].z + 0.12, a0: -RX / 2 + 1e-3, a1: 3 * RX / 2 - 1e-3, off: 0.012, segZ: 3, segS: 40, metric: true }), K.hullDark);
  S.add(H.band({ z: ST[0].z + 0.12, width: 0.04, depth: 0.006, segS: 56 }), F.recess);
  // charte : plus de nervures régulières ; ceinture = joint sombre en retrait + liseré orange unique et long
  S.add(H.band({ z: 9.3, width: 0.05, depth: 0.006, segS: 72 }), F.recess);
  for (const [a, up, spans] of [[RX + WAIST, -1, [[-8.0, 9.1]]], [-WAIST, 1, [[-8.0, -5.2], [-2.2, 9.1]]]]) {
    for (const [z0, z1] of spans) {
      S.add(H.strip({ z0, z1, angle: a, width: 0.06, depth: 0.004, base: 0, segZ: Math.ceil((z1 - z0) / 0.5) }), F.recess);
      S.add(hullTrim(H, { z0: z0 + 0.3, z1: z1 - 0.3, angle: a, shift: up * 0.07, width: 0.028, h: 0.005 }), F.trim, [0, 0, 0], null, { cast: false });
    }
  }

  // ---------------------------------------------------------------- poste de pilotage : pare-brise et vitrages latéraux
  // charte : une seule verrière fumée qui enveloppe le nez (facette de coque devenue verre), sans montant ;
  // joint sombre de 4 cm autour, un seul joint central en retrait ; bords en coin qui filent vers l'arrière
  {
    const CAN = { z0: -9.7, z1: -7.0, angle: RX / 2, s0: -1.75, s1: 1.75, cuts: [0.5, 0.5, 0.05, 0.05], taper: { lo: [0.75, 0], hi: [-0.75, 0] }, segZ: 10, segS: 28 };
    S.add(hullInlay(H, { ...CAN, off: 0.008, grow: 0.045 }), F.recess);
    S.add(hullInlay(H, { ...CAN, off: 0.013 }), F.glass, [0, 0, 0], null, { cast: false });
    S.add(H.strip({ z0: CAN.z0 + 0.25, z1: CAN.z1 - 0.05, angle: RX / 2, width: 0.045, depth: 0.012, base: 0.004, segZ: 6 }), F.recess);
  }

  // ---------------------------------------------------------------- vitrages de cabine, issues de secours
  // centre à 1,25 m au-dessus du plancher (yeux d'un passager assis)
  const WSH = -0.12;
  const EXIT_Z = 3.15;
  // charte : les hublots alignés deviennent un bandeau de verre fumé continu (lueur chaude de cabine derrière),
  // bouts en coin, joint sombre autour ; coupé par la porte (tribord) et par l'issue de secours
  const GB = { h: 0.56, c: 0.32 };
  for (const s of [1, -1]) {
    const a = s > 0 ? 0 : RX;
    const spans = s > 0 ? [[-1.9, EXIT_Z - 0.55], [EXIT_Z + 0.55, 5.7]] : [[-6.2, EXIT_Z - 0.55], [EXIT_Z + 0.55, 5.7]];
    for (const [z0, z1] of spans) {
      // coins coupés en parallélogramme : avant-bas et arrière-haut (miroir à bâbord, où s croît vers le bas)
      const cuts = s > 0 ? [GB.c, 0.04, 0.04, GB.c] : [0.04, GB.c, GB.c, 0.04];
      const band = { z0, z1, angle: a, shift: s * WSH, height: GB.h, cuts, segS: 3 };
      S.add(hullInlay(H, { ...band, off: 0.005, grow: 0.04 }), F.recess);
      S.add(hullInlay(H, { ...band, off: 0.012 }), F.glassWarm, [0, 0, 0], null, { cast: false });
    }
    // issue de secours : panneau en relief, hublot, poignée, marquage au-dessus
    S.add(H.raised({ z0: EXIT_Z - 0.45, z1: EXIT_Z + 0.45, angle: a, shift: s * -0.2, height: 1.35, depth: 0.018, segZ: 2, segS: 4 }), K.hull);
    S.add(hullInlay(H, { z0: EXIT_Z - 0.24, z1: EXIT_Z + 0.24, angle: a, shift: s * WSH, height: GB.h, cut: 0.08, segS: 2, off: 0.03 }), F.recess);
    S.add(hullInlay(H, { z0: EXIT_Z - 0.2, z1: EXIT_Z + 0.2, angle: a, shift: s * WSH, height: GB.h - 0.08, cut: 0.06, segS: 2, off: 0.036 }), F.glassWarm, [0, 0, 0], null, { cast: false });
    { const q = hullPose(H, EXIT_Z, a, s * -0.6, 0.03); S.add(bevelBox(0.22, 0.04, 0.08, 0.01), K.hazard, q.pos, q.rot); }
    decal(H.patch({ z0: EXIT_Z - 0.65, z1: EXIT_Z + 0.65, angle: a, shift: s * 0.6, height: 0.2, uv: rExit.uv, readable: true, segZ: 2, segS: 1 }));
    // panneaux affleurants (vague 3) : un seul niveau, 1,2 cm, joint fin de 1 cm ; un panneau avant (épaule),
    // un arrière en coin, découpés sur les lignes de la coque
    const sp = (lo, hi) => (s > 0 ? { s0: lo, s1: hi } : { s0: -hi, s1: -lo });
    const up = (cl, ch) => (s > 0 ? [cl[0], cl[1], ch[0], ch[1]] : [cl[1], cl[0], ch[1], ch[0]]);
    const GM = { plate: F.gunmetal, recess: F.recess, trim: F.trim };
    const FL = { t: 0.012, gap: 0.01, segZ: 6 };
    S.parts(hullArmorPlate(H, { ...FL, z0: -8.15, z1: -5.55, angle: a, ...sp(0.22, 1.2), cuts: up([0.7, 0.1], [0.1, 0.25]), segS: 6 }), F);
    S.parts(hullArmorPlate(H, { ...FL, z0: 5.25, z1: 8.1, angle: a, ...sp(0.22, 1.12), cuts: up([0.25, 0.1], [0.1, 0.8]),
      taper: s > 0 ? { hi: [0, -0.2] } : { lo: [0, 0.2] }, segS: 6 }), F);
    // jupes basses gunmetal affleurantes (avant en coin) : changement de ton sous la ceinture, plus de surépaisseur
    const skirts = s > 0 ? [[-8.3, -5.2], [-1.9, 8.7]] : [[-8.3, 0.2], [2.2, 8.7]];
    for (const [z0, z1] of skirts) {
      S.parts(hullArmorPlate(H, { ...FL, z0, z1, angle: a, ...sp(-1.95, -1.28),
        cuts: z0 < -8 ? up([0.15, 1.4], [0.1, 0.35]) : up([0.1, 0.35], [0.1, 0.35]), segS: 3, segZ: Math.ceil((z1 - z0) / 1.2) }), GM);
    }
    // marquages sobres : texte de ligne sous le bandeau vitré, numéro près de l'arête de la plaque avant
    decal(H.patch({ z0: -0.6, z1: 2.0, angle: a, shift: s * -0.58, height: 0.14, uv: rBand.uv, readable: true, segZ: 4, segS: 1 }));
    decal(H.patch({ z0: -6.75, z1: -5.95, angle: a, shift: s * 0.47, height: 0.2, uv: rNose.uv, readable: true, off: 0.02, segZ: 2, segS: 1 }));
    decal(H.patch({ z0: 5.65, z1: 7.65, angle: a, shift: s * 0.5, height: 0.16, uv: rOp.uv, readable: true, off: 0.02, segZ: 5, segS: 1 }));
    // trappes de service (composite) basses, RCS de nez et de poupe (avec leurs coulures)
    S.add(H.raised({ z0: -7.4, z1: -6.6, angle: a, shift: s * -1.0, height: 0.45, depth: 0.02, segZ: 2, segS: 2 }), K.hullDark);
    const a1 = s > 0 ? 0.62 : RX - 0.62, a2 = s > 0 ? 0.5 : RX - 0.5;
    const q1 = hullPose(H, -7.0, a1, 0, 0.1);
    S.parts(rcsBlock({ size: 0.24, dirs: ['+y', '-z', s > 0 ? '+x' : '-x'] }), M, q1.pos, q1.rot);
    decal(H.patch({ z0: -7.22, z1: -6.78, angle: a1, shift: s * -0.27, height: 0.42, uv: G.streak.uv, readable: true, off: 0.014, segZ: 2, segS: 2 }));
    const q2 = hullPose(H, 8.3, a2, 0, 0.1);
    S.parts(rcsBlock({ size: 0.3, dirs: ['+y', '+z', s > 0 ? '+x' : '-x'] }), M, q2.pos, q2.rot);
    decal(H.patch({ z0: 8.02, z1: 8.58, angle: a2, shift: s * -0.36, height: 0.6, uv: G.streak.uv, readable: true, off: 0.014, segZ: 2, segS: 2 }));
    decal(H.patch({ z0: 7.6, z1: 9.2, angle: a, shift: s * -0.25, height: 0.3, uv: rBlast.uv, readable: true, segZ: 3, segS: 1 }));
  }
  // soute à bagages (flanc gauche, sur le chanfrein bas) : porte claire, poignée, marquage sur la porte
  const BAG = RX + 0.62;
  S.add(H.raised({ z0: 0.4, z1: 2.0, angle: BAG, height: 0.5, depth: 0.025, segZ: 2, segS: 3 }), K.service);
  { const q = hullPose(H, 1.2, BAG, 0.13, 0.035); S.add(bevelBox(0.3, 0.04, 0.06, 0.01), K.mech, q.pos, q.rot); }
  decal(H.patch({ z0: 0.45, z1: 1.95, angle: BAG, shift: -0.1, height: 0.18, off: 0.03, uv: rBag.uv, readable: true, segZ: 2, segS: 1 }));

  // ---------------------------------------------------------------- porte passagers (bouchon coulissé vers l'avant) + sas
  const dz = (DOOR.z0 + DOOR.z1) / 2;
  // charte : encadrement = joint sombre affleurant (plus de cadre en saillie) ; bandeau ambre au-dessus de la porte
  for (const z of [DOOR.z0, DOOR.z1]) S.add(H.raised({ z0: z - 0.05, z1: z + 0.05, a0: DOOR.a0 - 0.03, a1: DOOR.a1 + 0.03, depth: 0.01, base: -0.004, segZ: 1, segS: 8 }), F.recess);
  for (const a of [DOOR.a0, DOOR.a1]) S.add(H.strip({ z0: DOOR.z0 - 0.05, z1: DOOR.z1 + 0.05, angle: a, width: 0.07, depth: 0.01, base: -0.004, segZ: 3 }), F.recess);
  S.add(hullTrim(H, { z0: DOOR.z0 + 0.05, z1: DOOR.z1 - 0.05, angle: DOOR.a1, shift: 0.12, width: 0.04, h: 0.006, seg: 3 }), F.signal, [0, 0, 0], null, { cast: false });
  decal(H.patch({ z0: DOOR.z0 - 0.1, z1: DOOR.z1 + 0.1, a0: DOOR.a1 + 0.05, a1: DOOR.a1 + 0.12, uv: rDoor.uv, readable: true, segZ: 3, segS: 1 }));
  // sas profond : joues et plafond clairs, plancher, rampe lumineuse au plafond, main courante, porte intérieure, panneau d'information
  const XB = 0.72, XO = 2.5, XM = (XB + XO) / 2, XL = XO - XB;
  for (const k of [-1, 1]) S.add(bevelBox(XL, 2.14, 0.05, 0.01), K.hull, [XM, fy + 1.04, dz + k * 0.66]);
  S.add(bevelBox(XL, 0.06, 1.36, 0.01), K.hull, [XM, fy + 2.06, dz]);
  S.add(bevelBox(XL + 0.03, 0.08, 1.36, 0.015), K.mech, [XM, fy - 0.04, dz]);
  S.add(bevelBox(0.12, 0.02, 1.3, 0.005), K.hazard, [2.45, fy + 0.01, dz]);
  S.add(bevelBox(1.2, 0.03, 0.1, 0.01), winLit, [XM - 0.1, fy + 2.02, dz], null, { cast: false });
  S.add(bevelBox(0.04, 2.1, 1.32, 0.01), K.service, [XB, fy + 1.03, dz]);
  S.add(bevelBox(0.05, 1.95, 0.9, 0.015), K.hull, [XB + 0.04, fy + 0.98, dz]);
  for (const k of [-1, 1]) S.add(bevelBox(0.07, 2.0, 0.06, 0.015), K.frame, [XB + 0.05, fy + 1.0, dz + k * 0.48]);
  S.add(bevelBox(0.07, 0.06, 1.02, 0.015), K.frame, [XB + 0.05, fy + 1.98, dz]);
  S.add(bevelBox(0.02, 0.3, 0.22, 0.006), winLit, [XB + 0.075, fy + 1.5, dz], null, { cast: false });
  S.add(bevelBox(0.04, 0.04, 0.2, 0.01), K.mech, [XB + 0.08, fy + 1.0, dz + 0.3]);
  {
    const zr = dz + 0.6;
    S.add(rodBetween(V(XB + 0.3, fy + 0.98, zr), V(XO - 0.25, fy + 0.98, zr), 0.018, 8), K.chrome);
    for (const x of [XB + 0.35, XO - 0.3]) S.add(rodBetween(V(x, fy + 0.98, zr), V(x, fy + 0.98, zr + 0.06), 0.012, 6), K.chrome);
    const gi = planeDecal(0.5, 0.35, rInfo.uv); gi.translate(XM - 0.15, fy + 1.45, dz - 0.632); decal(gi);
  }
  // battant (garé contre le flanc, en avant de l'ouverture) et bras d'articulation
  const sideX = (y, z) => H.point(z, angAtY(z, y)).p.x;
  const doorZ = DOOR.z0 - 0.73, doorX = sideX(fy + 1.0, doorZ) + 0.14;
  S.add(bevelBox(0.1, 1.98, 1.28, 0.03), K.hull, [doorX, fy + 1.0, doorZ]);
  S.add(bevelBox(0.02, 0.36, 0.26, 0.006), K.glass, [doorX + 0.055, fy + 1.55, doorZ], null, { cast: false });
  S.add(bevelBox(0.04, 0.05, 0.3, 0.01), K.mech, [doorX + 0.06, fy + 1.0, doorZ + 0.35]);
  for (const y of [fy + 0.45, fy + 1.55]) S.add(rodBetween(V(sideX(y, DOOR.z0) - 0.05, y, DOOR.z0 + 0.1), V(doorX - 0.04, y, doorZ + 0.45), 0.035, 8), K.mech);
  // escalier escamotable : 8 contremarches de 19 cm, giron 28 cm, palier, nez de marche jaunes, limons, rampes
  const sz = -3.0, RISE = 8, rh = fy / RISE, GO = 0.28, XLAND = 2.95;
  const nose = (x) => fy - ((x - XLAND) * rh) / GO; // ligne des nez de marche
  const sl = Math.atan2(rh, GO);
  S.add(bevelBox(XLAND - 2.42, 0.05, 1.14, 0.012), K.service, [(XLAND + 2.42) / 2, fy - 0.025, sz]);
  { const g = planeDecal(1.0, 0.16, rStep.uv); g.rotateX(-Math.PI / 2); g.rotateY(Math.PI / 2); g.translate(XLAND - 0.1, fy + 0.003, sz); decal(g); }
  for (let i = 1; i < RISE; i++) {
    const y = fy - i * rh, x1 = XLAND + i * GO;
    S.add(bevelBox(GO + 0.03, 0.045, 1.1, 0.01), K.service, [x1 - GO / 2 + 0.015, y - 0.0225, sz]);
    S.add(bevelBox(0.04, 0.02, 1.1, 0.005), K.hazard, [x1 - 0.005, y - 0.005, sz]);
  }
  const xs0 = XLAND - 0.12, xs1 = XLAND + ((fy - 0.16) * GO) / rh, ys = (x) => nose(x) - 0.1;
  const rail0 = XLAND - 0.08, rail1 = XLAND + (RISE - 0.4) * GO;
  for (const k of [-1, 1]) {
    const zz = sz + k * 0.6;
    const A = V(xs0, ys(xs0), zz), Bp = V(xs1, ys(xs1), zz);
    S.add(bevelBox(A.distanceTo(Bp), 0.2, 0.06, 0.015), K.mech, A.clone().lerp(Bp, 0.5).toArray(), [0, 0, -sl]);
    const p0 = V(rail0, nose(rail0) + 0.95, zz), p1 = V(rail1, nose(rail1) + 0.95, zz);
    S.add(rodBetween(p0, p1, 0.025, 8), K.hazard);
    for (const t of [0, 0.5, 1]) { const b = p0.clone().lerp(p1, t); S.add(rodBetween(V(b.x, ys(b.x) + 0.1, zz), b, 0.02, 6), K.mech); }
    S.add(bevelBox(0.24, 0.05, 0.18, 0.01), K.rubber, [xs1 - 0.05, 0.025, zz]);
  }
  S.add(rodBetween(V(2.45, 1.1, sz), V(3.55, ys(3.55) - 0.12, sz), 0.05, 10), K.mech);
  S.add(rodBetween(V(3.0, 1.0, sz), V(3.75, ys(3.75) - 0.12, sz), 0.03, 8), K.chrome);
  // collisions : plan incliné praticable (palier + nez de marche) et deux joues sous les rampes
  {
    const z0 = sz - 0.56, z1 = sz + 0.56, xb = XLAND + RISE * GO;
    shipCollide(S, quadGeo([2.4, fy, z0], [XLAND, fy, z0], [XLAND, fy, z1], [2.4, fy, z1]));
    shipCollide(S, quadGeo([XLAND, fy, z0], [xb, 0, z0], [xb, 0, z1], [XLAND, fy, z1]));
    for (const k of [-1, 1]) {
      const zz = sz + k * 0.62, xa = 2.45, xe = rail1 + 0.1;
      shipCollide(S, quadGeo([xa, 0, zz], [xe, 0, zz], [xe, Math.max(1.0, nose(xe) + 0.95), zz], [xa, fy + 0.95, zz]));
    }
  }

  // ---------------------------------------------------------------- ailerons (bas), saumons et feux, karmans
  const WR = 2.15, WY = 2.05, WSP = 3.0;
  const wp = wingPanel({ span: WSP, root: [3.3, 8.1, 0.2], tip: [6.1, 7.6, 0.07], le: 0.16, te: 0.08, under: 0.8, dihedral: 0.14 });
  for (const s of [-1, 1]) {
    const g = wp.geometry.clone();
    g.translate(WR, WY, 0);
    if (s < 0) { g.scale(-1, 1, 1); flipFaces(g); projUV(g, 1); }
    S.add(g, K.hull);
    const at = wp.at(1.7), zte = at.zte;
    S.add(bevelBox(2.0, at.t * 1.4, 0.36, 0.012), K.hullDark, [s * (WR + 1.7), WY + at.y - 0.01, zte - 0.16], [0, -s * Math.atan2(8.1 - 7.6, WSP), 0]);
    // carénage de saumon
    const ta = wp.at(WSP), tx = s * (WR + WSP + 0.08), ty = WY + ta.y;
    const tip = skinHull([
      { z: ta.zle - 0.25, w: 0.02, h: 0.02, x: tx, y: ty, n: 2.2, steps: 2 },
      { z: ta.zle + 0.25, w: 0.1, h: 0.1, x: tx, y: ty, n: 2.3, steps: 3 },
      { z: ta.zte - 0.2, w: 0.1, h: 0.1, x: tx, y: ty, n: 2.3, steps: 2 },
      { z: ta.zte + 0.2, w: 0.05, h: 0.05, x: tx, y: ty, n: 2.2 },
    ], { radial: 18, cap1: true });
    S.add(tip.geometry, K.hull);
    S.add(tip.cap1, K.mech);
    S.parts(lightPod({ r: 0.06 }), M, [s * (WR + WSP + 0.17), ty, 6.6], [0, 0, -s * Math.PI / 2]);
    S.navLight([s * (WR + WSP + 0.26), ty, 6.6], s < 0 ? 0xff2010 : 0x20ff40, 0);
    // raccord aile / fuselage (karman arrondi)
    const kx = s * 2.32;
    const kar = skinHull([
      { z: 2.9, w: 0.04, h: 0.03, hb: 0.03, x: kx, y: WY + 0.06, n: 2.2, steps: 3 },
      { z: 3.9, w: 0.26, h: 0.2, hb: 0.16, x: kx, y: WY + 0.06, n: 2.4, steps: 4 },
      { z: 7.4, w: 0.28, h: 0.18, hb: 0.15, x: kx, y: WY + 0.06, n: 2.4, steps: 3 },
      { z: 8.5, w: 0.04, h: 0.03, hb: 0.03, x: kx, y: WY + 0.06, n: 2.2 },
    ], { radial: 14 });
    S.add(kar.geometry, K.hull);
  }

  // ---------------------------------------------------------------- dérive dorsale
  const fpn = wingPanel({ span: 1.55, root: [5.0, 9.3, 0.1], tip: [8.7, 9.75, 0.045], le: 0.2, te: 0.08 });
  const FB = H.point(7.4, RX / 2).p.y - 0.04;
  const Mf = new THREE.Matrix4().makeTranslation(0, FB, 0).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2));
  { const g = fpn.geometry.clone(); g.applyMatrix4(Mf); projUV(g, 1); S.add(g, K.hull); }
  for (const s of [1, -1]) {
    const a = fpn.at(0.62), span = V(0, 1, 0), outN = V(s, 0, 0);
    const c = V(0.62, -s * (a.t + 0.006), 8.3).applyMatrix4(Mf);
    decal(orientDecal(planeDecal(2.2, 1.05, rFin.uv), new THREE.Vector3().crossVectors(span, outN), span, c));
  }
  { const ta = fpn.at(1.55); S.add(bevelBox(0.1, 0.06, ta.zte - ta.zle + 0.04, 0.02), F.gunmetal, [0, FB + 1.55, (ta.zle + ta.zte) / 2]); }
  S.parts(lightPod({ r: 0.06 }), M, [0, FB + 1.58, 9.5], [Math.PI / 2, 0, 0]);
  S.navLight([0, FB + 1.58, 9.62], 0xffffff, 0.9);

  // ---------------------------------------------------------------- poupe : cône de queue, bouchon percé, carénages annulaires, tuyères
  // vague 3 : retour des tuyères en cloche d'avant la refonte (carénage annulaire, cloche, lueur au col via setThrust)
  const NXE = 0.7, NYE = 3.27, HOLE = 0.42;
  S.add(capWithHoles(H, ZE, [{ x: -NXE, y: NYE, r: HOLE }, { x: NXE, y: NYE, r: HOLE }]), F.gunmetal);
  for (const s of [-1, 1]) {
    const lip = twoSided(new THREE.LatheGeometry([[0.33, 0.16], [0.37, 0.2], [0.45, 0.19], [0.47, 0.1], [0.46, -0.06]].map(([x, y]) => new THREE.Vector2(x, y)), 32).rotateX(Math.PI / 2));
    S.add(lip, K.service, [s * NXE, NYE, ZE]);
    S.parts(bellNozzle({ rt: 0.28, re: 0.52, len: 0.95, wall: 0.04, seg: 32, mount: 0.3, bands: 2 }), M, [s * NXE, NYE, ZE + 0.15]);
    { const b = planeDecal(1.3, 1.3, G.ring.uv); b.translate(s * NXE, NYE, ZE + 0.004); decal(b); }
  }
  S.engines = NZ;
  S.thrusters = { main: [[-NXE, NYE, ZE + 1.12], [NXE, NYE, ZE + 1.12]] };
  // grilles d'extraction sur le cône de queue, suie sur la poupe
  for (const k of [-1, 1]) { const q = hullPose(H, 9.95, RX / 2, k * 0.5, 0.01); S.parts(ventPanel(0.55, 0.5, 0.04), M, q.pos, q.rot); }
  decal(H.patch({ z0: 9.45, z1: ZE - 0.02, a0: -RX / 2 + 1e-3, a1: 3 * RX / 2 - 1e-3, uv: G.ramp.uv, off: 0.014, segZ: 2, segS: 24 }));

  // ---------------------------------------------------------------- toit : antennes, radôme satcom, balises, échangeurs, mains courantes, trappe de sortie
  const roof = (z) => H.point(z, RX / 2).p.y;
  S.parts(antenna({ type: 'blade', h: 0.36 }), M, [0, roof(-4.2) - 0.01, -4.2]);
  S.parts(antenna({ type: 'blade', h: 0.3 }), M, [0, roof(2.6) - 0.01, 2.6]);
  S.add(new THREE.SphereGeometry(0.55, 24, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.38, 1.4), K.hullDark, [0, roof(-1.6) - 0.02, -1.6]);
  S.add(new THREE.CylinderGeometry(0.58, 0.6, 0.06, 24).scale(1, 1, 1.4), K.mech, [0, roof(-1.6) - 0.01, -1.6]);
  S.parts(lightPod({ r: 0.08 }), M, [0, roof(0.6) - 0.01, 0.6]);
  S.navLight([0, roof(0.6) + 0.17, 0.6], 0xff3018, 0.3);
  for (const x of [-0.75, 0.75]) S.parts(ventPanel(0.7, 1.3, 0.06), M, [x, roof(4.4) - 0.01, 4.4]);
  for (const x of [-0.75, 0.75]) decal(H.patch({ z0: 5.05, z1: 6.0, angle: RX / 2, shift: -x, height: 0.6, uv: G.ramp.uv, flipU: true, off: 0.014, segZ: 2, segS: 1 }));
  // épine dorsale : un seul grand panneau céramique affleurant (joint fin, coins coupés, liserés fins), plus de mains courantes
  S.parts(hullArmorPlate(H, { z0: -4.75, z1: 3.75, angle: RX / 2, s0: -0.92, s1: 0.92, t: 0.012, gap: 0.01, cuts: [0.6, 0.6, 0.3, 0.3], segS: 6, segZ: 8, trim: ['lo', 'hi'], trimWidth: 0.025 }), F);
  decal(H.patch({ z0: 0.6, z1: 2.2, angle: RX / 2, height: 0.4, shift: 0.3, uv: rTop.uv, readable: true, up: [0, 0, -1], off: 0.02, segZ: 3, segS: 1 }));
  // trappe d'évacuation marquée « SORTIE »
  S.add(H.raised({ z0: -5.6, z1: -4.75, angle: RX / 2, height: 0.75, depth: 0.025, segZ: 2, segS: 3 }), K.hull);
  { const q = hullPose(H, -5.175, RX / 2, 0.28, 0.035); S.add(bevelBox(0.06, 0.04, 0.3, 0.01), K.hazard, q.pos, q.rot); }
  decal(H.patch({ z0: -5.55, z1: -4.8, angle: RX / 2, height: 0.24, shift: -0.12, off: 0.026, uv: rHatch.uv, readable: true, up: [0, 0, -1], segZ: 2, segS: 1 }));

  // ---------------------------------------------------------------- ventre : train à vérins, trappes, balise
  const belly = (z) => H.point(z, -RX / 2).p.y;
  for (const [x, z, br] of [[0, -6.6, '+z'], [-1.7, 3.9, '-z'], [1.7, 3.9, '-z']]) {
    const by = x ? H.point(z, x > 0 ? -RX / 2 + 0.55 : 3 * RX / 2 - 0.55).p.y : belly(z);
    S.parts(landingStrut({ h: by + 0.06, r: 0.13, pad: 0.9, brace: br }), M, [x, 0, z]);
    S.add(bevelBox(0.6, 0.04, 1.2, 0.015), K.frame, [x, by + 0.004, z]);
    for (const k of [-1, 1]) S.add(bevelBox(0.03, 0.5, 1.2, 0.01), K.hullDark, [x + k * 0.34, by - 0.26, z], [0, 0, k * 0.1]);
    for (const k of [-1, 1]) S.box(0.25, 0.2, 0.3, K.hazard, [x + k * 0.65, 0.1, z]);
  }
  S.parts(lightPod({ r: 0.08 }), M, [0, belly(0.0) + 0.01, 0.0], [Math.PI, 0, 0]);
  S.navLight([0, belly(0.0) - 0.17, 0.0], 0xff3018, 0.95);
  S.parts(antenna({ type: 'blade', h: 0.26 }), M, [0, belly(-2.0) + 0.01, -2.0], [Math.PI, 0, 0]);
  S.add(H.raised({ z0: -0.8, z1: 0.6, angle: -RX / 2, shift: 0.9, height: 0.7, depth: 0.02, segZ: 2, segS: 2 }), K.service);

  // ---------------------------------------------------------------- collisions, empreinte, porte et trajet des voyageurs
  // boîte limitée à la section constante (le nez et la queue effilés sont couverts par la peau)
  S.cbox(4.9, 4.6, 12.0, [0, 2.3, -0.6]);
  S.cbox(10.4, 0.6, 3.5, [0, 2.2, 6]);
  S.footprint(2.9, 9.8, 0, 0);
  S.footprint(1.3, 0.75, 3.85, sz);
  const xFoot = XLAND + (RISE - 0.5) * GO;
  S.door = {
    outside: S.local(xFoot + 0.55, 0, sz), inside: S.local(2.0, 0, sz),
    // voyageurs : sas → palier → pied des marches → sol (trois segments, hauteurs prises sur l'escalier)
    // la volée suit le centre des girons (marche 1 → marche 7) : écart nul au centre, ±rh/2 aux nez de marche
    deep: S.local(XB + 0.35, fy, sz), top: S.local(1.75, fy, sz), stair: S.local(XLAND, fy, sz),
    step1: S.local(XLAND + GO / 2, fy - rh, sz), foot: S.local(XLAND + (RISE - 1.5) * GO, rh, sz), bottom: S.local(xFoot + 0.55, 0, sz),
  };
  return S;
}

export function buildShips(ctx) {
  const ships = {
    heron: buildHeron(ctx),
    mulet: buildMulet(ctx),
    faucon: buildFaucon(ctx),
    navette: buildNavette(ctx),
  };
  let t = 0;
  ctx.updaters.push((dt) => {
    t += dt;
    for (const s of Object.values(ships)) {
      for (const n of s.navLights) {
        const on = n.blink ? ((t + n.blink) % 1.4) < 0.08 : true;
        n.m.material.color.copy(n.base).multiplyScalar(on ? 1 : 0.05);
      }
    }
  });
  return ships;
}
