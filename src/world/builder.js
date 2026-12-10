import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { metricBox } from './materials.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3(1, 1, 1);
const _p = new THREE.Vector3();

/**
 * Regroupe la géométrie statique par matériau puis la fusionne (peu d'appels de rendu),
 * et collecte la géométrie de collision du joueur et des PNJ.
 */
function releaseArray() { this.array = null; }

// ------------------------------------------------------------------ mémoire : sommets tenus par la carte graphique
// Pendant la construction, les sommets d'un lot partent vers la carte graphique par paquets (256 Ko ou 64 pièces)
// au lieu de s'accumuler en mémoire JavaScript (~190 Mo avant la fusion finale, sur téléphone le processus de la
// page était tué) ; la fusion finale concatène les paquets d'un lot dans un seul tampon par attribut (copie de
// tampon à tampon sur la carte). Mêmes sommets, même ordre, même nombre de triangles qu'une fusion en mémoire.
// Sans contexte WebGL 2 (Builder.gl nul), la fusion se fait en mémoire comme avant.
const CHUNK = 64, CHUNK_BYTES = 256 * 1024;
const _v = new THREE.Vector3();

/** Copie légère pour les collisions : seul l'attribut de position, qui partage le tableau de la source. */
function positionsOnly(g) {
  const c = new THREE.BufferGeometry(), p = g.attributes.position;
  c.setAttribute('position', new THREE.BufferAttribute(p.array, p.itemSize, p.normalized));
  return c;
}

/** Format commun d'une liste de géométries (attributs Float32 non normalisés, mêmes noms et tailles), sinon null. */
function layoutOf(geos) {
  const names = Object.keys(geos[0].attributes), size = {};
  for (const n of names) size[n] = geos[0].attributes[n].itemSize;
  for (const g of geos) {
    if (Object.keys(g.attributes).length !== names.length) return null;
    for (const n of names) {
      const a = g.attributes[n];
      if (!a || a.isInterleavedBufferAttribute || !(a.array instanceof Float32Array) || a.normalized || a.itemSize !== size[n]) return null;
    }
  }
  return { names, size };
}
const sameLayout = (a, b) => a.names.length === b.names.length && a.names.every((n) => b.size[n] === a.size[n]);

/** Envoie une liste de géométries sur la carte graphique : un tampon par attribut, pièces concaténées dans l'ordre. */
function upload(gl, geos, layout) {
  let count = 0;
  const box = new THREE.Box3();
  for (const g of geos) {
    count += g.attributes.position.count;
    const P = g.attributes.position.array;
    for (let i = 0; i < P.length; i += 3) box.expandByPoint(_v.set(P[i], P[i + 1], P[i + 2]));
  }
  const bufs = {};
  for (const n of layout.names) {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, b);
    gl.bufferData(gl.COPY_WRITE_BUFFER, count * layout.size[n] * 4, gl.STATIC_DRAW);
    let off = 0;
    for (const g of geos) { const a = g.attributes[n].array; gl.bufferSubData(gl.COPY_WRITE_BUFFER, off, a); off += a.byteLength; }
    bufs[n] = b;
  }
  gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
  return { bufs, count, layout, box };
}

/** Pièces en attente d'un lot → paquet sur la carte graphique (sinon elles restent en mémoire). */
function flush(gl, grp) {
  const layout = layoutOf(grp.geos);
  if (!layout || (grp.gpu.length && !sameLayout(layout, grp.gpu[0].layout))) return false;
  grp.gpu.push(upload(gl, grp.geos, layout));
  grp.geos = [];
  grp.bytes = 0;
  return true;
}

/**
 * Géométrie finale d'un lot dont tous les sommets sont sur la carte graphique : paquets concaténés (copie GPU → GPU)
 * dans un tampon par attribut. Boîte englobante exacte (union de celles des paquets) ; sphère de même centre que
 * celle que calcule three.js, rayon pris aux coins des boîtes des paquets (jamais plus petit : visibilité inchangée).
 */
function gpuGeometry(gl, grp) {
  const chunks = grp.gpu, layout = chunks[0].layout;
  let total = 0;
  for (const c of chunks) total += c.count;
  const geo = new THREE.BufferGeometry();
  for (const n of layout.names) {
    const k = layout.size[n];
    let dst = chunks[0].bufs[n];
    if (chunks.length > 1) {
      dst = gl.createBuffer();
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, dst);
      gl.bufferData(gl.COPY_WRITE_BUFFER, total * k * 4, gl.STATIC_DRAW);
      let off = 0;
      for (const c of chunks) {
        gl.bindBuffer(gl.COPY_READ_BUFFER, c.bufs[n]);
        gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, off, c.count * k * 4);
        off += c.count * k * 4;
        gl.deleteBuffer(c.bufs[n]);
      }
      gl.bindBuffer(gl.COPY_READ_BUFFER, null);
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
    }
    geo.setAttribute(n, new THREE.GLBufferAttribute(dst, gl.FLOAT, k, 4, total));
  }
  const box = new THREE.Box3();
  for (const c of chunks) box.union(c.box);
  const center = box.getCenter(new THREE.Vector3());
  let r2 = 0;
  for (const { box: b } of chunks) {
    for (let i = 0; i < 8; i++) r2 = Math.max(r2, center.distanceToSquared(_v.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z)));
  }
  geo.boundingBox = box;
  geo.boundingSphere = new THREE.Sphere(center, Math.sqrt(r2));
  return geo;
}

export class Builder {
  constructor(scene) {
    this.scene = scene;
    this.groups = new Map(); // material -> { geos: [], cast, receive }
    this.colliders = [];     // BufferGeometry en coordonnées monde
    this.obstacles = [];     // boîtes 2D pour l'évitement des PNJ {x,z,hw,hd,rot}
    this.dynamic = [];
  }

  static matrix(pos, rot, scale = null) {
    rot = rot || [0, 0, 0];
    _e.set(rot[0], rot[1], rot[2]);
    _q.setFromEuler(_e);
    _p.set(pos[0], pos[1], pos[2]);
    if (scale) _s.set(scale[0], scale[1], scale[2]); else _s.set(1, 1, 1);
    return new THREE.Matrix4().compose(_p.clone(), _q.clone(), _s.clone());
  }

  /**
   * Ajoute une géométrie (sera fusionnée). opts: {cast, receive, collide, parent:Matrix4}
   * opts.owned : la géométrie (non indexée) appartient désormais au constructeur, qui la modifie sans la copier.
   * opts.cell : cellule imposée (toutes les pièces d'un matériau dans un même lot, dans l'ordre d'ajout).
   * Sans opts.cast, une géométrie marquée `userData.castShadow = false` (détails de hullkit2) ne projette pas d'ombre.
   */
  add(geo, mat, matrix, opts = {}) {
    const castDefault = geo.userData?.castShadow ?? true;
    // opts.owned : géométrie temporaire cédée au constructeur (pas de copie)
    let g = geo.index ? geo.toNonIndexed() : opts.owned ? geo : geo.clone();
    // couleurs de sommet conservées seulement pour un matériau qui les lit (occlusion précalculée)
    const keep = mat.vertexColors ? ['position', 'normal', 'uv', 'color'] : ['position', 'normal', 'uv'];
    for (const k of Object.keys(g.attributes)) if (!keep.includes(k)) g.deleteAttribute(k);
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    if (!g.attributes.normal) g.computeVertexNormals();
    if (mat.vertexColors && !g.attributes.color) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
    const M = opts.parent ? new THREE.Matrix4().multiplyMatrices(opts.parent, matrix) : matrix;
    g.applyMatrix4(M);
    g.morphAttributes = {};
    const cast = opts.cast ?? castDefault, receive = opts.receive ?? true;
    g.computeBoundingSphere();
    const c = g.boundingSphere.center;
    const cs = this.cellSize || 40;
    // cellule : position au sol et tranche de hauteur (niveaux de la station dessinés séparément)
    const cell = opts.cell ?? (g.boundingSphere.radius > 30 ? 'big' + Math.floor(c.y / 25) : Math.floor(c.x / cs) + '_' + Math.floor(c.z / cs) + '_' + Math.floor(c.y / 25));
    const tag = this.tagFn ? this.tagFn(c) : null;   // zone masquable à part (ex. pont de la frégate)
    const key = mat.uuid + (cast ? 'c' : '') + (receive ? 'r' : '') + cell + (tag ? '#' + tag : '');
    let grp = this.groups.get(key);
    if (!grp) { grp = { mat, geos: [], gpu: [], bytes: 0, cast, receive, tag }; this.groups.set(key, grp); }
    grp.geos.push(g);
    // collision : géométrie à part qui ne garde que les positions (même tableau, aucune copie) ; la géométrie
    // de rendu (normales, UV) peut ainsi être libérée dès sa fusion
    if (opts.collide) this.colliders.push(positionsOnly(g));
    // mémoire : les pièces partent vers la carte graphique par paquets (voir flush)
    // (format inadapté : le lot reste en mémoire, fusion classique)
    if (Builder.gl && !grp.cpu) {
      for (const n in g.attributes) grp.bytes += g.attributes[n].array.byteLength;
      if ((grp.geos.length >= CHUNK || grp.bytes >= CHUNK_BYTES) && !flush(Builder.gl, grp)) grp.cpu = true;
    }
    return g;
  }

  /** Boîte à UV métriques. */
  box(w, h, d, mat, pos, rot, opts = {}) {
    const g = metricBox(w, h, d, opts.tex ?? 3);
    this.add(g, mat, Builder.matrix(pos, rot), opts);
    if (opts.obstacle) this.addObstacle(pos[0], pos[2], w / 2, d / 2, rot ? rot[1] : 0);
    return g;
  }

  cyl(rt, rb, h, mat, pos, rot, opts = {}) {
    const g = new THREE.CylinderGeometry(rt, rb, h, opts.seg ?? 12, 1, opts.open ?? false);
    this.add(g, mat, Builder.matrix(pos, rot), opts);
    return g;
  }

  /** Tube le long d'une polyligne (tuyaux, câbles, gaines). */
  tube(points, radius, mat, opts = {}) {
    const curve = opts.smooth === false
      ? new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'catmullrom', 0)
      : new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'centripetal');
    const g = new THREE.TubeGeometry(curve, opts.segments ?? Math.max(8, points.length * 8), radius, opts.radial ?? 8, false);
    this.add(g, mat, new THREE.Matrix4(), opts);
    return g;
  }

  /** Tuyau droit à coudes francs : polyligne orthogonale avec coudes arrondis. */
  pipe(points, radius, mat, opts = {}) {
    const pts = [];
    const bend = opts.bend ?? radius * 3;
    for (let i = 0; i < points.length; i++) {
      const p = new THREE.Vector3(...points[i]);
      if (i === 0 || i === points.length - 1) { pts.push(p); continue; }
      const a = new THREE.Vector3(...points[i - 1]), b = new THREE.Vector3(...points[i + 1]);
      const da = a.clone().sub(p).normalize().multiplyScalar(bend);
      const db = b.clone().sub(p).normalize().multiplyScalar(bend);
      pts.push(p.clone().add(da), p.clone().add(da.multiplyScalar(0.3)).add(db.clone().multiplyScalar(0.3)), p.clone().add(db));
    }
    const path = new THREE.CurvePath();
    for (let i = 0; i < pts.length - 1; i++) path.add(new THREE.LineCurve3(pts[i], pts[i + 1]));
    let len = 0; for (let i = 0; i < pts.length - 1; i++) len += pts[i].distanceTo(pts[i + 1]);
    const g = new THREE.TubeGeometry(path, Math.max(4, Math.ceil(len * 2)) + pts.length * 2, radius, opts.radial ?? 10, false);
    this.add(g, mat, new THREE.Matrix4(), opts);
    // brides aux extrémités / tous les 3 m
    if (opts.flanges !== false && opts.flangeMat) {
      for (let i = 0; i < points.length - 1; i++) {
        const a = new THREE.Vector3(...points[i]), b = new THREE.Vector3(...points[i + 1]);
        const L = a.distanceTo(b), dir = b.clone().sub(a).normalize();
        const n = Math.floor(L / 3);
        for (let k = 1; k <= n; k++) {
          const c = a.clone().addScaledVector(dir, (k * L) / (n + 1));
          const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
          const fg = new THREE.CylinderGeometry(radius * 1.35, radius * 1.35, radius * 0.5, opts.radial ?? 10);
          this.add(fg, opts.flangeMat, new THREE.Matrix4().compose(c, q, new THREE.Vector3(1, 1, 1)), { cast: false });
        }
      }
    }
    return g;
  }

  /** Câble qui pend entre deux points (chaînette approximée). */
  cable(a, b, sag, radius, mat, opts = {}) {
    const pts = [];
    const n = 14;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t]);
    }
    return this.tube(pts, radius, mat, { radial: 5, segments: 24, cast: opts.cast ?? false, ...opts });
  }

  addCollider(geo) { this.colliders.push(geo); }

  /** Boîte de collision invisible. */
  colliderBox(w, h, d, pos, rot) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.applyMatrix4(Builder.matrix(pos, rot));
    this.colliders.push(g);
    return g;
  }

  addObstacle(x, z, hw, hd, rot = 0) { this.obstacles.push({ x, z, hw, hd, rot }); }

  /** Fusionne et ajoute les maillages à la scène. */
  finalize(parent = this.scene) {
    const meshes = [];
    const gl = Builder.gl;
    for (const grp of this.groups.values()) {
      let merged;
      // sommets sur la carte graphique : les dernières pièces en attente rejoignent les paquets du lot
      if (gl && grp.geos.length && !grp.cpu) flush(gl, grp);
      if (grp.gpu.length) {
        if (grp.geos.length) throw new Error('Builder.finalize : attributs incompatibles dans un lot');
        merged = gpuGeometry(gl, grp);
      } else {
        if (!grp.geos.length) continue;
        // en mémoire : une pièce seule (déjà une copie propre au constructeur) est gardée telle quelle
        merged = grp.geos.length === 1 ? grp.geos[0] : mergeGeometries(grp.geos, false);
        merged.clearGroups();
        merged.computeBoundingSphere();
        merged.computeBoundingBox();
        // mémoire : une fois envoyés à la carte graphique, les tableaux de sommets ne sont plus utiles côté JavaScript
        // (boîtes englobantes déjà calculées ; les collisions ont leurs propres copies)
        for (const a of Object.values(merged.attributes)) a.onUpload(releaseArray);
      }
      // les sources du lot sont lâchées tout de suite (reprises par le ramasse-miettes pendant les lots suivants)
      grp.geos = grp.gpu = null;
      const mesh = new THREE.Mesh(merged, grp.mat);
      mesh.castShadow = grp.cast;
      mesh.receiveShadow = grp.receive;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      if (grp.tag) mesh.userData.tag = grp.tag;
      parent.add(mesh);
      meshes.push(mesh);
    }
    this.groups.clear();
    return meshes;
  }

  collisionGeometry(keep = null) {
    const geos = this.colliders.filter((g, i) => !keep || keep(g, i)).map((g) => {
      const c = new THREE.BufferGeometry();
      c.setAttribute('position', g.attributes.position.clone());
      return c;
    });
    return mergeGeometries(geos, false);
  }
}
/** Contexte WebGL 2 du rendu (posé par main.js) : sommets des lots tenus par la carte graphique pendant la construction. */
Builder.gl = null;
