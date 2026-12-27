/*
 * 3D-Konsolen-Karussell für das Theme „Schwebend“ (Emulatoren-Übersicht).
 * Wird mit esbuild zu src/renderer/vendor/carousel3d.js gebündelt (npm run build:3d) und stellt window.Carousel3D bereit.
 *
 *   Carousel3D.supported()                       – WebGL vorhanden?
 *   Carousel3D.attach(stage, items, opts)         – Bühne (DOM-Element) füllen; items: [{ key, label, color, image }]
 *   Carousel3D.select(i)                          – Auswahl drehen
 *   Carousel3D.configure({ style, size })         – style: 'pixel' | 'normal', size: 0.6 … 1.6
 *   Carousel3D.detach()                           – anhalten (Canvas bleibt für die nächste Bühne erhalten)
 * opts.onPick(i) – Klick auf eine Konsole
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

// Konsolen-Schlüssel (ConsoleIcons.keyFor) → Modell in renderer/models/ (siehe licenses/console-models.txt)
const MODELS = {
  switch: { f: 'switch', rx: Math.PI / 2, k: 1.05 },
  snes: { f: 'snes' },
  n64: { f: 'n64', tint: '#3a3a40' },
  gba: { f: 'gba', k: 0.95 },
  ps1: { f: 'ps1' },
  ps2: { f: 'ps2', ry: Math.PI / 2 },
  gc: { f: 'gamecube', k: 0.85 },
  md: { f: 'megadrive' }
};

const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
let R = null; // gemeinsamer Zustand (ein WebGL-Kontext für die ganze App)
const modelCache = new Map(); // Datei → Promise<THREE.Object3D | null>

function supported() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch { return false; }
}

function modelUrl(f) {
  // In der App über das eigene Protokoll (fetch auf file:// ist gesperrt), im Browser (Vorschau/Tests) relativ
  return location.protocol === 'file:' ? `agsromm://model/${f}.glb` : `models/${f}.glb`;
}

function loadModel(f) {
  if (!modelCache.has(f)) {
    modelCache.set(f, fetch(modelUrl(f))
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); })
      .then((buf) => new Promise((res, rej) => new GLTFLoader().parse(buf, '', (g) => res(g.scene), rej)))
      .catch(() => null));
  }
  return modelCache.get(f);
}

function init() {
  const canvas = document.createElement('canvas');
  canvas.className = 'c3d-canvas';
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: 'low-power' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  const cam = new THREE.PerspectiveCamera(30, 2, 0.1, 100);
  // Licht von oben vorn (wirft Schatten), farbiges Gegenlicht links/rechts
  const key = new THREE.DirectionalLight('#ffffff', 2.4);
  key.position.set(-2.5, 6, 4); key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6 });
  key.shadow.radius = 6;
  const rimL = new THREE.PointLight('#7c5cff', 18, 12); rimL.position.set(-3.5, 2.2, -1.5);
  const rimR = new THREE.PointLight('#22d3ee', 14, 12); rimR.position.set(3.5, 2.0, -1.5);
  scene.add(key, new THREE.HemisphereLight('#b9a8ff', '#0b0a18', 0.6), rimL, rimR);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(10, 64), new THREE.ShadowMaterial({ opacity: 0.5 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  // Lichtfleck unter der gewählten Konsole
  const gc = document.createElement('canvas'); gc.width = gc.height = 128;
  const gx = gc.getContext('2d'); const gr = gx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(160,140,255,.85)'); gr.addColorStop(0.5, 'rgba(34,211,238,.22)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  gx.fillStyle = gr; gx.fillRect(0, 0, 128, 128);
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 5.6), new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(gc), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  }));
  glow.rotation.x = -Math.PI / 2; glow.position.set(0, 0.045, 1.1); scene.add(glow);
  // Plattform: flache, spiegelnde Scheibe mit leuchtendem Rand
  const plat = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.95, 2.05, 0.04, 96), new THREE.MeshStandardMaterial({ color: '#15142a', metalness: 0.6, roughness: 0.25 }));
  disc.position.y = 0.02; disc.receiveShadow = true;
  const rim = new THREE.Mesh(new THREE.TorusGeometry(2.0, 0.018, 8, 128), new THREE.MeshBasicMaterial({ color: '#8f7bff' }));
  rim.rotation.x = Math.PI / 2; rim.position.y = 0.04;
  plat.add(disc, rim); plat.position.set(0, 0, 1.1); scene.add(plat);

  R = {
    canvas, renderer, scene, cam, rimL, rimR, glow, plat,
    pivots: [], items: [], cur: 0, target: 0, sway: 0, t0: 0, running: false, stage: null, onPick: null,
    style: 'pixel', size: 1, textures: new Set(), orig: new Map(), ro: null, raf: 0
  };
  R.ro = new ResizeObserver(resize);
  canvas.addEventListener('click', onClick);
}

// ---------- Pixel-Stil: grobe Texturen ohne Weichzeichnen + niedrige Auflösung des ganzen Bildes ----------
function pixelate(t, on) {
  const img0 = R.orig.has(t) ? R.orig.get(t).image : t.image;
  if (!img0) return;
  if (!R.orig.has(t)) R.orig.set(t, { image: t.image, mag: t.magFilter, min: t.minFilter, mip: t.generateMipmaps });
  const o = R.orig.get(t);
  if (on) {
    const w = img0.width || img0.videoWidth; const h = img0.height || img0.videoHeight;
    if (!w || !h) return;
    const k = 96 / Math.max(w, h);
    const c = document.createElement('canvas');
    c.width = Math.max(4, Math.round(w * k)); c.height = Math.max(4, Math.round(h * k));
    c.getContext('2d').drawImage(img0, 0, 0, c.width, c.height);
    t.image = c; t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.generateMipmaps = false;
  } else {
    t.image = o.image; t.magFilter = o.mag; t.minFilter = o.min; t.generateMipmaps = o.mip;
  }
  t.needsUpdate = true;
}
function applyStyle() {
  if (!R) return;
  const px = R.style === 'pixel';
  R.textures.forEach((t) => pixelate(t, px));
  R.canvas.style.imageRendering = px ? 'pixelated' : 'auto';
  resize();
}
function collectTextures(o) {
  o.traverse((n) => {
    if (!n.isMesh) return;
    for (const m of Array.isArray(n.material) ? n.material : [n.material]) {
      for (const k of ['map', 'emissiveMap']) if (m && m[k]) R.textures.add(m[k]);
    }
  });
}

// ---------- Konsolen ohne 3D-Modell: Foto/Logo als schwebende Tafel ----------
function imagePlane(item) {
  const g = new THREE.Group();
  const make = (tex, aspect) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    const w = aspect >= 1 ? 1.6 : 1.6 * aspect; const h = aspect >= 1 ? 1.6 / aspect : 1.6;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.08, side: THREE.DoubleSide, roughness: 0.6 }));
    m.position.y = h / 2; m.castShadow = true;
    g.add(m); R.textures.add(tex);
    if (R.style === 'pixel') pixelate(tex, true);
  };
  const fallback = () => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 160;
    const x = c.getContext('2d');
    x.fillStyle = item.color || '#444'; x.beginPath(); x.roundRect(4, 4, 248, 152, 22); x.fill();
    x.fillStyle = 'rgba(255,255,255,.92)'; x.font = 'bold 44px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(String(item.label || '').slice(0, 10), 128, 80);
    make(new THREE.CanvasTexture(c), 256 / 160);
  };
  if (item.image) {
    new THREE.TextureLoader().load(item.image, (t) => make(t, (t.image.width || 1) / (t.image.height || 1)), undefined, fallback);
  } else fallback();
  return g;
}

function buildPivot(item, i) {
  const p = new THREE.Group(); p.userData.i = i;
  const m = MODELS[item.key];
  if (!m) { p.add(imagePlane(item)); return p; }
  loadModel(m.f).then((src) => {
    if (!R || R.pivots[i] !== p) return;
    if (!src) { p.add(imagePlane(item)); return; }
    const o = src.clone(true);
    if (m.rx) o.rotation.x = m.rx;
    if (m.ry) o.rotation.y = m.ry;
    o.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o); const size = box.getSize(new THREE.Vector3()); const c = box.getCenter(new THREE.Vector3());
    const k = (1.55 * (m.k || 1)) / Math.max(size.x, size.y, size.z);
    const inner = new THREE.Group(); inner.add(o);
    o.position.sub(c); inner.scale.setScalar(k); inner.position.y = (size.y * k) / 2;
    o.traverse((n) => {
      if (!n.isMesh) return;
      n.castShadow = true; n.receiveShadow = true;
      if (m.tint && n.material && !n.material.userData.tinted) {
        n.material = n.material.clone(); n.material.userData.tinted = true;
        n.material.color = new THREE.Color(m.tint); n.material.roughness = 0.55;
      }
    });
    collectTextures(o);
    if (R.style === 'pixel') collectAndPixelate(o);
    p.add(inner);
  });
  return p;
}
function collectAndPixelate(o) {
  o.traverse((n) => {
    if (!n.isMesh) return;
    for (const mt of Array.isArray(n.material) ? n.material : [n.material]) {
      for (const k of ['map', 'emissiveMap']) if (mt && mt[k] && !(mt[k].image instanceof HTMLCanvasElement)) pixelate(mt[k], true);
    }
  });
}

function setItems(items) {
  R.pivots.forEach((p) => R.scene.remove(p));
  R.items = items;
  R.pivots = items.map((it, i) => { const p = buildPivot(it, i); R.scene.add(p); return p; });
}

const wrap = (d, n) => { d = ((d % n) + n) % n; return d > n / 2 ? d - n : d; };

function frame(now) {
  if (!R || !R.running) return;
  R.raf = requestAnimationFrame(frame);
  // Nur zeichnen, wenn die Bühne sichtbar ist (anderer Reiter, Spiel läuft, Fenster versteckt → Pause)
  if (document.hidden || !R.stage || !R.stage.isConnected || !R.stage.offsetParent) { R.t0 = now; return; }
  const dt = Math.min(0.05, (now - (R.t0 || now)) / 1000); R.t0 = now;
  const n = Math.max(1, R.pivots.length);
  R.cur += (R.target - R.cur) * Math.min(1, dt * 6);
  R.sway += dt;
  const step = (Math.PI * 2) / Math.max(n, 6); // wenige Konsolen: nicht über den ganzen Kreis verteilen
  const ring = 3.1;
  const s = R.size;
  R.pivots.forEach((p, i) => {
    const d = wrap(i - R.cur, n); const a = d * step; const f = Math.max(0, 1 - Math.abs(d));
    const hide = Math.abs(a) > Math.PI * 0.95;
    p.visible = !hide;
    p.position.set(Math.sin(a) * ring * 1.45, 0, (Math.cos(a) - 1) * ring + f * 1.1);
    p.scale.setScalar((0.74 + f * 0.8) * s);
    p.position.y = 0.14 + (still ? 0 : Math.sin(R.sway * 1.3 + i) * 0.06 * (0.4 + f));
    p.rotation.y = -a * 0.55 + (still ? 0 : f * Math.sin(R.sway * 0.5) * 0.55);
    p.rotation.z = still ? 0 : Math.sin(R.sway * 0.9 + i * 1.7) * 0.02;
  });
  R.glow.scale.setScalar(s); R.plat.scale.setScalar(s);
  R.renderer.render(R.scene, R.cam);
}

function resize() {
  if (!R || !R.stage) return;
  const w = R.stage.clientWidth; const h = R.stage.clientHeight;
  if (!w || !h) return;
  R.renderer.setPixelRatio(R.style === 'pixel' ? 0.34 : Math.min(window.devicePixelRatio || 1, 1.5));
  R.renderer.setSize(w, h, false);
  R.cam.aspect = w / h;
  // Kamera so weit weg, dass die große Konsole (mit Regler „Größe“) hineinpasst
  const z = (w / h < 1 ? 10.5 : 6.9) * (0.55 + 0.45 * R.size);
  R.cam.position.set(0, 1.85 * (0.8 + 0.2 * R.size), z);
  R.cam.lookAt(0, 0.5 * R.size, 0.4);
  R.cam.updateProjectionMatrix();
}

function onClick(e) {
  if (!R || !R.onPick) return;
  const r = R.canvas.getBoundingClientRect();
  const v = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  const ray = new THREE.Raycaster(); ray.setFromCamera(v, R.cam);
  const hit = ray.intersectObjects(R.pivots.filter((p) => p.visible), true)[0];
  let o = hit && hit.object;
  while (o && o.userData.i === undefined) o = o.parent;
  if (o) R.onPick(o.userData.i);
}

function sigOf(items) { return items.map((x) => `${x.key}|${x.label}|${x.image || ''}|${x.color || ''}`).join(';'); }

function attach(stage, items, opts = {}) {
  if (!R) init();
  if (R.stage && R.stage !== stage) R.ro.unobserve(R.stage);
  R.stage = stage; R.onPick = opts.onPick || null;
  stage.appendChild(R.canvas);
  R.ro.observe(stage);
  const sig = sigOf(items);
  if (sig !== R.sig) { R.sig = sig; setItems(items); }
  if (typeof opts.index === 'number') { R.target = opts.index; if (opts.jump) R.cur = opts.index; }
  resize();
  if (!R.running) { R.running = true; R.t0 = 0; R.raf = requestAnimationFrame(frame); }
}

function select(i) {
  if (!R) return;
  const n = R.pivots.length || 1;
  // kürzester Weg rundherum
  let d = i - (((R.target % n) + n) % n);
  if (d > n / 2) d -= n; if (d < -n / 2) d += n;
  R.target += d;
}

function configure(o = {}) {
  if (!R) init();
  if (o.style && o.style !== R.style) { R.style = o.style; applyStyle(); }
  if (o.size && o.size !== R.size) { R.size = Math.max(0.5, Math.min(1.8, Number(o.size) || 1)); resize(); }
}

function detach() {
  if (!R) return;
  R.running = false; cancelAnimationFrame(R.raf);
  if (R.canvas.parentElement) R.canvas.remove();
}

window.Carousel3D = { supported, attach, select, configure, detach, hasModel: (k) => !!MODELS[k] };
