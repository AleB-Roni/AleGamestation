'use strict';
/**
 * Updates über GitHub Releases.
 *  - Fragt die GitHub-API nach der neuesten Version (Versionsnummer, Änderungen, Download-Link)
 *  - Lädt das Update über electron-updater herunter und installiert es (nur in der installierten App)
 *  - Ohne electron-updater (Entwicklerversion): Hinweis + Link zum Installer
 */
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const REPO = 'AleB-Roni/AleGamestation';

/**
 * Linux: Wie aktualisiert sich diese App selbst?
 *  'os'       – AleGamestation OS: neue App nach ~/.local/share/alegamestation/app/<version> (current → neueste);
 *               /usr/bin/alegamestation startet die neuere von beiden (Update oder im System mitgeliefert)
 *  'appimage' – AppImage-Datei wird ersetzt
 *  null       – sonst (z.B. entpacktes tar.gz): nur Hinweis + Link
 */
function linuxMode(env = process.env) {
  if (process.platform !== 'linux' && !env.AGS_UPDATER_TEST) return null;
  if (env.ALEGAMESTATION_OS === '1') return 'os';
  if (env.APPIMAGE) return 'appimage';
  return null;
}
const appsDir = (env = process.env) => path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'alegamestation', 'app');

/** "1.10.0" > "1.9.2" ? 1 : -1 / 0 */
function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** Release-Text (Markdown) vereinfachen: Überschriften/Links entfernen, max. ~40 Zeilen */
function cleanNotes(body) {
  return String(body || '')
    .replace(/\r/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trimEnd())
    .filter((l, i, arr) => l.trim() || (i > 0 && arr[i - 1].trim()))
    .slice(0, 40)
    .join('\n')
    .trim();
}

class Updater extends EventEmitter {
  /**
   * @param {{ version: string, isPackaged: boolean, fetch: Function, getConfig: Function, autoUpdater?: object }} opts
   */
  constructor(opts) {
    super();
    this.fetch = opts.fetch || globalThis.fetch;
    this.getConfig = opts.getConfig || (() => ({}));
    this.state = {
      status: 'idle', version: opts.version, available: null, notes: '', releaseUrl: `https://github.com/${REPO}/releases/latest`,
      installerUrl: '', publishedAt: '', progress: 0, error: '', canInstall: false, lastCheck: 0
    };
    this.au = null;
    // Linux (AleGamestation OS, AppImage): eigenes Update ohne electron-updater
    this.linux = opts.linux !== undefined ? opts.linux : (opts.isPackaged ? (linuxMode() ? { mode: linuxMode(), appsDir: appsDir(), appImage: process.env.APPIMAGE || '' } : null) : null);
    if (this.linux) { this.state.canInstall = true; return; }
    if (opts.isPackaged) {
      try { this.au = opts.autoUpdater || require('electron-updater').autoUpdater; } catch { this.au = null; }
    }
    this.state.canInstall = !!this.au;
    if (!this.au) return;
    const au = this.au;
    au.autoDownload = false; // wird bei jeder Prüfung aus der Einstellung gesetzt
    au.autoInstallOnAppQuit = true;
    au.allowPrerelease = false;
    au.on('update-available', (info) => {
      const auto = this._autoDownload();
      this._set({ status: auto ? 'downloading' : 'available', available: info.version, progress: 0 });
    });
    au.on('update-not-available', () => { if (this.state.status === 'checking') this._set({ status: 'latest' }); });
    au.on('download-progress', (p) => this._set({ status: 'downloading', progress: Math.round(p.percent || 0) }));
    au.on('update-downloaded', (info) => this._set({ status: 'ready', available: info.version, progress: 100 }));
    au.on('error', (err) => {
      // Fehler beim Herunterladen anzeigen; Fehler bei der reinen Prüfung übernimmt die GitHub-Abfrage
      if (this.state.status === 'downloading') this._set({ status: 'error', error: String((err && err.message) || err).split('\n')[0] });
    });
  }

  _autoDownload() {
    const g = this.getConfig().general || {};
    return g.autoDownloadUpdates !== false;
  }

  _set(patch) {
    Object.assign(this.state, patch);
    this.emit('state', { ...this.state });
  }

  get() {
    return { ...this.state };
  }

  /** Neueste Version direkt bei GitHub abfragen */
  async fetchLatest() {
    const res = await this.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AleGamestation' }
    });
    if (res.status === 404) throw new Error('Update-Quelle nicht gefunden – ist das GitHub-Repository privat? Updates funktionieren nur, wenn es öffentlich ist');
    if (res.status === 403) throw new Error('GitHub hat zu viele Anfragen gemeldet – bitte später erneut suchen');
    if (!res.ok) throw new Error(`GitHub antwortet mit ${res.status}`);
    const r = JSON.parse(await res.text());
    const exe = (r.assets || []).find((a) => /\.exe$/i.test(a.name));
    const tar = (r.assets || []).find((a) => /-linux-x64\.tar\.gz$/i.test(a.name));
    const appImage = (r.assets || []).find((a) => /\.AppImage$/i.test(a.name));
    return {
      tarUrl: tar ? tar.browser_download_url : '', tarSize: tar ? tar.size : 0,
      appImageUrl: appImage ? appImage.browser_download_url : '', appImageSize: appImage ? appImage.size : 0,
      version: String(r.tag_name || '').replace(/^v/, ''),
      notes: cleanNotes(r.body),
      releaseUrl: r.html_url,
      installerUrl: exe ? exe.browser_download_url : '',
      publishedAt: r.published_at || ''
    };
  }

  async check() {
    if (['checking', 'downloading'].includes(this.state.status)) return this.get();
    this._set({ status: 'checking', error: '', lastCheck: Date.now() });
    let latest = null;
    try {
      latest = await this.fetchLatest();
    } catch (err) {
      // Netzwerkfehler vs. Antwort von GitHub unterscheiden
      const msg = /Update-Quelle|zu viele Anfragen/.test(err.message) ? err.message : `Keine Verbindung zu GitHub: ${err.message}`;
      this._set({ status: 'error', error: msg });
      return this.get();
    }
    const newer = compareVersions(latest.version, this.state.version) > 0;
    this._set({ releaseUrl: latest.releaseUrl, installerUrl: latest.installerUrl, publishedAt: latest.publishedAt, notes: latest.notes, available: newer ? latest.version : null });
    if (!newer) { this._set({ status: 'latest' }); return this.get(); }
    this.latest = latest;
    if (this.linux) {
      if (this.state.status === 'ready' && this.readyVersion === latest.version) return this.get();
      this._set({ status: 'available' });
      if (this._autoDownload()) this.download();
      return this.get();
    }

    if (!this.au) { this._set({ status: 'available' }); return this.get(); }
    if (this.state.status === 'ready') return this.get();
    try {
      this.au.autoDownload = this._autoDownload();
      await this.au.checkForUpdates();
      // Falls electron-updater kein Ereignis geliefert hat
      if (this.state.status === 'checking') this._set({ status: this.au.autoDownload ? 'downloading' : 'available' });
    } catch (err) {
      this._set({ status: 'available', error: 'Automatische Installation nicht möglich – Installer über die Release-Seite laden' });
      this.state.canInstall = false;
    }
    return this.get();
  }

  /** Update herunterladen (wenn nicht automatisch) */
  async download() {
    if (this.linux) return this._linuxDownload();
    if (!this.au) return false;
    if (this.state.status === 'ready' || this.state.status === 'downloading') return true;
    this._set({ status: 'downloading', progress: 0, error: '' });
    try {
      await this.au.downloadUpdate();
      return true;
    } catch (err) {
      this._set({ status: 'error', error: String((err && err.message) || err).split('\n')[0] });
      return false;
    }
  }

  /** Beendet die App und installiert das heruntergeladene Update (still, danach Neustart). */
  install() {
    if (this.linux) {
      if (this.state.status !== 'ready' || !this.relaunch) return false;
      this.relaunch(this.linux.mode === 'os' ? (this.linux.launcher || '/usr/bin/alegamestation') : this.linux.appImage);
      return true;
    }
    if (!this.au || this.state.status !== 'ready') return false;
    this.au.quitAndInstall(true, true);
    return true;
  }

  /** Datei laden (mit Fortschritt) */
  async _fetchTo(url, file, size) {
    const r = await this.fetch(url, { headers: { 'User-Agent': 'AleGamestation' } });
    if (!r.ok || !r.body) throw new Error(`Download fehlgeschlagen (${r.status})`);
    const total = Number(r.headers.get('content-length')) || size || 0;
    const out = fs.createWriteStream(file);
    let got = 0; let last = 0;
    try {
      for await (const chunk of r.body) {
        if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
        got += chunk.length;
        if (total && Date.now() - last > 300) { last = Date.now(); this._set({ progress: Math.min(99, Math.floor((got / total) * 100)) }); }
      }
    } finally { await new Promise((res) => out.end(res)); }
    if (total && got < total) throw new Error('Download unvollständig');
  }

  /** Linux: neue App laden und bereitlegen – aktiv beim nächsten Start (oder sofort per „Neu starten“) */
  async _linuxDownload() {
    if (this.state.status === 'downloading') return true;
    if (this.state.status === 'ready' && this.readyVersion === this.state.available) return true;
    const L = this.linux;
    const latest = this.latest;
    if (!latest) return false;
    const v = latest.version;
    this._set({ status: 'downloading', progress: 0, error: '' });
    try {
      if (L.mode === 'os') {
        if (!latest.tarUrl) throw new Error('Im Release fehlt die Linux-App (tar.gz)');
        fs.mkdirSync(L.appsDir, { recursive: true });
        const tmp = path.join(L.appsDir, `.download-${v}.tar.gz`);
        await this._fetchTo(latest.tarUrl, tmp, latest.tarSize);
        const work = path.join(L.appsDir, `.${v}.neu`);
        fs.rmSync(work, { recursive: true, force: true });
        fs.mkdirSync(work, { recursive: true });
        await new Promise((res, rej) => execFile('tar', ['-xzf', tmp, '-C', work, '--strip-components=1'], { timeout: 300000 }, (err, _o, e) => (err ? rej(new Error('Entpacken fehlgeschlagen: ' + String(e || err.message).trim())) : res())));
        fs.rmSync(tmp, { force: true });
        if (!fs.existsSync(path.join(work, 'alegamestation'))) throw new Error('Update unvollständig (Startdatei fehlt)');
        // Ohne root kein setuid-Sandbox-Helfer – Chromium nutzt dann die Namespace-Sandbox
        fs.rmSync(path.join(work, 'chrome-sandbox'), { force: true });
        fs.writeFileSync(path.join(work, 'version'), v);
        const dest = path.join(L.appsDir, v);
        fs.rmSync(dest, { recursive: true, force: true });
        fs.renameSync(work, dest);
        // „current“ umschalten (erst neuen Link anlegen, dann ersetzen)
        const cur = path.join(L.appsDir, 'current');
        let prev = '';
        try { prev = fs.readlinkSync(cur); } catch { /* erstes Update */ }
        const tmpLink = path.join(L.appsDir, '.current.neu');
        fs.rmSync(tmpLink, { force: true });
        fs.symlinkSync(v, tmpLink);
        fs.renameSync(tmpLink, cur);
        // Aufräumen: nur die neue und die vorige Version behalten
        for (const d of fs.readdirSync(L.appsDir)) {
          if (d === v || d === prev || d === 'current' || d.startsWith('.')) continue;
          fs.rmSync(path.join(L.appsDir, d), { recursive: true, force: true });
        }
      } else if (L.mode === 'appimage') {
        if (!latest.appImageUrl) throw new Error('Im Release fehlt das AppImage');
        const tmp = L.appImage + '.neu';
        await this._fetchTo(latest.appImageUrl, tmp, latest.appImageSize);
        fs.chmodSync(tmp, 0o755);
        fs.renameSync(tmp, L.appImage);
      } else {
        throw new Error('Automatisches Update hier nicht möglich – neue Version über die Release-Seite laden');
      }
      this.readyVersion = v;
      this._set({ status: 'ready', available: v, progress: 100 });
      return true;
    } catch (err) {
      this._set({ status: 'error', error: String((err && err.message) || err).split('\n')[0] });
      return false;
    }
  }
}

module.exports = { Updater, compareVersions, cleanNotes, linuxMode, REPO };
