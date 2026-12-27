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
  md: { f: 'megadrive' },
  nes: { f: 'nes' },
  nds: { f: 'nds', k: 0.9, dark: ['Tela', 'Texto'] },
  switch2: { f: 'switch2', rx: Math.PI / 2, ry: -Math.PI / 2, k: 1.1 },
  wii: { f: 'wii', k: 0.9 },
  psp: { f: 'psp', k: 1.05 },
  '3ds': { f: '3ds', k: 0.9 },
  gb: { f: 'gb', ry: Math.PI / 2, k: 0.85 },
  gbc: { f: 'gbc', k: 0.85 },
  dc: { f: 'dc' },
  saturn: { f: 'saturn' },
  x360: { f: 'x360', k: 0.95 },
  ps3: { f: 'ps3' },
  wiiu: { f: 'wiiu' },
  vita: { f: 'vita', k: 1.05 },
  sms: { f: 'sms' },
  xbox: { f: 'xbox' }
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

// ---------- Konsolen ohne fertiges Modell: selbst gebautes 3D-Gehäuse (abgerundet, Konsolenfarbe, Namensschild, Schacht, Anschlüsse) ----------
function roundedBox(w, h, d, r) {
  const sh = new THREE.Shape();
  sh.moveTo(-w / 2 + r, -d / 2); sh.lineTo(w / 2 - r, -d / 2); sh.quadraticCurveTo(w / 2, -d / 2, w / 2, -d / 2 + r);
  sh.lineTo(w / 2, d / 2 - r); sh.quadraticCurveTo(w / 2, d / 2, w / 2 - r, d / 2); sh.lineTo(-w / 2 + r, d / 2);
  sh.quadraticCurveTo(-w / 2, d / 2, -w / 2, d / 2 - r); sh.lineTo(-w / 2, -d / 2 + r); sh.quadraticCurveTo(-w / 2, -d / 2, -w / 2 + r, -d / 2);
  const g = new THREE.ExtrudeGeometry(sh, { depth: h, bevelEnabled: true, bevelThickness: r * 0.6, bevelSize: r * 0.5, bevelSegments: 4, curveSegments: 8 });
  g.rotateX(-Math.PI / 2); g.translate(0, 0, 0); g.computeVertexNormals();
  return g;
}
function genericConsole(item) {
  const g = new THREE.Group();
  const color = new THREE.Color(item.color || '#4a4a5a');
  const dark = color.clone().multiplyScalar(0.35);
  const isAdd = item.key === 'add';
  const W = 1.55; const H = 0.36; const D = 1.05;
  const body = new THREE.Mesh(roundedBox(W, H, D, 0.08), new THREE.MeshStandardMaterial({ color, metalness: 0.15, roughness: 0.45 }));
  body.castShadow = true; body.receiveShadow = true; g.add(body);
  // Deckel-Platte oben (etwas dunkler) mit Schacht
  const top = new THREE.Mesh(roundedBox(W * 0.86, 0.05, D * 0.62, 0.05), new THREE.MeshStandardMaterial({ color: color.clone().multiplyScalar(0.7), roughness: 0.5 }));
  top.position.set(0, H + 0.04, -D * 0.1); top.castShadow = true; g.add(top);
  const slot = new THREE.Mesh(new THREE.BoxGeometry(W * 0.5, 0.03, 0.09), new THREE.MeshStandardMaterial({ color: '#0b0b10', roughness: 0.8 }));
  slot.position.set(0, H + 0.1, -D * 0.12); g.add(slot);
  // Namensschild vorne
  const label = textTexture(512, 128, (x, w, h) => {
    x.fillStyle = '#' + dark.getHexString(); x.fillRect(0, 0, w, h);
    x.fillStyle = 'rgba(255,255,255,.95)'; x.font = 'bold 64px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    let t = isAdd ? '+  Neue Konsole' : String(item.label || ''); while (t.length > 3 && x.measureText(t).width > w - 40) t = t.slice(0, -1);
    x.fillText(t, w / 2, h / 2 + 4);
  });
  R.textures.add(label);
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.62, W * 0.62 / 4), new THREE.MeshStandardMaterial({ map: label, roughness: 0.35, metalness: 0.1 }));
  plate.position.set(-W * 0.08, H * 0.52, D / 2 + 0.051); g.add(plate);
  // eigenes Logo (Einstellungen → Konsole → Logo) oben drauf
  if (item.image && !/consoles\//.test(item.image)) {
    new THREE.TextureLoader().load(item.image, (t) => {
      t.colorSpace = THREE.SRGBColorSpace; R.textures.add(t);
      const a = (t.image.width || 1) / (t.image.height || 1);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.5 * a, 0.5), new THREE.MeshStandardMaterial({ map: t, transparent: true, alphaTest: 0.05 }));
      m.rotation.x = -Math.PI / 2; m.position.set(0, H + 0.075, D * 0.15); g.add(m);
    });
  }
  // Power-Knopf, Lämpchen, zwei Controller-Anschlüsse
  const btn = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.04, 24), new THREE.MeshStandardMaterial({ color: '#d9d9e0', roughness: 0.3 }));
  btn.rotation.x = Math.PI / 2; btn.position.set(W * 0.36, H * 0.55, D / 2 + 0.06); g.add(btn);
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 8), new THREE.MeshBasicMaterial({ color: isAdd ? '#22d3ee' : '#ff3b3b' }));
  led.position.set(W * 0.27, H * 0.55, D / 2 + 0.06); g.add(led);
  for (const x of [-W * 0.3, -W * 0.14]) {
    const port = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.07, 0.03), new THREE.MeshStandardMaterial({ color: '#111116', roughness: 0.7 }));
    port.position.set(x, H * 0.2, D / 2 + 0.05); g.add(port);
  }
  return g;
}

function buildPivot(item, i) {
  const p = new THREE.Group(); p.userData.i = i;
  const m = MODELS[item.key];
  if (!m) { p.add(genericConsole(item)); return p; }
  loadModel(m.f).then((src) => {
    if (!R || R.pivots[i] !== p) return;
    if (!src) { p.add(genericConsole(item)); return; }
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
      // Bildschirme mit Platzhalter-Text (z.B. „Blender“) dunkel und spiegelnd machen
      if (m.dark && n.material && m.dark.includes(n.material.name)) {
        n.material = new THREE.MeshStandardMaterial({ color: '#0b0d14', metalness: 0.2, roughness: 0.15 });
      }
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

/* =====================================================================================
 * Spiele-Regal: Spiele als 3D-Spielehüllen (Cover vorne, Rücken mit Titel) auf Regalbrettern.
 * Die normalen Kacheln bleiben als unsichtbare Platzhalter im Raster (Steuerung, Maus, Scrollen wie gehabt);
 * jede Hülle wird jedes Bild genau dort gezeichnet, wo ihre Kachel liegt.
 *   Shelf3D.attach(container)   – Bühne über das Raster legen (#gridWrap), Kacheln: .card.box3d mit data-cover, data-key, data-color, data-name
 *   Shelf3D.configure({ style }) – 'pixel' | 'normal'
 *   Shelf3D.detach()
 * ===================================================================================== */
// Hüllen-Tiefe im Verhältnis zur Höhe (DVD-Hülle, CD-Hülle, Pappschachtel …)
const BOX_DEPTH = {
  ps2: 0.13, ps3: 0.12, gc: 0.12, wii: 0.12, switch: 0.09, xbox: 0.13, x360: 0.13, psp: 0.1, vita: 0.08, nds: 0.12, '3ds': 0.12,
  ps1: 0.08, saturn: 0.08, dc: 0.08, pce: 0.08,
  snes: 0.26, n64: 0.26, nes: 0.18, gb: 0.22, gbc: 0.22, gba: 0.24, md: 0.14, sms: 0.14
};
const BOX_ASPECT = { snes: 1.38, n64: 1.38, ps1: 1.1, saturn: 0.9, dc: 1.1, gb: 0.98, gbc: 0.98, gba: 0.98, switch: 0.62 }; // vor dem Laden des Covers

let S = null;
const coverCache = new Map(); // url → { p: Promise, tex, aspect }

function paused(el) {
  if (document.hidden || !el || !el.isConnected || !el.offsetParent) return true;
  const run = document.getElementById('running');
  return !!(run && !run.classList.contains('hidden'));
}

function shelfInit() {
  const canvas = document.createElement('canvas');
  canvas.className = 'shelf3d-canvas';
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.5;
  const cam = new THREE.PerspectiveCamera(30, 1, 10, 10000);
  const key = new THREE.DirectionalLight('#ffffff', 2.2); key.position.set(-0.4, 1, 0.9);
  const hemi = new THREE.HemisphereLight('#c9bfff', '#0b0a18', 0.7);
  const spot = new THREE.PointLight('#b4a6ff', 0, 0, 0); // folgt der gewählten Hülle
  scene.add(key, hemi, spot);
  S = {
    canvas, renderer, scene, cam, spot, container: null, running: false, raf: 0, t0: 0, t: 0, style: 'pixel',
    entries: new Map(), boards: [], geo: new THREE.BoxGeometry(1, 1, 1), w: 0, h: 0, pr: 0,
    boardMat: new THREE.MeshStandardMaterial({ color: '#25223b', metalness: 0.35, roughness: 0.38 }),
    edgeMat: new THREE.MeshBasicMaterial({ color: '#8f7bff' })
  };
}

function loadCover(url) {
  if (!coverCache.has(url)) {
    const c = { tex: null, aspect: 0 };
    const loader = new THREE.TextureLoader();
    // Eigenes Protokoll mit CORS, lokale Dateien ohne
    loader.crossOrigin = /^agsromm:|^https?:/.test(url) ? 'anonymous' : undefined;
    c.p = new Promise((res) => loader.load(url, (t) => {
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
      c.tex = t; c.aspect = Math.max(0.5, Math.min(1.7, (t.image.width || 2) / (t.image.height || 3)));
      res(c);
    }, undefined, () => res(c)));
    coverCache.set(url, c);
    if (coverCache.size > 400) { // älteste wieder freigeben
      const [k, old] = coverCache.entries().next().value;
      if (old.tex) old.tex.dispose();
      coverCache.delete(k);
    }
  }
  return coverCache.get(url);
}

function textTexture(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function shade(hex, f) {
  const c = new THREE.Color(hex || '#444'); c.multiplyScalar(f); return '#' + c.getHexString();
}

function makeEntry(card) {
  const d = card.dataset;
  const color = d.color || '#3a3a50';
  const name = d.name || '';
  const spine = textTexture(64, 512, (x, w, h) => {
    const g = x.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, shade(color, 0.55)); g.addColorStop(0.5, shade(color, 0.9)); g.addColorStop(1, shade(color, 0.55));
    x.fillStyle = g; x.fillRect(0, 0, w, h);
    x.save(); x.translate(w / 2, h - 18); x.rotate(-Math.PI / 2);
    x.fillStyle = 'rgba(255,255,255,.93)'; x.font = 'bold 30px sans-serif'; x.textBaseline = 'middle';
    let t = name; while (t.length > 3 && x.measureText(t).width > h - 90) t = t.slice(0, -2);
    x.fillText(t === name ? t : t + '…', 0, 0);
    x.restore();
    x.fillStyle = 'rgba(0,0,0,.35)'; x.fillRect(0, 0, w, 54);
    x.fillStyle = '#fff'; x.font = 'bold 18px sans-serif'; x.textAlign = 'center';
    x.fillText(String(d.short || '').slice(0, 5), w / 2, 34);
  });
  const placeholder = textTexture(256, 384, (x, w, h) => {
    const g = x.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, color); g.addColorStop(1, '#0d0d16');
    x.fillStyle = g; x.fillRect(0, 0, w, h);
    x.fillStyle = '#fff'; x.font = 'bold 28px sans-serif'; x.textAlign = 'center';
    const words = name.split(/\s+/); let line = ''; let y = h * 0.45;
    for (const wd of words) {
      if (x.measureText(line + ' ' + wd).width > w - 30 && line) { x.fillText(line, w / 2, y); y += 34; line = wd; } else line = line ? line + ' ' + wd : wd;
    }
    x.fillText(line, w / 2, y);
  });
  const front = new THREE.MeshStandardMaterial({ map: placeholder, roughness: 0.42, metalness: 0.05, emissive: new THREE.Color('#7c5cff'), emissiveIntensity: 0 });
  const back = new THREE.MeshStandardMaterial({ map: placeholder, color: '#5a5a66', roughness: 0.6 });
  const side = new THREE.MeshStandardMaterial({ map: spine, roughness: 0.5 });
  const cap = new THREE.MeshStandardMaterial({ color: shade(color, 0.45), roughness: 0.6 });
  // Würfel-Seiten: +x, -x, +y, -y, +z (vorne), -z (hinten)
  const mesh = new THREE.Mesh(S.geo, [side, side, cap, cap, front, back]);
  const e = { card, mesh, front, back, spine, placeholder, s: 0, aspect: BOX_ASPECT[d.key] || 0.7, depth: BOX_DEPTH[d.key] || 0.13, url: '' };
  if (d.cover) {
    e.url = d.cover;
    const c = loadCover(d.cover);
    const apply = () => { if (c.tex) { front.map = c.tex; back.map = c.tex; front.needsUpdate = back.needsUpdate = true; e.aspect = c.aspect; } };
    if (c.tex) apply(); else c.p.then(apply);
  }
  S.scene.add(mesh);
  return e;
}
function dropEntry(e) {
  if (OPEN && OPEN.e === e) shelfClose();
  S.scene.remove(e.mesh);
  e.spine.dispose(); e.placeholder.dispose();
  for (const m of e.mesh.material) m.dispose();
}

function board(i) {
  if (!S.boards[i]) {
    const g = new THREE.Group();
    const b = new THREE.Mesh(S.geo, S.boardMat);
    const edge = new THREE.Mesh(S.geo, S.edgeMat);
    g.add(b, edge); g.userData = { b, edge };
    S.scene.add(g); S.boards[i] = g;
  }
  return S.boards[i];
}

function shelfFrame(now) {
  if (!S || !S.running) return;
  S.raf = requestAnimationFrame(shelfFrame);
  const box = S.container;
  if (paused(box)) { S.t0 = now; return; }
  const dt = Math.min(0.05, (now - (S.t0 || now)) / 1000); S.t0 = now; S.t += dt;
  const W = box.clientWidth; const H = box.clientHeight;
  if (!W || !H) return;
  const pr = S.style === 'pixel' ? 0.5 : Math.min(window.devicePixelRatio || 1, 1.5);
  if (W !== S.w || H !== S.h || pr !== S.pr) {
    S.w = W; S.h = H; S.pr = pr;
    S.renderer.setPixelRatio(pr); S.renderer.setSize(W, H, false);
    S.canvas.style.imageRendering = S.style === 'pixel' ? 'pixelated' : 'auto';
    // Eine Welteinheit = ein Bildschirmpixel auf der Ebene z = 0
    const D = (H / 2) / Math.tan(THREE.MathUtils.degToRad(15));
    S.cam.aspect = W / H; S.cam.position.set(0, 0, D); S.cam.near = D / 20; S.cam.far = D * 4; S.cam.updateProjectionMatrix();
  }
  const cr = box.getBoundingClientRect();
  const seen = new Set();
  const rows = new Map();
  let sel = null;
  box.querySelectorAll('.card.box3d').forEach((card) => {
    const r = card.getBoundingClientRect();
    if (r.bottom < cr.top - 40 || r.top > cr.bottom + 40 || r.width < 4) return;
    let e = S.entries.get(card);
    if (e && e.url !== (card.dataset.cover || '')) { dropEntry(e); e = null; }
    if (!e) { e = makeEntry(card); S.entries.set(card, e); }
    seen.add(card);
    const on = card.classList.contains('selected');
    e.s += ((on ? 1 : 0) - e.s) * Math.min(1, dt * 9);
    // Front in die Kachel einpassen, unten auf dem Brett stehend
    let w = r.width; let h = w / e.aspect;
    if (h > r.height) { h = r.height; w = h * e.aspect; }
    const d = h * e.depth;
    const cx = r.left + r.width / 2 - cr.left - W / 2;
    const bottom = r.bottom - cr.top;
    const m = e.mesh;
    const k = 1 + e.s * 0.1;
    m.scale.set(w * k, h * k, d * k);
    m.position.set(cx, H / 2 - bottom + (h * k) / 2 + e.s * (10 + Math.sin(S.t * 1.7) * 4), -d / 2 + e.s * w * 0.55);
    m.rotation.set(e.s * -0.04, e.s * Math.sin(S.t * 0.8) * 0.32, 0);
    e.front.emissiveIntensity = e.s * 0.12;
    if (on) sel = m;
    // Regalbrett je Reihe
    const sec = card.closest('.shelf');
    const rk = (sec ? [...box.querySelectorAll('.shelf')].indexOf(sec) : 0) + ':' + Math.round(bottom / 8);
    const row = rows.get(rk) || { l: Infinity, r: -Infinity, bottom, d: 0 };
    row.l = Math.min(row.l, r.left - cr.left); row.r = Math.max(row.r, r.right - cr.left); row.d = Math.max(row.d, d); row.bottom = Math.max(row.bottom, bottom);
    rows.set(rk, row);
  });
  for (const [card, e] of S.entries) if (!seen.has(card)) { dropEntry(e); S.entries.delete(card); }
  let bi = 0;
  for (const row of rows.values()) {
    const g = board(bi++); g.visible = true;
    const bw = row.r - row.l + 36; const bd = Math.max(40, row.d * 1.6 + 24);
    g.position.set(row.l - 18 + bw / 2 - W / 2, H / 2 - row.bottom - 7, -row.d * 0.5);
    g.userData.b.scale.set(bw, 14, bd);
    g.userData.edge.scale.set(bw, 2.5, 2);
    g.userData.edge.position.set(0, 5.5, bd / 2);
  }
  for (; bi < S.boards.length; bi++) S.boards[bi].visible = false;
  if (OPEN) openFrame(dt);
  else if (sel) { S.spot.intensity = 2.2; S.spot.position.set(sel.position.x, sel.position.y + sel.scale.y * 0.6, sel.position.z + 260); }
  else S.spot.intensity = 0;
  S.renderer.render(S.scene, S.cam);
}

function shelfAttach(container) {
  if (!S) shelfInit();
  S.container = container;
  if (S.canvas.parentElement !== container) container.appendChild(S.canvas);
  if (!S.running) { S.running = true; S.t0 = 0; S.raf = requestAnimationFrame(shelfFrame); }
}
function shelfDetach() {
  if (!S) return;
  S.running = false; cancelAnimationFrame(S.raf);
  for (const e of S.entries.values()) dropEntry(e);
  S.entries.clear();
  if (S.canvas.parentElement) S.canvas.remove();
}
function shelfConfigure(o = {}) {
  if (!S) shelfInit();
  if (o.style) S.style = o.style;
}

// ---------- Spielstart: Hülle kommt nach vorn und klappt auf (Disc dreht sich / Modul steckt drin) ----------
const CART = new Set(['snes', 'n64', 'nes', 'gb', 'gbc', 'gba', 'md', 'sms', 'nds', '3ds', 'switch', 'pce']);
function discTexture() {
  return textTexture(256, 256, (x, w) => {
    const r = w / 2;
    const g = x.createConicGradient ? x.createConicGradient(0, r, r) : null;
    if (g) { ['#e8e8f0', '#b7f0ff', '#f6c6ff', '#fff7b0', '#c9ffd6', '#e8e8f0'].forEach((c, i, a) => g.addColorStop(i / (a.length - 1), c)); x.fillStyle = g; }
    else x.fillStyle = '#dcdce6';
    x.beginPath(); x.arc(r, r, r - 2, 0, Math.PI * 2); x.fill();
    x.fillStyle = 'rgba(255,255,255,.35)'; x.beginPath(); x.arc(r, r, r * 0.34, 0, Math.PI * 2); x.fill();
    x.globalCompositeOperation = 'destination-out'; x.beginPath(); x.arc(r, r, r * 0.14, 0, Math.PI * 2); x.fill();
  });
}
function insideTexture() {
  return textTexture(128, 192, (x, w, h) => {
    const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#2a2a33'); g.addColorStop(1, '#111117');
    x.fillStyle = g; x.fillRect(0, 0, w, h);
    x.strokeStyle = 'rgba(255,255,255,.08)'; x.lineWidth = 3; x.strokeRect(8, 8, w - 16, h - 16);
  });
}
let OPEN = null;
function shelfOpen(card) {
  if (!S || !S.running) return Promise.resolve(false);
  const e = S.entries.get(card);
  if (!e) return Promise.resolve(false);
  shelfClose();
  const key = card.dataset.key || '';
  const cart = CART.has(key);
  const g = new THREE.Group();
  const inside = insideTexture();
  const inner = new THREE.MeshStandardMaterial({ map: inside, roughness: 0.7 });
  const [side, , cap, , front, back] = e.mesh.material;
  const body = new THREE.Mesh(S.geo, [side, side, cap, cap, inner, back]);
  const hinge = new THREE.Group();
  const lid = new THREE.Mesh(S.geo, [cap, cap, cap, cap, front, inner]);
  hinge.add(lid); g.add(body, hinge);
  let item; let spin = null;
  if (cart) {
    item = new THREE.Group();
    const shell = new THREE.Mesh(S.geo, new THREE.MeshStandardMaterial({ color: '#8c8c96', roughness: 0.55 }));
    const label = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map: front.map, roughness: 0.5 }));
    item.add(shell, label); item.userData = { shell, label };
  } else {
    const dt = discTexture();
    item = new THREE.Mesh(new THREE.CircleGeometry(0.5, 64), new THREE.MeshStandardMaterial({ map: dt, metalness: 0.85, roughness: 0.18, transparent: true }));
    item.userData.tex = dt; spin = item;
  }
  g.add(item);
  // Regal dahinter abdunkeln
  const dim = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#05040b', transparent: true, opacity: 0, depthWrite: false }));
  dim.scale.set(S.w * 3, S.h * 3, 1); dim.position.z = 70; dim.renderOrder = 1;
  S.scene.add(dim);
  S.scene.add(g);
  e.mesh.visible = false;
  OPEN = { e, g, body, hinge, lid, item, spin, cart, t: 0, inside, inner, dim };
  return new Promise((res) => setTimeout(() => res(true), 1600));
}
function shelfClose() {
  if (!OPEN) return;
  S.scene.remove(OPEN.g); S.scene.remove(OPEN.dim); OPEN.dim.material.dispose();
  OPEN.inside.dispose(); OPEN.inner.dispose();
  if (OPEN.item.userData.tex) OPEN.item.userData.tex.dispose();
  OPEN.e.mesh.visible = true;
  OPEN = null;
}
const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
// pro Bild nach shelfFrame-Layout aufgerufen
function openFrame(dt) {
  const o = OPEN; if (!o) return;
  if (!o.e.mesh.parent) { shelfClose(); return; }
  o.t += dt;
  const m = o.e.mesh;
  // Größe der Hülle vorne in der Mitte: 62 % der Bildhöhe
  const a = o.e.aspect; const H = S.h; const W = S.w;
  let h = H * 0.6; let w = h * a; if (w > W * 0.34) { w = W * 0.34; h = w / a; }
  const d = Math.max(h * o.e.depth, h * 0.07);
  const p = ease(o.t / 0.45); // nach vorn fliegen
  const q = ease((o.t - 0.4) / 0.55); // aufklappen
  const from = m.position; const fs = m.scale;
  o.dim.material.opacity = 0.6 * p;
  const cw = fs.x + (w - fs.x) * p; const ch = fs.y + (h - fs.y) * p; const cd = fs.z + (d - fs.z) * p;
  o.g.position.set(from.x * (1 - p) + p * w * 0.45, from.y * (1 - p) + p * H * 0.02, from.z * (1 - p) + p * 120);
  o.g.rotation.set(0, p * 0.3 + Math.sin(o.t * 1.3) * 0.03 * q, 0);
  const lidD = cd * 0.12;
  o.body.scale.set(cw, ch, cd - lidD); o.body.position.set(0, 0, -lidD / 2);
  o.hinge.position.set(-cw / 2, 0, cd / 2 - lidD);
  o.lid.scale.set(cw, ch, lidD); o.lid.position.set(cw / 2, 0, lidD / 2);
  o.hinge.rotation.y = -1.75 * q;
  const zf = cd / 2 - lidD + 1;
  if (o.cart) {
    const { shell, label } = o.item.userData;
    const iw = cw * 0.56; const ih = Math.min(ch * 0.62, iw * 1.1);
    shell.scale.set(iw, ih, cd * 0.45);
    label.scale.set(iw * 0.82, ih * 0.6);
    label.position.set(0, ih * 0.08, cd * 0.225 + 0.5);
    o.item.position.set(0, -ch * 0.05 + q * ch * 0.05, zf - cd * 0.2 + q * cd * 0.15);
    o.item.rotation.set(0, 0, q * Math.sin(o.t * 2) * 0.03);
  } else {
    const r = Math.min(cw, ch) * 0.86;
    o.item.scale.set(r, r, 1);
    o.item.position.set(0, 0, zf + q * 6);
    o.item.rotation.z -= dt * (1 + q * 9);
  }
  S.spot.intensity = 2.6; S.spot.position.set(o.g.position.x + cw, o.g.position.y + ch * 0.6, o.g.position.z + 320);
}

window.Shelf3D = { attach: shelfAttach, detach: shelfDetach, configure: shelfConfigure, open: shelfOpen, close: shelfClose };
