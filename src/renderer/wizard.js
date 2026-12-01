'use strict';
/* global App, api, Sounds, Glyphs */
/**
 * Einrichtungsassistent: beim ersten Start (frische Installation) und jederzeit über Einstellungen → Allgemein.
 * Schritte: Controller → Emulatoren → RomM → Switch-Keys & Firmware → Bedienung → Fertig. Jeder Schritt ist überspringbar.
 */
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const errText = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const STEPS = ['controller', 'emulators', 'romm', 'keys', 'tips', 'done'];
  const TITLES = { controller: 'Controller', emulators: 'Emulatoren', romm: 'RomM-Server', keys: 'Switch-Keys & Firmware', tips: 'Bedienung', done: 'Fertig' };
  let W = null; // Zustand des laufenden Assistenten

  const top = () => App.modalStack[App.modalStack.length - 1];
  const isOurs = () => { const m = top(); return m && m.wizard === W && W; };
  const head = (step) => {
    const i = STEPS.indexOf(step);
    return `<div class="wz-steps">${STEPS.slice(0, -1).map((s, n) => `<span class="${n < i ? 'ok' : n === i ? 'cur' : ''}">${n + 1}. ${TITLES[s]}</span>`).join('')}</div>`;
  };
  /** Schritt anzeigen (ersetzt das Assistenten-Fenster) */
  function show(step, text, items, focus = 0) {
    W.step = step;
    if (isOurs()) { W.switching = true; App.closeMenu(); W.switching = false; }
    App.menu({ title: `Einrichtung · ${TITLES[step]}`, text: head(step) + text, items, className: 'wizard', onClose: () => { if (W && !W.switching) finish(false); } });
    const m = top(); m.wizard = W; m.focus = Math.min(focus, items.length - 1);
    App.refreshMenu();
  }
  /** Aktuellen Schritt neu zeichnen (Auswahl bleibt) */
  function update(text, items) {
    // Auch wenn gerade ein anderes Fenster darüber liegt (z.B. Controller-Suche, QR-Code): Assistent im Hintergrund ändern
    const m = App.modalStack.find((x) => x.wizard === W);
    if (!m || !W) return;
    if (text != null) m.text = head(W.step) + text;
    if (items) { m.items = items; m.focus = Math.min(m.focus, items.length - 1); }
    if (top() === m) App.refreshMenu();
  }
  function go(step) {
    W.switching = true;
    if (isOurs()) App.closeMenu();
    W.switching = false;
    ({ controller: stepController, emulators: stepEmulators, romm: stepRomm, keys: stepKeys, tips: stepTips, done: stepDone })[step]();
  }
  const next = () => go(STEPS[STEPS.indexOf(W.step) + 1]);

  async function finish(completed) {
    if (!W) return;
    W = null;
    App.wizardActive = false;
    App.cfg.general.wizard = 'done';
    await App.save({ immediate: true });
    if (!completed) App.toast('Einrichtung beendet – jederzeit wieder unter Einstellungen → Allgemein → „Einrichtungsassistent“', 'info', 7000);
  }

  // ---------- 1. Controller ----------
  function stepController() {
    const linux = api.platform === 'linux';
    show('controller',
      `<p>Möchtest du jetzt einen <b>Bluetooth-Controller</b> verbinden?</p>
       <small>${linux ? 'Es öffnet sich eine Liste der gefundenen Geräte – den richtigen auswählen, fertig.' : 'PS5-Controller werden gesucht und automatisch verbunden.'}
       Ein Controller per USB-Kabel funktioniert sofort, dafür brauchst du diesen Schritt nicht.</small>`,
      [
        { label: 'Ja, Controller verbinden', icon: 'gamepad', action: () => { W.controller = true; App.btPair(); update(null, [
          { label: 'Weiter', icon: 'check', action: next },
          { label: 'Nochmal verbinden', icon: 'gamepad', action: () => App.btPair() }
        ]); } },
        { label: 'Nein, weiter', icon: 'later', action: next },
        { label: 'Einrichtung überspringen', icon: 'x', action: () => App.closeMenu() }
      ]);
  }

  // ---------- 2. Emulatoren ----------
  async function stepEmulators() {
    show('emulators', '<p>Lade die Liste der Emulatoren …</p>', [{ label: 'Weiter', icon: 'later', action: next }]);
    let list = [];
    try { list = await api.emuMgrList({ checkOnline: false }); } catch (e) { update(`<p class="err">${esc(errText(e))}</p>`); return; }
    if (!isOurs() || W.step !== 'emulators') return;
    W.emus = list;
    if (!W.sel) W.sel = new Set(list.filter((r) => !r.installed && ['eden', 'retroarch'].includes(r.id)).map((r) => r.id));
    const draw = (status = '') => {
      const n = [...W.sel].filter((id) => !(list.find((r) => r.id === id) || {}).installed).length;
      update(`<p>Welche Emulatoren sollen gleich installiert werden? Auswählen zum An-/Abwählen.</p>
        <small>Später jederzeit: Einstellungen → Emulatoren → Laden & Updates. Sie aktualisieren sich danach automatisch.</small>
        ${status ? `<p id="wzEmuStatus"><b>${esc(status)}</b></p>` : ''}`, [
        ...list.map((r) => ({
          label: `${r.installed ? '✔' : W.sel.has(r.id) ? '☑' : '☐'}  ${r.name}`,
          hint: `${r.console}${r.installed ? ' · installiert' : ''}`,
          action: () => { if (W.busy || r.installed) return; if (W.sel.has(r.id)) W.sel.delete(r.id); else W.sel.add(r.id); Sounds.play('toggle'); draw(); }
        })),
        ...(n ? [{ label: `${n} installieren und weiter`, icon: 'download', action: install }] : []),
        { label: n ? 'Weiter ohne Installation' : 'Weiter', icon: n ? 'later' : 'check', action: () => { if (!W.busy) next(); } }
      ]);
    };
    const install = async () => {
      if (W.busy) return;
      W.busy = true;
      const todo = [...W.sel].filter((id) => !(list.find((r) => r.id === id) || {}).installed);
      const failed = [];
      const off = api.onEmuMgrProgress((p) => {
        if (!W || !W.busy || !p.step) return;
        const name = (list.find((r) => r.id === p.id) || {}).name || p.id;
        const pct = p.total ? ` ${Math.floor((p.received / p.total) * 100)} %` : '';
        const el = document.getElementById('wzEmuStatus');
        if (el) el.textContent = `${name}: ${p.step}${pct}`;
      });
      for (let i = 0; i < todo.length; i++) {
        const r = list.find((x) => x.id === todo[i]);
        draw(`Installiere ${r.name} (${i + 1} von ${todo.length}) …`);
        try { await api.emuMgrInstall(r.id); r.installed = true; } catch (e) { failed.push(`${r.name}: ${errText(e)}`); }
      }
      if (typeof off === 'function') off();
      W.busy = false;
      W.installed = todo.filter((id) => (list.find((r) => r.id === id) || {}).installed);
      if (failed.length) { App.toast('Nicht geklappt: ' + failed.join(' · '), 'error', 10000); draw(); return; }
      App.toast(`✔ ${W.installed.length} Emulator(en) installiert`, 'ok', 5000);
      next();
    };
    draw();
  }

  // ---------- 3. RomM ----------
  const rommConnected = () => { const r = App.cfg.romm || {}; return !!(r.enabled && r.url && (r.token || r.user)); };
  function stepRomm() {
    if (rommConnected()) {
      show('romm', `<p>✔ Verbunden mit <b>${esc(App.cfg.romm.url)}</b>.</p>`, [
        { label: 'Weiter', icon: 'check', action: next },
        { label: 'Mit einem anderen RomM verbinden', icon: 'plug', action: () => { W.rommAgain = true; drawRomm(); } }
      ]);
      if (!W.rommAgain) return;
    }
    drawRomm();
  }
  function drawRomm(found = null, status = '') {
    const text = `<p>Hast du einen <b>RomM-Server</b>? Dann siehst du seine Spiele auf den Konsolen-Seiten, lädst sie per Knopfdruck
      und bekommst gleich die Switch-Keys. Verbunden wird per <b>QR-Code mit dem Handy</b> – ohne Benutzername und Passwort.</p>
      <p>Adresse (so, wie du RomM im Browser öffnest):<br>
      <input id="wzRommUrl" type="text" spellcheck="false" autocomplete="off" placeholder="z.B. romm.meinserver.de oder 192.168.1.20:8080" value="${esc(W.rommInput || '')}" style="width:100%;margin-top:6px"></p>
      ${status ? `<p><b>${esc(status)}</b></p>` : ''}`;
    const items = [
      ...(found || []).map((f) => ({ label: `Verbinden: ${f.url}`, icon: 'plug', hint: `RomM ${f.version}`, action: () => connect(f.url) })),
      { label: 'Im Heimnetz suchen', icon: 'search', action: search },
      { label: 'Adresse eingeben', icon: 'keyboard', action: () => { const el = document.getElementById('wzRommUrl'); if (el) { el.focus(); el.select(); api.showKeyboard && api.showKeyboard(); } } },
      { label: 'Mit dieser Adresse verbinden', icon: 'plug', action: connectTyped },
      { label: 'Ohne RomM weiter', icon: 'later', action: next }
    ];
    if (W.step === 'romm' && isOurs()) update(text, items); else show('romm', text, items, found && found.length ? 0 : 0);
    const el = document.getElementById('wzRommUrl');
    if (el) el.addEventListener('input', () => { W.rommInput = el.value; });
  }
  async function search() {
    drawRomm(null, 'Suche RomM in deinem Netzwerk … (bis zu ca. 20 Sekunden)');
    let found = [];
    try { found = await api.rommDiscover(); } catch { found = []; }
    if (!W || W.step !== 'romm') return;
    drawRomm(found, found.length ? `${found.length} gefunden – oben auswählen.` : 'Nichts gefunden. Läuft RomM hinter einer eigenen Adresse (z.B. romm.meinserver.de)? Dann oben eintragen.');
  }
  async function connectTyped() {
    const el = document.getElementById('wzRommUrl');
    const v = (el ? el.value : W.rommInput || '').trim();
    W.rommInput = v;
    if (!v) { drawRomm(null, 'Bitte zuerst eine Adresse eingeben.'); return; }
    drawRomm(null, 'Prüfe die Adresse …');
    try { const r = await api.rommProbe(v); await connect(r.url); } catch (e) { drawRomm(null, errText(e)); }
  }
  async function connect(url) {
    const ok = await App.rommConnect(url); // QR-Fenster liegt über dem Assistenten
    if (!W) return;
    if (ok) { App.cfg = await api.getConfig(); W.romm = url; next(); } else drawRomm(null, 'Nicht verbunden – nochmal versuchen oder ohne RomM weiter.');
  }

  // ---------- 4. Switch-Keys & Firmware ----------
  async function stepKeys() {
    const eden = (W.emus || []).find((r) => r.id === 'eden');
    let edenInstalled = !!(eden && eden.installed);
    if (!W.emus) { try { edenInstalled = !!((await api.emuMgrList({ checkOnline: false })).find((r) => r.id === 'eden') || {}).installed; } catch { /* */ } }
    if (!edenInstalled) {
      show('keys', '<p>Eden (Switch-Emulator) ist nicht installiert – die Switch-Keys werden nicht gebraucht.</p>', [{ label: 'Weiter', icon: 'check', action: next }]);
      return;
    }
    if (!rommConnected()) {
      show('keys', '<p>Ohne RomM-Verbindung übersprungen. Eden läuft erst mit <b>prod.keys</b> – die kannst du später von RomM holen (Einstellungen → RomM) oder selbst in Edens Ordner legen.</p>', [{ label: 'Weiter', icon: 'check', action: next }]);
      return;
    }
    show('keys', '<p>Frage RomM nach Switch-Keys und Firmware …</p>', [{ label: 'Weiter', icon: 'later', action: next }]);
    let st;
    try { st = await api.edenSwitchFiles(); } catch (e) { update(`<p class="err">${esc(errText(e))}</p>`); return; }
    if (!W || W.step !== 'keys') return;
    if (!st.files.length) {
      update('<p>Auf deinem RomM liegen für die Switch noch keine Keys. In RomM: Plattform <b>Nintendo Switch</b> → <b>Chip-Symbol (Firmware)</b> → <b>Wolke (hochladen)</b>: prod.keys, title.keys und die Firmware als .zip.</p>',
        [{ label: 'Nochmal nachsehen', icon: 'refresh', action: stepKeys }, { label: 'Weiter', icon: 'check', action: next }]);
      return;
    }
    update(`<p>Auf RomM gefunden: <b>${st.files.map((f) => esc(f.name)).join(', ')}</b>${st.installed ? '<br>(Eden hat schon Keys – sie würden ersetzt.)' : ''}</p>`, [
      { label: 'In Eden installieren', icon: 'download', action: async () => {
        update('<p><b>Lade und installiere …</b></p>', [{ label: 'Bitte warten …', icon: 'clock', action: () => {} }]);
        try {
          const r = await api.edenInstallSwitchFiles();
          W.keys = true;
          App.toast(`✔ Eden: ${r.keys.join(' + ') || 'keine Keys'}${r.firmware ? ` · Firmware (${r.firmware} Dateien)` : ''}`, 'ok', 7000);
          next();
        } catch (e) { update(`<p class="err">${esc(errText(e))}</p>`, [{ label: 'Nochmal', icon: 'refresh', action: stepKeys }, { label: 'Weiter', icon: 'check', action: next }]); }
      } },
      { label: 'Überspringen', icon: 'later', action: next }
    ]);
  }

  // ---------- 5. Bedienung ----------
  function stepTips() {
    const c = App.cfg.controller || {};
    const combo = (k) => (window.Glyphs && Glyphs.comboLabel ? Glyphs.comboLabel(c[k]) : '');
    show('tips', `<ul class="wz-tips">
      <li><b>Auswählen</b> mit A / ✕, <b>zurück</b> mit B / ○, Reiter wechseln mit LB/RB bzw. L1/R1.</li>
      <li><b>Im Spiel</b>: PS-/Xbox-Taste öffnet das Overlay – Spiel beenden, Bildschirmtastatur, Maus, Controller verbinden.</li>
      ${combo('mouseModeCombo') ? `<li><b>Maus & Tastatur</b> mit dem Controller: ${esc(combo('mouseModeCombo'))}</li>` : ''}
      <li><b>Ohne Controller</b>: Shift+Tab = Overlay, Alt+F4 = Spiel beenden.</li>
      <li><b>Spiele</b>: ROMs in die Konsolen-Ordner legen – oder auf der Konsolen-Seite direkt von RomM laden.</li>
      ${App.os && App.os.os ? '<li><b>Linux-Desktop</b>: ☰-Menü → „Zum Desktop“ oder Strg+Alt+D. System-Updates kommen automatisch.</li>' : ''}
      <li>Alles Weitere in den <b>Einstellungen</b> – dort startest du diesen Assistenten auch wieder.</li></ul>`,
    [{ label: 'Weiter', icon: 'check', action: next }]);
  }

  // ---------- Fertig ----------
  function stepDone() {
    const done = [
      W.controller ? 'Controller verbunden' : '',
      W.installed && W.installed.length ? `${W.installed.length} Emulator(en) installiert` : '',
      W.romm ? 'RomM verbunden' : rommConnected() ? 'RomM ist verbunden' : '',
      W.keys ? 'Switch-Keys & Firmware installiert' : ''
    ].filter(Boolean);
    show('done', `<p><b>Alles bereit – viel Spaß!</b></p>${done.length ? `<ul class="wz-tips">${done.map((d) => `<li>✔ ${esc(d)}</li>`).join('')}</ul>` : ''}`,
      [{ label: "Los geht's", icon: 'play', action: async () => { await finish(true); App.closeMenu(); } }]);
  }

  /** Assistent starten (erster Start oder aus den Einstellungen) */
  App.wizard = function () {
    if (W) return;
    W = { step: '' };
    App.wizardActive = true;
    show('controller', '<p>Willkommen bei <b>AleGamestation</b>! In ein paar Schritten ist alles eingerichtet: Controller, Emulatoren, RomM-Server und Switch-Keys. Jeden Schritt kannst du überspringen.</p>', [
      { label: "Los geht's", icon: 'play', action: () => go('controller') },
      { label: 'Später (nicht jetzt)', icon: 'later', action: () => App.closeMenu() }
    ]);
  };
})();
