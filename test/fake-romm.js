'use strict';
/** Nachgebauter RomM-Server (Antwortformate wie RomM 5.4) für Tests */
const http = require('http');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function rom(id, platform, fsName, extra = {}) {
  const ext = fsName.includes('.') ? fsName.split('.').pop() : '';
  return {
    id, platform_id: platform.id, platform_slug: platform.slug, platform_fs_slug: platform.fs_slug, platform_display_name: platform.name,
    fs_name: fsName, fs_name_no_ext: fsName.replace(/\.[^.]+$/, ''), fs_extension: ext, fs_size_bytes: 2048,
    name: extra.name || fsName.replace(/\.[^.]+$/, '').replace(/\s*\(.*?\)/g, ''), summary: 'Ein Testspiel.',
    metadatum: { genres: ['Platform'], average_rating: 88, first_release_date: 700000000 },
    path_cover_large: `/assets/romm/resources/roms/${platform.id}/${id}/cover/big.png?ts=1`, path_cover_small: null, url_cover: null,
    regions: ['Europe'], has_multiple_files: false, created_at: '2026-01-01T00:00:00Z', ...extra
  };
}

function start({ token = 'rmm_test', port = 0, aleServer = false } = {}) {
  const snes = { id: 1, slug: 'snes', fs_slug: 'snes', name: 'Super Nintendo', rom_count: 3 };
  const psx = { id: 2, slug: 'psx', fs_slug: 'psx', name: 'PlayStation', rom_count: 1 };
  const sw = { id: 3, slug: 'switch', fs_slug: 'switch', name: 'Nintendo Switch', rom_count: 3 };
  const file = (id, file_name, category, size = 1024) => ({ id, rom_id: 0, file_name, file_path: '', file_size_bytes: size, category });
  const roms = [
    rom(11, snes, 'Super Mario World (USA).sfc'),
    rom(12, snes, 'Donkey Kong Country (Europe).sfc'),
    rom(13, snes, 'Chrono Trigger (USA).sfc'),
    rom(21, psx, 'Final Fantasy VII (Europe)', { has_multiple_files: true, fs_extension: '' }),
    // Switch: Updates/DLC im Spielordner (RomM-Kategorien)
    rom(31, sw, 'Super Smash Bros. Ultimate [01006A800016E000]', { name: 'Super Smash Bros. Ultimate', has_multiple_files: true, fs_extension: '', files: [
      file(301, 'Super Smash Bros. Ultimate [01006A800016E000][v0].nsp', 'game', 2048),
      file(302, 'Super Smash Bros. Ultimate [01006A800016E800][v1966080] (13.0.3).nsp', 'update'),
      file(303, 'Super Smash Bros. Ultimate [01006A800016E800][v1900544] (13.0.2).nsp', 'update'),
      file(304, 'Super Smash Bros. Ultimate Fighters Pass [01006A800016F001].nsp', 'dlc', 512)
    ] }),
    // Switch: Update als eigener Eintrag neben dem Spiel
    rom(32, sw, 'Mario Kart 8 Deluxe [0100152000022000][v0].nsp', { name: 'Mario Kart 8 Deluxe' }),
    rom(33, sw, 'Mario Kart 8 Deluxe [0100152000022800][v2228224] (3.0.1).nsp', { name: 'Mario Kart 8 Deluxe' })
  ];
  // Aufbau wie auf dem echten Server (Variante B): Basisspiel ohne Titel-ID, Update als eigener Eintrag (Geschwister über IGDB), Firmware-ZIP
  if (aleServer) {
    roms.length = 0;
    roms.push(
      rom(101, sw, 'Super Smash Bros Ultimate.nsp', { name: 'Super Smash Bros. Ultimate', igdb_id: 90101, sibling_roms: [{ id: 112, name: 'Super Smash Bros. Ultimate', fs_name_no_tags: 'Super Smash Bros. Ultimate', is_main_sibling: true }] }),
      rom(112, sw, 'Super Smash Bros. Ultimate [01006A800016E800][v2031616] (13.0.5).nsp', { name: 'Super Smash Bros. Ultimate', igdb_id: 90101, sibling_roms: [{ id: 101, name: 'Super Smash Bros. Ultimate', fs_name_no_tags: 'Super Smash Bros Ultimate', is_main_sibling: false }] }),
      rom(113, sw, 'Super Smash Bros. Ultimate [01006A800016E800][v1966080] (13.0.3).nsp', { name: 'Super Smash Bros. Ultimate', igdb_id: 90101 }),
      rom(120, sw, 'Firmware 23.0.0.zip', { name: 'Firmware 23.0.0' }),
      rom(130, sw, 'Mario Kart 8 Deluxe.xci', { name: 'Mario Kart 8 Deluxe' })
    );
  }
  const calls = [];
  const saves = []; // { id, rom_id, file_name, emulator, updated_at, body }
  // Kopplung per QR-Code (RomM 5.4 „Device Authorization“)
  const pairing = { state: 'none', deviceCode: 'dev-secret-123', userCode: 'ABCD2345', token: 'rmm_paired_token', init: null };

  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    calls.push(req.method + ' ' + u.pathname + u.search);
    const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/api/heartbeat') return json({ SYSTEM: { VERSION: '5.4.0' } });
    if (u.pathname === '/api/auth/device/init' && req.method === 'POST') {
      let body = ''; req.on('data', (d) => { body += d; });
      return req.on('end', () => {
        pairing.init = JSON.parse(body || '{}'); pairing.state = 'pending';
        json({ device_code: pairing.deviceCode, user_code: pairing.userCode, verification_path: '/pair/device', verification_path_complete: '/pair/device?user_code=' + pairing.userCode, expires_in: 600, interval: 1 }, 201);
      });
    }
    if (u.pathname === '/api/auth/device/token' && req.method === 'POST') {
      let body = ''; req.on('data', (d) => { body += d; });
      return req.on('end', () => {
        const b = JSON.parse(body || '{}');
        if (b.device_code !== pairing.deviceCode) return json({ detail: 'expired_token' }, 400);
        if (pairing.state === 'pending') return json({ detail: 'authorization_pending' }, 400);
        if (pairing.state === 'denied') return json({ detail: 'access_denied' }, 400);
        if (pairing.state === 'approved') { pairing.state = 'used'; return json({ access_token: pairing.token, device_id: 'd1', scopes: pairing.init.requested_scopes, expires_at: null }); }
        return json({ detail: 'expired_token' }, 400);
      });
    }
    const auth = req.headers.authorization || '';
    const ok = auth === `Bearer ${token}` || auth === `Bearer ${pairing.token}` || auth === 'Basic ' + Buffer.from('ale:geheim').toString('base64');
    if (!ok) return json({ detail: 'Unauthorized' }, 401);
    if (u.pathname === '/api/users/me') return json({ username: 'ale' });
    if (u.pathname === '/api/platforms') return json([snes, psx, sw]);
    if (u.pathname === '/api/roms') {
      const ids = u.searchParams.getAll('platform_ids').map(Number);
      const items = roms.filter((r) => !ids.length || ids.includes(r.platform_id));
      const limit = Number(u.searchParams.get('limit') || 50); const offset = Number(u.searchParams.get('offset') || 0);
      return json({ items: items.slice(offset, offset + limit), total: items.length, limit, offset });
    }
    // Spielstände
    if (u.pathname === '/api/saves' && req.method === 'GET') {
      const rid = Number(u.searchParams.get('rom_id'));
      return json(saves.filter((x) => !rid || x.rom_id === rid).map(({ body, ...x }) => ({ ...x, file_size_bytes: body.length, missing_from_fs: false })));
    }
    if (u.pathname === '/api/saves' && req.method === 'POST') {
      const chunks = []; req.on('data', (d) => chunks.push(d));
      return req.on('end', () => {
        const raw = Buffer.concat(chunks);
        const name = (raw.toString('latin1').match(/filename="([^"]+)"/) || [])[1] || 'upload.zip';
        const start = raw.indexOf('\r\n\r\n') + 4; const end = raw.lastIndexOf(Buffer.from('\r\n--'));
        const sv = { id: 900 + saves.length, rom_id: Number(u.searchParams.get('rom_id')), file_name: Buffer.from(name, 'latin1').toString('utf8'), emulator: u.searchParams.get('emulator'), updated_at: '2026-12-08T10:00:00Z', body: raw.subarray(start, end) };
        saves.push(sv);
        json({ id: sv.id, file_name: sv.file_name }, 201);
      });
    }
    const svm = u.pathname.match(/^\/api\/saves\/(\d+)\/content$/);
    if (svm) {
      const sv = saves.find((x) => x.id === Number(svm[1]));
      if (!sv) return json({}, 404);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': sv.body.length });
      return res.end(sv.body);
    }
    // Firmware-Bereich (Switch: Keys + Firmware-ZIP)
    const fwFiles = [
      { id: 501, platform_id: 3, file_name: 'prod.keys', body: Buffer.from('header_key = 00\n') },
      { id: 502, platform_id: 3, file_name: 'title.keys', body: Buffer.from('0100 = 11\n') },
      { id: 503, platform_id: 3, file_name: 'Firmware 19.0.1.zip', body: require('./fake-zip')([['Firmware/aaa.nca', 'NCA1'], ['Firmware/bbb.cnmt.nca', 'NCA2']]) },
      { id: 504, platform_id: 3, file_name: 'liesmich.txt', body: Buffer.from('x') }
    ];
    if (u.pathname === '/api/firmware') {
      const pid = Number(u.searchParams.get('platform_id'));
      return json(fwFiles.filter((f) => !pid || f.platform_id === pid).map((f) => ({ id: f.id, platform_id: f.platform_id, file_name: f.file_name, file_size_bytes: f.body.length, missing_from_fs: false })));
    }
    const fwm = u.pathname.match(/^\/api\/firmware\/(\d+)\/content\/(.+)$/);
    if (fwm) {
      const f = fwFiles.find((x) => x.id === Number(fwm[1]));
      if (!f) return json({}, 404);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': f.body.length });
      return res.end(f.body);
    }
    if (u.pathname === '/api/recommendations') {
      return json(roms.map((r) => ({ rom: r, score: 0.9, reasons: [], seed_rom_id: 11, seed_rom_name: 'Super Mario World' })));
    }
    const one = u.pathname.match(/^\/api\/roms\/(\d+)$/);
    if (one) { const r = roms.find((x) => x.id === Number(one[1])); return r ? json(r) : json({}, 404); }
    const m = u.pathname.match(/^\/api\/roms\/(\d+)\/content\/(.+)$/);
    if (m) {
      const r = roms.find((x) => x.id === Number(m[1]));
      if (!r) return json({}, 404);
      const fid = u.searchParams.get('file_ids');
      if (fid && r.files) {
        const f = r.files.find((x) => String(x.id) === fid);
        if (!f) return json({}, 404);
        const body = Buffer.alloc(f.file_size_bytes, 3);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length });
        return res.end(body);
      }
      if (r.has_multiple_files) {
        // Kleines ZIP mit zwei Dateien (cue + bin), mit „store“ (unkomprimiert)
        const zip = require('./fake-zip')([['Final Fantasy VII (Europe).cue', 'FILE "Final Fantasy VII (Europe).bin" BINARY'], ['Final Fantasy VII (Europe).bin', 'DATA']]);
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length });
        return res.end(zip);
      }
      const body = Buffer.alloc(2048, 7);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length });
      return res.end(body);
    }
    if (u.pathname.startsWith('/assets/romm/resources/')) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
    return json({}, 404);
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close(), calls, roms, pairing, saves })));
}

module.exports = { start };
if (require.main === module) start({ port: Number(process.argv[2]) || 18080 }).then((s) => console.log('Fake-RomM läuft auf', s.url));
