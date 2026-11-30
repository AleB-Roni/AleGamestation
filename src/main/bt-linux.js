'use strict';
/**
 * Bluetooth-Controller unter Linux (AleGamestation OS) über bluetoothctl (BlueZ):
 * suchen, gefundene Geräte anzeigen (Controller zuerst), auswählen → koppeln, vertrauen, verbinden.
 */
const { execFile, spawn } = require('child_process');
const { EventEmitter } = require('events');

const PAD_RE = /wireless controller|dualsense|dualshock|xbox|pro controller|joy-?con|8bitdo|gamepad|controller|stadia|steam controller|gamesir|ipega|nintendo|ps[345]|sixaxis|nimbus|moga|shield/i;

/** „Device AA:BB:… Name“-Zeilen → [{ mac, name }] */
function parseDevices(out) {
  const list = [];
  for (const line of String(out).split('\n')) {
    const m = line.match(/Device\s+([0-9A-F]{2}(?::[0-9A-F]{2}){5})\s+(.*)$/i);
    if (m && !list.some((d) => d.mac === m[1].toUpperCase())) list.push({ mac: m[1].toUpperCase(), name: m[2].trim() });
  }
  return list;
}

/** Ausgabe von „bluetoothctl info“ → { name, icon, paired, connected, trusted, rssi } */
function parseInfo(out) {
  const get = (k) => { const m = String(out).match(new RegExp('^\\s*' + k + ':\\s*(.*)$', 'mi')); return m ? m[1].trim() : ''; };
  const rssi = get('RSSI').match(/-?\d+/);
  return { name: get('Alias') || get('Name'), icon: get('Icon'), paired: get('Paired') === 'yes', connected: get('Connected') === 'yes', trusted: get('Trusted') === 'yes', rssi: rssi ? Number(rssi[0]) : null };
}

const isPad = (d) => d.icon === 'input-gaming' || PAD_RE.test(d.name || '');
/** Namen, die nur die Adresse wiederholen (unbenannte Geräte), sind uninteressant */
const unnamed = (d) => !d.name || /^([0-9A-F]{2}[-:]){5}[0-9A-F]{2}$/i.test(d.name);

class BtLinux extends EventEmitter {
  constructor({ bin = 'bluetoothctl' } = {}) {
    super();
    this.bin = bin;
    this.scanProc = null;
  }

  ctl(args, timeout = 15000) {
    return new Promise((resolve) => {
      execFile(this.bin, args, { timeout, env: { ...process.env, LC_ALL: 'C' } }, (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || (err && err.message) || '') }));
    });
  }

  async available() {
    const r = await this.ctl(['list'], 5000);
    return r.ok && /Controller\s+[0-9A-F:]{17}/i.test(r.out);
  }

  /** Alle bekannten/gefundenen Geräte mit Status, Controller zuerst */
  async devices() {
    const r = await this.ctl(['devices'], 8000);
    const list = parseDevices(r.out);
    const out = [];
    for (const d of list) {
      const info = parseInfo((await this.ctl(['info', d.mac], 5000)).out);
      const dev = { mac: d.mac, ...info, name: info.name || d.name };
      dev.pad = isPad(dev);
      if (!unnamed(dev) || dev.paired) out.push(dev);
    }
    return out.sort((a, b) => (b.pad - a.pad) || (b.connected - a.connected) || (b.paired - a.paired) || ((b.rssi ?? -999) - (a.rssi ?? -999)) || a.name.localeCompare(b.name));
  }

  /** Suchen (Sekunden) – meldet zwischendurch die Geräteliste über 'devices' */
  async scan(seconds = 20) {
    if (!(await this.available())) throw new Error('Kein Bluetooth gefunden – ist Bluetooth am Rechner vorhanden und eingeschaltet?');
    await this.ctl(['power', 'on'], 8000);
    this.stopScan();
    const proc = spawn(this.bin, ['--timeout', String(seconds), 'scan', 'on'], { stdio: 'ignore', env: { ...process.env, LC_ALL: 'C' } });
    this.scanProc = proc;
    const tick = async () => { try { this.emit('devices', await this.devices()); } catch { /* weiter */ } };
    const timer = setInterval(tick, 2500);
    await new Promise((resolve) => { proc.on('exit', resolve); proc.on('error', resolve); });
    clearInterval(timer);
    if (this.scanProc === proc) this.scanProc = null;
    const list = await this.devices();
    this.emit('devices', list);
    return list;
  }

  stopScan() {
    if (this.scanProc) { try { this.scanProc.kill(); } catch { /* */ } this.scanProc = null; }
  }

  /** Koppeln, vertrauen (verbindet sich künftig selbst), verbinden */
  async pair(mac) {
    this.stopScan();
    const step = (t) => this.emit('progress', { mac, text: t });
    const info = parseInfo((await this.ctl(['info', mac], 5000)).out);
    if (!info.paired) {
      step('Kopple …');
      const r = await this.ctl(['--timeout', '25', 'pair', mac], 35000);
      const ok = /Pairing successful|AlreadyExists|already paired/i.test(r.out + r.err) || parseInfo((await this.ctl(['info', mac], 5000)).out).paired;
      if (!ok) throw new Error(/AuthenticationFailed|AuthenticationCanceled/i.test(r.out + r.err) ? 'Kopplung abgelehnt – Controller nochmal in den Kopplungsmodus bringen' : /not available|DoesNotExist/i.test(r.out + r.err) ? 'Controller nicht mehr sichtbar – Kopplungsmodus abgelaufen? Nochmal suchen' : 'Kopplung fehlgeschlagen – Controller nochmal in den Kopplungsmodus bringen');
    }
    step('Vertraue …');
    await this.ctl(['trust', mac], 8000);
    step('Verbinde …');
    let connected = false;
    for (let i = 0; i < 3 && !connected; i++) {
      const r = await this.ctl(['--timeout', '15', 'connect', mac], 20000);
      connected = /Connection successful|AlreadyConnected/i.test(r.out + r.err) || parseInfo((await this.ctl(['info', mac], 5000)).out).connected;
    }
    if (!connected) throw new Error('Gekoppelt, aber noch nicht verbunden – kurz die PS-/Home-Taste drücken');
    return parseInfo((await this.ctl(['info', mac], 5000)).out);
  }

  /** Ohne Auswahl (z.B. aus dem Overlay im Spiel): suchen und alle neuen Controller koppeln. Meldet Schritte wie unter Windows. */
  async autoPair({ rounds = 2, seconds = 12, onStep = () => {} } = {}) {
    const res = { ok: true, paired: 0, removed: 0, failed: 0, names: [] };
    try {
      for (let round = 1; round <= rounds && !res.paired; round++) {
        onStep({ t: 'searching', round, rounds });
        const list = await this.scan(seconds);
        for (const d of list.filter((x) => x.pad && !x.connected)) {
          try { await this.pair(d.mac); res.paired++; res.names.push(d.name); onStep({ t: 'paired', name: d.name }); } catch { res.failed++; onStep({ t: 'failed', name: d.name }); }
        }
      }
    } catch (err) { res.ok = false; res.error = err.message; onStep({ t: 'radio', ok: false }); }
    onStep({ t: 'done', ...res });
    onStep({ t: 'end', ...res });
    return res;
  }

  async remove(mac) {
    this.stopScan();
    const r = await this.ctl(['remove', mac], 10000);
    if (!r.ok && !/not available/i.test(r.out + r.err)) throw new Error('Entfernen fehlgeschlagen');
    return true;
  }
}

module.exports = { BtLinux, parseDevices, parseInfo, isPad };
