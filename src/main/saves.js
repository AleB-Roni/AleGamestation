'use strict';
/**
 * Spielstände über RomM (RomM speichert sie pro Spiel und Benutzer, Bereich „Saves“ auf der Spielseite):
 *  - von RomM laden und in den Emulator einspielen (vorher wird der vorhandene Stand gesichert)
 *  - eigenen Stand zu RomM hochladen (z.B. um auf einem anderen Gerät weiterzuspielen)
 * Unterstützt: Eden (Nintendo Switch). Spielstand auf RomM = .zip mit dem Inhalt des Spielstand-Ordners
 * (oder dem Ordner <Titel-ID> selbst) – so wie man ihn in Eden über „Speicherdaten-Ordner öffnen“ sieht.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const ec = require('./eden-config');

const NULL_USER = '00000000000000000000000000000000';

/** Switch-Titel-ID (Basis, …000) aus Dateinamen/Ordnern */
function switchTitleId(...names) {
  for (const n of names) {
    const all = String(n || '').match(/01[0-9a-f]{14}/gi) || [];
    for (const id of all) if (/000$/i.test(id)) return id.toUpperCase();
    if (all[0]) { const b = (BigInt('0x' + all[0]) & ~0xfffn); return b.toString(16).toUpperCase().padStart(16, '0'); }
  }
  return '';
}

/**
 * Titel-ID direkt aus einer NSP-Datei lesen (für Dateien ohne ID im Namen, z.B. „Super Smash Bros Ultimate.nsp“).
 * NSP = PFS0-Archiv; das Ticket heißt <Rights-ID>.tik, die Rights-ID beginnt mit der Titel-ID.
 */
function nspTitleId(file) {
  if (!/\.nsp$/i.test(String(file || ''))) return '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    if (head.toString('latin1', 0, 4) !== 'PFS0') return '';
    const n = head.readUInt32LE(4); const strSize = head.readUInt32LE(8);
    if (n > 5000 || strSize > 1 << 20) return '';
    const tbl = Buffer.alloc(n * 24 + strSize);
    fs.readSync(fd, tbl, 0, tbl.length, 16);
    const names = tbl.subarray(n * 24).toString('latin1').split('\0');
    for (const nm of names) {
      const m = nm.match(/^(01[0-9a-f]{14})[0-9a-f]{16}\.(tik|cert)$/i);
      if (m) return switchTitleId(`[${m[1]}]`);
    }
    return '';
  } catch { return ''; } finally { if (fd) try { fs.closeSync(fd); } catch { /* */ } }
}

/** Edens NAND-Ordner (eigener Speicherort aus qt-config.ini, sonst Datenordner/nand) */
function edenNandDir(exe) {
  try {
    const ini = fs.readFileSync(ec.edenConfigFile(exe), 'utf8');
    const m = ini.match(/^nand_directory=(.+)$/m);
    if (m && m[1].trim() && !/^@Invalid/.test(m[1])) return m[1].trim().replace(/\\\\/g, '\\');
  } catch { /* Standard */ }
  return path.join(ec.edenDataDir(exe), 'nand');
}
const saveRoot = (exe) => path.join(edenNandDir(exe), 'user', 'save', '0000000000000000');

/** Ordnername des Eden-Benutzers: aus profiles.dat (erster Benutzer), sonst der einzige vorhandene Ordner */
function edenUserFolder(exe) {
  const root = saveRoot(exe);
  try {
    const buf = fs.readFileSync(path.join(edenNandDir(exe), 'system', 'save', '8000000000000010', 'su', 'avators', 'profiles.dat'));
    // 0x10 Kopf, dann je Benutzer 0xC8 Bytes: UUID (16), UUID2 (16), Zeit (8), Name (0x20), Daten (0x80)
    for (let off = 0x10; off + 16 <= buf.length; off += 0xc8) {
      const id = buf.subarray(off, off + 16);
      if (!id.some((b) => b)) continue;
      // Ordner = u64 (Bytes 8–15) + u64 (Bytes 0–7), jeweils als 16 Hex-Stellen
      return buf.readBigUInt64LE(off + 8).toString(16).toUpperCase().padStart(16, '0') + buf.readBigUInt64LE(off).toString(16).toUpperCase().padStart(16, '0');
    }
  } catch { /* noch nie gestartet */ }
  try {
    const dirs = fs.readdirSync(root).filter((d) => /^[0-9A-F]{32}$/i.test(d) && d !== NULL_USER);
    if (dirs.length === 1) return dirs[0];
  } catch { /* fehlt */ }
  return '';
}

/** Wohin gehört der Spielstand? → { ok, dir, reason } */
function edenSaveTarget(exe, titleId) {
  if (!exe) return { ok: false, reason: 'Eden ist nicht installiert' };
  if (!titleId) return { ok: false, reason: 'Titel-ID des Spiels nicht gefunden – sie sollte im Dateinamen stehen (z.B. [01006A800016E000]) oder ein Update mit Titel-ID auf RomM liegen' };
  titleId = String(titleId).toUpperCase();
  const user = edenUserFolder(exe);
  if (!user) return { ok: false, reason: 'Kein Eden-Benutzer gefunden – Eden einmal starten (legt den Benutzer an), dann nochmal versuchen' };
  return { ok: true, dir: path.join(saveRoot(exe), user, titleId) };
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name); const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

/** Den Inhalt finden: bei ZIPs mit nur einem Verpackungs-Ordner (z.B. „01006A800016E000/“) in diesen hinein */
function contentRoot(dir) {
  let cur = dir;
  for (let i = 0; i < 4; i++) {
    const entries = fs.readdirSync(cur, { withFileTypes: true }).filter((e) => !/^(__MACOSX|\.DS_Store)$/.test(e.name));
    // Nur „Verpackungs“-Ordner überspringen (Titel-/Benutzer-ID, save …) – Ordner des Spielstands selbst (z.B. save_data) bleiben
    if (entries.length === 1 && entries[0].isDirectory() && /^([0-9a-f]{16}|[0-9a-f]{32}|save|saves|user|nand)$/i.test(entries[0].name)) cur = path.join(cur, entries[0].name); else break;
  }
  return cur;
}

/**
 * Spielstand einspielen: vorhandenen Stand nach backupDir sichern, dann ersetzen.
 * file: .zip (Inhalt des Spielstand-Ordners) oder einzelne Datei
 */
async function installSave(target, file, { extractZip, backupDir }) {
  const isZip = (() => { try { const b = Buffer.alloc(4); const fd = fs.openSync(file, 'r'); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); return b.readUInt32LE(0) === 0x04034b50; } catch { return false; } })();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ags-save-'));
  let backup = '';
  try {
    let src;
    if (isZip) { await extractZip(file, tmp); src = contentRoot(tmp); } else { fs.copyFileSync(file, path.join(tmp, path.basename(file))); src = tmp; }
    if (!fs.readdirSync(src).length) throw new Error('Der Spielstand ist leer');
    if (fs.existsSync(target) && fs.readdirSync(target).length) {
      backup = path.join(backupDir, `${path.basename(target)}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      copyDir(target, backup);
      // Nur die letzten 5 Sicherungen je Spiel behalten
      const mine = fs.readdirSync(backupDir).filter((d) => d.startsWith(path.basename(target) + '-')).sort();
      for (const old of mine.slice(0, Math.max(0, mine.length - 5))) fs.rmSync(path.join(backupDir, old), { recursive: true, force: true });
    }
    fs.rmSync(target, { recursive: true, force: true });
    copyDir(src, target);
    return { target, backup };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// ---------- ZIP schreiben (zum Hochladen) ----------
function crc32(buf) { return zlib.crc32 ? zlib.crc32(buf) >>> 0 : crcFallback(buf); }
function crcFallback(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
/** Ordner → ZIP-Buffer (deflate) */
function zipDir(dir, prefix = '') {
  const files = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name); const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r); else files.push({ name: prefix + r, data: fs.readFileSync(p) });
    }
  };
  walk(dir, '');
  const parts = []; const central = []; let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const comp = zlib.deflateRawSync(f.data);
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(f.data.length, 22); local.writeUInt16LE(name.length, 26);
    parts.push(local, name, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(f.data.length, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(off, 42);
    central.push(cen, name);
    off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return { buffer: Buffer.concat([...parts, cd, end]), count: files.length };
}

module.exports = { switchTitleId, nspTitleId, edenNandDir, edenUserFolder, edenSaveTarget, installSave, zipDir, contentRoot };
