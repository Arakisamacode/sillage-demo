import * as THREE from 'three';

// Performances de rendu.
// 1. Réserve de lumières : les lumières ponctuelles et projecteurs du décor (une quarantaine) sont « virtuels »
//    (calque invisible pour la caméra) ; un nombre FIXE de vraies lumières reprend à chaque image les réglages des
//    plus proches. Le nombre de lumières ne varie plus → aucune recompilation de shaders en changeant de zone,
//    et le coût par pixel reste borné.
// 2. Découpage par niveaux : les maillages du rez-de-chaussée, du pont habitat et de La Couronne ne sont dessinés
//    que lorsque le joueur peut les voir (à pied, au niveau concerné ou en transit entre deux niveaux).
// 3. Préchauffage : compilation de tous les shaders pendant l'écran de chargement.

const HIDDEN = 31;

export class LightPool {
  constructor(scene, quality) {
    this.scene = scene;
    const n = quality.name === 'low' ? [4, 3] : quality.name === 'medium' ? [6, 6] : [8, 8];
    this.virt = [];
    scene.traverse((o) => {
      if (!(o.isPointLight || o.isSpotLight) || o.castShadow) return;
      if (o.position.lengthSq() < 1e-6 && o.parent === scene) return;      // lumières dynamiques des systèmes (tirs, réacteurs)
      o.layers.set(HIDDEN); this.virt.push(o);
    });
    // lumières dynamiques des systèmes (tirs, réacteurs, lampes) : toujours comptées ; « éteintes » = intensité nulle
    scene.traverse((o) => {
      if (!(o.isPointLight || o.isSpotLight) || this.virt.includes(o) || o.castShadow) return;
      let on = o.visible, I = o.intensity;
      Object.defineProperty(o, 'visible', { get: () => true, set: (v) => { on = v; }, configurable: true });
      Object.defineProperty(o, 'intensity', { get: () => (on ? I : 0), set: (v) => { I = v; }, configurable: true });
    });
    this.points = []; this.spots = [];
    for (let i = 0; i < n[0]; i++) { const l = new THREE.PointLight(0xffffff, 0, 1, 2); scene.add(l); this.points.push(l); }
    for (let i = 0; i < n[1]; i++) { const l = new THREE.SpotLight(0xffffff, 0, 1, 0.5, 0.5, 2); scene.add(l); scene.add(l.target); this.spots.push(l); }
    this._w = new THREE.Vector3();
  }
  /** lumières ajoutées plus tard (à virtualiser aussi) */
  adopt(l) { if (!l.castShadow) { l.layers.set(HIDDEN); this.virt.push(l); } }
  update(cam) {
    const P = [], S = [], w = this._w;
    for (const l of this.virt) {
      if (!l.visible || l.intensity <= 0) continue;
      let vis = true; for (let p = l.parent; p; p = p.parent) if (!p.visible) { vis = false; break; }
      if (!vis) continue;
      l.getWorldPosition(w);
      const d = w.distanceTo(cam), R = l.distance || 60;
      if (d > R + 25) continue;
      (l.isSpotLight ? S : P).push({ l, s: d - R * 0.5, p: w.clone() });
    }
    P.sort((a, b) => a.s - b.s); S.sort((a, b) => a.s - b.s);
    this.points.forEach((pl, i) => {
      const v = P[i];
      if (!v) { pl.intensity = 0; return; }
      pl.position.copy(v.p); pl.color.copy(v.l.color); pl.intensity = v.l.intensity; pl.distance = v.l.distance; pl.decay = v.l.decay;
    });
    this.spots.forEach((sl, i) => {
      const v = S[i];
      if (!v) { sl.intensity = 0; return; }
      sl.position.copy(v.p); sl.color.copy(v.l.color); sl.intensity = v.l.intensity; sl.distance = v.l.distance; sl.decay = v.l.decay;
      sl.angle = v.l.angle; sl.penumbra = v.l.penumbra;
      v.l.target.getWorldPosition(sl.target.position); sl.target.updateMatrixWorld();
    });
  }
}

/**
 * Masquage par zone, le temps d'une image : depuis le hangar, on ne voit hors du hangar que par la baie spatiale
 * (z < -45) et par les deux sas. Les objets entièrement côté galerie (x < -41) qui ne sont pas dans le cône de
 * vue du sas ouest (passage 4,2 × 4,2 m entre x -32 et -42), et ceux entièrement au-dessus du toit du hangar
 * (y > 25) en arrière de la baie, ne sont pas dessinés. Personnages (SkinnedMesh) : testés à leur position.
 * La visibilité est rétablie juste après le rendu → aucun conflit avec les autres systèmes qui règlent `visible`.
 */
export class ZoneCull {
  constructor(scene, { hx = 32, zBay = -45, zBack = 31, roof = 25, lock = { z: -2, w: 4.2, h: 4.2, x0: -32, x1: -42 } } = {}) {
    this.scene = scene; this.o = { hx, zBay, zBack, roof, lock };
    this.static = []; this.dynamic = []; this.n = 0; this.hidden = [];
    this.scan();
  }
  /** (re)classe les objets de premier niveau de la scène */
  scan() {
    this.static.length = 0; this.dynamic.length = 0;
    const b = new THREE.Box3();
    for (const o of this.scene.children) {
      if (o.isLight || o.isCamera) continue;
      let skinned = false;
      o.traverse((c) => { if (c.isSkinnedMesh) skinned = true; });
      if (skinned) { this.dynamic.push(o); continue; }
      if (!o.isMesh || !o.geometry) continue;
      const g = o.geometry; if (!g.boundingBox) { if (!g.attributes.position?.array) continue; g.computeBoundingBox(); }
      o.updateMatrixWorld();
      b.copy(g.boundingBox).applyMatrix4(o.matrixWorld);
      const side = b.max.x < this.o.lock.x1 + 1, above = b.min.y > this.o.roof && b.min.z > this.o.zBay;
      if (side || above) this.static.push({ o, b: b.clone(), above });
    }
  }
  /** caméra dans le hangar ? */
  inHangar(c) { const o = this.o; return Math.abs(c.x) < o.hx && c.z > o.zBay - 1 && c.z < o.zBack && c.y < o.roof - 1; }
  /** le segment caméra → (boîte) peut-il passer par le sas ouest ? (test conservatif sur les coins) */
  throughLock(c, b) {
    const L = this.o.lock, zA = L.z - L.w / 2 - 0.3, zB = L.z + L.w / 2 + 0.3;
    if (b.max.x > L.x1 - 0.5) return true;
    for (const X of [L.x0, L.x1]) {
      let z0 = Infinity, z1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const gx of [b.min.x, b.max.x]) for (const gz of [b.min.z, b.max.z]) for (const gy of [b.min.y, b.max.y]) {
        const t = (X - c.x) / (gx - c.x);
        if (!(t > 0)) return true;
        const z = c.z + (gz - c.z) * t, y = c.y + (gy - c.y) * t;
        z0 = Math.min(z0, z); z1 = Math.max(z1, z); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      if (z1 < zA || z0 > zB || y1 < 0 || y0 > L.h + 0.3) return false;
    }
    return true;
  }
  /** à appeler juste avant le rendu : masque, renvoie la fonction qui rétablit */
  apply(cam) {
    if (++this.n % 240 === 0) this.scan();
    const hid = this.hidden; hid.length = 0;
    if (!this.inHangar(cam)) return null;
    for (const s of this.static) if (s.o.visible && (s.above || !this.throughLock(cam, s.b))) { s.o.visible = false; hid.push(s.o); }
    const pb = new THREE.Box3();
    for (const o of this.dynamic) {
      if (!o.visible) continue;
      const p = o.position;
      if (p.y > this.o.roof + 1 && p.z > this.o.zBay) { o.visible = false; hid.push(o); continue; }
      if (p.x < this.o.lock.x1 + 0.5) {
        pb.min.set(p.x - 0.6, p.y, p.z - 0.6); pb.max.set(p.x + 0.6, p.y + 2, p.z + 0.6);
        if (!this.throughLock(cam, pb)) { o.visible = false; hid.push(o); }
      }
    }
    return () => { for (const o of hid) o.visible = true; hid.length = 0; };
  }
}

/** Classe les maillages statiques par niveau d'après leur boîte englobante. */
export class LevelCull {
  constructor(meshes) {
    this.bands = { ground: [], deck: [], lux: [] };
    for (const m of meshes) {
      const b = m.geometry.boundingBox || (m.geometry.computeBoundingBox(), m.geometry.boundingBox);
      if (b.max.y <= 26) this.bands.ground.push(m);
      else if (b.min.y >= 34 && b.max.y <= 52) this.bands.deck.push(m);
      else if (b.min.y >= 60) this.bands.lux.push(m);
    }
    this.state = '';
  }
  /** y : hauteur du joueur ; free : en vol (tout visible) */
  update(y, free) {
    const show = free ? { ground: 1, deck: 1, lux: 1 }
      : y < 26 ? { ground: 1, deck: 0, lux: 0 }
        : y < 34 ? { ground: 1, deck: 1, lux: 0 }
          : y < 54 ? { ground: 0, deck: 1, lux: 0 }
            : y < 62 ? { ground: 0, deck: 1, lux: 1 } : { ground: 0, deck: 0, lux: 1 };
    const key = `${show.ground}${show.deck}${show.lux}`;
    if (key === this.state) return;
    this.state = key;
    for (const [b, list] of Object.entries(this.bands)) for (const m of list) m.visible = !!show[b];
  }
}

/** Compile tous les shaders de la scène (objets cachés compris) avant de jouer. */
export async function warmShaders(renderer, scene, camera, renderFull) {
  const hidden = [];
  // (les lumières gardent leur état : le nombre de lumières fait partie de la clé des shaders)
  scene.traverse((o) => { if (!o.visible && !o.isLight) { hidden.push(o); o.visible = true; } });
  try { if (renderer.compileAsync) await renderer.compileAsync(scene, camera); else renderer.compile(scene, camera); } catch { /* compilation au fil de l'eau */ }
  // un rendu complet, sans élimination hors champ, pour créer aussi les variantes de programmes propres aux objets
  const culled = [];
  scene.traverse((o) => { if ((o.isMesh || o.isPoints || o.isSprite || o.isLine) && o.frustumCulled) { culled.push(o); o.frustumCulled = false; } });
  if (renderFull) { try { renderFull(); } catch (e) { console.warn('préchauffage des shaders', e); } }
  else { const rt = new THREE.WebGLRenderTarget(64, 64); try { renderer.setRenderTarget(rt); renderer.render(scene, camera); } catch { /* */ } finally { renderer.setRenderTarget(null); rt.dispose(); } }
  for (const o of culled) o.frustumCulled = true;
  for (const o of hidden) o.visible = false;
}

/**
 * Mémoire graphique (qualité basse, téléphones) : réduit la définition des textures chargées depuis des fichiers
 * (les canevas animés — écrans, enseignes — sont laissés intacts), puis libère la copie côté processeur une fois la
 * texture envoyée à la carte graphique. maxModel s'applique aux textures des petits objets photoscannés.
 */
export function shrinkTextures(scene, { max = 512, maxModel = 256, modelTextures = new Set(), faceTextures = new Set(), maxFace = 512 } = {}) {
  const done = new WeakSet();
  let saved = 0;
  const KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'specularMap', 'clearcoatNormalMap'];
  const shrink = (tex) => {
    if (!tex || !tex.isTexture || tex.isCanvasTexture || tex.isRenderTargetTexture || tex.isDataTexture || tex.isCompressedTexture) return;
    const src = tex.source; if (!src || done.has(src)) return;
    const img = src.data;
    if (!img || !(img instanceof HTMLImageElement || (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap))) return;
    done.add(src);
    const lim = faceTextures.has(src) ? maxFace : modelTextures.has(src) ? maxModel : max, w = img.width, h = img.height;
    if (!w || !h) return;
    const k = Math.min(1, lim / Math.max(w, h));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    saved += (w * h - c.width * c.height) * 4;
    if (img.close) img.close();
    src.data = c; tex.needsUpdate = true;
    // après envoi à la carte graphique, la copie processeur n'est plus utile (textures statiques)
    tex.onUpdate = () => { c.width = c.height = 1; tex.onUpdate = null; };
  };
  scene.traverse((o) => {
    const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of ms) for (const k of KEYS) shrink(m[k]);
  });
  return Math.round(saved / 1e6);
}

/**
 * Mémoire (téléphones surtout) : les dessins 2D (enseignes, marquages, panneaux, atlas de livrées) ne servent plus
 * une fois envoyés à la carte graphique. Leur canevas est réduit à 1 × 1 pixel, ce qui libère sa mémoire (sur iPhone,
 * chaque canevas occupe aussi de la mémoire graphique). Les canevas redessinés en jeu (écrans, néons publicitaires)
 * portent `texture.userData.live` et sont gardés. À appeler après le préchauffage, quand tout a été envoyé.
 */
export function releaseCanvases(scene, renderer) {
  const bySource = new Map();
  const add = (t) => {
    if (!t?.isTexture || t.isRenderTargetTexture) return;
    const c = t.source?.data;
    if (!(c instanceof HTMLCanvasElement) || c.width * c.height <= 1) return;
    let e = bySource.get(t.source);
    if (!e) bySource.set(t.source, e = { canvas: c, texs: new Set(), live: false });
    e.texs.add(t);
    if (t.userData?.live) e.live = true;
  };
  scene.traverse((o) => {
    const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of ms) {
      for (const k in m) add(m[k]);
      if (m.uniforms) for (const u of Object.values(m.uniforms)) add(u?.value);
    }
  });
  let freed = 0;
  for (const e of bySource.values()) {
    if (e.live) continue;
    // toutes les textures de ce canevas doivent déjà être sur la carte graphique
    if (renderer && [...e.texs].some((t) => !renderer.properties.get(t).__webglTexture)) continue;
    freed += e.canvas.width * e.canvas.height * 4;
    e.canvas.width = e.canvas.height = 1;
  }
  return Math.round(freed / 1e6);
}

/**
 * Ombres à la demande (qualités moyenne, haute, ultra). Chaque carte d'ombre n'est recalculée que lorsqu'elle peut
 * changer à l'écran :
 * - soleil (4096, décor statique, direction fixe) : toutes les 2 images quand la caméra est dans le hangar (personnages,
 *   chariots et vaisseaux y projettent leur ombre), plus lentement ailleurs (galerie, frégate, étages) ;
 * - projecteurs du hangar : seulement quand la caméra est dans le hangar (ou en approche en vol), gelés sinon. Les
 *   projecteurs gardent castShadow (pas de recompilation de shaders) : seule la mise à jour de leur carte est suspendue ;
 * - recalcul immédiat de tout : premier rendu, téléportation / ascenseur (saut de caméra), changement de niveau
 *   (LevelCull), entrée dans le hangar, changement d'état du vol (décollage, atterrissage) ;
 * - Héron en mouvement dans le hangar : toutes les cartes à chaque image (gros objet rapide).
 * Les mises à jour du soleil et des projecteurs sont décalées d'une image pour lisser le coût.
 */
export class ShadowScheduler {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Light[]} lights lumières à ombre portée (soleil en premier)
   * @param {object} quality préréglage
   */
  constructor(renderer, lights, quality) {
    this.sm = renderer.shadowMap;
    this.sun = lights.find((l) => l.isDirectionalLight && l.castShadow) || null;
    this.spots = lights.filter((l) => l.isSpotLight && l.castShadow);
    const med = quality.name === 'medium';
    // intervalles (en images) : [soleil, projecteurs] selon la zone ; 0 = gelé
    this.rates = {
      hangar: [2, 2], approach: [3, 3], away: [med ? 8 : 6, 0],
    };
    for (const l of [this.sun, ...this.spots]) if (l) l.shadow.autoUpdate = false;
    this.sm.autoUpdate = false;
    this.n = 0; this.key = null; this.last = new THREE.Vector3(1e9, 0, 0);
    this.invalidate();
  }
  /** Recalcule toutes les cartes au prochain rendu. */
  invalidate() { this.force = true; }
  /**
   * À appeler juste avant le rendu.
   * @param {THREE.Vector3} cam position de la caméra
   * @param {{zone: 'hangar'|'approach'|'away', level?: string, flight?: string, fast?: boolean}} s
   */
  update(cam, s) {
    const n = ++this.n;
    const key = `${s.zone}|${s.level || ''}|${s.flight || ''}`;
    if (key !== this.key || cam.distanceToSquared(this.last) > 64) this.force = true;
    this.key = key; this.last.copy(cam);
    const [rs, rp] = this.rates[s.zone] || this.rates.away;
    const all = this.force || s.fast;
    let any = false;
    if (this.sun && (all || (rs && n % rs === 0))) { this.sun.shadow.needsUpdate = true; any = true; }
    // projecteurs décalés d'une image par rapport au soleil
    if (all || (rp && (n + 1) % rp === 0)) for (const l of this.spots) { l.shadow.needsUpdate = true; any = true; }
    this.force = false;
    if (any) this.sm.needsUpdate = true;
  }
}
