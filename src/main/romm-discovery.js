'use strict';
/**
 * RomM ohne Tipparbeit einrichten:
 *  1. Suchen: RomM-Server im Heimnetz finden (alle Geräte im eigenen Netz auf den üblichen Ports nach
 *     /api/heartbeat fragen – RomM antwortet dort ohne Anmeldung mit seiner Version).
 *  2. Koppeln: Anmeldung per QR-Code (RomM ab 5.4, „Device Authorization“): die App zeigt einen QR-Code/Code,
 *     du bestätigst auf dem Handy oder PC in RomM, und die App bekommt ein eigenes Client-Token –
 *     ohne Benutzername und Passwort einzugeben.
 */
const os = require('os');
const qrcode = require('./vendor/qrcode');

const PORTS = [8080, 80, 3000, 8443, 443]; // für Namen (romm.local)
const IP_PORTS = [8080, 80]; // für das Durchsuchen aller Adressen im Netz (schnell)
const SCOPES = ['me.read', 'roms.read', 'platforms.read', 'assets.read', 'collections.read', 'firmware.read', 'assets.write'];

/** Private IPv4-Netze der eigenen Netzwerkkarten (ohne Tailscale/Docker/VM-Netze) als /24-Präfixe */
function lanPrefixes(ifaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (/^(docker|br-|veth|virbr|vmnet|vboxnet|tailscale|ts\d|podman|cni|flannel|zt)/i.test(name) || /vEthernet|VirtualBox|VMware|Hyper-V|Tailscale/i.test(name)) continue;
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      const p = a.address.split('.').map(Number);
      const priv = p[0] === 10 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31);
      if (!priv) continue;
      const pre = p.slice(0, 3).join('.');
      if (!out.some((x) => x.prefix === pre)) out.push({ prefix: pre, self: a.address });
    }
  }
  return out;
}

/** Ist unter dieser Adresse ein RomM? → { url, version } oder null */
async function probe(fetchFn, url, timeout) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetchFn(url + '/api/heartbeat', { signal: ctl.signal, headers: { Accept: 'application/json' }, redirect: 'manual' });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const v = j && j.SYSTEM && j.SYSTEM.VERSION;
    return v ? { url, version: String(v) } : null;
  } catch { return null; } finally { clearTimeout(t); }
}

/**
 * Heimnetz nach RomM durchsuchen.
 * @param {{ fetch?: Function, hosts?: string[], ports?: number[], timeout?: number, concurrency?: number, onProgress?: Function }} o
 * @returns {Promise<Array<{ url: string, version: string, host: string }>>}
 */
async function discover(o = {}) {
  const fetchFn = o.fetch || globalThis.fetch;
  const portsFor = (h) => o.ports || (/^\d+\.\d+\.\d+\.\d+$/.test(h) ? IP_PORTS : PORTS);
  const timeout = o.timeout || 1200;
  let hosts = o.hosts;
  if (!hosts) {
    hosts = ['romm.local', 'romm'];
    for (const { prefix, self } of lanPrefixes()) for (let i = 1; i < 255; i++) { const ip = `${prefix}.${i}`; if (ip !== self) hosts.push(ip); }
    hosts.push('127.0.0.1');
  }
  const targets = [];
  for (const h of hosts) for (const port of portsFor(h)) {
    const tls = port === 443 || port === 8443;
    targets.push(`${tls ? 'https' : 'http'}://${h}${(tls && port === 443) || (!tls && port === 80) ? '' : ':' + port}`);
  }
  const found = new Map();
  let next = 0; let done = 0;
  const worker = async () => {
    while (next < targets.length) {
      const url = targets[next++];
      const host = new URL(url).hostname;
      const r = found.has(host) ? null : await probe(fetchFn, url, timeout);
      if (r && !found.has(host)) found.set(host, { ...r, host });
      done++;
      if (o.onProgress && done % 50 === 0) o.onProgress({ done, total: targets.length, found: found.size });
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.concurrency || 96, targets.length) }, worker));
  return [...found.values()];
}

/** QR-Code als SVG-Daten-URL */
function qrDataUrl(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const svg = q.createSvgTag({ cellSize: 6, margin: 4, scalable: true });
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

/**
 * Kopplung per QR-Code starten.
 * @returns {Promise<{ deviceCode, userCode, link, qr, expiresIn, interval }>}
 */
async function pairStart(fetchFn, url, { deviceId, name, platform, version }) {
  const base = String(url).trim().replace(/\/+$/, '').replace(/\/api$/, '');
  let r;
  try {
    r = await fetchFn(base + '/api/auth/device/init', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_device_identifier: deviceId, name, client: 'alegamestation', platform, client_version: version, requested_scopes: SCOPES })
    });
  } catch (e) { throw new Error(`RomM nicht erreichbar (${base}): ${e.message}`); }
  if (r.status === 404 || r.status === 405) throw new Error('Dieser RomM kann noch keine Anmeldung per QR-Code (ab RomM 5.4) – bitte Client-Token oder Benutzer/Passwort eintragen');
  if (r.status === 429) throw new Error('RomM: zu viele Versuche – bitte kurz warten');
  if (!r.ok) throw new Error(`RomM antwortet mit Fehler ${r.status}`);
  const j = await r.json();
  const link = base + (j.verification_path_complete || `/pair/device?user_code=${encodeURIComponent(j.user_code)}`);
  return { base, deviceCode: j.device_code, userCode: j.user_code, link, qr: qrDataUrl(link), expiresIn: j.expires_in || 600, interval: j.interval || 5 };
}

/**
 * Warten, bis die Kopplung in RomM bestätigt wurde. → { token, scopes }
 * signal: AbortSignal zum Abbrechen
 */
async function pairWait(fetchFn, base, deviceCode, { interval = 5, expiresIn = 600, signal, sleep } = {}) {
  const wait = sleep || ((ms) => new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('Abgebrochen')); }, { once: true });
  }));
  const until = Date.now() + expiresIn * 1000;
  let every = Math.max(1, interval) * 1000;
  while (Date.now() < until) {
    await wait(every);
    if (signal && signal.aborted) throw new Error('Abgebrochen');
    let r;
    try {
      r = await fetchFn(base + '/api/auth/device/token', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ device_code: deviceCode }), signal });
    } catch (e) { if (signal && signal.aborted) throw new Error('Abgebrochen'); continue; } // kurz weg – weiter versuchen
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.access_token) return { token: j.access_token, scopes: j.scopes || [] };
    const code = j.detail || '';
    if (code === 'authorization_pending') continue;
    if (code === 'slow_down') { every += 5000; continue; }
    if (code === 'access_denied') throw new Error('Die Anmeldung wurde in RomM abgelehnt');
    if (code === 'expired_token') throw new Error('Der Code ist abgelaufen – bitte nochmal versuchen');
    if (r.status === 429) { every += 5000; continue; }
    throw new Error(`RomM antwortet mit Fehler ${r.status}`);
  }
  throw new Error('Der Code ist abgelaufen – bitte nochmal versuchen');
}

module.exports = { discover, lanPrefixes, pairStart, pairWait, qrDataUrl, SCOPES, PORTS };
