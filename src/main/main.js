'use strict';
const { app, BrowserWindow, ipcMain, screen, shell, dialog, powerSaveBlocker, net, protocol, globalShortcut } = require('electron');
// Cover vom RomM-Server (mit Anmeldung, zwischengespeichert): agsromm://cover/<id>
// AleGamestation OS (Linux, Gamescope-Spielmodus)
const linuxOs = require('./linux-os');
// Gamescope stellt Xwayland bereit – Electron dort als X11-Programm starten
// Gamescope bzw. KDE-Desktop: AleGamestation über XWayland (X11) – nur so funktionieren „immer oben“ (Overlay),
// globale Tastenkürzel und das Nach-vorne-Holen zuverlässig
// Wichtig: Die Plattform muss schon beim Programmstart auf der Kommandozeile stehen. appendSwitch kommt zu spät –
// im KDE-Desktop (Wayland) lief das Hauptfenster sonst über Wayland, der Grafikprozess aber über X11, und das
// Fenster blieb unsichtbar (nur in der Taskleiste zu sehen). Daher einmal mit dem Schalter neu starten.
if (linuxOs.isOS() && !process.argv.some((a) => a.startsWith('--ozone-platform'))) {
  app.relaunch({ args: [...process.argv.slice(1), '--ozone-platform=x11'] });
  app.exit(0);
  process.exit(0);
}
protocol.registerSchemesAsPrivileged([{ scheme: 'agsromm', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const fs = require('fs');
const path = require('path');
const { ConfigStore, DEFAULT_CONFIG } = require('./config');
// AleGamestation OS vom USB-Stick (alegamestation-usb-tune setzt die Markierung): Browser-Cache in den Arbeitsspeicher,
// keine Shader-Zwischenspeicher auf dem Stick – jeder kleine Schreibzugriff bremst auf USB-Sticks die Oberfläche
if (process.platform === 'linux' && fs.existsSync('/run/alegamestation-usb')) {
  app.commandLine.appendSwitch('disk-cache-dir', path.join(require('os').tmpdir(), 'alegamestation-cache'));
  app.commandLine.appendSwitch('disk-cache-size', String(64 * 1024 * 1024));
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
}
const { scanLibrary, detectEmulators } = require('./library');
const { Launcher } = require('./launcher');
const { GamepadWatcher, BUTTONS } = require('./gamepad-watcher');
const system = require('./system');
const { Updater } = require('./updater');
const { Performance, RECOMMENDED, listRunning } = require('./performance');
const { PsHidWatcher } = require('./ps-hid-watcher');
const { Scraper } = require('./scraper');
const { HomeAssistant } = require('./homeassistant');
const { MouseMode } = require('./mouse-mode');
const { Osd } = require('./osd');
const { TouchpadMouse } = require('./touchpad');
const { Overlay } = require('./overlay');
const { NativeHelper, hwndOf } = require('./native-helper');
const media = require('./media');
const { Spotify } = require('./spotify');
const { AleClip } = require('./aleclip');
const { BtPair } = require('./bt-pair');

// Nur eine Instanz erlauben
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
// „alegamestation --to-desktop“ ohne laufende App: nichts zu minimieren
if (process.argv.includes('--to-desktop')) { app.quit(); process.exit(0); }

const store = new ConfigStore(app.getPath('userData'));
const { DebugLog, brief } = require('./debug-log');
// Debug-Modus: Einstellungen → Info & Updates oder Startparameter --ags-debug
const debug = new DebugLog({
  dir: path.join(app.getPath('userData'), 'logs'),
  isEnabled: () => process.argv.includes('--ags-debug') || process.env.AGS_DEBUG === '1' || !!(store.get().general || {}).debugMode,
  onEvent: (e) => send('debug:event', e)
});
debug.hookProcess();
// Häufige Statusabfragen nicht protokollieren (nur deren Fehler)
debug.wrapIpc(ipcMain, new Set(['game:status', 'overlay:spotify', 'pad:hidCount', 'update:get', 'debug:log', 'debug:state']));
app.on('web-contents-created', (_e, wc) => debug.attach(wc, (w) => {
  if (win && !win.isDestroyed() && w === win.webContents) return 'oberfläche';
  if (overlay.win && !overlay.win.isDestroyed() && w === overlay.win.webContents) return 'overlay';
  if (osd.win && !osd.win.isDestroyed() && w === osd.win.webContents) return 'einblendung';
  return 'fenster';
}));
const launcher = new Launcher(() => store.get(), {
  readShortcutLink: (p) => shell.readShortcutLink(p),
  openPath: (p) => shell.openPath(p),
  openExternal: (u) => shell.openExternal(u)
});
const watcher = new GamepadWatcher();
let updater = null;
const perf = new Performance();
let perfPromise = Promise.resolve([]);
const psWatcher = new PsHidWatcher();
const btPair = new BtPair();
btPair.on('progress', (step) => {
  debug.info('bluetooth', step.t, step);
  send('bt:progress', step);
  overlay.send('bt:progress', step);
});
const { CrashGuard } = require('./crash-guard');
const crashGuard = new CrashGuard({ dir: app.getPath('userData'), log: (m) => debug.info('absicherung', m) });
const aleclip = new AleClip({ getConfig: () => store.get(), trace: (m, d) => debug.info('aleclip', m, d) });
const spotify = new Spotify({
  getConfig: () => store.get(), file: path.join(app.getPath('userData'), 'spotify.json'),
  fetch: (u, o) => net.fetch(u, o), openUrl: (u) => shell.openExternal(u)
});
const ha = new HomeAssistant({ fetch: (url, opts) => net.fetch(url, opts), getConfig: () => store.get(), log: (m) => send('toast', { type: 'info', text: m }), trace: (m) => debug.info('homeassistant', m) });
// Gemeinsames Windows-Hilfsprogramm: Maus/Tastatur, Medientasten, Fenster-Fokus
const nativeHelper = new NativeHelper();
{
  // Anfragen an das Windows-Hilfsprogramm (Bildschirme, Fokus) im Debug-Modus mitschreiben
  const request = nativeHelper.request.bind(nativeHelper);
  nativeHelper.request = async (cmd, timeout) => {
    const t0 = Date.now();
    const r = await request(cmd, timeout);
    if (process.platform === 'win32' && (cmd !== 'fg' || r === '')) debug.write(r === '' && cmd !== 'fg' ? 'warn' : 'info', 'helper', `${String(cmd).slice(0, 90)} → ${r === '' ? '(keine Antwort)' : brief(r, 900)} (${Date.now() - t0} ms)`);
    return r;
  };
}
const mouseMode = new MouseMode({ getConfig: () => store.get(), send: (line) => nativeHelper.send(line) });
const osd = new Osd({ onShown: (w) => { nativeHelper.top(hwndOf(w)); linuxOs.markOverlay(w); } });
const overlay = new Overlay({ preload: path.join(__dirname, 'preload.js') });
const { ScreenKeyboard } = require('./screen-keyboard');
const screenKeyboard = new ScreenKeyboard({ preload: path.join(__dirname, 'preload.js') });
// Touchpad als Maus: außerhalb von Spielen (oder nur in der Maussteuerung)
const touchpad = new TouchpadMouse({
  send: (line) => mouseMode.send(line),
  getConfig: () => store.get(),
  isEnabled: () => {
    const m = (store.get().controller || {}).touchpadMouse || 'outsideGames';
    if (m === 'off') return false;
    if (mouseMode.active) return true;
    return m === 'outsideGames' && !launcher.isRunning();
  }
});
let startupNotes = [];
let mainWindowCreated = false;
let win = null;
let library = { systems: [], games: [] };
let quitting = false;
let displaySwitched = false;

const isDev = process.argv.includes('--dev');
// Startoption "--no-display-switch" überspringt das Umschalten (z.B. zum Testen am Schreibtisch)
const skipDisplaySwitch = process.argv.includes('--no-display-switch');
// Einrichtungsmodus ("--setup", Desktop-Verknüpfung): nur Einstellungen ändern – kein Fernseher, keine Bildschirm-/
// Tonumschaltung, keine Hintergrundprogramme anhalten; Fenster auf dem Hauptbildschirm
// „--pc“ / Auswahl „Am PC“ beim Start: wie Einrichtungsmodus (nichts umstellen), aber ganz normal die Bibliothek zum Spielen
// „--tv“: ohne Rückfrage direkt in den Konsolenmodus (z.B. nach „Auf den Fernseher wechseln“)
const forceTv = process.argv.includes('--tv');
let pcMode = process.argv.includes('--pc');
let setupMode = process.argv.includes('--setup') || pcMode;
// Beim Start fragen „Fernseher oder am PC?“ – solange die Frage offen ist, bleibt alles unverändert
let choosing = false;
let startChoice = null; // { resolve, fallback }
function startMode() { return cfg().general.startMode || 'ask'; } // 'ask' | 'tv' | 'pc'
let chooserWin = null;
const afterUpdateFile = () => path.join(app.getPath('userData'), 'after-update.json');
/** Gerade nach einem Update neu gestartet? → { mode, from } (einmalig, max. 2 Stunden alt) */
let afterUpdate = null;
function readAfterUpdate() {
  try {
    const j = JSON.parse(fs.readFileSync(afterUpdateFile(), 'utf8'));
    fs.rmSync(afterUpdateFile(), { force: true });
    if (j && Date.now() - (j.at || 0) < 2 * 3600 * 1000) return j;
  } catch { /* keine Datei */ }
  return null;
}
/** Kleines Startfenster „Wo möchtest du spielen?“ → 'tv' | 'pc' | null (geschlossen = nicht starten) */
function askStartChoice() {
  return new Promise((resolve) => {
    const d = screen.getPrimaryDisplay();
    const w = 720; const h = 420;
    chooserWin = new BrowserWindow({
      x: Math.round(d.bounds.x + (d.bounds.width - w) / 2), y: Math.round(d.bounds.y + (d.bounds.height - h) / 2), width: w, height: h,
      frame: false, transparent: true, resizable: false, maximizable: false, fullscreenable: false, show: false, alwaysOnTop: true,
      backgroundColor: '#00000000', title: 'AleGamestation', icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }
    });
    let done = false;
    const finish = (c) => {
      if (done) return;
      done = true;
      startChoice = null;
      const w2 = chooserWin; chooserWin = null;
      if (w2 && !w2.isDestroyed()) w2.destroy();
      resolve(c);
    };
    startChoice = { resolve: finish, fallback: null };
    chooserWin.on('closed', () => finish(null));
    chooserWin.once('ready-to-show', () => {
      // Windows gibt einem neu gestarteten Programm (z.B. nach dem Update-Installer) oft keinen Fokus –
      // ganz nach vorne holen und mehrfach nachfassen, damit die Frage nicht unbemerkt im Hintergrund abläuft
      const front = () => {
        if (!chooserWin || chooserWin.isDestroyed()) return;
        chooserWin.setAlwaysOnTop(true, 'screen-saver');
        chooserWin.show();
        chooserWin.focus();
        nativeHelper.front(hwndOf(chooserWin), true);
      };
      front();
      setTimeout(front, 600);
      setTimeout(front, 1800);
    });
    chooserWin.loadFile(path.join(__dirname, '..', 'renderer', 'choose.html'));
  });
}

function cfg() {
  return store.get();
}

function send(channel, payload) {
  if (channel === 'toast' && payload && debug) debug.write(payload.type === 'error' ? 'error' : 'info', 'meldung', payload.text || '');
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------- Bildschirme / Fernseher ----------
let knownDisplays = []; // letzte Liste aus listDisplays() (für die Fensterplatzierung)
let tvOnlyState = null; // { prevPrimary } solange "Nur Fernseher" aktiv ist
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Pixel-Rechteck (Windows) in Electron-Koordinaten umrechnen */
function toDip(r) {
  try { return screen.screenToDipRect(null, r); } catch { return r; }
}

/** Electron-Bildschirm zu einem Windows-Bildschirm finden: Mittelpunkt liegt darin, sonst gleicher Name */
function matchElectron(w, all) {
  if (w.active && w.w > 0) {
    const r = toDip({ x: w.x, y: w.y, width: w.w, height: w.h });
    const cx = r.x + r.width / 2; const cy = r.y + r.height / 2;
    const hit = all.find((d) => cx >= d.bounds.x && cx < d.bounds.x + d.bounds.width && cy >= d.bounds.y && cy < d.bounds.y + d.bounds.height);
    if (hit) return hit;
  }
  return w.active && w.name ? all.find((d) => d.label && d.label === w.name) || null : null;
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');

/** Alle angeschlossenen Bildschirme mit echtem Namen (z.B. "LG TV"), auch ausgeschaltete */
async function listDisplays() {
  const el = screen.getAllDisplays();
  const primaryId = screen.getPrimaryDisplay().id;
  let win32 = [];
  try { const j = await nativeHelper.request('displays', 15000); win32 = j ? JSON.parse(j) : []; } catch { win32 = []; }
  let list;
  if (win32.length) {
    list = win32.map((w, i) => {
      const e = matchElectron(w, el);
      const generic = !w.name || /pnp|plug and play|generic/i.test(w.name);
      return {
        key: w.key, device: w.device, name: (!generic && w.name) || (e && e.label) || `Bildschirm ${i + 1}`,
        width: w.w, height: w.h, hz: w.hz, x: w.x, y: w.y, primary: !!w.primary, active: w.active !== false, electronId: e ? e.id : null
      };
    });
  } else {
    list = el.map((d, i) => ({ key: 'e:' + d.id, device: '', name: d.label || `Bildschirm ${i + 1}`, width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor), x: Math.round(d.bounds.x * d.scaleFactor), y: Math.round(d.bounds.y * d.scaleFactor), primary: d.id === primaryId, active: true, electronId: d.id }));
  }
  knownDisplays = list;
  return list;
}

/** Den gewählten Fernseher in einer Bildschirmliste finden (Gerätename, sonst Name) */
function findTv(list) {
  const tv = cfg().display.tv;
  if (!tv) return null;
  return list.find((x) => x.key === tv.key) || list.find((x) => tv.name && x.name === tv.name) || null;
}

function targetDisplay() {
  const displays = screen.getAllDisplays();
  if (setupMode || choosing) return screen.getPrimaryDisplay();
  const t = String(cfg().general.targetDisplay || 'primary');
  if (t === 'tv') {
    const tv = findTv(knownDisplays);
    const d = tv && displays.find((x) => x.id === tv.electronId);
    if (d) return d;
  } else if (t.startsWith('id:')) {
    const d = displays.find((x) => String(x.id) === t.slice(3));
    if (d) return d;
  } else if (t !== 'primary' && displays[Number(t)]) return displays[Number(t)];
  return screen.getPrimaryDisplay();
}

/**
 * Gewählten Fernseher verwenden.
 *  mode 'only'    = einziger Bildschirm und Hauptbildschirm (andere aus)
 *  mode 'primary' = alle Bildschirme bleiben an, der TV wird Hauptbildschirm (Spiele starten dort)
 */
async function applyTvOnly(manual = false, mode = 'only') {
  const d = cfg().display;
  const tv = d.tv;
  if (!tv) return { ok: false, error: 'Kein Fernseher ausgewählt (Einstellungen → Bild & Ton)' };
  let list = await listDisplays();
  let entry = findTv(list);
  if (!entry) {
    // Fernseher noch nicht angeschlossen/erkannt (z.B. gerade per Home Assistant eingeschaltet): warten
    const deadline = Date.now() + (d.tvWaitSeconds || 15) * 1000;
    while (!entry && Date.now() < deadline) {
      await sleep(1500);
      list = await listDisplays();
      entry = findTv(list);
    }
  }
  if (!entry) return { ok: false, error: `Fernseher „${tv.name}“ wurde nicht gefunden – ist er eingeschaltet und angeschlossen?` };
  if (/^e:/.test(entry.key)) return { ok: false, error: 'Umschalten auf den Fernseher ist nur unter Windows möglich' };
  if (!tvOnlyState) {
    const prev = list.find((x) => x.primary && x.active);
    tvOnlyState = { mode, saved: await nativeHelper.request('save', 10000), prevPrimary: prev && prev.key !== entry.key ? prev.key : '' };
  }
  tvOnlyState.mode = mode;
  if (mode === 'only' ? !(entry.primary && list.filter((x) => x.active).length === 1) : !entry.primary) {
    const r = await nativeHelper.request(`${mode === 'only' ? 'tvonly' : 'primary'} ${b64(entry.key)}`, 15000);
    if (r !== '0') return { ok: false, error: `Windows konnte nicht auf den Fernseher umschalten (Code ${r || 'keine Antwort'})` };
  }
  displaySwitched = true;
  if (!manual) await sleep(d.switchDelayMs || 2500);
  setTimeout(() => listDisplays().then(placeWindow).catch(() => {}), 1500);
  return { ok: true, name: entry.name };
}

/** Fernseher in Windows einschalten (erweitern), falls er deaktiviert ist. @param {boolean} wait warten, bis er erkannt wird */
async function activateTv(wait = false) {
  const d = cfg().display;
  if (!d.tv) return { ok: false, error: 'Kein Fernseher ausgewählt (Einstellungen → Bild & Ton)' };
  let list = await listDisplays();
  let entry = findTv(list);
  const deadline = Date.now() + (wait ? (d.tvWaitSeconds || 15) * 1000 : 0);
  while (!entry && Date.now() < deadline) {
    await sleep(1500);
    list = await listDisplays();
    entry = findTv(list);
  }
  if (!entry) return { ok: false, error: `Fernseher „${d.tv.name}“ ist nicht verbunden oder ausgeschaltet` };
  if (entry.active) return { ok: true, already: true };
  if (/^e:/.test(entry.key)) return { ok: false, error: 'Aktivieren geht nur unter Windows' };
  if (!tvOnlyState) {
    const prev = list.find((x) => x.primary && x.active);
    tvOnlyState = { mode: 'activate', saved: await nativeHelper.request('save', 10000), prevPrimary: prev ? prev.key : '' };
  }
  const r = await nativeHelper.request(`activate ${b64(entry.key)}`, 15000);
  if (r !== '0') return { ok: false, error: `Windows konnte den Fernseher nicht einschalten (Code ${r || 'keine Antwort'})` };
  displaySwitched = true;
  debug.info('anzeige', `Fernseher in Windows eingeschaltet: ${entry.name}`);
  await sleep(1500);
  setTimeout(() => listDisplays().then(placeWindow).catch(() => {}), 500);
  return { ok: true, activated: true, name: entry.name };
}

// ---------- Taskleiste ausblenden (randlose Vollbild-Emulatoren würden sonst von ihr überdeckt) ----------
let taskbarHidden = false;
function taskbarMode() { return (cfg().general || {}).hideTaskbar || 'game'; } // 'off' | 'game' | 'console'
function setTaskbar(show, why = '') {
  if (process.platform !== 'win32' || setupMode) return;
  if (show ? !taskbarHidden : taskbarHidden) return;
  taskbarHidden = !show;
  nativeHelper.send(`taskbar ${show ? 1 : 0}`);
  debug.info('anzeige', `Taskleiste ${show ? 'eingeblendet' : 'ausgeblendet'}${why ? ' (' + why + ')' : ''}`);
}

/** Beim Beenden fragen, ob der Fernseher aus soll? (nur mit Home Assistant und gewähltem Fernseher) */
function askTvOffOnExit() {
  const H = cfg().homeassistant || {};
  return ha.ready() && !!H.tvEntity && H.askTvOffAtExit !== false;
}

/**
 * Monitor-Auswahl anwenden: plan.monitors = { key: 'off' | 'on' | 'primary' }.
 * Abgeschaltete Bildschirme werden eingeschaltet, nicht gewählte abgeschaltet, Lücken geschlossen.
 * @param {boolean} wait warten, bis gewählte Bildschirme erscheinen (Fernseher wird gerade eingeschaltet)
 */
async function applyPlan(plan, wait = false) {
  const entries = Object.entries((plan && plan.monitors) || {});
  const want = entries.filter(([, v]) => v === 'on' || v === 'primary').map(([k]) => k);
  const primary = (entries.find(([, v]) => v === 'primary') || [])[0] || '';
  if (!want.length) return { ok: false, error: 'Kein Bildschirm ausgewählt – mindestens einer muss an sein' };
  let list = await listDisplays();
  const missing = () => want.filter((k) => !list.some((x) => x.key === k));
  const deadline = Date.now() + (wait ? (cfg().display.tvWaitSeconds || 15) * 1000 : 0);
  while (missing().length && Date.now() < deadline) {
    await sleep(1500);
    list = await listDisplays();
  }
  const avail = want.filter((k) => list.some((x) => x.key === k));
  const names = (plan.names || {});
  const missingNames = missing().map((k) => names[k] || 'Bildschirm');
  if (!avail.length) return { ok: false, error: `Keiner der gewählten Bildschirme ist angeschlossen (${missingNames.join(', ')})` };
  if (avail.some((k) => /^e:/.test(k))) return { ok: false, error: 'Bildschirme umschalten geht nur unter Windows' };
  if (!tvOnlyState) {
    const prev = list.find((x) => x.primary && x.active);
    tvOnlyState = { mode: 'plan', saved: await nativeHelper.request('save', 10000), prevPrimary: prev ? prev.key : '' };
  }
  const spec = (primary && avail.includes(primary) ? b64(primary) : '') + '|' + avail.map(b64).join(',');
  const r = await nativeHelper.request(`setplan ${spec}`, 20000);
  debug.info('anzeige', `Monitor-Auswahl angewendet (Code ${r})`, { an: avail.map((k) => names[k] || k), haupt: names[primary] || primary });
  if (r !== '0') return { ok: false, error: `Windows konnte die Bildschirme nicht umstellen (Code ${r || 'keine Antwort'})` };
  displaySwitched = true;
  await sleep(1200);
  setTimeout(() => listDisplays().then(placeWindow).catch(() => {}), 600);
  return { ok: true, missing: missingNames };
}

/** Zustand des Fernsehers: an/aus (Home Assistant), verbunden und in Windows aktiv? */
async function tvStatus() {
  const d = cfg().display;
  const list = await listDisplays().catch(() => []);
  const entry = d.tv ? findTv(list) : null;
  let power = '';
  let source = '';
  const H = cfg().homeassistant || {};
  if (ha.ready() && H.tvEntity) {
    const st = await ha.state(H.tvEntity).catch(() => null);
    if (!st) power = 'unbekannt';
    else if (['off', 'standby'].includes(st.state)) power = 'aus';
    else if (['unavailable', 'unknown'].includes(st.state)) power = 'aus (nicht erreichbar)';
    else { power = 'an'; source = (st.attributes && st.attributes.source) || ''; }
  }
  return {
    configured: !!d.tv, name: d.tv ? d.tv.name : '',
    windows: !d.tv ? '' : !entry ? 'nicht verbunden' : entry.active ? (entry.primary ? 'aktiv · Hauptbildschirm' : 'aktiv') : 'in Windows deaktiviert',
    connected: !!entry, active: !!(entry && entry.active), power, source
  };
}

/** Alle Bildschirme wieder einschalten und den vorherigen Hauptbildschirm zurücksetzen */
async function restoreDisplays(onExit = 'extend') {
  const state = tvOnlyState;
  tvOnlyState = null;
  // Am liebsten exakt die vorherige Anordnung wiederherstellen
  let ok = false;
  if (state && state.saved) ok = (await nativeHelper.request(`restore ${state.saved}`, 15000)) === '0';
  if (!ok) {
    if ((await nativeHelper.request('extend', 15000)) !== '0') await system.setDisplayMode('extend');
    await sleep(2000);
    if (state && state.prevPrimary) await nativeHelper.request(`primary ${b64(state.prevPrimary)}`, 15000);
  }
  if (onExit && !['extend', 'none', 'tvOnly', 'tvPrimary'].includes(onExit)) { await sleep(1000); await system.setDisplayMode(onExit); }
  displaySwitched = false;
  setTimeout(() => listDisplays().then(placeWindow).catch(() => {}), 1500);
}

/** Auf jedem Bildschirm groß Nummer und Name einblenden (wie bei Windows "Identifizieren") */
async function identifyDisplays() {
  const list = await listDisplays();
  const all = screen.getAllDisplays();
  const used = new Set();
  list.forEach((entry, i) => {
    if (!entry.active) return;
    const d = all.find((x) => x.id === entry.electronId);
    if (!d || used.has(d.id)) return; // Duplizieren: beide zeigen dasselbe Bild
    used.add(d.id);
    const w = 520; const h = 300;
    const idw = new BrowserWindow({ x: Math.round(d.bounds.x + (d.bounds.width - w) / 2), y: Math.round(d.bounds.y + (d.bounds.height - h) / 2), width: w, height: h,
      frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, focusable: false, resizable: false, show: false, webPreferences: { sandbox: true } });
    idw.setAlwaysOnTop(true, 'screen-saver');
    const tvKey = (cfg().display.tv || {}).key;
    const html = `<body style="margin:0;display:flex;align-items:center;justify-content:center;height:100vh;background:rgba(14,14,24,.92);color:#fff;font-family:Segoe UI,sans-serif;border-radius:24px;flex-direction:column">
      <div style="font-size:150px;font-weight:800;line-height:1">${i + 1}</div><div style="font-size:26px;margin-top:8px">${String(entry.name).replace(/[<>&]/g, '')}</div>
      <div style="font-size:18px;opacity:.7;margin-top:6px">${entry.width}×${entry.height}${entry.primary ? ' · Hauptbildschirm' : ''}${entry.key === tvKey ? ' · Fernseher' : ''}</div></body>`;
    idw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).then(() => { idw.showInactive(); nativeHelper.top(hwndOf(idw)); });
    setTimeout(() => { if (!idw.isDestroyed()) idw.destroy(); }, 4000);
  });
  return list;
}

// Vollbild laut Einstellung: Konsolenmodus „Vollbild“, Einrichtungsmodus „Vollbild im Einrichtungsmodus“
function configuredFullscreen(c = cfg()) {
  if (isDev) return false;
  if (linuxOs.inGamescope()) return true; // Spielmodus: immer Vollbild
  // Am PC spielen: wie im Konsolenmodus; Einrichten-Verknüpfung: eigene Einstellung
  return setupMode && !pcMode ? !!c.general.setupFullscreen : !!c.general.startFullscreen;
}
// Mit F11 umgeschaltet (gilt bis zum Beenden bzw. bis die Einstellung geändert wird)
let fullscreenOverride = null;

function placeWindow() {
  if (!win || win.isDestroyed()) return;
  const { bounds } = targetDisplay();
  const fullscreen = fullscreenOverride ?? configuredFullscreen();
  const windowed = { x: bounds.x + 60, y: bounds.y + 60, width: Math.min(1600, bounds.width - 120), height: Math.min(900, bounds.height - 120) };
  if (!fullscreen && win.isFullScreen()) {
    // Vollbild verlassen; die Fenstergröße erst danach setzen (manche Systeme verlassen es verzögert)
    win.once('leave-full-screen', () => { if (win && !win.isDestroyed() && !win.isFullScreen()) win.setBounds(windowed); });
  }
  win.setFullScreen(false);
  win.setBounds(fullscreen ? bounds : windowed);
  if (fullscreen) win.setFullScreen(true);
}

function toggleFullscreen() {
  if (!win || win.isDestroyed()) return false;
  fullscreenOverride = !win.isFullScreen();
  debug.info('fenster', `Vollbild ${fullscreenOverride ? 'an' : 'aus'} (F11)`);
  placeWindow();
  return fullscreenOverride;
}

function bringToFront() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  // Trick, um Windows' Fokus-Sperre zu umgehen
  win.setAlwaysOnTop(true, 'screen-saver');
  win.focus();
  win.webContents.focus();
  // Zusätzlich über das Hilfsprogramm: klappt auch, wenn ein Vollbild-Spiel den Fokus hält
  nativeHelper.front(hwndOf(win), false);
  setTimeout(() => win && !win.isDestroyed() && win.setAlwaysOnTop(false), 400);
}

function applyCombos() {
  const c = cfg().controller;
  watcher.setCombos([
    { name: 'closeGame', combo: c.closeGameCombo, holdMs: c.comboHoldMs },
    { name: 'showLauncher', combo: c.showLauncherCombo, holdMs: c.comboHoldMs },
    { name: 'mouseMode', combo: c.mouseModeCombo, holdMs: Math.min(c.comboHoldMs, 600) },
  ]);
}

function applyAutostart() {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    try { app.setLoginItemSettings({ openAtLogin: !!cfg().general.autostartWithWindows, args: [] }); } catch { /* ignore */ }
  }
}

// Anordnung beim Start des Konsolenmodus – wird vor dem Herunterfahren/Neustarten wiederhergestellt
let originalDisplays = null; // { saved, primary, primaryName }
async function rememberOriginalDisplays() {
  if (process.platform !== 'win32' || skipDisplaySwitch || setupMode || originalDisplays) return;
  try {
    const list = await listDisplays();
    const prim = list.find((x) => x.primary && x.active);
    originalDisplays = { saved: await nativeHelper.request('save', 10000), primary: prim ? prim.key : '', primaryName: prim ? prim.name : '' };
    debug.info('anzeige', 'Ursprüngliche Anordnung gemerkt', { hauptbildschirm: originalDisplays.primaryName });
    // Für plötzliches Beenden (Absturz, Task-Manager): Wächter stellt diesen Stand wieder her
    crashGuard.arm({ saved: originalDisplays.saved, primary: originalDisplays.primary, primaryName: originalDisplays.primaryName });
  } catch (err) { debug.warn('anzeige', 'Anordnung merken fehlgeschlagen: ' + err.message); }
}
/** Vor dem Herunterfahren: genau die Anordnung von vor dem Konsolenmodus, Hauptbildschirm wird geprüft */
async function restoreOriginalDisplays() {
  const o = originalDisplays;
  if (!o) return;
  let r = o.saved ? await nativeHelper.request(`restore ${o.saved}`, 15000) : '';
  debug.info('anzeige', `Ursprüngliche Anordnung wiederhergestellt (Code ${r || '–'})`);
  await sleep(1500);
  if (o.primary) {
    const now = (await listDisplays().catch(() => [])).find((x) => x.primary && x.active);
    if (!now || now.key !== o.primary) {
      r = await nativeHelper.request(`primary ${b64(o.primary)}`, 15000);
      debug.info('anzeige', `Hauptbildschirm zurück auf ${o.primaryName} (Code ${r || '–'})`);
      await sleep(1000);
    }
  }
}

/** Wurde AleGamestation zuletzt plötzlich beendet und der Wächter kam nicht dazu: jetzt zurückstellen */
async function recoverAfterCrash() {
  const st = crashGuard.leftover();
  if (!st) return;
  if (process.platform !== 'win32') { crashGuard.clearLeftover(st); return; }
  debug.warn('absicherung', 'Letzter Lauf wurde nicht sauber beendet – stelle Bildschirme und Ton zurück', { hauptbildschirm: st.primaryName, seit: st.at });
  try {
    if (st.saved) {
      debug.info('absicherung', `Anordnung wiederhergestellt (Code ${await nativeHelper.request(`restore ${st.saved}`, 15000) || '–'})`);
      await sleep(1500);
    }
    if (st.primary) {
      for (let i = 0; i < 3; i++) {
        const now = (await listDisplays().catch(() => [])).find((x) => x.primary && x.active);
        if (now && now.key === st.primary) break;
        debug.info('absicherung', `Hauptbildschirm zurück auf ${st.primaryName} (Code ${await nativeHelper.request(`primary ${b64(st.primary)}`, 15000) || '–'})`);
        await sleep(1500);
      }
    }
    if (st.audioPrev) await nativeHelper.request(`audioset ${b64(st.audioPrev)}`, 10000);
    nativeHelper.send('taskbar 1');
    startupNotes.push({ type: 'info', text: `Nach dem unerwarteten Beenden zurückgestellt${st.primaryName ? ' – Hauptbildschirm: ' + st.primaryName : ''}` });
  } catch (err) {
    debug.warn('absicherung', 'Zurückstellen fehlgeschlagen: ' + err.message);
  }
  crashGuard.clearLeftover(st);
}

async function enterConsoleMode() {
  debug.info('ablauf', 'Konsolenmodus starten', { display: cfg().display, targetDisplay: cfg().general.targetDisplay });
  await rememberOriginalDisplays();
  const d = cfg().display;
  // Fernseher über Home Assistant einschalten und HDMI-Eingang wählen – bevor Windows das Bild umschaltet
  if (ha.ready()) {
    try {
      const r = await ha.onStart();
      if (r && !r.skipped) startupNotes.push({ type: 'ok', text: `📺 Fernseher ${r.on ? 'eingeschaltet' : 'angesteuert'}${r.source ? ' · ' + r.source : ''}` });
    } catch (err) {
      startupNotes.push({ type: 'error', text: err.message });
    }
  }
  await system.runCommands(d.customCommandsOnStart);
  // AleClip im Hintergrund mitstarten (für Clips aus dem Overlay)
  if (aleclip.enabled() && cfg().aleclip.autoStart !== false && aleclip.findExe()) {
    aleclip.status().then((st) => { if (st.offline) return aleclip.start(); return null; }).catch((err) => debug.warn('aleclip', err.message));
  }
  // Neue Monitor-Auswahl (Einstellungen → Bild & Ton → Beim Start: Eigene Auswahl) ersetzt die älteren Optionen
  const plan = d.startPlan && d.startPlan.mode === 'custom' ? d.startPlan : null;
  if (!skipDisplaySwitch && plan) {
    const r = await applyPlan(plan, true);
    if (!r.ok) startupNotes.push({ type: 'error', text: r.error });
    else if (r.missing && r.missing.length) startupNotes.push({ type: 'info', text: `Nicht angeschlossen: ${r.missing.join(', ')}` });
  }
  // Fernseher in Windows deaktiviert (angesteckt, aber abgeschaltet)? Für den Konsolenmodus einschalten –
  // beim Beenden wird die vorherige Anordnung wiederhergestellt, der TV ist dann wieder aus
  if (!skipDisplaySwitch && !plan && d.tv && d.enableTv !== false && !['tvOnly', 'tvPrimary'].includes(d.onStart)) {
    const r = await activateTv(true);
    if (!r.ok) startupNotes.push({ type: 'error', text: r.error });
    else if (r.activated) startupNotes.push({ type: 'ok', text: `📺 ${d.tv.name} in Windows eingeschaltet` });
  }
  if (plan || skipDisplaySwitch) {
    // schon erledigt
  } else if (d.onStart === 'tvOnly' || d.onStart === 'tvPrimary') {
    const r = await applyTvOnly(false, d.onStart === 'tvPrimary' ? 'primary' : 'only');
    if (!r.ok) startupNotes.push({ type: 'error', text: r.error });
  } else if (d.onStart && d.onStart !== 'none') {
    const r = await system.setDisplayMode(d.onStart);
    if (r.ok) {
      displaySwitched = true;
      await new Promise((res) => setTimeout(res, d.switchDelayMs || 2500));
    }
  }
  // Fernseher zusätzlich zur Hauptanzeige machen (Spiele starten dort); beim Beenden wird der Hauptmonitor wiederhergestellt
  if (!skipDisplaySwitch && !plan && d.tv && d.tvAsPrimary && !['tvOnly', 'tvPrimary', 'internal'].includes(d.onStart)) {
    const r = await applyTvOnly(false, 'primary');
    if (!r.ok) startupNotes.push({ type: 'error', text: r.error });
  }
  if (taskbarMode() === 'console') setTaskbar(false, 'Konsolenmodus');
  // Tonausgabe auf das gewählte Gerät (z.B. Fernseher) umstellen – nach dem Bildschirm, weil HDMI-Ton erst dann erscheint
  if (d.audioDevice && d.audioDevice.id) {
    applyAudio(true).then((r) => { if (!r.ok && r.error) send('toast', { type: 'error', text: r.error, ms: 6000 }); });
  }
}

// ---------- Tonausgabe (Windows-Standardgerät) ----------
let audioState = null; // { prevId } solange die Tonausgabe umgestellt ist
async function listAudio() {
  try { const j = await nativeHelper.request('audiodevs', 10000); return j ? JSON.parse(j) : []; } catch { return []; }
}
/** Gewähltes Gerät suchen (ID, sonst Name – IDs können sich beim Neuanschließen ändern) */
function findAudio(list) {
  const want = cfg().display.audioDevice;
  if (!want) return null;
  return list.find((x) => x.id === want.id) || list.find((x) => want.name && x.name === want.name) || list.find((x) => want.desc && x.desc === want.desc) || null;
}
/** @param {boolean} wait warten, bis das Gerät verfügbar ist (Fernseher wird gerade eingeschaltet) */
async function applyAudio(wait = false) {
  if (process.platform !== 'win32') return { ok: false, error: 'Tonausgabe umstellen geht nur unter Windows' };
  const want = cfg().display.audioDevice;
  if (!want) return { ok: false, error: 'Kein Gerät gewählt' };
  let list = await listAudio();
  let dev = findAudio(list);
  const deadline = Date.now() + (wait ? (cfg().display.tvWaitSeconds || 15) * 1000 : 0);
  while ((!dev || !dev.active) && Date.now() < deadline) {
    await sleep(1500);
    list = await listAudio();
    dev = findAudio(list);
  }
  if (!dev || !dev.active) {
    debug.warn('ton', 'Tonausgabe nicht verfügbar', { gesucht: want, gefunden: list.map((x) => x.name) });
    return { ok: false, error: `Tonausgabe „${want.name}“ ist nicht verfügbar – ist das Gerät eingeschaltet?` };
  }
  if (dev.default) return { ok: true, name: dev.name, unchanged: true };
  if (!audioState) {
    const prev = list.find((x) => x.default);
    audioState = { prevId: prev ? prev.id : '' };
    crashGuard.update({ audioPrev: audioState.prevId });
  }
  const r = await nativeHelper.request(`audioset ${b64(dev.id)}`, 10000);
  debug.info('ton', `Tonausgabe -> ${dev.name} (Code ${r})`);
  if (r !== '0') return { ok: false, error: `Windows konnte die Tonausgabe nicht umstellen (Code ${r || 'keine Antwort'})` };
  return { ok: true, name: dev.name };
}
async function restoreAudio() {
  const st = audioState;
  audioState = null;
  if (!st || !st.prevId || cfg().display.restoreAudio === false) return;
  const r = await nativeHelper.request(`audioset ${b64(st.prevId)}`, 10000);
  debug.info('ton', `Tonausgabe zurückgestellt (Code ${r})`);
}

async function leaveConsoleMode(opts = {}) {
  if (setupMode) return; // im Einrichtungsmodus wurde nichts umgestellt
  debug.info('ablauf', 'Konsolenmodus beenden', opts);
  const d = cfg().display;
  mouseMode.setActive(false);
  await perfPromise;
  await perf.restore(!!opts.shutdown);
  const exitPlan = d.exitPlan || null;
  if (exitPlan && exitPlan.mode === 'custom') {
    // Eigene Auswahl für den Desktop (z.B. nur die drei Monitore, Hauptmonitor in der Mitte)
    tvOnlyState = null;
    const r = await applyPlan(exitPlan, false);
    if (!r.ok) debug.warn('anzeige', 'Bildschirme beim Beenden: ' + r.error);
    tvOnlyState = null;
    displaySwitched = false;
  } else if (exitPlan && exitPlan.mode === 'none') {
    tvOnlyState = null;
    displaySwitched = false;
  } else if (tvOnlyState) {
    await restoreDisplays(exitPlan && exitPlan.mode && exitPlan.mode !== 'restore' ? exitPlan.mode : d.onExit);
  } else if (displaySwitched && d.onExit && d.onExit !== 'none') {
    await system.setDisplayMode(d.onExit);
    displaySwitched = false;
  }
  setTaskbar(true, 'Konsolenmodus beendet');
  await restoreAudio();
  crashGuard.disarm(); // sauber beendet – der Wächter muss nichts zurückstellen
  await system.runCommands(d.customCommandsOnExit);
  if (!opts.restart) await ha.onExit({ shutdown: !!opts.shutdown, tvOff: opts.tvOff }).catch(() => {});
}

function mediaDir() {
  return (cfg().scraper && cfg().scraper.mediaDir) || path.join(app.getPath('userData'), 'media');
}

function refreshLibrary() {
  library = scanLibrary(cfg(), { mediaDir: mediaDir() });
  return library;
}

// ---------- Cover-Download ----------
let scraper = null;
function getScraper() {
  if (!scraper || scraper.mediaDir !== mediaDir()) {
    scraper = new Scraper({ mediaDir: mediaDir(), getConfig: cfg, fetch: (url, opts) => net.fetch(url, opts), trace: (m) => debug.info('cover', m) });
    scraper.on('progress', (p) => send('scrape:progress', p));
  }
  return scraper;
}

// Spiele, für die nichts gefunden wurde – automatische Suche erst nach 14 Tagen erneut
function missingFile() { return path.join(mediaDir(), 'not-found.json'); }
function readMissing() { try { return JSON.parse(fs.readFileSync(missingFile(), 'utf8')); } catch { return {}; } }

async function scrapeGames(games, { force = false, auto = false } = {}) {
  const s = getScraper();
  if (s.running) return null;
  const missing = readMissing();
  const now = Date.now();
  const list = auto ? games.filter((g) => !(missing[g.id] && now - missing[g.id] < 14 * 86400000)) : games;
  if (!list.length) return null;
  const before = new Set(library.games.filter((g) => g.cover).map((g) => g.id));
  const result = await s.scrapeAll(list, { force });
  refreshLibrary();
  // Nicht gefundene merken
  for (const g of list) {
    const now2 = library.games.find((x) => x.id === g.id);
    if (now2 && !now2.cover) missing[g.id] = now; else delete missing[g.id];
  }
  try { fs.mkdirSync(mediaDir(), { recursive: true }); fs.writeFileSync(missingFile(), JSON.stringify(missing)); } catch { /* ignore */ }
  result.newCovers = library.games.filter((g) => g.cover && !before.has(g.id)).length;
  send('library:changed', library);
  return result;
}

function autoScrape() {
  if (!cfg().scraper || cfg().scraper.autoScrape === false) return;
  const todo = library.games.filter((g) => ['rom', 'steam', 'epic', 'pc'].includes(g.type) && !g.cover);
  if (todo.length) scrapeGames(todo, { auto: true }).catch(() => {});
}

function createWindow() {
  mainWindowCreated = true;
  win = new BrowserWindow({
    show: false,
    backgroundColor: '#07070c',
    autoHideMenuBar: true,
    frame: isDev,
    title: 'AleGamestation',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  win.removeMenu();
  for (const ev of ['enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize']) {
    win.on(ev, () => setTimeout(() => send('window:state', windowState()), 50));
  }
  placeWindow();
  // F11: Vollbild an/aus – auch im Einrichtungsmodus
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11' && !input.isAutoRepeat && !input.control && !input.alt && !input.meta) {
      e.preventDefault();
      const on = toggleFullscreen();
      win.webContents.send('window:fullscreen', on);
    }
    // Strg+Alt+D: auf AleGamestation OS zum Linux-Desktop wechseln
    if (input.type === 'keyDown' && input.control && input.alt && String(input.key).toLowerCase() === 'd' && linuxOs.isOS()) {
      e.preventDefault();
      send('os:askDesktop');
    }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    bringToFront();
  });
  if (isDev) win.webContents.openDevTools({ mode: 'detach' });
  win.on('closed', () => { win = null; osd.destroy(); overlay.destroy(); screenKeyboard.destroy(); });
  // Schließen (X, Alt+F4): erst in der Oberfläche fragen, ob der Fernseher aus soll
  win.on('close', (e) => {
    if (quitting || setupMode || choosing || !askTvOffOnExit()) return;
    e.preventDefault();
    send('app:askExit');
  });
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => { for (const n of startupNotes.splice(0)) send('toast', n); }, 1500);
  });
  // Maus-Seitentasten / Browser-Tasten der Tastatur (Windows meldet sie als „App-Befehl“)
  win.on('app-command', (_e, cmd) => {
    if (cmd === 'browser-backward' || cmd === 'browser-forward') send('nav:command', cmd === 'browser-backward' ? 'back' : 'forward');
  });
  win.on('focus', () => send('window:focus', true));
  win.on('blur', () => send('window:focus', false));
}

// ---------- Launcher-Events ----------
launcher.on('started', (s) => debug.info('spiel', 'gestartet', s));
launcher.on('started', () => { if (taskbarMode() !== 'off') setTaskbar(false, 'Spiel läuft'); });
launcher.on('exited', () => { if (taskbarMode() === 'game') setTaskbar(true, 'Spiel beendet'); });
launcher.on('launching', (l) => debug.info('spiel', 'Startbefehl', l));
launcher.on('exited', (i) => debug.info('spiel', 'beendet', i));
launcher.on('error', (err) => debug.error('spiel', 'Startfehler: ' + ((err && err.stack) || err)));
watcher.on('connection', (c) => debug.info('controller', 'Verbindung', c));
psWatcher.on('connection', (c) => debug.info('controller', 'PlayStation (HID)', c));
watcher.on('combo', ({ name }) => debug.info('controller', 'Tastenkombination ' + name));
launcher.on('started', (status) => {
  send('game:status', status);
  overlay.send('overlay:refresh');
  touchpad.reset();
  if (cfg().general.minimizeOnLaunch && win) setTimeout(() => win && !win.isDestroyed() && launcher.isRunning() && win.minimize(), 1200);
});
launcher.on('exited', (info) => {
  const c = cfg();
  const id = info.game.id;
  const recent = [id, ...(c.recent || []).filter((r) => r !== id)].slice(0, 30);
  const playtime = { ...(c.playtime || {}), [id]: ((c.playtime || {})[id] || 0) + info.playedMs };
  const lastPlayed = { ...(c.lastPlayed || {}), [id]: Date.now() };
  store.save({ ...c, recent, playtime, lastPlayed });
  send('game:status', { running: false, last: info });
  send('config:changed', store.get());
  if (c.general.refocusAfterGame) bringToFront();
});
launcher.on('error', (err) => send('toast', { type: 'error', text: String(err.message || err) }));
launcher.on('opened', (st) => { send('game:status', { running: false }); send('toast', { type: 'ok', text: `${st.name} wurde geöffnet` }); });

// ---------- Spiel beenden / Schnellmenü ----------
let lastPadIsPlayStation = false;
const escHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const padLabel = (k) => {
  const t = (lastPadIsPlayStation ? { A: '✕', B: '○', Y: '△' } : { A: 'A', B: 'B', Y: 'Y' })[k];
  return `<b class="k ${lastPadIsPlayStation ? 'ps' : 'xb'} ${k.toLowerCase()}">${t}</b>`;
};

// ---------- Tastatur statt Controller (während ein Spiel läuft) ----------
// Ohne Controller kommt man sonst aus Vollbild-Spielen (Windows und Gamescope-Spielmodus) nicht mehr heraus.
//   Shift+Tab (einstellbar) → Overlay öffnen/schließen (wie bei Steam; bei Steam-Spielen unter Windows Strg+Shift+O)
//   Alt+F4, Strg+Q (einstellbar) → Spiel beenden
// Im Overlay: Pfeiltasten, Enter, Esc/Rücktaste
// Tasten einstellbar (Einstellungen → Controller → Ohne Controller)
const keyLabel = (k) => String(k).replace(/Control/g, 'Strg').replace(/\+/g, '+');
/** Aktuelle Tastenkürzel. Steam-Spiele unter Windows: Shift+Tab gehört dem Steam-Overlay → Ausweichtaste */
function gameKeys() {
  const c = cfg().controller || {};
  let ov = c.overlayKey || 'Shift+Tab';
  const cur = launcher.current && launcher.current.game;
  if (ov === 'Shift+Tab' && process.platform === 'win32' && cur && cur.type === 'steam') ov = 'Control+Shift+O';
  const q = c.quitKey || 'Alt+F4|Control+Q';
  return { overlay: ov === 'off' ? [] : [ov], quit: q === 'off' ? [] : q.split('|') };
}
let activeGameKeys = { overlay: [], quit: [] };
const OVERLAY_KEYS = { Up: 'up', Down: 'down', Left: 'left', Right: 'right', Return: 'accept', Space: 'accept', Escape: 'back', Backspace: 'back' };
let gameKeysOn = false;
let overlayKeysOn = false;
function keyboardShortcutsEnabled() { return (cfg().controller || {}).keyboardShortcuts !== false; }
function setGameKeys(on) {
  on = !!on && keyboardShortcutsEnabled();
  if (on === gameKeysOn) return;
  gameKeysOn = on;
  if (!on) {
    [...activeGameKeys.overlay, ...activeGameKeys.quit].forEach((k) => { try { globalShortcut.unregister(k); } catch { /* ignore */ } });
    activeGameKeys = { overlay: [], quit: [] };
    linuxOs.kwinAltF4(false);
    return;
  }
  activeGameKeys = gameKeys();
  linuxOs.kwinAltF4(true).then(() => { if (gameKeysOn) regKeys(); });
}
function regKeys() {
  const reg = (k, fn) => { try { if (!globalShortcut.register(k, fn)) debug.warn('tastatur', `Tastenkürzel ${k} ist belegt`); } catch (err) { debug.warn('tastatur', `${k}: ${err.message}`); } };
  activeGameKeys.overlay.forEach((k) => reg(k, () => { debug.info('tastatur', `Overlay per ${k}`); if (overlay.isVisible()) closeOverlay(true); else openOverlay(); }));
  activeGameKeys.quit.forEach((k) => reg(k, () => { debug.info('tastatur', `Spiel beenden per ${k}`); if (overlay.isVisible()) closeOverlay(false); closeCurrentGame(); }));
}
// Falls die App während eines Spiels abgestürzt ist: Alt+F4 für KWin wiederherstellen
app.whenReady().then(() => linuxOs.kwinAltF4(false));
app.on('will-quit', () => { if (gameKeysOn) linuxOs.kwinAltF4(false); });
/** Solange das Overlay offen ist: Pfeiltasten/Enter/Esc steuern es (das Spiel hat den Tastaturfokus) */
function setOverlayKeys(on) {
  on = !!on && keyboardShortcutsEnabled();
  if (on === overlayKeysOn) return;
  overlayKeysOn = on;
  for (const [k, action] of Object.entries(OVERLAY_KEYS)) {
    try {
      if (on) globalShortcut.register(k, () => overlay.send('nav:command', action));
      else globalShortcut.unregister(k);
    } catch { /* ignore */ }
  }
}
/** Ist ein Controller verbunden? (PlayStation per HID, Xbox per XInput unter Windows) */
function controllerConnected() {
  if (psWatcher.devices && psWatcher.devices.size) return true;
  if (typeof evWatcher !== 'undefined' && evWatcher.devices.size) return true;
  if (process.platform === 'win32' && watcher.state && [...watcher.state.values()].some((s) => s && s.seen)) return true;
  return false;
}
launcher.on('started', () => {
  setGameKeys(true);
  if (gameKeysOn && !controllerConnected()) {
    const k = activeGameKeys;
    const parts = [k.overlay.length ? `${k.overlay.map(keyLabel).join(' / ')} = Menü` : '', k.quit.length ? `${k.quit.map(keyLabel).join(' oder ')} = Spiel beenden` : ''].filter(Boolean);
    if (parts.length) setTimeout(() => { if (launcher.isRunning()) osd.show('keyboard', 'Kein Controller – Tastatur:', parts.join('  ·  '), 6000); }, 3000);
  }
});
launcher.on('exited', () => { setOverlayKeys(false); setGameKeys(false); });

async function closeCurrentGame() {
  debug.info('ablauf', 'Spiel beenden angefordert', launcher.status());
  await resumeGame(); // ein angehaltenes Spiel lässt sich nicht sauber beenden
  const name = launcher.isRunning() ? launcher.status().game.name : (launcher.hasRecent() ? launcher.last.game.name : '');
  if (!name) {
    osd.show('gamepad', 'Kein laufendes Spiel erkannt', '', 2500);
    return false;
  }
  osd.show('stop', `${escHtml(name)} wird beendet …`, '', 0);
  send('toast', { type: 'info', text: `${name} wird beendet …` });
  const ok = await launcher.kill();
  osd.show(ok ? 'check' : 'gamepad', ok ? `${escHtml(name)} beendet` : 'Kein laufendes Spiel erkannt', '', 2000);
  return ok;
}

let quickMenu = null;
let quickMenuClosedAt = 0;
function openQuickMenu() {
  if (quickMenu || Date.now() - quickMenuClosedAt < 400) return;
  if (!launcher.isRunning() && !launcher.hasRecent()) return;
  const name = launcher.isRunning() ? launcher.status().game.name : launcher.last.game.name;
  quickMenu = { openedAt: Date.now(), timer: setTimeout(closeQuickMenu, 10000) };
  if (cfg().controller.quickMenuPause !== false && overlayModeSetting() === 'pause' && launcher.isRunning()) {
    nativeHelper.foreground().then((fg) => {
      const own = [hwndOf(win), overlay.hwnd(), hwndOf(osd.win)];
      if (quickMenu && fg && !own.includes(fg)) { overlayGameHwnd = fg; pauseGame(fg); }
    });
  }
  osd.show('pause', escHtml(name), `${padLabel('A')} Spiel beenden &nbsp;·&nbsp; ${padLabel('X')} Vollbild (F11) &nbsp;·&nbsp; ${padLabel('Y')} Zur Oberfläche &nbsp;·&nbsp; ${padLabel('B')} Weiterspielen`, 0);
}

/** F11 (meist Vollbild an/aus) an das laufende Spiel senden – vorher sicherstellen, dass es den Fokus hat */
async function sendGameKey(vk = 0x7a, label = 'F11') {
  const fg = await nativeHelper.foreground();
  const own = [hwndOf(win), overlay.hwnd(), hwndOf(osd.win)].filter(Boolean);
  if (own.includes(fg) && overlayGameHwnd) {
    nativeHelper.front(overlayGameHwnd, false);
    await new Promise((r) => setTimeout(r, 350));
  }
  debug.info('spiel', `Taste ${label} an das Spiel gesendet`, { vordergrund: fg, spielFenster: overlayGameHwnd });
  nativeHelper.send(`k ${vk} 1`);
  nativeHelper.send(`k ${vk} 0`);
  return true;
}
function closeQuickMenu() {
  if (!quickMenu) return;
  clearTimeout(quickMenu.timer);
  quickMenu = null;
  quickMenuClosedAt = Date.now();
  osd.hide();
  if (!overlay.isVisible()) resumeGame();
}
// PS-/Xbox-Taste: kurz = Schnellmenü (im Spiel), gedrückt halten = Konsolen-Overlay
let guideTimer = null;
let guideHeld = false;
watcher.on('pressed', () => { lastPadInput = Date.now(); });
watcher.on('pressed', ({ id, pressed }) => {
  lastPadIsPlayStation = String(id).startsWith('ps:');
  if (pressed & BUTTONS.GUIDE) {
    clearTimeout(guideTimer);
    guideHeld = false;
    if (overlay.isVisible()) { guideHeld = true; closeOverlay(); return; }
    // Im Desktop ohne laufendes Spiel: PS-/Xbox-Taste holt AleGamestation zurück
    if (!launcher.isRunning() && win && !win.isDestroyed() && (win.isMinimized() || !win.isFocused())) {
      guideHeld = true;
      bringToFront();
      return;
    }
    if (cfg().controller.overlayEnabled !== false) {
      guideTimer = setTimeout(() => { guideHeld = true; openOverlay(); }, cfg().controller.overlayHoldMs || 600);
    }
    return;
  }
  if (!quickMenu || Date.now() - quickMenu.openedAt < 250) return;
  if (pressed & BUTTONS.A) { closeQuickMenu(); closeCurrentGame(); }
  else if (pressed & BUTTONS.X) { closeQuickMenu(); setTimeout(() => sendGameKey(), 250); }
  else if (pressed & BUTTONS.Y) { closeQuickMenu(); bringToFront(); }
  else if (pressed & BUTTONS.B) closeQuickMenu();
});
watcher.on('released', ({ released }) => {
  if (!(released & BUTTONS.GUIDE)) return;
  clearTimeout(guideTimer);
  if (guideHeld) { guideHeld = false; return; }
  // Kurz gedrückt: Schnellmenü während eines Spiels
  if (launcher.isRunning() && cfg().controller.guideButton !== 'off' && !overlay.isVisible()) {
    if (quickMenu) closeQuickMenu(); else openQuickMenu();
  }
});

// ---------- Konsolen-Overlay ----------
const sessionStart = { at: 0 };
let overlayGameHwnd = 0; // Spielfenster, das beim Schließen des Overlays wieder nach vorne kommt
let overlayTookFocus = false;
let overlayOpenedAt = 0; // für Clips: die Zeit im Overlay (angehaltenes Spiel) wird weggelassen

// ---------- Spiel anhalten, solange Overlay/Schnellmenü offen sind (keine Eingaben im Spiel) ----------
// Systemprozesse und eigene Fenster werden nie angehalten
const NEVER_PAUSE = /^(explorer|dwm|csrss|winlogon|svchost|lsass|services|smss|wininit|fontdrvhost|sihost|ctfmon|textinputhost|searchhost|searchapp|shellexperiencehost|startmenuexperiencehost|applicationframehost|lockapp|systemsettings|taskmgr|powershell|pwsh|cmd|conhost|windowsterminal|alegamestation|electron|steam|steamwebhelper|epicgameslauncher|galaxyclient|spotify|discord)$/i;
let pausedGame = null; // { pid, name }
function overlayModeSetting() {
  const c = cfg().controller;
  return c.overlayMode || (c.overlayFocus ? 'focus' : 'pause');
}
async function pauseGame(hwnd) {
  if (pausedGame || !hwnd || process.platform !== 'win32') return false;
  const info = (await nativeHelper.request(`pidinfo ${hwnd}`, 3000)).trim();
  const [pidStr, ...rest] = info.split(' ');
  const pid = Number(pidStr);
  const name = rest.join(' ');
  if (!pid || pid === process.pid || NEVER_PAUSE.test(name)) { debug.info('pause', `Nicht angehalten: ${name || 'unbekannt'} (${pid || '-'})`); return false; }
  const r = await nativeHelper.request(`suspend ${pid}`, 3000);
  if (r !== '0') { debug.warn('pause', `Anhalten fehlgeschlagen: ${name} (Code ${r || 'keine Antwort'})`); return false; }
  pausedGame = { pid, name, at: Date.now() };
  debug.info('pause', `Spiel angehalten: ${name} (${pid})`);
  return true;
}
let resuming = Promise.resolve();
function resumeGame() {
  resuming = resuming.then(doResumeGame);
  return resuming;
}
async function doResumeGame() {
  if (!pausedGame) return;
  const { pid, name } = pausedGame;
  pausedGame = null;
  // Mehrfach versuchen – ein angehaltenes Spiel darf nie hängen bleiben
  for (let i = 0; i < 3; i++) {
    const r = await nativeHelper.request(`resume ${pid}`, 3000);
    if (r === '0' || r === '-1') { debug.info('pause', `Spiel fortgesetzt: ${name} (${pid})`); return; }
  }
  debug.error('pause', `Fortsetzen fehlgeschlagen: ${name} (${pid})`);
}
async function openOverlay() {
  const mode = overlayModeSetting();
  overlayOpenedAt = Date.now() - (cfg().controller.overlayHoldMs || 600);
  debug.info('ablauf', 'Overlay öffnen', { modus: mode });
  mouseMode.setActive(false);
  closeQuickMenu();
  osd.hide();
  if (padForwarded) { send('pad:state', { mask: 0, axes: [0, 0, 0, 0] }); padForwarded = false; }
  // Aktuelles Vordergrundfenster merken (das Spiel) – nicht unsere eigenen Fenster
  const fg = await nativeHelper.foreground();
  const own = [hwndOf(win), overlay.hwnd(), hwndOf(osd.win)];
  overlayGameHwnd = fg && !own.includes(fg) ? fg : (launcher.isRunning() ? overlayGameHwnd : 0);
  const display = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : undefined;
  const focus = mode === 'focus';
  overlayTookFocus = focus;
  await overlay.show(display, focus).catch(() => {});
  linuxOs.markOverlay(overlay.win);
  setOverlayKeys(true);
  // Spiel anhalten: bleibt im Vollbild sichtbar, reagiert aber nicht auf den Controller
  if (mode === 'pause' && overlayGameHwnd && overlay.isVisible()) await pauseGame(overlayGameHwnd);
  if (focus) {
    // Ganz nach vorne mit Fokus – auch über Vollbild-Spiele (exklusives Vollbild minimiert sich dabei)
    nativeHelper.front(overlay.hwnd(), true);
    setTimeout(() => { if (overlay.isVisible()) nativeHelper.front(overlay.hwnd(), true); }, 350);
  } else {
    // Nur oben drüberlegen: das Spiel behält den Fokus und bleibt im Vollbild
    nativeHelper.top(overlay.hwnd());
    setTimeout(() => { if (overlay.isVisible()) nativeHelper.top(overlay.hwnd()); }, 350);
  }
}
/** @param {boolean} restoreGame Spiel danach wieder in den Vordergrund holen */
function closeOverlay(restoreGame = true) {
  debug.info('ablauf', 'Overlay schließen', { restoreGame });
  setOverlayKeys(false);
  overlay.hide();
  resumeGame();
  if (restoreGame && overlayTookFocus && overlayGameHwnd && launcher.isRunning()) {
    const h = overlayGameHwnd;
    setTimeout(() => nativeHelper.front(h, false), 260);
  }
}

function overlayData() {
  const c = cfg();
  const st = launcher.status();
  const recent = (c.recent || []).map((id) => library.games.find((g) => g.id === id)).filter(Boolean)
    .filter((g) => !(st.running && st.game.id === g.id)).slice(0, 8)
    .map((g) => ({ id: g.id, name: g.name, cover: g.cover || '', system: g.system }));
  // Wenig zuletzt gespielt? Mit Favoriten auffüllen
  for (const id of c.favorites || []) {
    if (recent.length >= 8) break;
    const g = library.games.find((x) => x.id === id);
    if (g && !recent.some((r) => r.id === g.id) && !(st.running && st.game.id === g.id)) recent.push({ id: g.id, name: g.name, cover: g.cover || '', system: g.system });
  }
  const running = st.running ? { ...st.game, startedAt: st.startedAt, cover: (library.games.find((g) => g.id === st.game.id) || {}).cover || '' } : null;
  return { running, recent, systems: library.systems.map((s) => ({ id: s.id, short: s.short, color: s.color })), mouseMode: mouseMode.active, keyboard: screenKeyboard.isVisible(), kde: linuxOs.isKde(), ps: lastPadIsPlayStation };
}

async function overlayAction(a) {
  switch (a.type) {
    case 'resume': closeOverlay(true); return true;
    case 'home': closeOverlay(false); bringToFront(); return true;
    case 'quit': closeOverlay(false); return closeCurrentGame();
    case 'launch': {
      const game = library.games.find((g) => g.id === a.id);
      if (!game) throw new Error('Spiel nicht gefunden');
      closeOverlay(false);
      if (launcher.isRunning()) {
        await closeCurrentGame();
        // Sicherstellen, dass das alte Spiel wirklich weg ist (max. 8 s)
        for (let i = 0; i < 40 && launcher.isRunning(); i++) await new Promise((r) => setTimeout(r, 200));
        if (launcher.isRunning()) throw new Error('Das laufende Spiel ließ sich nicht beenden');
      }
      osd.show('play', `${escHtml(game.name)} wird gestartet …`, '', 2500);
      return launcher.launch(game, (url) => shell.openExternal(url));
    }
    case 'spotify':
      if (a.cmd === 'open') {
        // Im Hintergrund starten (minimiert), nur notfalls normal öffnen
        if (!spotify.startApp()) await shell.openExternal('spotify:');
        return true;
      }
      if (a.cmd === 'play') { await spotify.play(a.uri); return true; }
      if (spotify.isConnected()) {
        try { await spotify.control(a.cmd); return true; } catch (err) {
          // Ohne Premium/aktives Gerät: auf Medientasten ausweichen (funktioniert mit jeder Spotify-Version)
          if (!['playpause', 'next', 'prev'].includes(a.cmd)) throw err;
        }
      }
      return media.mediaKey((l) => mouseMode.send(l), a.cmd);
    case 'volume': return media.mediaKey((l) => mouseMode.send(l), a.cmd);
    case 'mouse': closeOverlay(); mouseMode.toggle(); return mouseMode.active;
    case 'closeWindow': closeOverlay(false); setTimeout(() => linuxOs.closeActiveWindow().catch((e) => send('toast', { type: 'error', text: e.message })), 300); return true;
    case 'keyboard':
      // Ein-/ausblenden; das Spiel bekommt den Fokus zurück, damit die Zeichen dort ankommen
      if (screenKeyboard.isVisible()) { hideScreenKeyboard(); closeOverlay(true); return false; }
      closeOverlay(true);
      setTimeout(showScreenKeyboard, overlayTookFocus ? 700 : 300);
      return true;
    case 'clip': {
      // Clip endet beim Öffnen des Overlays – das angehaltene Spiel und das Menü sind nicht drin
      const endAgo = overlayOpenedAt ? (Date.now() - overlayOpenedAt) / 1000 : 0;
      return aleclip.saveReplay(Number(a.seconds) || 0, endAgo);
    }
    case 'btPair':
      if (process.platform === 'linux') btLinux.autoPair({ onStep: (st) => { send('bt:progress', st); overlay.send('bt:progress', st); } }).catch(() => {});
      else btPair.run({ rounds: 3, timeout: 8 }).catch(() => {});
      return true;
    case 'clipShot': return aleclip.command('screenshot');
    case 'clipRecord': return aleclip.command('toggle_record');
    case 'clipReplay': return aleclip.command('set_replay', { enabled: !!a.enabled });
    case 'clipStart': return aleclip.start();
    case 'f11':
      // Overlay schließen (Spiel bekommt ggf. den Fokus zurück), dann F11 senden
      closeOverlay(true);
      setTimeout(() => sendGameKey(), overlayTookFocus ? 700 : 300);
      return true;
    default: return false;
  }
}
ipcMain.handle('overlay:data', () => overlayData());
ipcMain.handle('overlay:spotify', async () => {
  if (spotify.isConnected()) {
    try { return { ...(await spotify.now()), api: true }; } catch (err) {
      return { ...(await media.spotifyInfo()), api: true, error: err.message };
    }
  }
  return media.spotifyInfo();
});
ipcMain.handle('overlay:aleclip', async () => ({ ...(await aleclip.status()), lengths: cfg().aleclip.clipLengths || [15, 30, 60, 120, 300] }));
ipcMain.handle('aleclip:status', async () => ({ ...(await aleclip.status()), exe: aleclip.findExe() }));
ipcMain.handle('aleclip:start', () => aleclip.start());
ipcMain.handle('overlay:playlists', async () => (spotify.isConnected() ? spotify.playlists() : []));
ipcMain.handle('spotify:status', () => spotify.status());
ipcMain.handle('spotify:connect', () => spotify.connect());
ipcMain.handle('spotify:disconnect', () => { spotify.disconnect(); return true; });
ipcMain.handle('spotify:test', () => spotify.now());
ipcMain.handle('spotify:dashboard', () => shell.openExternal('https://developer.spotify.com/dashboard'));
ipcMain.handle('overlay:action', (_e, a) => overlayAction(a || {}));


watcher.on('combo', async ({ name }) => {
  if (name === 'closeGame') {
    await closeCurrentGame();
  } else if (name === 'showLauncher') {
    bringToFront();
  } else if (name === 'mouseMode') {
    mouseMode.toggle();
  }
});
watcher.on('connection', (c) => send('gamepad:connection', c));
watcher.on('state', (s) => {
  mouseMode.update(s);
  // Xbox-Controller (XInput) steuern das Overlay ebenfalls direkt
  if (chooserWin && !chooserWin.isDestroyed() && String(s.id).startsWith('xinput:')) chooserWin.webContents.send('pad:state', { mask: s.mask, axes: s.axes });
  if (overlay.isVisible() && String(s.id).startsWith('xinput:')) overlay.send('pad:state', { mask: s.mask, axes: s.axes });
  else if (screenKeyboard.isVisible() && String(s.id).startsWith('xinput:')) screenKeyboard.send('pad:state', { mask: s.mask, axes: s.axes });
});
// PlayStation-Controller direkt an die Oberfläche weitergeben (Chromium kann DualSense per Bluetooth
// im erweiterten Modus nicht lesen). Nur wenn die Oberfläche bedient werden darf – nie während eines Spiels im Hintergrund.
let padForwarded = false;
function uiAcceptsController() {
  if (!win || win.isDestroyed() || mouseMode.active || overlay.isVisible() || screenKeyboard.isVisible()) return false;
  if (win.isFocused()) return true;
  return win.isVisible() && !win.isMinimized() && !launcher.isRunning();
}
psWatcher.on('state', (s) => {
  mouseMode.update(s);
  if (chooserWin && !chooserWin.isDestroyed()) chooserWin.webContents.send('pad:state', { mask: s.mask, axes: s.axes });
  if (overlay.isVisible()) overlay.send('pad:state', { mask: s.mask, axes: s.axes });
  else if (screenKeyboard.isVisible()) screenKeyboard.send('pad:state', { mask: s.mask, axes: s.axes });
  if (uiAcceptsController()) {
    // Windows gibt der Oberfläche beim Autostart nicht immer den Fokus – beim ersten Tastendruck holen
    if (s.mask > 0 && !win.isFocused()) bringToFront();
    send('pad:state', { mask: s.mask, axes: s.axes });
    padForwarded = true;
  } else if (padForwarded) {
    send('pad:state', { mask: 0, axes: [0, 0, 0, 0] }); // gedrückte Tasten loslassen
    padForwarded = false;
  }
});
psWatcher.on('touch', (t) => touchpad.update(t.id, t.touch, t.button));

// ---------- Maus- & Tastatursteuerung ----------
function comboText(combo, ps) {
  const map = ps ? { BACK: 'Create', START: 'Options', A: '✕', B: '○', X: '□', Y: '△', LB: 'L1', RB: 'R1', LT: 'L2', RT: 'R2', GUIDE: 'PS' } : { BACK: 'View', START: 'Menu' };
  return String(combo || '').split('+').map((k) => map[k] || k).join(' + ');
}
mouseMode.on('active', (on) => {
  send('mousemode', on);
  const ps = psWatcher.devices && psWatcher.devices.size > 0;
  if (on) osd.show('mouse', 'Maus- & Tastatursteuerung aktiv', `${comboText(cfg().controller.mouseModeCombo, ps)} zum Beenden`, 0);
  else osd.show('gamepad', 'Controller-Steuerung', '', 1500);
});
// □/X in der Maussteuerung: eigene Bildschirmtastatur (mit dem Controller bedienbar)
mouseMode.on('keyboard', () => toggleScreenKeyboard());

// ---------- Bildschirmtastatur ----------
let kbdResumeMouse = false;
function showScreenKeyboard() {
  if (screenKeyboard.isVisible()) return;
  // Solange die Tastatur offen ist, steuert der Controller nur sie
  kbdResumeMouse = mouseMode.active;
  if (mouseMode.active) mouseMode.setActive(false);
  if (padForwarded) { send('pad:state', { mask: 0, axes: [0, 0, 0, 0] }); padForwarded = false; }
  const display = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : undefined;
  debug.info('tastatur', 'Bildschirmtastatur einblenden');
  screenKeyboard.show(display).then(() => {
    linuxOs.markOverlay(screenKeyboard.win);
    const h = screenKeyboard.hwnd();
    nativeHelper.top(h);
    setTimeout(() => { if (screenKeyboard.isVisible()) nativeHelper.top(h); }, 350);
  }).catch((err) => debug.warn('tastatur', err.message));
}
function hideScreenKeyboard() {
  if (!screenKeyboard.isVisible()) return;
  debug.info('tastatur', 'Bildschirmtastatur ausblenden');
  screenKeyboard.hide();
  if (kbdResumeMouse) { kbdResumeMouse = false; mouseMode.setActive(true); }
}
function toggleScreenKeyboard() {
  if (screenKeyboard.isVisible()) hideScreenKeyboard(); else showScreenKeyboard();
  return screenKeyboard.isVisible();
}
ipcMain.handle('kbd:show', () => { showScreenKeyboard(); return true; });
ipcMain.handle('kbd:key', (_e, k = {}) => {
  if (k.close) { hideScreenKeyboard(); return true; }
  if (k.text) for (const ch of String(k.text)) nativeHelper.send(`u ${ch.codePointAt(0)}`);
  else if (k.vk) { nativeHelper.send(`k ${Number(k.vk)} 1`); nativeHelper.send(`k ${Number(k.vk)} 0`); }
  return true;
});

function startPlayStationWatcher() {
  if (process.platform === 'linux') evWatcher.start();
  if (cfg().controller.playstationHid === false) return;
  psWatcher.start();
}
psWatcher.on('buttons', ({ id, mask }) => watcher._update('ps:' + id, mask));
// Linux: alle übrigen Controller (Xbox, PS3, Nintendo, 8BitDo …) über evdev – Tastenkombinationen, Overlay und
// Maussteuerung auch im Spiel. DualShock 4/DualSense übernimmt psWatcher (dort auch Touchpad), solange er aktiv ist.
const { EvdevWatcher } = require('./evdev-watcher');
const SONY_HID = new Set([0x0ce6, 0x0df2, 0x05c4, 0x09cc, 0x0ba0]);
const evWatcher = new EvdevWatcher({ skip: (d) => d.vendor === 0x054c && SONY_HID.has(d.product) && cfg().controller.playstationHid !== false && !!psWatcher.HID });
evWatcher.on('buttons', ({ id, mask }) => watcher._update('ev:' + id, mask));
evWatcher.on('connection', (c) => { debug.info('controller', 'evdev', c); send('gamepad:connection', { ...c, source: 'evdev' }); });
evWatcher.on('log', (m) => debug.warn('controller', m));
evWatcher.on('state', (s) => {
  mouseMode.update(s);
  // Overlay/Bildschirmtastatur/Startauswahl haben im Spiel keinen Fokus → Controller direkt weitergeben (wie bei XInput)
  if (chooserWin && !chooserWin.isDestroyed()) chooserWin.webContents.send('pad:state', { mask: s.mask, axes: s.axes });
  if (overlay.isVisible()) overlay.send('pad:state', { mask: s.mask, axes: s.axes });
  else if (screenKeyboard.isVisible()) screenKeyboard.send('pad:state', { mask: s.mask, axes: s.axes });
});
psWatcher.on('connection', (c) => send('gamepad:connection', { ...c, source: 'hid', count: psWatcher.devices.size }));

// ---------- IPC ----------
ipcMain.handle('config:get', () => store.get());
ipcMain.handle('config:defaults', () => DEFAULT_CONFIG);
ipcMain.handle('config:save', (_e, data) => {
  const before = configuredFullscreen();
  const saved = store.save(data);
  if (configuredFullscreen(saved) !== before) fullscreenOverride = null; // Einstellung geändert → gilt wieder
  applyCombos();
  if (saved.controller.playstationHid === false) psWatcher.stop(); else psWatcher.start();
  applyAutostart();
  placeWindow();
  return saved;
});
ipcMain.handle('config:path', () => store.file);
ipcMain.handle('config:openFile', () => shell.openPath(store.file));

// ---------- RomM-Server ----------
const { RomM } = require('./romm');
const romm = new RomM({
  getConfig: cfg, fetch: (u, o) => net.fetch(u, o), cacheDir: path.join(app.getPath('userData'), 'romm'),
  trace: (m) => debug.info('romm', m)
});
romm.on('progress', (p) => {
  send('romm:progress', p);
  if (p.done) {
    // Neu geladenes Spiel sofort in der Bibliothek
    refreshLibrary();
    send('library:changed', library);
  }
});
const sysById = (id) => cfg().systems.find((x) => x.id === id && x.enabled !== false);
ipcMain.handle('romm:test', async () => { romm.clearCache(); return romm.test(); });
ipcMain.handle('romm:ping', () => romm.ping());
ipcMain.handle('romm:platforms', () => romm.platforms(true));
// RomM im Heimnetz suchen und per QR-Code koppeln (ohne Benutzer/Passwort)
const rommDisc = require('./romm-discovery');
let rommPair = null; // { abort }
const rommFetch = (u, o) => globalThis.fetch(u, o); // Node-fetch: kurze Zeitlimits, keine Proxy-Umwege im Heimnetz
ipcMain.handle('romm:discover', () => rommDisc.discover({ fetch: rommFetch, onProgress: (p) => send('romm:discoverProgress', p) }));
function rommDeviceId() {
  const c = cfg();
  if (!c.romm) c.romm = {};
  if (!c.romm.deviceId) { c.romm.deviceId = require('crypto').randomUUID(); store.save(c); }
  return c.romm.deviceId;
}
ipcMain.handle('romm:pairStart', async (_e, url) => {
  if (rommPair) rommPair.abort.abort();
  const p = await rommDisc.pairStart(rommFetch, url, {
    deviceId: rommDeviceId(), name: `${require('os').hostname()} (AleGamestation)`, platform: linuxOs.isOS() ? 'AleGamestation OS' : process.platform === 'win32' ? 'Windows' : 'Linux', version: app.getVersion()
  });
  const abort = new AbortController();
  rommPair = { abort };
  // Im Hintergrund warten, bis in RomM bestätigt wurde
  rommDisc.pairWait(rommFetch, p.base, p.deviceCode, { interval: p.interval, expiresIn: p.expiresIn, signal: abort.signal }).then((r) => {
    const c = cfg();
    c.romm = { ...(c.romm || {}), enabled: true, url: p.base, token: r.token, user: '', password: '', discoverDismissed: true };
    store.save(c);
    romm.clearCache();
    send('config:changed', store.get());
    send('romm:paired', { ok: true, url: p.base });
    debug.info('romm', `Gekoppelt mit ${p.base} (Rechte: ${(r.scopes || []).join(', ')})`);
  }).catch((err) => { if (!abort.signal.aborted) send('romm:paired', { ok: false, error: err.message }); })
    .finally(() => { if (rommPair && rommPair.abort === abort) rommPair = null; });
  return { userCode: p.userCode, link: p.link, qr: p.qr, expiresIn: p.expiresIn, url: p.base };
});
// Eingetippte Adresse prüfen: „romm.aleserver.de“ → https://… oder http://…, Ports wie eingegeben
ipcMain.handle('romm:probe', async (_e, input) => {
  let t = String(input || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
  if (!t) throw new Error('Bitte eine Adresse eingeben');
  const cands = /^https?:\/\//i.test(t) ? [t] : [`https://${t}`, `http://${t}`];
  for (const u of cands) {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 5000);
    try {
      const res = await rommFetch(u + '/api/heartbeat', { signal: ctl.signal, headers: { Accept: 'application/json' } });
      const j = res.ok ? await res.json().catch(() => null) : null;
      if (j && j.SYSTEM && j.SYSTEM.VERSION) return { url: u, version: String(j.SYSTEM.VERSION) };
    } catch { /* nächste Variante */ } finally { clearTimeout(to); }
  }
  throw new Error(`Unter „${t}“ antwortet kein RomM – Adresse prüfen (so, wie du RomM im Browser öffnest)`);
});
ipcMain.handle('romm:pairCancel', () => { if (rommPair) { rommPair.abort.abort(); rommPair = null; } return true; });
ipcMain.handle('romm:discoverDismiss', () => { const c = cfg(); c.romm = { ...(c.romm || {}), discoverDismissed: true }; store.save(c); send('config:changed', store.get()); return true; });
/** Frisch eingerichtet (noch kein RomM eingetragen)? Dann einmal im Heimnetz suchen und Bescheid geben */
async function autoDiscoverRomm() {
  const c = cfg().romm || {};
  if (c.url || c.discoverDismissed || c.autoDiscover === false) return;
  if (launcher.current) return;
  try {
    const found = await rommDisc.discover({ fetch: rommFetch });
    if (found.length && !(cfg().romm || {}).url) { debug.info('romm', `Im Heimnetz gefunden: ${found.map((f) => f.url).join(', ')}`); send('romm:found', found); }
  } catch (err) { debug.warn('romm', `Suche im Heimnetz: ${err.message}`); }
}
ipcMain.handle('romm:list', async (_e, systemId) => {
  const sys = sysById(systemId);
  if (!sys || !romm.enabled()) return { platforms: [], roms: [] };
  return romm.listForSystem(sys, library.games.filter((g) => g.type === 'rom' && g.system === sys.id));
});
ipcMain.handle('romm:recommend', async () => {
  if (!romm.enabled() || cfg().romm.recommend === false) return [];
  const systems = cfg().systems.filter((x) => x.enabled !== false);
  return romm.recommendations(systems, library.games.filter((g) => g.type === 'rom'));
});
ipcMain.handle('romm:download', async (_e, romId, systemId, opts = {}) => {
  const sys = sysById(systemId);
  if (!sys) throw new Error('Konsole nicht gefunden');
  const dir = (sys.romDirs || [])[0];
  // Updates/DLC kommen nach <ROM-Ordner>/updates/<Spiel>/ – die Bibliothek blendet diesen Ordner aus
  const updatesDir = dir ? path.join(dir, 'updates') : '';
  const res = await romm.download(Number(romId), dir, { extras: opts.extras || [], extrasOnly: !!opts.extrasOnly, updatesDir });
  const file = res.file;
  // Eden: Update-Ordner als „externen Inhalt“ eintragen → Update/DLC wird beim Start geladen, ohne Installation
  let eden = false;
  if (res.extras.length) {
    try {
      const { emulator: emu } = require('./library').resolveEmulator(cfg(), { type: 'rom', system: sys.id, id: '' });
      const ec = require('./eden-config');
      if (ec.isEden(emu)) {
        const ini = ec.edenConfigFile(emu.exe);
        eden = true;
        if (ec.addExternalContentDir(ini, updatesDir)) debug.info('romm', `Eden: Update-Ordner eingetragen (${ini})`);
      }
    } catch (err) { debug.warn('romm', 'Eden einrichten: ' + err.message); }
  }
  if (opts.extrasOnly) return { file, gameId: null, extras: res.extras.length, eden };
  // Cover vom Server gleich für das neue Spiel übernehmen (Cover-Ordner der App)
  try {
    const cover = await romm.coverFile(Number(romId));
    if (cover) {
      refreshLibrary();
      for (const g of library.games.filter((x) => x.rom && (x.rom === file || x.rom.startsWith(file + path.sep)) && !x.cover)) {
        const d = path.join(mediaDir(), sys.id, 'covers');
        fs.mkdirSync(d, { recursive: true });
        fs.copyFileSync(cover, path.join(d, path.basename(g.rom, path.extname(g.rom)) + path.extname(cover)));
      }
    }
  } catch (err) { debug.warn('romm', 'Cover übernehmen: ' + err.message); }
  refreshLibrary();
  send('library:changed', library);
  const game = library.games.find((g) => g.rom && (g.rom === file || g.rom.startsWith(file + path.sep)));
  return { file, gameId: game ? game.id : null, extras: res.extras.length, eden };
});
ipcMain.handle('romm:cancel', (_e, romId) => romm.cancel(romId));
ipcMain.handle('romm:downloads', () => [...romm.downloads.values()].map((d) => ({ id: d.id, name: d.name, received: d.received, total: d.total })));

ipcMain.handle('library:get', () => library);
ipcMain.handle('library:refresh', () => refreshLibrary());
ipcMain.handle('emulators:detect', () => {
  const c = structuredClone(store.get());
  const changes = detectEmulators(c);
  if (changes.length) store.save(c);
  refreshLibrary();
  return { changes, config: store.get(), library };
});

ipcMain.handle('game:launch', async (_e, id) => {
  const game = id === 'steam-bigpicture' ? { id, type: 'bigpicture', name: 'Steam Big Picture' } : library.games.find((g) => g.id === id);
  if (!game) throw new Error('Spiel nicht gefunden');
  return launcher.launch(game, (url) => shell.openExternal(url));
});
ipcMain.handle('game:kill', () => launcher.kill());
ipcMain.handle('game:status', () => launcher.status());

ipcMain.handle('system:power', async (_e, action, extra = {}) => {
  if (action === 'exit') {
    quitting = true;
    await leaveConsoleMode({ tvOff: typeof extra.tvOff === 'boolean' ? extra.tvOff : undefined });
    app.quit();
    return true;
  }
  if (['shutdown', 'restart'].includes(action)) {
    const opts = { shutdown: action === 'shutdown', restart: action === 'restart' };
    if (cfg().display.restoreBeforeShutdown) {
      await leaveConsoleMode(opts);
      // Unabhängig von „Beim Beenden“: Windows soll beim nächsten Start wieder mit der alten Anordnung
      // und dem alten Hauptbildschirm hochfahren
      if (!setupMode) await restoreOriginalDisplays();
    } else {
      crashGuard.disarm(); // bewusst ohne Zurückstellen herunterfahren
      await perf.restore(true);
      if (opts.shutdown && !setupMode) await ha.onExit({ shutdown: true }).catch(() => {});
    }
  }
  return system.power(action);
});
ipcMain.handle('system:displayMode', (_e, mode) => system.setDisplayMode(mode));
ipcMain.handle('displays:list', () => listDisplays());
ipcMain.handle('tv:status', () => tvStatus());
// Test aus den Einstellungen: Plan für Start oder Beenden anwenden / vorherige Anordnung zurück
ipcMain.handle('displays:applyPlan', (_e, which) => {
  const d = cfg().display;
  const plan = which === 'exit' ? d.exitPlan : d.startPlan;
  if (!plan || plan.mode !== 'custom') return { ok: false, error: 'Keine eigene Auswahl eingestellt' };
  return applyPlan(plan, false);
});
ipcMain.handle('displays:revert', async () => { if (!tvOnlyState) return false; await restoreDisplays('none'); return true; });
ipcMain.handle('tv:activate', () => activateTv(false));
ipcMain.handle('audio:list', () => listAudio());
ipcMain.handle('audio:apply', () => applyAudio(false));
ipcMain.handle('audio:restore', async () => { await restoreAudio(); return true; });
ipcMain.handle('displays:identify', () => identifyDisplays());
ipcMain.handle('displays:tvOnly', (_e, mode) => applyTvOnly(true, mode === 'primary' ? 'primary' : 'only'));
ipcMain.handle('displays:restore', async () => { await restoreDisplays('extend'); return true; });
ipcMain.handle('system:displays', () => screen.getAllDisplays().map((d, i) => ({ index: i, label: d.label || `Bildschirm ${i + 1}`, width: d.size.width, height: d.size.height, primary: d.id === screen.getPrimaryDisplay().id })));
ipcMain.handle('pad:hidCount', () => psWatcher.devices.size);
// PS-Controller per Bluetooth koppeln (nicht verbundene entfernen, suchen, koppeln)
ipcMain.handle('bt:pair', () => btPair.run({ rounds: 3, timeout: 8 }));
ipcMain.handle('bt:running', () => btPair.running);
// Linux: Bluetooth-Controller suchen, anzeigen, auswählen und koppeln (bluetoothctl)
const { BtLinux } = require('./bt-linux');
const btLinux = new BtLinux();
btLinux.on('devices', (list) => send('btl:devices', list));
btLinux.on('progress', (p) => send('btl:progress', p));
ipcMain.handle('btl:scan', (_e, seconds) => btLinux.scan(seconds || 20));
ipcMain.handle('btl:stop', () => { btLinux.stopScan(); return true; });
ipcMain.handle('btl:devices', () => btLinux.devices());
ipcMain.handle('btl:pair', async (_e, mac) => { const r = await btLinux.pair(mac); debug.info('bluetooth', `Gekoppelt: ${mac} ${r.name || ''}`); return r; });
ipcMain.handle('btl:remove', (_e, mac) => btLinux.remove(mac));

// ---------- Einrichtungsmodus und Desktop-Verknüpfung ----------
// ---------- AleGamestation OS ----------
ipcMain.handle('os:info', () => linuxOs.info());
ipcMain.handle('os:session', async (_e, mode) => {
  debug.info('os', `Wechsel in den ${mode === 'desktop' ? 'Desktop' : 'Spielmodus'}`);
  // Aus dem Spielmodus in den Desktop: vorher aufräumen. Im Desktop selbst wird nicht abgemeldet.
  // Desktop läuft im Hintergrund: einfach minimieren (sofort, nichts wird beendet)
  if (mode === 'desktop' && !linuxOs.inGamescope()) { if (win && !win.isDestroyed()) win.minimize(); return true; }
  if (mode === 'game' && !linuxOs.inGamescope()) { bringToFront(); return true; }
  if (mode === 'desktop' || mode === 'game') { await leaveConsoleMode().catch(() => {}); quitting = true; }
  return linuxOs.switchSession(mode);
});
ipcMain.handle('os:closeWindow', () => linuxOs.closeActiveWindow());
ipcMain.handle('os:shares', () => linuxOs.sharesStatus());
ipcMain.handle('os:sharesPasswd', (_e, pw) => linuxOs.sharesPassword(pw));
ipcMain.handle('os:sharesSet', (_e, on) => linuxOs.sharesSet(on));
ipcMain.handle('os:setupEmulators', async () => {
  const r = await linuxOs.setupEmulators((line) => send('os:progress', { kind: 'setup', line }));
  refreshLibrary();
  send('library:changed', library);
  return r;
});
ipcMain.handle('os:checkUpdate', () => linuxOs.checkSystemUpdate());
/** AleGamestation OS: regelmäßig nach System-Updates suchen und in der Oberfläche fragen (nie während eines Spiels) */
let osUpdateAnnounced = false;
async function autoCheckSystemUpdate() {
  const g = cfg().general || {};
  if (!linuxOs.isOS() || osUpdateAnnounced || launcher.isRunning() || g.osAutoCheck === false) return;
  // Nicht ständig: nach einer Frage (oder „Später“) frühestens nach osUpdateSnoozeDays wieder
  if (g.osUpdateAskedAt && Date.now() - g.osUpdateAskedAt < (g.osUpdateSnoozeDays ?? 7) * 86400000) return;
  try {
    if (await linuxOs.checkSystemUpdate()) {
      osUpdateAnnounced = true;
      const c = cfg(); c.general.osUpdateAskedAt = Date.now(); store.save(c);
      debug.info('os', 'System-Update verfügbar');
      send('os:updateAvailable');
    }
  } catch (err) { debug.warn('os', 'Update-Suche: ' + err.message); }
}
ipcMain.handle('os:update', () => linuxOs.updateSystem((p) => send('os:progress', { kind: 'update', line: p.text || '', pct: p.pct })));
// ---------- Emulatoren herunterladen / aktualisieren ----------
const { EmuManager } = require('./emu-manager');
const emuManager = new EmuManager({
  getConfig: cfg,
  updateConfig: (fn) => {
    const c = cfg();
    fn(c);
    store.save(c);
    refreshLibrary();
    send('config:changed', store.get());
    send('library:changed', library);
  },
  fetch: (u, o) => net.fetch(u, o),
  trace: (m) => debug.info('emulatoren', m)
});
emuManager.on('progress', (p) => {
  send('emumgr:progress', p);
  // Eden fertig installiert/aktualisiert → fehlen Keys, und liegen sie auf RomM? Dann anbieten
  if (p.done && p.id === 'eden') setTimeout(() => offerSwitchFiles().catch((err) => debug.warn('eden', `Keys/Firmware: ${err.message}`)), 1500);
});
// ---------- Switch: Keys & Firmware von RomM für Eden ----------
function edenExe() {
  const inst = ((cfg().emuManager || {}).installed || {}).eden;
  if (inst && inst.exe) return inst.exe;
  const ec = require('./eden-config');
  const e = (cfg().emulators || []).find((x) => ec.isEden(x));
  return e ? e.exe : '';
}
const switchSystem = () => cfg().systems.find((x) => x.id === 'switch') || { id: 'switch', name: 'Nintendo Switch' };
/** Was liegt auf RomM? → { connected, files: [{ id, name, size }], hasKeys } */
async function switchFilesOnRomm() {
  if (!romm.enabled()) return { connected: false, files: [] };
  const ec = require('./eden-config');
  const files = (await romm.firmware(switchSystem())).filter((f) => ec.switchFileKind(f.name));
  return { connected: true, files, hasKeys: files.some((f) => ec.switchFileKind(f.name) === 'keys'), installed: !!edenExe() && ec.hasKeys(edenExe()) };
}
async function offerSwitchFiles() {
  const exe = edenExe();
  const ec = require('./eden-config');
  if (!exe || ec.hasKeys(exe) || !romm.enabled()) return; // ohne RomM: Eden einfach ohne Keys
  const st = await switchFilesOnRomm();
  if (st.files.length) send('eden:offerSwitchFiles', st);
}
// ---------- Spielstände über RomM (Eden/Switch) ----------
const savesMod = require('./saves');
async function saveContext(gameId) {
  const game = library.games.find((g) => g.id === gameId);
  if (!game || game.type !== 'rom') throw new Error('Spiel nicht gefunden');
  if (game.system !== 'switch') throw new Error('Spielstände über RomM gibt es bisher für Switch-Spiele (Eden)');
  if (!romm.enabled()) throw new Error('Nicht mit RomM verbunden');
  const sys = sysById(game.system) || switchSystem();
  const rom = await romm.romForLocal(sys, game);
  if (!rom) throw new Error('Dieses Spiel wurde auf RomM nicht gefunden');
  // Titel-ID: Dateiname → RomM (Name oder zugeordnetes Update) → aus der NSP-Datei selbst
  const titleId = savesMod.switchTitleId(path.basename(game.rom), path.dirname(game.rom), rom.fs_name, (rom.files || []).map((f) => f.file_name).join(' '))
    || (await romm.switchTitleIdFor(sys, rom)).toUpperCase() || savesMod.nspTitleId(game.rom);
  const target = savesMod.edenSaveTarget(edenExe(), titleId);
  return { game, rom, titleId, target };
}
// Spielstand direkt zu einem RomM-Spiel (z.B. beim Herunterladen mit „Spielstand mitinstallieren“)
async function romById(romId) {
  let rom = romm.index && romm.index.get(Number(romId));
  if (!rom || !Array.isArray(rom.files)) { rom = await romm.request(`/api/roms/${Number(romId)}`); romm.romIndex(rom); }
  return rom;
}
ipcMain.handle('saves:forRom', async (_e, romId) => {
  if (!romm.enabled()) return { saves: [] };
  return { saves: await romm.saves(Number(romId)) };
});
ipcMain.handle('saves:installRom', async (_e, romId, saveId) => {
  if (launcher.isRunning()) throw new Error('Bitte erst das Spiel beenden');
  const rom = await romById(romId);
  let titleId = savesMod.switchTitleId(rom.fs_name, (rom.files || []).map((f) => f.file_name).join(' ')) || (await romm.switchTitleIdFor(switchSystem(), rom)).toUpperCase();
  if (!titleId) { // frisch heruntergeladen: aus der NSP-Datei lesen
    const local = library.games.find((g) => g.type === 'rom' && g.system === 'switch' && require('./romm').findLocal(rom, [g]));
    if (local) titleId = savesMod.nspTitleId(local.rom);
  }
  const target = savesMod.edenSaveTarget(edenExe(), titleId);
  if (!target.ok) throw new Error(target.reason);
  const save = (await romm.saves(rom.id)).find((x) => x.id === saveId);
  if (!save) throw new Error('Spielstand nicht gefunden');
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ags-dlsave-'));
  try {
    const file = await romm.downloadSave(save, tmp);
    const r = await savesMod.installSave(target.dir, file, { extractZip: require('./romm').extractZip, backupDir: path.join(app.getPath('userData'), 'spielstand-sicherungen') });
    debug.info('spielstand', `${rom.name || rom.fs_name}: ${save.name} eingespielt → ${r.target}`);
    return { ...r, name: save.name };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
ipcMain.handle('saves:list', async (_e, gameId) => {
  const c = await saveContext(gameId);
  const saves = await romm.saves(c.rom.id);
  const local = c.target.ok && fs.existsSync(c.target.dir) && fs.readdirSync(c.target.dir).length > 0;
  return { rom: { id: c.rom.id, name: c.rom.name || c.rom.fs_name_no_ext }, titleId: c.titleId, target: c.target, local, saves };
});
ipcMain.handle('saves:install', async (_e, gameId, saveId) => {
  const c = await saveContext(gameId);
  if (!c.target.ok) throw new Error(c.target.reason);
  if (launcher.isRunning()) throw new Error('Bitte erst das Spiel beenden');
  const save = (await romm.saves(c.rom.id)).find((x) => x.id === saveId);
  if (!save) throw new Error('Spielstand nicht gefunden');
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ags-dlsave-'));
  try {
    const file = await romm.downloadSave(save, tmp);
    const r = await savesMod.installSave(c.target.dir, file, { extractZip: require('./romm').extractZip, backupDir: path.join(app.getPath('userData'), 'spielstand-sicherungen') });
    debug.info('spielstand', `${c.game.name}: ${save.name} eingespielt → ${r.target}${r.backup ? ` (Sicherung: ${r.backup})` : ''}`);
    return { ...r, name: save.name };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
ipcMain.handle('saves:upload', async (_e, gameId) => {
  const c = await saveContext(gameId);
  if (!c.target.ok) throw new Error(c.target.reason);
  if (!fs.existsSync(c.target.dir) || !fs.readdirSync(c.target.dir).length) throw new Error('Auf diesem Gerät gibt es noch keinen Spielstand für dieses Spiel');
  const z = savesMod.zipDir(c.target.dir);
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
  const name = `${(c.rom.name || c.game.name).replace(/[\\/:*?"<>|]/g, '')} [${c.titleId}] ${stamp} (${require('os').hostname()}).zip`;
  await romm.uploadSave(c.rom.id, z.buffer, name, 'eden');
  debug.info('spielstand', `${c.game.name}: zu RomM hochgeladen (${z.count} Dateien, ${name})`);
  return { name, files: z.count };
});
ipcMain.handle('eden:switchFiles', () => switchFilesOnRomm());
ipcMain.handle('eden:installSwitchFiles', async () => {
  const exe = edenExe();
  if (!exe) throw new Error('Eden ist noch nicht installiert (Einstellungen → Emulatoren → Laden & Updates)');
  const ec = require('./eden-config');
  const st = await switchFilesOnRomm();
  if (!st.connected) throw new Error('Nicht mit RomM verbunden');
  if (!st.files.length) throw new Error('Auf RomM liegen für die Switch keine Keys/Firmware (RomM → Nintendo Switch → Firmware)');
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ags-switch-'));
  try {
    const got = [];
    for (const f of st.files) {
      send('eden:switchProgress', { text: `Lade ${f.name} …` });
      got.push({ name: f.name, file: await romm.downloadFirmware(f, tmp) });
    }
    send('eden:switchProgress', { text: 'Installiere in Eden …' });
    const res = await ec.installSwitchFiles(exe, got, require('./romm').extractZip);
    debug.info('eden', `Von RomM installiert: Keys ${res.keys.join(', ') || '–'}, Firmware ${res.firmware} Dateien → ${res.dir}`);
    return res;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
ipcMain.handle('emumgr:list', (_e, opts) => emuManager.list(opts || {}));
ipcMain.handle('emumgr:install', (_e, id) => emuManager.install(id));
ipcMain.handle('emumgr:remove', (_e, id) => emuManager.remove(id));
ipcMain.handle('emumgr:updateAll', () => emuManager.updateAll());
ipcMain.handle('emumgr:test', async (_e, src) => {
  // Eigene Quelle prüfen: findet sich eine passende Datei?
  const { parseSource } = require('./emu-manager');
  parseSource(src.url);
  return emuManager.latestRelease({ id: 'test', release: src.url, asset: { [process.platform === 'win32' ? 'win32' : 'linux']: src.asset || '' }, prerelease: !!src.prerelease });
});
/** Automatische Emulator-Updates (beim Start und täglich), nie während ein Spiel läuft */
async function autoUpdateEmulators() {
  const c = cfg().emuManager || {};
  if (c.autoUpdate === false || launcher.isRunning()) return;
  try {
    const done = await emuManager.updateAll();
    if (done.length) send('toast', { type: 'ok', text: `Emulatoren aktualisiert: ${done.join(', ')}`, ms: 6000 });
  } catch (err) { debug.warn('emulatoren', 'Auto-Update: ' + err.message); }
}
// ---------- Tailscale (Fernzugriff) ----------
const { Tailscale } = require('./tailscale');
const tailscale = new Tailscale();
tailscale.on('login', (l) => send('tailscale:login', l));
tailscale.on('connected', () => { send('tailscale:connected'); romm.clearCache(); });
ipcMain.handle('tailscale:status', () => tailscale.status());
ipcMain.handle('tailscale:up', () => tailscale.up({ hostname: (cfg().tailscale || {}).hostname || '' }));
ipcMain.handle('tailscale:down', () => tailscale.down());
ipcMain.handle('tailscale:logout', () => tailscale.logout());
ipcMain.handle('tailscale:download', async () => { const st = await tailscale.status(); if (st.download) await shell.openExternal(st.download); return true; });
ipcMain.handle('window:toggleFullscreen', () => toggleFullscreen());
// Fenster (nicht Vollbild): verschieben über die obere Leiste, Minimieren/Maximieren/Schließen
const windowState = () => (win && !win.isDestroyed() ? { full: win.isFullScreen(), max: win.isMaximized() } : { full: false, max: false });
ipcMain.handle('window:state', () => windowState());
ipcMain.handle('window:control', (_e, cmd) => {
  if (!win || win.isDestroyed()) return false;
  if (cmd === 'min') win.minimize();
  else if (cmd === 'max') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
  else if (cmd === 'full') toggleFullscreen();
  else if (cmd === 'close') win.close();
  return windowState();
});
ipcMain.handle('app:mode', () => {
  // Oberfläche zeigt die Start-Frage selbst (mit Countdown) – Sicherheitsnetz abschalten
  const g = cfg().general;
  return {
    setup: setupMode && !pcMode, pc: pcMode, askTvOff: askTvOffOnExit(),
    ask: choosing ? (afterUpdate
      // Nach einem Update: ohne Countdown warten, bisherigen Modus vorauswählen
      ? { seconds: 0, def: afterUpdate.mode === 'pc' ? 'pc' : 'tv', tv: (cfg().display.tv || {}).name || '', updated: app.getVersion() }
      : { seconds: g.startAskSeconds ?? 10, def: g.startAskDefault === 'pc' ? 'pc' : 'tv', tv: (cfg().display.tv || {}).name || '' }) : null
  };
});
ipcMain.handle('app:chooseStart', (_e, choice) => {
  if (startChoice) startChoice.resolve(choice === 'pc' ? 'pc' : choice === 'cancel' ? null : 'tv');
  return true;
});
ipcMain.handle('app:setupShortcut', () => {
  if (process.platform !== 'win32') throw new Error('Verknüpfungen gibt es nur unter Windows');
  const file = path.join(app.getPath('desktop'), 'AleGamestation – Einrichten (ohne Fernseher).lnk');
  const args = (app.isPackaged ? '' : `"${app.getAppPath()}" `) + '--setup --ags-debug';
  const ok = shell.writeShortcutLink(file, 'create', {
    target: process.execPath, args, cwd: path.dirname(process.execPath),
    description: 'AleGamestation nur zum Einstellen öffnen – ohne Fernseher, Bildschirm- und Tonumschaltung (mit Debug-Protokoll)',
    icon: process.execPath, iconIndex: 0
  });
  if (!ok) throw new Error('Verknüpfung konnte nicht erstellt werden');
  debug.info('ablauf', 'Einrichten-Verknüpfung erstellt: ' + file);
  return file;
});
// Aus dem Einrichtungsmodus richtig in den Konsolenmodus wechseln (Neustart ohne --setup)
ipcMain.handle('app:startConsoleMode', () => {
  app.relaunch({ args: [...process.argv.slice(1).filter((a) => !['--setup', '--pc', '--tv', '--ags-debug'].includes(a)), '--tv'] });
  app.exit(0);
  return true;
});
// Bekannte Emulatoren (Vollbild-Argumente, empfohlene Start-Argumente) für die Oberfläche
ipcMain.handle('emulators:profiles', () => require('./emulator-profiles').PROFILES.map((p) => ({
  id: p.id, match: p.match.source, name: p.name, fullscreen: p.fullscreen, has: p.has ? p.has.source : '', hasFlags: p.has ? p.has.flags : '', note: p.note || '', args: p.args
})));

// ---------- Debug-Modus ----------
ipcMain.handle('debug:log', (_e, entry) => {
  const e = entry || {};
  debug.write(['error', 'warn'].includes(e.level) ? e.level : 'info', String(e.source || 'oberfläche').slice(0, 30), String(e.message || '').slice(0, 2000), e.data);
  return true;
});
ipcMain.handle('debug:state', () => ({ enabled: debug.enabled, errors: debug.errors, warnings: debug.warnings, file: debug.file }));
ipcMain.handle('debug:openFolder', () => shell.openPath(path.dirname(debug.file)));
ipcMain.handle('debug:report', async () => {
  const os = require('os');
  const rawDisplays = await nativeHelper.request('displays', 15000).catch(() => '');
  const displays = await listDisplays().catch((err) => ({ fehler: err.message }));
  const lib = library || { games: [], systems: [] };
  const sections = [
    ['System', {
      app: app.getVersion(), installiert: app.isPackaged, electron: process.versions.electron, chrome: process.versions.chrome,
      windows: `${os.type()} ${os.release()} ${os.arch()}`, cpu: (os.cpus()[0] || {}).model, ramGB: Math.round(os.totalmem() / 1073741824),
      start: process.argv.slice(1).join(' '), laufzeitMin: Math.round(process.uptime() / 60)
    }],
    ['Bildschirme (App)', displays],
    ['Bildschirme (Windows-Rohdaten)', rawDisplays || '(keine Antwort vom Hilfsprogramm)'],
    ['Bildschirme (Electron)', screen.getAllDisplays().map((d) => ({ id: d.id, label: d.label, bounds: d.bounds, scale: d.scaleFactor, primary: d.id === screen.getPrimaryDisplay().id }))],
    ['Fernseher-Zustand', { tvOnlyState: tvOnlyState ? { ...tvOnlyState, saved: tvOnlyState.saved ? `(${tvOnlyState.saved.length} Zeichen)` : '' } : null, displaySwitched }],
    ['Controller', { playstationHid: [...psWatcher.devices.values()].map((d) => ({ name: d.name || d.product, type: d.type, bt: d.bt })), mausmodus: mouseMode.active }],
    ['Spiel', launcher.status()],
    ['Bibliothek', { spiele: lib.games.length, ausgeblendet: lib.games.filter((g) => g.hidden).length, systeme: lib.systems.map((x) => `${x.id}: ${x.count ?? ''}`) }],
    ['Spotify', spotify.status()],
    ['Update', updater ? updater.get() : null],
    ['Einstellungen (ohne Passwörter/Tokens)', cfg()]
  ];
  const file = debug.writeReport(app.getPath('desktop'), sections);
  debug.info('debug', 'Bericht erstellt: ' + file);
  shell.showItemInFolder(file);
  return file;
});
ipcMain.handle('ha:test', () => ha.test());
// Emulator eines Systems ohne Spiel starten (z.B. zum Einrichten)
ipcMain.handle('emulator:launch', (_e, systemId, emulatorId) => {
  const c = cfg();
  // "emu:<id>" = Emulator ohne Konsole
  const sys = String(systemId).startsWith('emu:') ? { emulator: String(systemId).slice(4) } : c.systems.find((s) => s.id === systemId);
  // Optional ein bestimmter der Konsole zugeordneten Emulatoren (Haupt- oder Zusatz-Emulator)
  const allowed = sys ? [sys.emulator, ...(sys.emulators || [])] : [];
  const pick = emulatorId && allowed.includes(emulatorId) ? emulatorId : sys && sys.emulator;
  const emu = pick && c.emulators.find((e) => e.id === pick);
  if (!emu || !emu.exe) throw new Error('Für dieses System ist kein Emulator eingestellt');
  if (!fs.existsSync(emu.exe)) throw new Error(`Emulator nicht gefunden: ${emu.exe}`);
  return launcher.launch({ id: 'emu-' + emu.id, type: 'pc', system: systemId, name: emu.name, exe: emu.exe, args: '', cwd: path.dirname(emu.exe), killMode: 'dir' });
});
// ROM-Ordner im Explorer öffnen (wird bei Bedarf angelegt)
ipcMain.handle('system:openRomDir', async (_e, systemId) => {
  const sys = cfg().systems.find((s) => s.id === systemId);
  const dir = sys && (sys.romDirs || [])[0];
  if (!dir) throw new Error('Für dieses System ist kein ROM-Ordner eingetragen');
  fs.mkdirSync(dir, { recursive: true });
  const err = await shell.openPath(dir);
  if (err) throw new Error(err);
  return dir;
});
ipcMain.handle('ha:tv', async (_e, on) => (on ? ha.tvOn() : ha.tvOff()));
ipcMain.handle('mouse:toggle', () => mouseMode.toggle());
ipcMain.handle('scrape:start', (_e, opts = {}) => {
  // Alle Spiele mit Bildquelle: ROMs, Steam, Epic, GOG, eigene Programme
  let games = library.games.filter((g) => ['rom', 'steam', 'epic', 'pc'].includes(g.type));
  if (opts.ids) games = games.filter((g) => opts.ids.includes(g.id));
  else if (opts.system) games = games.filter((g) => g.system === opts.system);
  if (!opts.force && !opts.ids) games = games.filter((g) => !g.cover || !g.hero);
  if (!games.length) return { total: 0, finished: true, found: 0, missing: 0, errors: 0 };
  return scrapeGames(games, { force: !!opts.force });
});
ipcMain.handle('scrape:cancel', () => { if (scraper) scraper.cancel(); return true; });
ipcMain.handle('scrape:mediaDir', () => mediaDir());
ipcMain.handle('performance:recommended', () => RECOMMENDED);
ipcMain.handle('performance:running', () => listRunning());
ipcMain.handle('system:info', () => ({ platform: process.platform, version: app.getVersion(), watcher: process.platform === 'win32' }));

ipcMain.handle('update:get', () => (updater ? updater.get() : { status: 'idle', version: app.getVersion() }));
ipcMain.handle('update:check', () => (updater ? updater.check() : null));
ipcMain.handle('update:download', () => (updater ? updater.download() : false));
ipcMain.handle('update:openPage', (_e, url) => {
  // Nur GitHub-Links dieses Projekts öffnen
  const target = String(url || '');
  if (/^https:\/\/github\.com\/AleB-Roni\/AleGamestation\//i.test(target)) return shell.openExternal(target);
  return shell.openExternal('https://github.com/AleB-Roni/AleGamestation/releases/latest');
});
ipcMain.handle('update:install', () => installUpdateNow());
async function installUpdateNow() {
  if (!updater || updater.get().status !== 'ready') return false;
  // Anzeige vorher wiederherstellen, dann Installer starten (App startet danach automatisch neu)
  quitting = true;
  // Nach dem Neustart: nicht automatisch weiterlaufen lassen, sondern fragen (mit dem bisherigen Modus vorausgewählt)
  try { fs.writeFileSync(afterUpdateFile(), JSON.stringify({ mode: pcMode ? 'pc' : 'tv', from: app.getVersion(), at: Date.now() })); } catch { /* egal */ }
  watcher.stop();
  psWatcher.stop();
  evWatcher.stop();
  await leaveConsoleMode();
  return updater.install();
}
/** App-Update automatisch installieren: kein Spiel, kein Overlay, eine Minute niemand an Maus/Tastatur/Controller */
let lastPadInput = Date.now();
let autoInstallTimer = null;
function scheduleAutoInstall() {
  if (autoInstallTimer) return;
  autoInstallTimer = setInterval(() => {
    if (!updater || updater.get().status !== 'ready') { clearInterval(autoInstallTimer); autoInstallTimer = null; return; }
    if ((cfg().general || {}).autoInstallUpdates === false) return;
    if (launcher.isRunning() || overlay.isVisible() || screenKeyboard.isVisible() || mouseMode.active) return;
    const { powerMonitor } = require('electron');
    const idle = Math.min(powerMonitor.getSystemIdleTime(), (Date.now() - lastPadInput) / 1000);
    if (idle < 60) return;
    clearInterval(autoInstallTimer); autoInstallTimer = null;
    const v = updater.get().available;
    debug.info('update', `Installiere v${v} automatisch`);
    send('toast', { type: 'info', text: `Update auf v${v} wird installiert – AleGamestation startet gleich neu …`, ms: 6000 });
    setTimeout(() => { if (!launcher.isRunning()) installUpdateNow(); else scheduleAutoInstall(); }, 6000);
  }, 20000);
}

ipcMain.handle('dialog:pickFile', async (_e, opts = {}) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: opts.filters || [{ name: 'Programme', extensions: ['exe', 'bat', 'cmd', 'lnk', 'url'] }, { name: 'Alle Dateien', extensions: ['*'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:pickImage', async () => {
  const { EXTENSIONS } = require('./image-convert');
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Bilder', extensions: EXTENSIONS }, { name: 'Alle Dateien', extensions: ['*'] }] });
  if (r.canceled) return null;
  // Als PNG-Kopie im App-Datenordner speichern – das Original darf danach gelöscht oder verschoben werden
  try { return await importImage(r.filePaths[0]); } catch (err) { throw new Error('Bild konnte nicht übernommen werden: ' + err.message); }
});

// ---------- Eigene Bilder (Logos, Hintergründe, Cover) in den App-Datenordner kopieren ----------
function imagesDir() { return path.join(app.getPath('userData'), 'images'); }
/**
 * Wandelt ein Bild (WebP, AVIF, GIF, SVG, BMP, ICO, JPG, TIFF, HEIC …) in PNG um, legt es unter …/AleGamestation/images ab
 * (gleicher Inhalt = gleiche Datei) und gibt den neuen Pfad zurück
 */
async function importImage(src) {
  if (!src) return src;
  const dir = imagesDir();
  const abs = path.resolve(src);
  const inside = abs.toLowerCase().startsWith(dir.toLowerCase() + path.sep);
  if (inside && path.extname(abs).toLowerCase() === '.png') return abs; // liegt schon als PNG in der App
  const buf = await require('./image-convert').toPng(abs);
  const hash = require('crypto').createHash('sha1').update(buf).digest('hex').slice(0, 12);
  const ext = '.png';
  const base = path.basename(abs, path.extname(abs)).replace(/[äöüÄÖÜß]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' }[c])).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'bild';
  const dest = path.join(dir, `${base}-${hash}${ext}`);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(dest)) fs.writeFileSync(dest, buf);
  debug.info('bilder', 'Bild übernommen', { von: abs, nach: dest });
  if (inside && abs !== dest) fs.rmSync(abs, { force: true }); // alte Nicht-PNG-Kopie ersetzen
  return dest;
}
/** Einmalig beim Start: bisher verlinkte Bilder (Original-Pfad) in den App-Datenordner übernehmen */
async function adoptLinkedImages() {
  const c = cfg();
  let changed = 0;
  const adopt = async (obj, key) => {
    const v = obj && obj[key];
    if (!v || typeof v !== 'string' || /^(https?|data):/i.test(v)) return;
    try {
      if (!fs.existsSync(v)) return; // schon weg – nichts zu retten
      const n = await importImage(v);
      if (n !== v) { obj[key] = n; changed++; }
    } catch (err) { debug.warn('bilder', `Bild nicht übernommen: ${v} – ${err.message}`); }
  };
  for (const sys of c.systems || []) { await adopt(sys, 'logo'); await adopt(sys, 'tileImage'); }
  for (const g of c.pcGames || []) await adopt(g, 'cover');
  for (const ov of Object.values(c.gameOverrides || {})) await adopt(ov, 'cover');
  if (changed) { store.save(c); debug.info('bilder', `${changed} eigene Bilder in den App-Datenordner übernommen`); }
}

// ---------- App-Lebenszyklus ----------
// Nur für automatische Tests (AGS_TEST=1): Zugriff auf interne Objekte
if (process.env.AGS_TEST === '1') global.__ags = { watcher, launcher, osd, overlay, psWatcher };

app.on('second-instance', (_e, argv) => {
  if (chooserWin && !chooserWin.isDestroyed()) { chooserWin.show(); chooserWin.focus(); return; }
  // „Zum Desktop“ von außen (alegamestation-session desktop): minimieren statt nach vorne holen
  if ((argv || []).includes('--to-desktop')) { if (win && !win.isDestroyed()) win.minimize(); return; }
  bringToFront();
  // Einrichten-Verknüpfung, während AleGamestation schon läuft: direkt die Einstellungen zeigen
  if ((argv || []).includes('--setup')) send('app:openSettings', 'general');
});

app.whenReady().then(async () => {
  store.load();
  protocol.handle('agsromm', async (req) => {
    try {
      const u = new URL(req.url);
      // 3D-Modelle der Konsolen (Theme „Schwebend“): agsromm://model/<name>.glb aus renderer/models
      if (u.host === 'model') {
        const name = u.pathname.replace(/^\/+/, '');
        // über fs lesen (funktioniert auch innerhalb von app.asar)
        if (/^[a-z0-9-]+\.glb$/.test(name)) {
          const buf = await fs.promises.readFile(path.join(__dirname, '..', 'renderer', 'models', name));
          return new Response(buf, { headers: { 'content-type': 'model/gltf-binary', 'access-control-allow-origin': '*' } });
        }
        return new Response('', { status: 404 });
      }
      const id = Number(u.pathname.replace(/^\/+/, ''));
      const f = id ? await romm.coverFile(id) : '';
      if (f) {
        // mit CORS-Freigabe, damit das Cover auch als 3D-Textur (Spiele-Regal) verwendet werden darf
        const r = await net.fetch(require('url').pathToFileURL(f).toString());
        return new Response(r.body, { status: r.status, headers: { 'content-type': r.headers.get('content-type') || 'image/jpeg', 'access-control-allow-origin': '*' } });
      }
    } catch (err) { debug.warn('romm', 'Cover: ' + err.message); }
    return new Response('', { status: 404 });
  });
  await adoptLinkedImages();
  applyAutostart();
  applyCombos();
  powerSaveBlocker.start('prevent-display-sleep');
  // Bildschirmliste vorab laden, damit "Oberfläche auf dem Fernseher" den richtigen Monitor findet
  // Erst einen evtl. übrig gebliebenen Stand (plötzlich beendet) zurückstellen – sonst würde der falsche Stand gemerkt
  await recoverAfterCrash();
  const listing = listDisplays().catch(() => []);
  // AleGamestation OS: das Gerät ist die Konsole – keine Frage „Fernseher oder PC“
  const noAsk = forceTv || linuxOs.isOS();
  if (!setupMode && !noAsk && startMode() === 'pc') { pcMode = true; setupMode = true; }
  afterUpdate = readAfterUpdate();
  if (afterUpdate) debug.info('ablauf', `Neustart nach Update ${afterUpdate.from} → ${app.getVersion()}`);
  if (!setupMode && !noAsk && startMode() === 'ask') {
    // Vor dem Start fragen: kleines eigenes Fenster auf dem aktuellen Hauptbildschirm – die App öffnet sich erst danach
    choosing = true;
    debug.info('ablauf', 'Frage vor dem Start: Fernseher oder am PC?');
    watcher.start();
    startPlayStationWatcher();
    const choice = await askStartChoice();
    choosing = false;
    if (!choice) { debug.info('ablauf', 'Start abgebrochen'); app.quit(); return; }
    debug.info('ablauf', `Start-Auswahl: ${choice === 'pc' ? 'am PC' : 'Fernseher'}`);
    if (choice === 'pc') { pcMode = true; setupMode = true; }
  }
  if (cfg().general.targetDisplay === 'tv') await listing;
  if (pcMode) debug.info('ablauf', 'Am PC: Fernseher, Bildschirme, Ton und Leistungsmodus bleiben unverändert');
  else if (setupMode) debug.info('ablauf', 'Einrichtungsmodus: Fernseher, Bildschirme, Ton und Leistungsmodus bleiben unverändert');
  else { await enterConsoleMode(); await listDisplays().catch(() => []); }
  refreshLibrary();
  createWindow();
  watcher.start();
  startPlayStationWatcher();
  // Hintergrundprogramme pausieren/schließen (läuft parallel, blockiert den Start nicht)
  perfPromise = (setupMode ? Promise.resolve([]) : perf.apply(cfg())).then((list) => {
    if (list.length) send('toast', { type: 'info', text: `Leistungsmodus: ${list.join(', ')} pausiert/beendet` });
    return list;
  }).catch(() => []);
  setTimeout(autoScrape, 8000);
  setTimeout(autoUpdateEmulators, 90 * 1000);
  setTimeout(autoCheckSystemUpdate, 2 * 60 * 1000);
  setTimeout(autoDiscoverRomm, 25 * 1000);
  setInterval(autoCheckSystemUpdate, 6 * 3600 * 1000);
  setInterval(autoUpdateEmulators, 24 * 3600 * 1000);
  // Erst über Chromium (System-Proxy), bei Fehlern über Node erneut versuchen
  const robustFetch = async (u, o) => {
    try { const r = await net.fetch(u, o); if (r.ok) return r; } catch { /* Fallback */ }
    return globalThis.fetch(u, o);
  };
  updater = new Updater({ version: app.getVersion(), isPackaged: app.isPackaged, fetch: robustFetch, getConfig: cfg });
  // Linux (AleGamestation OS, AppImage): nach dem Update neu starten – über den Startbefehl, der die neue Version nimmt
  updater.relaunch = (execPath) => { app.relaunch({ execPath, args: process.argv.slice(1) }); app.exit(0); };
  updater.on('state', (s) => { send('update:state', s); if (s.status === 'ready') scheduleAutoInstall(); });
  // Beim Start und danach alle 6 Stunden auf GitHub nach Updates suchen – auch auf AleGamestation OS:
  // die App aktualisiert sich dort selbst (ohne System-Update), das System-Abbild bringt nur die Startversion mit
  if (cfg().general.autoUpdate !== false) {
    setTimeout(() => updater.check(), 5000);
    setInterval(() => { if (cfg().general.autoUpdate !== false && !launcher.isRunning()) updater.check(); }, 6 * 3600 * 1000);
  }
  // Wenn Windows die Bildschirme ändert (TV an/aus), Fenster neu platzieren
  const relist = () => setTimeout(() => listDisplays().catch(() => {}).then(placeWindow), 800);
  screen.on('display-added', relist);
  screen.on('display-removed', relist);
  screen.on('display-metrics-changed', () => setTimeout(placeWindow, 800));
});

app.on('before-quit', async (e) => {
  if (pausedGame) { e.preventDefault(); await resumeGame(); app.quit(); return; }
  setTaskbar(true, 'App beendet');
  watcher.stop();
  psWatcher.stop();
  mouseMode.stop();
  nativeHelper.stop();
  osd.destroy();
  overlay.destroy();
  if (!quitting && !setupMode && (displaySwitched || audioState || perf.applied.length || perf.previousPlan || ha.ready())) {
    e.preventDefault();
    quitting = true;
    await leaveConsoleMode();
    app.quit();
  } else if (!quitting) {
    crashGuard.disarm(); // nichts umgestellt – sauber beendet, der Wächter muss nichts tun
  }
});

// Nur beenden, wenn das Hauptfenster schon da war (unsichtbare Hilfsfenster, z.B. Bildumwandlung beim Start, zählen nicht)
app.on('window-all-closed', () => { if (mainWindowCreated) app.quit(); });
