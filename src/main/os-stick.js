'use strict';
/**
 * AleGamestation OS auf einen USB-Stick bringen – direkt aus der Windows-App:
 *  - „USB-Stick zum Mitnehmen“: fertiges System, startet vom Stick (Release-Teile *.img.gz.partNN)
 *  - „Installations-Stick“: Installer zum Installieren auf eine Festplatte (Release-ISO)
 * Lädt die Dateien von GitHub (mit Fortsetzen), prüft die Prüfsumme und schreibt sie mit Administratorrechten
 * (os-stick-writer.js) direkt auf den Stick – Teile zusammensetzen und entpacken passiert unterwegs.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { EventEmitter } = require('events');

const REPO = 'AleB-Roni/AleGamestation';
const USB_RE = /^AleGamestation-OS-(NVIDIA-)?USB-(\d+\.\d+\.\d+)\.img\.gz\.part(\d+)$/;
const ISO_RE = /^AleGamestation-OS-(NVIDIA-)?Installer-(\d+\.\d+\.\d+)\.iso$/;
const unpacked = (p) => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);

const WIN_RE = /^AleGamestation-Setup-(\d+\.\d+\.\d+)\.exe$/;

/**
 * Ein Release in seine Bestandteile zerlegen:
 * { version, date, latest, win: {..}|null, usb: { amd, nvidia }, iso: { amd, nvidia } }
 * Jedes Teil: { version, name, parts: [{ name, url, size }], size, sha256Url? }
 */
function parseRelease(rel) {
  const assets = rel.assets || [];
  const version = String(rel.tag_name || '').replace(/^v/, '');
  const out = { version, date: rel.published_at || rel.created_at || '', prerelease: !!rel.prerelease, win: null, usb: {}, iso: {} };
  const win = assets.find((a) => WIN_RE.test(a.name));
  if (win) out.win = { version, name: win.name, parts: [{ name: win.name, url: win.browser_download_url, size: win.size }], size: win.size };
  for (const variant of ['amd', 'nvidia']) {
    const nv = variant === 'nvidia';
    const parts = assets.map((a) => ({ a, m: a.name.match(USB_RE) })).filter((x) => x.m && !!x.m[1] === nv)
      .sort((x, y) => Number(x.m[3]) - Number(y.m[3]));
    if (parts.length) {
      const base = parts[0].a.name.replace(/\.part\d+$/, '');
      const sha = assets.find((a) => a.name === base + '.sha256');
      out.usb[variant] = {
        version, name: base, parts: parts.map((x) => ({ name: x.a.name, url: x.a.browser_download_url, size: x.a.size })),
        sha256Url: sha ? sha.browser_download_url : '', size: parts.reduce((t, x) => t + x.a.size, 0)
      };
    }
    const iso = assets.find((a) => { const m = a.name.match(ISO_RE); return m && !!m[1] === nv; });
    if (iso) out.iso[variant] = { version, name: iso.name, parts: [{ name: iso.name, url: iso.browser_download_url, size: iso.size }], size: iso.size };
  }
  return out;
}

/** Alle brauchbaren Releases, neueste zuerst (ohne Entwürfe) */
function parseReleases(list) {
  return (list || []).filter((r) => !r.draft).map(parseRelease)
    .filter((r) => r.version && (r.win || Object.keys(r.usb).length || Object.keys(r.iso).length))
    .sort((a, b) => cmpVer(b.version, a.version));
}
function cmpVer(a, b) {
  const x = String(a).split('.').map(Number); const y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

/** Größe des fertigen USB-Systems (Abbild ist 24 GiB) – kleinere Sticks gehen nicht */
const USB_MIN_BYTES = 24 * 1024 ** 3;

function psJson(script) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024 }, (err, out, errOut) => {
        if (err) return reject(new Error(String(errOut || err.message).trim().split('\n')[0]));
        try { const v = JSON.parse(String(out).trim() || '[]'); resolve(Array.isArray(v) ? v : [v]); } catch (e) { reject(e); }
      });
  });
}

class OsStick extends EventEmitter {
  constructor({ fetch: f, cacheDir, writerScript, execPath, github } = {}) {
    super();
    this.fetch = f || globalThis.fetch;
    this.cacheDir = cacheDir || path.join(os.tmpdir(), 'AleGamestation-OS');
    this.writerScript = writerScript || unpacked(path.join(__dirname, 'os-stick-writer.js'));
    this.execPath = execPath || process.execPath;
    this.github = github || 'https://api.github.com';
    this.busy = null;
  }

  supported() { return process.platform === 'win32'; }

  /** Alle Versionen von GitHub (neueste zuerst) – wird bei jedem Start neu abgefragt */
  async releases() {
    const r = await this.fetch(`${this.github}/repos/${REPO}/releases?per_page=30`, { headers: { 'User-Agent': 'AleGamestation', Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`GitHub nicht erreichbar (${r.status})`);
    return parseReleases(await r.json());
  }

  /** USB-Sticks und externe Laufwerke (nie die Systemfestplatte) */
  async disks() {
    if (process.platform !== 'win32') return [];
    const list = await psJson(`$ErrorActionPreference = 'SilentlyContinue'
$sys = (Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$($env:SystemDrive)'" | Get-CimAssociatedInstance -ResultClassName Win32_DiskPartition | Select-Object -First 1).DiskIndex
@(Get-CimInstance Win32_DiskDrive | ForEach-Object {
  $letters = @($_ | Get-CimAssociatedInstance -ResultClassName Win32_DiskPartition | Get-CimAssociatedInstance -ResultClassName Win32_LogicalDisk | ForEach-Object { $_.DeviceID })
  [pscustomobject]@{ index = [int]$_.Index; model = [string]$_.Model; size = [int64]$_.Size; iface = [string]$_.InterfaceType; media = [string]$_.MediaType; system = ($_.Index -eq $sys); letters = ($letters -join ' ') }
}) | ConvertTo-Json -Compress`);
    return list
      .filter((d) => d && !d.system && d.size > 0 && (d.iface === 'USB' || /removable|external/i.test(d.media || '')))
      .map((d) => ({ index: d.index, name: (d.model || 'Datenträger').replace(/\s+USB Device$/i, '').trim(), size: d.size, letters: d.letters || '' }));
  }

  cancel() {
    if (!this.busy) return false;
    this.busy.cancelled = true;
    if (this.busy.abort) this.busy.abort.abort();
    if (this.busy.cancelFile) { try { fs.writeFileSync(this.busy.cancelFile, '1'); } catch { /* */ } }
    return true;
  }

  progress(o) { this.emit('progress', o); }

  /** Datei laden (mit Fortsetzen, falls schon teilweise da) */
  async download(part, file, done, total) {
    let have = 0;
    try { have = fs.statSync(file).size; } catch { /* neu */ }
    if (have === part.size) return part.size;
    if (have > part.size) { fs.rmSync(file, { force: true }); have = 0; }
    const headers = { 'User-Agent': 'AleGamestation' };
    if (have) headers.Range = `bytes=${have}-`;
    const r = await this.fetch(part.url, { headers, signal: this.busy.abort.signal });
    if (!r.ok || !r.body) throw new Error(`Download fehlgeschlagen (${r.status})`);
    if (have && r.status !== 206) have = 0; // Server kann kein Fortsetzen → von vorn
    const out = fs.createWriteStream(file, { flags: have ? 'a' : 'w' });
    let got = have; let last = 0;
    const t0 = Date.now(); const start = done + have;
    try {
      for await (const chunk of r.body) {
        if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
        got += chunk.length;
        if (Date.now() - last > 400) {
          last = Date.now();
          const s = (Date.now() - t0) / 1000; const rate = s > 3 ? (done + got - start) / s : 0;
          this.progress({ phase: 'download', text: `Lade ${part.name}`, received: done + got, total, pct: Math.floor(((done + got) / total) * 100), eta: rate ? Math.round((total - done - got) / rate) : null });
        }
      }
    } finally {
      await new Promise((res) => out.end(res));
    }
    if (got !== part.size) throw new Error(`Download unvollständig (${part.name}) – bitte nochmal versuchen, es geht dort weiter`);
    return part.size;
  }

  /** Prüfsumme über alle Teile zusammen (so wie sie im Release steht) */
  async verify(item, files) {
    if (!item.sha256Url) return;
    const r = await this.fetch(item.sha256Url, { headers: { 'User-Agent': 'AleGamestation' }, signal: this.busy.abort.signal });
    if (!r.ok) throw new Error('Prüfsumme nicht ladbar');
    const want = String(await r.text()).trim().split(/\s+/)[0].toLowerCase();
    const h = crypto.createHash('sha256');
    let done = 0; let last = 0;
    for (const f of files) {
      for await (const chunk of fs.createReadStream(f, { highWaterMark: 4 * 1024 * 1024 })) {
        if (this.busy.cancelled) throw new Error('Abgebrochen');
        h.update(chunk); done += chunk.length;
        if (Date.now() - last > 400) { last = Date.now(); this.progress({ phase: 'verify', text: 'Prüfe den Download …', pct: Math.floor((done / item.size) * 100) }); }
      }
    }
    if (h.digest('hex') !== want) {
      for (const f of files) fs.rmSync(f, { force: true });
      throw new Error('Download beschädigt (Prüfsumme stimmt nicht) – bitte nochmal versuchen');
    }
  }

  /**
   * Alles in einem: laden, prüfen, schreiben.
   * opts: { kind: 'usb'|'iso'|'win', variant: 'amd'|'nvidia', version (leer = neueste), disk: { index, size }, target (nur Tests) }
   * 'win' lädt den Windows-Installer und startet ihn.
   */
  async run(opts) {
    if (this.busy) throw new Error('Es läuft schon ein Vorgang');
    this.busy = { abort: new AbortController(), cancelled: false };
    try {
      const rels = await this.releases();
      const rel = opts.version ? rels.find((x) => x.version === opts.version) : rels[0];
      if (!rel) throw new Error(`Version ${opts.version || ''} nicht gefunden`);
      const item = opts.kind === 'win' ? rel.win : (rel[opts.kind] || {})[opts.variant];
      if (!item) throw new Error(`In Version ${rel.version} gibt es das nicht – bitte eine andere Version wählen`);
      if (opts.disk && opts.kind === 'usb' && opts.disk.size < USB_MIN_BYTES) throw new Error('Der Stick ist zu klein – mindestens 32 GB');
      const dir = path.join(this.cacheDir, item.version);
      fs.mkdirSync(dir, { recursive: true });
      // Ältere Versionen aufräumen
      for (const d of fs.readdirSync(this.cacheDir)) if (d !== item.version) fs.rmSync(path.join(this.cacheDir, d), { recursive: true, force: true });
      const files = item.parts.map((p) => path.join(dir, p.name));
      const already = files.reduce((s, f, i) => { try { return s + Math.min(fs.statSync(f).size, item.parts[i].size); } catch { return s; } }, 0);
      try {
        const free = fs.statfsSync(dir); const avail = free.bavail * free.bsize;
        if (avail < item.size - already + 200 * 1024 * 1024) throw new Error(`Zu wenig Speicherplatz auf C: (${Math.ceil((item.size - already) / 1024 ** 3)} GB nötig)`);
      } catch (e) { if (/Speicherplatz/.test(e.message)) throw e; }
      let done = 0;
      for (let i = 0; i < item.parts.length; i++) {
        if (this.busy.cancelled) throw new Error('Abgebrochen');
        done += await this.download(item.parts[i], files[i], done, item.size);
      }
      await this.verify(item, files);
      if (this.busy.cancelled) throw new Error('Abgebrochen');
      if (opts.kind === 'win') {
        this.progress({ phase: 'install', text: 'Starte den Windows-Installer …' });
        if (!opts.target) spawn(files[0], [], { detached: true, stdio: 'ignore' }).unref();
        return { version: item.version, name: item.name, kind: 'win', file: files[0], cache: dir, cacheSize: item.size };
      }
      await this.write({ files, gzip: opts.kind === 'usb', disk: opts.disk ? opts.disk.index : null, diskSize: opts.disk ? opts.disk.size : 0, target: opts.target || null });
      return { version: item.version, name: item.name, kind: opts.kind, cache: dir, cacheSize: item.size };
    } finally {
      this.busy = null;
    }
  }

  /** Schreibprozess starten (Windows: mit Administratorrechten → UAC-Abfrage) und Fortschritt weitergeben */
  write(job) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ags-stick-'));
    const progress = path.join(work, 'progress.json');
    const cancelFile = path.join(work, 'cancel');
    this.busy.cancelFile = cancelFile;
    const jobFile = path.join(work, 'job.json');
    fs.writeFileSync(jobFile, JSON.stringify({ ...job, progress, cancel: cancelFile }));
    this.progress({ phase: 'prepare', text: job.target ? 'Schreibe …' : 'Bitte die Windows-Abfrage (Administratorrechte) bestätigen …' });
    let proc;
    if (job.target || process.platform !== 'win32') {
      proc = spawn(this.execPath, [this.writerScript, jobFile], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore', windowsHide: true });
    } else {
      const cmd = path.join(work, 'write.cmd');
      fs.writeFileSync(cmd, ['@echo off', 'set ELECTRON_RUN_AS_NODE=1', `"${this.execPath}" "${this.writerScript}" "${jobFile}" > "${path.join(work, 'log.txt')}" 2>&1`, 'exit /b %ERRORLEVEL%', ''].join('\r\n'));
      const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;
      proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        `try { $p = Start-Process -FilePath ${psq(cmd)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode } catch { exit 5 }`], { windowsHide: true, stdio: 'ignore' });
    }
    return new Promise((resolve, reject) => {
      let last = '';
      const poll = setInterval(() => {
        try {
          const s = fs.readFileSync(progress, 'utf8');
          if (s && s !== last) { last = s; const p = JSON.parse(s); if (p.phase !== 'done') this.progress(p); }
        } catch { /* noch nicht da */ }
      }, 500);
      proc.on('exit', (code) => {
        clearInterval(poll);
        let p = {};
        try { p = JSON.parse(fs.readFileSync(progress, 'utf8')); } catch { /* */ }
        fs.rmSync(work, { recursive: true, force: true });
        if (code === 0 && p.phase === 'done') return resolve(p);
        if (code === 5) return reject(new Error('Ohne Administratorrechte kann nicht auf den Stick geschrieben werden (Windows-Abfrage abgelehnt)'));
        if (code === 2 || p.phase === 'cancelled') return reject(new Error('Abgebrochen – der Stick ist jetzt unvollständig, einfach nochmal schreiben'));
        reject(new Error(p.error || `Schreiben fehlgeschlagen (Code ${code})`));
      });
    });
  }

  /** Heruntergeladene Dateien löschen */
  clean() { fs.rmSync(this.cacheDir, { recursive: true, force: true }); }
}

module.exports = { OsStick, parseRelease, parseReleases, cmpVer, USB_MIN_BYTES };
