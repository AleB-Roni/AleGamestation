'use strict';
/**
 * Eden (Switch): Ordner mit Updates/DLC als „externen Inhalt“ eintragen – Eden lädt sie dann ohne Installation in den NAND.
 * Eden speichert das in qt-config.ini, Abschnitt [UI]:
 *   Paths\external_content_dirs\1\path=/home/ale/ROMs/switch/updates
 *   Paths\external_content_dirs\size=1
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

/** Ort der qt-config.ini (portable „user“-Ordner neben der eden.exe hat Vorrang) */
function edenConfigFile(exe) {
  if (process.platform === 'win32') {
    const portable = exe && path.join(path.dirname(exe), 'user');
    if (portable && fs.existsSync(portable)) return path.join(portable, 'config', 'qt-config.ini');
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'eden', 'config', 'qt-config.ini');
  }
  if (exe) {
    const portable = path.join(path.dirname(exe), 'user');
    if (fs.existsSync(portable)) return path.join(portable, 'config', 'qt-config.ini');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'eden', 'qt-config.ini');
}

const KEY = /^Paths\\external_content_dirs\\(\d+)\\path=(.*)$/;
const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');

/** Ordner eintragen (falls noch nicht drin). Rückgabe: true = geändert */
function addExternalContentDir(iniFile, dir) {
  let text = '';
  try { text = fs.readFileSync(iniFile, 'utf8'); } catch { /* neu anlegen */ }
  const lines = text.length ? text.split(/\r?\n/) : [];
  let start = lines.findIndex((l) => l.trim() === '[UI]');
  if (start < 0) {
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    if (lines.length) lines.push('');
    lines.push('[UI]');
    start = lines.length - 1;
  }
  let end = lines.findIndex((l, i) => i > start && /^\[.*\]\s*$/.test(l.trim()));
  if (end < 0) end = lines.length;
  const existing = [];
  for (let i = start + 1; i < end; i++) {
    const m = lines[i].match(KEY);
    if (m) existing.push({ idx: Number(m[1]), val: m[2] });
  }
  if (existing.some((e) => norm(e.val) === norm(dir))) return false;
  const n = existing.reduce((a, e) => Math.max(a, e.idx), 0) + 1;
  const insert = [`Paths\\external_content_dirs\\${n}\\path=${norm(dir)}`];
  const sizeIdx = lines.findIndex((l, i) => i > start && i < end && /^Paths\\external_content_dirs\\size=/.test(l));
  if (sizeIdx >= 0) lines[sizeIdx] = `Paths\\external_content_dirs\\size=${n}`;
  else insert.push(`Paths\\external_content_dirs\\size=${n}`);
  let at = end;
  while (at > start + 1 && lines[at - 1].trim() === '') at--;
  lines.splice(at, 0, ...insert);
  fs.mkdirSync(path.dirname(iniFile), { recursive: true });
  fs.writeFileSync(iniFile, lines.join('\n') + (lines[lines.length - 1] === '' ? '' : '\n'));
  return true;
}

/** Ist dieser Emulator Eden (oder ein anderer yuzu-Nachfolger mit gleichem Mechanismus)? */
function isEden(emu) {
  return !!emu && (/eden/i.test(emu.id || '') || /eden/i.test(path.basename(emu.exe || '')));
}

module.exports = { edenConfigFile, addExternalContentDir, isEden };

// ---------- Keys & Firmware (von RomM) ----------
/** Edens Datenordner (Keys, NAND): portabler „user“-Ordner neben der Startdatei hat Vorrang */
function edenDataDir(exe) {
  if (exe) {
    const portable = path.join(path.dirname(exe), 'user');
    if (fs.existsSync(portable)) return portable;
  }
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'eden');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'eden');
}
const keysDir = (exe) => path.join(edenDataDir(exe), 'keys');
const firmwareDir = (exe) => path.join(edenDataDir(exe), 'nand', 'system', 'Contents', 'registered');
const hasKeys = (exe) => fs.existsSync(path.join(keysDir(exe), 'prod.keys'));

/** Welche Dateien aus RomMs Firmware-Bereich sind für Eden? (*.keys, Firmware als .zip oder einzelne .nca) */
function switchFileKind(name) {
  const n = String(name).toLowerCase();
  if (/\.keys$/.test(n)) return 'keys';
  if (/\.zip$/.test(n)) return 'firmware-zip';
  if (/\.nca$/.test(n)) return 'firmware-nca';
  return null;
}

function walkFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p)); else out.push(p);
  }
  return out;
}

/**
 * Geladene Dateien in Eden einspielen.
 * files: [{ name, file }] – prod.keys/title.keys → keys/, Firmware (.zip mit .nca oder einzelne .nca) → nand/system/Contents/registered/
 * extractZip(zip, dir): Entpacker (aus romm.js)
 * → { keys: [Namen], firmware: Anzahl .nca, dir }
 */
async function installSwitchFiles(exe, files, extractZip) {
  const res = { keys: [], firmware: 0, dir: edenDataDir(exe) };
  const kd = keysDir(exe);
  const fd = firmwareDir(exe);
  const ncas = [];
  const tmpDirs = [];
  try {
    for (const f of files) {
      const kind = switchFileKind(f.name);
      if (kind === 'keys') {
        fs.mkdirSync(kd, { recursive: true });
        fs.copyFileSync(f.file, path.join(kd, path.basename(f.name)));
        res.keys.push(path.basename(f.name));
      } else if (kind === 'firmware-nca') {
        ncas.push(f.file);
      } else if (kind === 'firmware-zip') {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ags-fw-'));
        tmpDirs.push(tmp);
        await extractZip(f.file, tmp);
        const inZip = walkFiles(tmp);
        // Keys können auch im Firmware-Paket liegen
        for (const k of inZip.filter((p) => /\.keys$/i.test(p))) {
          fs.mkdirSync(kd, { recursive: true });
          fs.copyFileSync(k, path.join(kd, path.basename(k)));
          if (!res.keys.includes(path.basename(k))) res.keys.push(path.basename(k));
        }
        ncas.push(...inZip.filter((p) => /\.nca$/i.test(p)));
      }
    }
    if (ncas.length) {
      // Wie „Firmware installieren“ in Eden: alte Firmware ersetzen
      fs.mkdirSync(fd, { recursive: true });
      for (const old of fs.readdirSync(fd)) if (/\.nca$/i.test(old)) fs.rmSync(path.join(fd, old), { recursive: true, force: true });
      for (const n of ncas) fs.copyFileSync(n, path.join(fd, path.basename(n)));
      res.firmware = ncas.length;
    }
  } finally {
    for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  }
  return res;
}

module.exports.edenDataDir = edenDataDir;
module.exports.keysDir = keysDir;
module.exports.firmwareDir = firmwareDir;
module.exports.hasKeys = hasKeys;
module.exports.switchFileKind = switchFileKind;
module.exports.installSwitchFiles = installSwitchFiles;
