'use strict';
/**
 * Linux: alle Controller direkt über evdev (/dev/input/event*) lesen – Xbox, PS3, Nintendo Switch Pro/Joy-Con,
 * 8BitDo und andere. Ohne Zusatzprogramme. Liefert die Tasten im selben Bit-Format wie XInput/PlayStation-HID,
 * damit Tastenkombinationen (Home/PS/Xbox-Taste → Overlay, Spiel beenden …), Overlay-Bedienung und Maussteuerung
 * auch im Spiel mit jedem Controller funktionieren. DualShock 4/DualSense liest ps-hid-watcher (inkl. Touchpad).
 */
const fs = require('fs');
const { EventEmitter } = require('events');
const { BUTTONS } = require('./gamepad-watcher');

const EV_KEY = 1;
const EV_ABS = 3;
// Linux-Tastencodes (input-event-codes.h) → Bits wie beim Xbox-Layout (Position, nicht Beschriftung)
const KEYMAP = {
  0x130: BUTTONS.A, 0x131: BUTTONS.B, 0x133: BUTTONS.Y, 0x134: BUTTONS.X, // SOUTH, EAST, NORTH, WEST
  0x136: BUTTONS.LB, 0x137: BUTTONS.RB, 0x138: BUTTONS.LT, 0x139: BUTTONS.RT,
  0x13a: BUTTONS.BACK, 0x13b: BUTTONS.START, 0x13c: BUTTONS.GUIDE, 0x13d: BUTTONS.LS, 0x13e: BUTTONS.RS,
  0x220: BUTTONS.UP, 0x221: BUTTONS.DOWN, 0x222: BUTTONS.LEFT, 0x223: BUTTONS.RIGHT
};
const ABS = { X: 0x00, Y: 0x01, Z: 0x02, RX: 0x03, RY: 0x04, RZ: 0x05, HAT0X: 0x10, HAT0Y: 0x11 };

/** /proc/bus/input/devices → Controller [{ event, name, vendor, product, bus }] (nur Geräte mit js-Handler = Joystick) */
function parseDevices(text) {
  const out = [];
  for (const block of String(text).split(/\n\s*\n/)) {
    const h = block.match(/^H: Handlers=(.*)$/m);
    if (!h || !/\bjs\d+\b/.test(h[1])) continue;
    const ev = h[1].match(/\bevent(\d+)\b/);
    if (!ev) continue;
    const id = block.match(/^I: Bus=([0-9a-f]+) Vendor=([0-9a-f]+) Product=([0-9a-f]+)/mi) || [];
    const name = (block.match(/^N: Name="(.*)"$/m) || [])[1] || 'Controller';
    out.push({ event: 'event' + ev[1], name, bus: id[1] || '', vendor: parseInt(id[2] || '0', 16), product: parseInt(id[3] || '0', 16) });
  }
  return out;
}

/** Wertebereich der Sticks raten (evdev liefert ihn nur per ioctl): Xbox/Nintendo ±32768, sonst 0…255 – lernt nach */
function axisModel(name) {
  if (/xbox|x-box|microsoft|nintendo|pro controller|joy-con|8bitdo|steam|deck/i.test(name)) return 'signed';
  return 'auto';
}

class EvdevWatcher extends EventEmitter {
  constructor({ procFile = '/proc/bus/input/devices', devDir = '/dev/input', skip = () => false } = {}) {
    super();
    this.procFile = procFile;
    this.devDir = devDir;
    this.skip = skip; // (dev) => true: Gerät nicht lesen (z.B. DualSense – macht ps-hid-watcher)
    this.devices = new Map(); // event → { name, stream, mask, abs, model }
    this.timer = null;
  }

  start() {
    if (process.platform !== 'linux' && !process.env.AGS_EVDEV_TEST) return;
    if (this.timer) return;
    this.scan();
    this.timer = setInterval(() => this.scan(), 3000);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    for (const ev of [...this.devices.keys()]) this.drop(ev, false);
  }

  scan() {
    let list;
    try { list = parseDevices(fs.readFileSync(this.procFile, 'utf8')); } catch { return; }
    for (const d of list) if (!this.devices.has(d.event) && !this.skip(d)) this.open(d);
    for (const ev of this.devices.keys()) if (!list.some((d) => d.event === ev)) this.drop(ev);
  }

  open(d) {
    const file = `${this.devDir}/${d.event}`;
    let stream;
    try { fs.accessSync(file, fs.constants.R_OK); stream = fs.createReadStream(file, { highWaterMark: 24 * 64 }); } catch (err) {
      if (!this.devices.has(d.event)) this.emit('log', `${d.name}: ${err.message}`);
      return;
    }
    const st = { ...d, stream, mask: 0, abs: { [ABS.X]: 0, [ABS.Y]: 0, [ABS.RX]: 0, [ABS.RY]: 0 }, model: axisModel(d.name), rest: Buffer.alloc(0) };
    this.devices.set(d.event, st);
    this.emit('connection', { id: d.event, name: d.name, connected: true });
    stream.on('data', (chunk) => this.onData(st, chunk));
    stream.on('error', () => this.drop(d.event));
    stream.on('close', () => this.drop(d.event));
  }

  drop(ev, emit = true) {
    const st = this.devices.get(ev);
    if (!st) return;
    this.devices.delete(ev);
    try { st.stream.destroy(); } catch { /* */ }
    if (emit) {
      this.emit('buttons', { id: ev, mask: -1 });
      this.emit('connection', { id: ev, name: st.name, connected: false });
    }
  }

  /** input_event (64 Bit): 16 Byte Zeit, u16 type, u16 code, s32 value */
  onData(st, chunk) {
    let buf = st.rest.length ? Buffer.concat([st.rest, chunk]) : chunk;
    let changed = false;
    let off = 0;
    for (; off + 24 <= buf.length; off += 24) {
      const type = buf.readUInt16LE(off + 16);
      const code = buf.readUInt16LE(off + 18);
      const value = buf.readInt32LE(off + 20);
      if (this.apply(st, type, code, value)) changed = true;
    }
    st.rest = buf.subarray(off);
    if (changed) this.publish(st);
  }

  apply(st, type, code, value) {
    const before = st.mask;
    if (type === EV_KEY && KEYMAP[code]) {
      st.mask = value ? st.mask | KEYMAP[code] : st.mask & ~KEYMAP[code];
    } else if (type === EV_ABS) {
      if (code === ABS.HAT0X) st.mask = (st.mask & ~(BUTTONS.LEFT | BUTTONS.RIGHT)) | (value < 0 ? BUTTONS.LEFT : value > 0 ? BUTTONS.RIGHT : 0);
      else if (code === ABS.HAT0Y) st.mask = (st.mask & ~(BUTTONS.UP | BUTTONS.DOWN)) | (value < 0 ? BUTTONS.UP : value > 0 ? BUTTONS.DOWN : 0);
      else if (code === ABS.Z || code === ABS.RZ) {
        // Analoge Schultertasten (Xbox 0…1023, PS3 0…255): ab etwa einem Drittel gedrückt
        const bit = code === ABS.Z ? BUTTONS.LT : BUTTONS.RT;
        const on = value > (st.model === 'signed' ? 300 : 90);
        st.mask = on ? st.mask | bit : st.mask & ~bit;
      } else if (code in st.abs) {
        if (st.model === 'auto' && (value < 0 || value > 255)) st.model = 'signed';
        st.abs[code] = value;
        return true;
      }
    }
    return st.mask !== before;
  }

  axes(st) {
    const n = (v) => {
      const x = st.model === 'signed' ? v / 32768 : (v - 128) / 128;
      return Math.abs(x) < 0.12 ? 0 : Math.max(-1, Math.min(1, x));
    };
    return [n(st.abs[ABS.X]), n(st.abs[ABS.Y]), n(st.abs[ABS.RX]), n(st.abs[ABS.RY])];
  }

  publish(st) {
    if (st.mask !== st.lastMask) { st.lastMask = st.mask; this.emit('buttons', { id: st.event, mask: st.mask }); }
    this.emit('state', { id: 'evdev:' + st.event, mask: st.mask, axes: this.axes(st) });
  }
}

module.exports = { EvdevWatcher, parseDevices, KEYMAP };
