'use strict';
/**
 * Schreibt ein AleGamestation-OS-Abbild direkt auf einen USB-Stick (wie Rufus im „DD-Modus“).
 * Läuft als eigener Prozess MIT Administratorrechten (Electron im Node-Modus, ELECTRON_RUN_AS_NODE=1),
 * gestartet von os-stick.js. Auftrag als JSON-Datei (erstes Argument):
 *   { files: [Pfade in Reihenfolge], gzip: true|false, disk: <Windows-Datenträgernummer> | null,
 *     diskSize: <erwartete Größe in Bytes>, target: <Datei statt Datenträger, nur für Tests>,
 *     progress: <Datei für den Fortschritt>, cancel: <Datei – existiert sie, wird abgebrochen> }
 * Teile werden der Reihe nach aneinandergehängt, bei gzip unterwegs entpackt und in ausgerichteten
 * Blöcken auf den Datenträger geschrieben – ohne Zwischendatei.
 * Exit-Codes: 0 = fertig, 1 = Fehler, 2 = abgebrochen
 */
const fs = require('fs');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const BLOCK = 4 * 1024 * 1024;
const ALIGN = 4096; // Sektorgröße (512 oder 4096) – beides passt

const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let lastWrite = 0;
function report(o, force = false) {
  if (!job.progress) return;
  if (!force && Date.now() - lastWrite < 500) return;
  lastWrite = Date.now();
  try {
    fs.writeFileSync(job.progress + '.tmp', JSON.stringify({ ...o, t: Date.now() }));
    fs.renameSync(job.progress + '.tmp', job.progress);
  } catch { /* Leser hat die Datei gerade offen – nächster Versuch */ }
}
const cancelled = () => !!job.cancel && fs.existsSync(job.cancel);

/**
 * PowerShell-Skript ausführen. Läuft unsichtbar ohne Konsole – deshalb nicht über die Konsolenausgabe, sondern:
 * Skript als UTF-8-Datei (mit BOM, damit Windows PowerShell Umlaute richtig liest), Fehlermeldung als UTF-8-Datei.
 */
function ps(script) {
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ags-ps-'));
  const file = path.join(dir, 'run.ps1');
  const errFile = path.join(dir, 'fehler.txt');
  const wrapped = `$ErrorActionPreference = 'Stop'
try {
${script}
} catch {
  [IO.File]::WriteAllText('${errFile.replace(/'/g, "''")}', $_.Exception.Message, (New-Object System.Text.UTF8Encoding $false))
  exit 1
}`;
  fs.writeFileSync(file, '\ufeff' + wrapped, 'utf8');
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
      { encoding: 'utf8', windowsHide: true, timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    let msg = '';
    try { msg = fs.readFileSync(errFile, 'utf8').trim(); } catch { /* keine Meldung geschrieben */ }
    if (!msg) {
      const lines = String(err.stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
        .filter((l) => !/^(At |In Zeile|Bei |\+|CategoryInfo|FullyQualifiedErrorId|~|#< CLIXML|<Objs)/.test(l));
      msg = lines[0] || (err.signal ? `PowerShell antwortet nicht (${err.signal})` : `PowerShell-Fehler (Code ${err.status})`);
    }
    logDetail(`PowerShell: ${msg}\n--- stdout ---\n${err.stdout || ''}\n--- stderr ---\n${err.stderr || ''}`);
    throw new Error(msg);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Ausführliches Protokoll für die Fehlersuche (%TEMP%\AleGamestation-Installer-Protokoll.txt) */
function logDetail(text) {
  try { fs.appendFileSync(require('path').join(require('os').tmpdir(), 'AleGamestation-Installer-Protokoll.txt'), `[${new Date().toISOString()}] ${text}\n`); } catch { /* egal */ }
}

/** Windows: Datenträger prüfen (richtige Größe, nicht das System) und alle Partitionen entfernen */
function prepareDisk(n, expectedSize) {
  report({ phase: 'prepare', text: 'Bereite den USB-Stick vor …' }, true);
  ps(`$d = Get-Disk -Number ${Number(n)}
if ($d.IsBoot -or $d.IsSystem) { throw 'Das ist die Systemfestplatte – abgebrochen.' }
# Win32_DiskDrive (Auswahlliste) rechnet die Größe über die Geometrie aus und ist ein paar MB kleiner als Get-Disk → 2 % Spielraum
$exp = [int64]${Number(expectedSize) || 0}
if ($exp -gt 0 -and [math]::Abs([int64]$d.Size - $exp) -gt [math]::Max([int64]67108864, [int64]($exp * 0.02))) { throw "Der Stick hat sich geändert (jetzt $([math]::Round($d.Size / 1GB, 1)) GB) – bitte neu auswählen." }
if ($d.IsOffline) { Set-Disk -Number ${Number(n)} -IsOffline $false }
if ($d.IsReadOnly) { Set-Disk -Number ${Number(n)} -IsReadOnly $false }
if ($d.PartitionStyle -ne 'RAW') { Clear-Disk -Number ${Number(n)} -RemoveData -RemoveOEM -Confirm:$false }`);
}

async function* concat(files, onRead) {
  for (const f of files) {
    for await (const chunk of fs.createReadStream(f, { highWaterMark: 1024 * 1024 })) {
      onRead(chunk.length);
      yield chunk;
    }
  }
}

async function main() {
  const total = job.files.reduce((a, f) => a + fs.statSync(f).size, 0);
  let read = 0;
  let written = 0;
  let fd;
  if (job.target) {
    fd = fs.openSync(job.target, 'w');
  } else {
    if (process.platform !== 'win32') throw new Error('Direktes Schreiben auf Datenträger nur unter Windows');
    prepareDisk(job.disk, job.diskSize);
    fd = fs.openSync(`\\\\.\\PhysicalDrive${Number(job.disk)}`, 'r+');
  }
  const t0 = Date.now();
  let buf = Buffer.alloc(BLOCK);
  let fill = 0;
  const flush = (final = false) => {
    let len = fill;
    if (final && len % ALIGN) { buf.fill(0, len, len + (ALIGN - (len % ALIGN))); len += ALIGN - (len % ALIGN); }
    let off = 0;
    while (off < len) off += fs.writeSync(fd, buf, off, len - off, written + off);
    written += len;
    fill = 0;
  };
  const src = concat(job.files, (n) => {
    read += n;
    const s = (Date.now() - t0) / 1000;
    const rate = s > 5 ? read / s : 0;
    report({ phase: 'write', read, total, written, pct: total ? Math.floor((read / total) * 100) : null, eta: rate ? Math.round((total - read) / rate) : null });
  });
  const stream = job.gzip ? require('stream').Readable.from(src).pipe(zlib.createGunzip()) : src;
  for await (const chunk of stream) {
    if (cancelled()) { try { fs.closeSync(fd); } catch { /* */ } report({ phase: 'cancelled' }, true); process.exit(2); }
    let pos = 0;
    while (pos < chunk.length) {
      const n = Math.min(chunk.length - pos, BLOCK - fill);
      chunk.copy(buf, fill, pos, pos + n);
      fill += n; pos += n;
      if (fill === BLOCK) flush();
    }
  }
  if (fill) flush(true);
  report({ phase: 'sync', text: 'Schreibe die letzten Daten …', read, total, written, pct: 100 }, true);
  try { fs.fsyncSync(fd); } catch { /* Datenträger ohne fsync */ }
  fs.closeSync(fd);
  if (!job.target) { try { ps(`Update-Disk -Number ${Number(job.disk)}`); } catch { /* nur Anzeige */ } }
  buf = null;
  report({ phase: 'done', read, total, written, pct: 100 }, true);
}

main().then(() => process.exit(0), (err) => {
  logDetail(`Schreiben fehlgeschlagen: ${(err && err.stack) || err}`);
  const msg = String((err && err.message) || err).split('\n').map((l) => l.trim()).filter(Boolean).filter((l) => !/^(At line|\+|CategoryInfo|FullyQualifiedErrorId)/.test(l))[0] || 'Unbekannter Fehler';
  report({ phase: 'error', error: /EPERM|EACCES|access is denied|Zugriff verweigert/i.test(msg) ? 'Kein Zugriff auf den USB-Stick (von einem anderen Programm benutzt?)' : msg }, true);
  process.exit(1);
});
