/* AleGamestation – Oberfläche */
(function () {
  const api = window.api;
  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const glyph = (k) => Glyphs.html(k);

  const App = {
    cfg: null,
    library: { systems: [], games: [], emulators: [] },
    tabs: [],
    tabIndex: 0,
    view: 'home',
    sections: [],
    focus: { s: 0, i: 0 },
    emuSystemIndex: 0,
    running: null,
    modalStack: []
  };
  window.App = App;

  // ---------------- Hilfen ----------------
  function fmtPlaytime(ms) {
    if (!ms) return '';
    const min = Math.round(ms / 60000);
    if (min < 60) return `${min} Min. gespielt`;
    return `${(min / 60).toFixed(1).replace('.', ',')} Std. gespielt`;
  }
  function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const days = Math.floor((Date.now() - ts) / 86400000);
    if (days === 0) return 'Heute gespielt';
    if (days === 1) return 'Gestern gespielt';
    if (days < 7) return `Vor ${days} Tagen gespielt`;
    return `Zuletzt ${d.toLocaleDateString('de-DE')}`;
  }
  function systemOf(id) {
    return App.library.systems.find((s) => s.id === id) || { id, name: id, short: id, color: '#444' };
  }
  function visibleGames() {
    return App.library.games.filter((g) => !g.hidden);
  }
  function isFav(id) {
    return (App.cfg.favorites || []).includes(id);
  }
  function gameById(id) {
    return App.library.games.find((g) => g.id === id);
  }

  /** Bekanntes Emulator-Profil zu einer .exe (Name, empfohlene Start-Argumente, Vollbild) */
  App.emuProfiles = [];
  App.emuProfile = function (exe) {
    const base = String(exe || '').split(/[\\/]/).pop();
    return App.emuProfiles.find((p) => new RegExp(p.match, 'i').test(base)) || null;
  };
  /** Neuen Emulator-Eintrag aus einer .exe erstellen – mit passendem Namen und Start-Argumenten */
  App.newEmulator = function (exe) {
    const p = App.emuProfile(exe);
    const id = 'emu-' + Date.now();
    const name = p ? p.name : exe.split(/[\\/]/).pop().replace(/\.exe$/i, '');
    const args = p && !/CORE_libretro/.test(p.args) ? p.args : '"{rom}"';
    App.cfg.emulators.push({ id, name, exe, args });
    return id;
  };

  /** Debug-Modus: Eintrag ins Protokoll (nur wenn eingeschaltet) */
  App.debug = false;
  App.log = function (source, message, data, level = 'info') {
    if (!App.debug || !api.debugLog) return;
    api.debugLog({ level, source, message, data }).catch(() => {});
  };
  function debugContext() {
    const tab = App.tabs && App.tabs[App.tabIndex];
    const sec = App.sections && App.sections[App.focus.s];
    const item = sec && sec.items && sec.items[App.focus.i];
    return {
      view: App.view, tab: tab && tab.id, modal: App.modalStack.length, bereich: sec && sec.title, pos: `${App.focus.s}/${App.focus.i}`,
      auswahl: item && (item.kind === 'game' ? item.game.name : item.kind === 'system' ? item.system.name : item.kind || '')
    };
  }
  async function refreshDebug() {
    let st = { enabled: false };
    try { st = await api.debugState(); } catch { /* ältere Version */ }
    App.debug = !!st.enabled;
    const b = $('#debugBadge');
    b.classList.toggle('hidden', !App.debug);
    b.classList.toggle('bad', !!st.errors);
    b.textContent = st.errors ? `DEBUG · ${st.errors} Fehler` : 'DEBUG';
  }
  App.debugReport = async function () {
    App.toast('Erstelle Debug-Bericht …', 'info', 2000);
    try {
      const file = await api.debugReport();
      App.toast(`Bericht auf dem Desktop gespeichert: ${file.split(/[\\/]/).pop()}`, 'ok', 8000);
    } catch (e) { App.toast(String(e.message || e), 'error', 6000); }
  };

  App.toast = function (text, type = 'info', ms = 3200) {
    if (type === 'error') App.log('meldung', text, debugContext(), 'error');
    const { icon, text: rest } = Icons.fromLabel(text);
    const ico = icon || (type === 'ok' ? 'check' : type === 'error' ? 'warning' : '');
    const t = el('div', 'toast ' + type, (ico ? Icons.svg(ico) : '') + `<span>${esc(icon ? rest : text)}</span>`);
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), ms);
  };

  let saveTimer = null;
  App.save = function (opts = {}) {
    clearTimeout(saveTimer);
    return new Promise((resolve) => {
      saveTimer = setTimeout(async () => {
        App.cfg = await api.saveConfig(App.cfg);
        applyConfig();
        if (opts.rescan) await App.refreshLibrary();
        resolve();
      }, opts.immediate ? 0 : 250);
    });
  };

  App.refreshLibrary = async function () {
    App.library = await api.refreshLibrary();
    buildTabs();
    if (App.view === 'home') renderHome();
  };

  function applyConfig() {
    ConsoleIcons.usePhotos(App.cfg.general.consolePhotos);
    const g = App.cfg.general;
    document.documentElement.style.setProperty('--accent', g.accentColor || '#7c5cff');
    document.documentElement.dataset.theme = g.theme || 'midnight';
    document.documentElement.classList.toggle('theme-floating', g.layoutTheme === 'floating');
    if (window.Carousel3D) Carousel3D.configure({ style: g.console3d === 'normal' ? 'normal' : 'pixel', size: Number(g.console3dSize) || 1 });
    if (window.Shelf3D) Shelf3D.configure({ style: g.console3d === 'pixel' || !g.console3d ? 'pixel' : 'normal' });
    document.documentElement.classList.toggle('card-names', g.cardNames !== false);
    Input.configure({ rightClickBack: g.rightClickBack !== false });
    document.documentElement.style.setProperty('--scale', g.uiScale || 1);
    Sounds.setTheme(g.uiSounds === false ? 'off' : g.soundTheme || 'modern');
    Sounds.setVolume(g.soundVolume ?? 0.7);
    Input.configure({ swapAB: App.cfg.controller.swapAB, analog: App.cfg.controller.useAnalogStick });
    Glyphs.configure({ style: App.cfg.controller.glyphStyle || 'auto', swapAB: App.cfg.controller.swapAB });
    refreshGlyphs();
    $('#clock').classList.toggle('hidden', !g.showClock);
  }

  // ---------------- Theme (Einstellungen → Allgemein → Theme und ☰ → Theme) ----------------
  const THEMES = [{ value: 'standard', label: 'Standard' }, { value: 'floating', label: 'Schwebend (3D-Karussell)' }];
  const STYLES3D = [{ value: 'pixel', label: 'Pixel (Retro)' }, { value: 'normal', label: 'Normal (glatt)' }, { value: 'off', label: 'Aus – Karten statt 3D' }];
  const SIZES3D = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5].map((v) => ({ value: v, label: Math.round(v * 100) + ' %' }));
  const GAMEVIEWS = [{ value: 'shelf', label: 'Regal (3D-Hüllen)' }, { value: 'grid', label: 'Raster (Kacheln)' }];
  const useShelf = () => App.cfg.general.layoutTheme === 'floating' && (App.cfg.general.gameView || 'shelf') === 'shelf' && !!window.Shelf3D && Carousel3D.supported();
  const use3d = () => App.cfg.general.layoutTheme === 'floating' && App.cfg.general.console3d !== 'off' && !!window.Carousel3D && Carousel3D.supported();
  App.themeSettings = function () {
    const G = () => App.cfg.general;
    return [
      { type: 'select', label: 'Theme', desc: 'Schwebend: Kacheln schweben leicht und leuchten, Emulatoren als 3D-Konsolen-Karussell', options: THEMES,
        get: () => G().layoutTheme || 'standard', set: (v) => { G().layoutTheme = v; } },
      { type: 'select', label: '3D-Konsolen', desc: 'Nur im Theme „Schwebend“: Pixel = Retro-Look wie der Game Boy Advance, Normal = glatt und scharf (braucht mehr Grafikleistung)', options: STYLES3D,
        get: () => G().console3d || 'pixel', set: (v) => { G().console3d = v; } },
      { type: 'select', label: 'Größe der Konsolen', desc: 'Nur im 3D-Karussell', options: SIZES3D,
        get: () => Number(G().console3dSize) || 1, set: (v) => { G().console3dSize = Number(v); } },
      { type: 'select', label: 'Spiele-Ansicht', desc: 'Nur im Theme „Schwebend“: Regal = Spiele als 3D-Spielehüllen mit ihren Covern auf Regalbrettern', options: GAMEVIEWS,
        get: () => G().gameView || 'shelf', set: (v) => { G().gameView = v; } }
    ];
  };
  function themeMenu() {
    const apply = async () => { await App.save({ immediate: true }); if (App.view === 'home') renderHome(); };
    App.menu({
      title: 'Theme',
      text: 'Wird gemerkt – auch unter Einstellungen → Allgemein → Theme.',
      items: [
        ...App.themeSettings().map((it) => ({ type: 'select', label: it.label, icon: it.label === 'Theme' ? 'eye' : 'gamepad', options: it.options, value: it.get(), onChange: (v) => { it.set(v); apply(); } })),
        { label: 'Fertig', icon: 'check', action: () => App.closeMenu() }
      ]
    });
  }
  App.themeMenu = themeMenu;

  // ---------------- Tabs ----------------
  function buildTabs() {
    const L = App.library;
    const tabs = [{ id: 'home', label: 'Start' }];
    for (const s of L.systems.filter((x) => x.kind === 'store')) tabs.push({ id: 'store:' + s.id, label: s.short, system: s.id });
    if (!tabs.some((t) => t.system === 'pc')) tabs.push({ id: 'store:pc', label: 'Eigene', system: 'pc' });
    tabs.push({ id: 'emulators', label: 'Emulatoren' }); // immer da – auch ohne eingerichtete Konsolen
    tabs.push({ id: 'all', label: 'Alle Spiele' });
    tabs.push({ id: 'settings', label: 'Einstellungen', icon: 'settings' });
    const prev = App.tabs[App.tabIndex] && App.tabs[App.tabIndex].id;
    App.tabs = tabs;
    const idx = tabs.findIndex((t) => t.id === prev);
    App.tabIndex = idx >= 0 ? idx : 0;
    renderTabs();
  }

  function renderTabs() {
    const list = $('#tabList');
    list.innerHTML = '';
    App.tabs.forEach((t, i) => {
      const e = el('div', 'tab' + (i === App.tabIndex ? ' active' : ''), (t.icon ? Icons.svg(t.icon) + ' ' : '') + esc(t.label));
      e.onclick = () => switchTab(i);
      list.appendChild(e);
    });
    const active = list.children[App.tabIndex];
    if (active) active.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }

  function switchTab(i) {
    if (!App._navigatingForward) App.forwardStack = [];
    App.tabIndex = (i + App.tabs.length) % App.tabs.length;
    renderTabs();
    const tab = App.tabs[App.tabIndex];
    if (tab.id === 'settings') {
      showView('settings');
      SettingsView.open();
    } else {
      showView('home');
      App.focus = { s: 0, i: 0 };
      renderHome();
    }
    Sounds.play('tab');
  }

  function showView(v) {
    App.view = v;
    document.querySelectorAll('.view').forEach((x) => x.classList.toggle('active', x.id === v));
    renderHints();
    if (App.updateNavBack) App.updateNavBack();
  }

  // ---------------- Bibliothek: Abschnitte ----------------
  /** Abschnitt: { title, layout: 'strip'|'grid'|'systems', items: [ {kind:'game'|'action'|'system', ...} ] } */
  // ---------- Sortieren & Filtern (Raster-Ansichten) ----------
  const SORTS = [
    { value: 'name', label: 'A–Z' }, { value: 'recent', label: 'Zuletzt gespielt' },
    { value: 'playtime', label: 'Meiste Spielzeit' }, { value: 'system', label: 'Nach Konsole' }
  ];
  const FILTERS = [
    { value: 'all', label: 'Alle Spiele' }, { value: 'favorites', label: 'Nur Favoriten' },
    { value: 'played', label: 'Schon gespielt' }, { value: 'unplayed', label: 'Noch nicht gespielt' }
  ];
  const sortMode = () => App.cfg.general.sortMode || 'name';
  const filterMode = () => App.cfg.general.filterMode || 'all';
  function arrange(list) {
    const pt = App.cfg.playtime || {};
    const lp = App.cfg.lastPlayed || {};
    const favs = new Set(App.cfg.favorites || []);
    const f = filterMode();
    let out = list.filter((g) => (f === 'favorites' ? favs.has(g.id) : f === 'played' ? (pt[g.id] || lp[g.id]) : f === 'unplayed' ? !(pt[g.id] || lp[g.id]) : true));
    const byName = (a, b) => a.name.localeCompare(b.name, 'de');
    const m = sortMode();
    if (m === 'recent') out = out.sort((a, b) => (lp[b.id] || 0) - (lp[a.id] || 0) || byName(a, b));
    else if (m === 'playtime') out = out.sort((a, b) => (pt[b.id] || 0) - (pt[a.id] || 0) || byName(a, b));
    else if (m === 'system') out = out.sort((a, b) => systemOf(a.system).name.localeCompare(systemOf(b.system).name, 'de') || byName(a, b));
    else out = out.sort(byName);
    return out;
  }
  function arrangeLabel() {
    const s = SORTS.find((x) => x.value === sortMode());
    const f = FILTERS.find((x) => x.value === filterMode());
    return `  ·  ${s ? s.label : ''}${filterMode() !== 'all' && f ? ' · ' + f.label : ''}`;
  }
  /** Menü „Sortieren & Filtern“ (gilt für Steam/Epic/GOG/Eigene, Alle Spiele und die Spiele einer Konsole) */
  function arrangeMenu() {
    const apply = async () => { const keep = App.focus.s; await App.save({ immediate: true }); renderHome(); setFocus(Math.min(keep, App.sections.length - 1), 0, true); };
    App.menu({
      title: 'Sortieren & Filtern',
      text: 'Gilt für alle Spiele-Raster und wird gemerkt.',
      items: [
        { type: 'select', label: 'Sortieren', icon: 'list', options: SORTS, value: sortMode(), onChange: (v) => { App.cfg.general.sortMode = v; apply(); } },
        { type: 'select', label: 'Anzeigen', icon: 'eye', options: FILTERS, value: filterMode(), onChange: (v) => { App.cfg.general.filterMode = v; apply(); } },
        { label: 'Fertig', icon: 'check', action: () => App.closeMenu() }
      ]
    });
  }
  App.arrangeMenu = arrangeMenu;

  function buildSections() {
    const tab = App.tabs[App.tabIndex];
    // RomM-Einstellungen geändert → Server-Listen neu laden
    const rsig = JSON.stringify((App.cfg && App.cfg.romm) || {});
    if (rsig !== App.romm.sig) { const first = App.romm.sig === undefined; App.romm.sig = rsig; if (!first) setTimeout(App.rommRefresh, 0); }
    const games = visibleGames();
    const gi = (g) => ({ kind: 'game', game: g });
    const secs = [];

    if (tab.id === 'home') {
      const recent = (App.cfg.recent || []).map(gameById).filter((g) => g && !g.hidden).slice(0, 15);
      const favs = (App.cfg.favorites || []).map(gameById).filter((g) => g && !g.hidden);
      if (recent.length) secs.push({ title: 'Zuletzt gespielt', layout: 'strip', wide: true, items: recent.map(gi) });
      if (favs.length) secs.push({ title: 'Favoriten', layout: 'strip', items: favs.map(gi) });
      // RomM: Empfehlungen (nur Spiele, die noch nicht heruntergeladen sind)
      const reco = rommOn() && App.cfg.romm.recommend !== false ? (App.romm.reco || []).filter((r) => !r.local && !App.romm.got.has(r.id)) : [];
      if (reco.length) secs.push({ title: 'Empfohlen von RomM', layout: 'strip', items: reco.map((r) => ({ kind: 'romm', rom: r })) });
      for (const s of App.library.systems) {
        const list = games.filter((g) => g.system === s.id);
        if (!list.length) continue;
        const title = s.kind === 'emulator' ? `${s.name}  ·  ${s.emulatorName}` : s.name;
        secs.push({ title, layout: 'strip', items: list.slice(0, 30).map(gi), more: list.length > 30 ? list.length : 0 });
      }
    } else if (tab.id.startsWith('store:')) {
      const items = arrange(games.filter((g) => g.system === tab.system)).map(gi);
      if (tab.system === 'steam' && App.cfg.steam.showBigPictureTile) items.unshift({ kind: 'action', id: 'bigpicture', title: 'Steam Big Picture', sub: 'öffnen', icon: 'play' });
      if (tab.system === 'pc') items.unshift({ kind: 'action', id: 'addGame', title: 'Spiel hinzufügen', sub: '.exe / Verknüpfung', icon: 'plus' });
      secs.push({ title: systemOf(tab.system).name + arrangeLabel(), layout: 'grid', items, letterJump: sortMode() === 'name', emptyText: filterMode() !== 'all' ? 'Keine Spiele für diesen Filter – ☰ Menü → Sortieren & Filtern' : '' });
    } else if (tab.id === 'emulators') {
      const systems = emuTabSystems();
      const open = App.emuOpen && App.library.systems.find((x) => x.id === App.emuOpen);
      if (!open) {
        App.emuOpen = null;
        // Übersicht: alle Konsolen nebeneinander im Raster
        const sysItems = systems.map((x) => ({ kind: 'system', system: x }));
        sysItems.push({ kind: 'action', id: 'addSystem', title: 'Konsole hinzufügen', sub: 'Emulator + ROM-Ordner', icon: 'plus' });
        if (use3d() && systems.length && !App.moveSystem) secs.push({ title: `Konsolen & Emulatoren  ·  ${systems.length}`, layout: 'strip', cls: 'sysgrid carousel3d', carousel: true, items: sysItems });
        else secs.push({ title: `Konsolen & Emulatoren  ·  ${systems.length}`, layout: 'grid', cls: 'sysgrid', items: sysItems });
      } else if (open.standalone) {
        secs.push({ title: `${open.name} – noch keiner Konsole zugeordnet`, layout: 'grid', console: open,
          items: [{ kind: 'action', id: 'sysMenu', title: open.short, sub: 'Als Konsole einrichten / starten', icon: 'settings' }],
          emptyText: '' });
      } else {
        // Spieleseite einer Konsole
        const list = arrange(games.filter((g) => g.system === open.id)).map(gi);
        list.unshift({ kind: 'action', id: 'sysMenu', title: open.short, sub: 'Emulatoren starten, Ordner, Bilder …', icon: 'settings' });
        secs.push({
          title: `${open.name}  ·  ${list.length - 1} Spiele${arrangeLabel()}`, layout: 'grid', console: open, items: list, letterJump: sortMode() === 'name',
          emptyText: ''
        });
        if (list.length === 1) secs[0].note = open.emulatorFound ? `Keine ROMs gefunden. Über „${open.short}“ den ROM-Ordner öffnen oder hinzufügen.` : `Emulator „${open.emulatorName}“ wurde nicht gefunden – Pfad in Einstellungen → Emulatoren eintragen.`;
        // RomM: alles, was auf dem Server liegt – schon vorhandene markiert
        if (rommOn() && App.cfg.romm.serverRow !== false) {
          const srv = App.romm.lists[open.id];
          if (srv === undefined) loadRommList(open.id);
          if (srv && srv.roms.length) {
            const have = srv.roms.filter((r) => r.local || App.romm.got.has(r.id)).length;
            secs.push({
              title: `Auf dem RomM-Server  ·  ${srv.roms.length} Spiele${have ? `  ·  ${have} schon heruntergeladen` : ''}`, layout: 'grid',
              items: srv.roms.map((r) => ({ kind: 'romm', rom: r }))
            });
          } else if (srv && srv.error) {
            secs.push({ title: 'Auf dem RomM-Server', layout: 'grid', items: [], emptyText: srv.error });
          }
        }
      }
    } else if (tab.id === 'all') {
      const list = arrange(games);
      secs.push({ title: `Alle Spiele (${list.length})${arrangeLabel()}`, layout: 'grid', items: list.map(gi), letterJump: sortMode() === 'name' });
    }
    return secs;
  }

  /** Konsolen/Emulatoren im Emulator-Tab: eigene Reihenfolge, ausgeblendete weggelassen */
  function emuTab() {
    if (!App.cfg.emulatorTab) App.cfg.emulatorTab = { order: [], hidden: [] };
    return App.cfg.emulatorTab;
  }
  function emuTabSystems(includeHidden = false) {
    const t = emuTab();
    const all = App.library.systems.filter((s) => s.kind === 'emulator');
    const pos = (id) => { const i = (t.order || []).indexOf(id); return i < 0 ? 1e6 + all.findIndex((x) => x.id === id) : i; };
    return all.filter((s) => includeHidden || !(t.hidden || []).includes(s.id)).sort((a, b) => pos(a.id) - pos(b.id));
  }
  App.emuTabSystems = emuTabSystems;

  /** Verschiebe-Modus: Konsole mit ◀ ▶ an eine andere Stelle schieben */
  function startMoveSystem(s) {
    App.closeMenu();
    App.moveSystem = s.id;
    App.emuOpen = null;
    renderHome();
    setFocus(0, Math.max(0, emuTabSystems().findIndex((x) => x.id === s.id)), true);
    App.toast(`${s.short}: mit ◀ ▶ verschieben, bestätigen zum Ablegen`, 'info', 4000);
  }
  async function moveSystemStep(dir) {
    const list = emuTabSystems(true).map((x) => x.id);
    const visible = emuTabSystems().map((x) => x.id);
    const from = visible.indexOf(App.moveSystem);
    const to = from + dir;
    if (from < 0 || to < 0 || to >= visible.length) return false;
    // In der vollständigen Liste (inkl. ausgeblendeter) mit dem sichtbaren Nachbarn tauschen
    const a = list.indexOf(visible[from]); const b = list.indexOf(visible[to]);
    [list[a], list[b]] = [list[b], list[a]];
    emuTab().order = list;
    renderHome();
    setFocus(0, to, true);
    return true;
  }
  async function endMoveSystem() {
    App.moveSystem = null;
    renderHome();
    await App.save({ immediate: true });
    App.toast('Reihenfolge gespeichert', 'ok', 1500);
  }
  async function hideSystem(s) {
    App.closeMenu();
    const t = emuTab();
    t.hidden = [...new Set([...(t.hidden || []), s.id])];
    App.emuOpen = null;
    await App.save({ immediate: true });
    renderHome();
    App.toast(`${s.short} ausgeblendet – wieder einblenden unter Einstellungen → Emulatoren → Konsolen & ROMs`, 'info', 5000);
  }

  function cardHtml(item, wide) {
    if (item.kind === 'action') {
      return `<div class="placeholder action"><div class="ph-icon">${Icons.svg(item.icon) || esc(item.icon)}</div><div><div class="ph-name">${esc(item.title)}</div><div class="ph-sys">${esc(item.sub)}</div></div></div>`;
    }
    if (item.kind === 'system') {
      const s = item.system;
      // Eigenes Logo > eingebaute Abbildung; bei eigenem Hintergrundbild ohne Logo keine Abbildung
      const icon = s.logo ? `<img src="${esc(s.logo)}" alt="">` : s.tileImage ? '' : ConsoleIcons.forSystem(s.id, s.name);
      const bg = s.tileImage ? ` has-image" style="--c:${esc(s.color)};--img:url('${esc(s.tileImage).replace(/'/g, '%27')}')` : `" style="--c:${esc(s.color)}`;
      return `<div class="sys-tile${bg}">
        ${icon ? `<div class="sys-icon">${icon}</div>` : ''}
        <div class="sys-short">${esc(s.short)}</div>
        <div class="sys-name">${esc(s.name)}</div>
        <div class="sys-emu"><span class="dot ${s.emulatorFound ? 'ok' : 'bad'}"></span>${esc(s.emulatorName)}</div>
        <div class="sys-count">${s.count} Spiele</div>
      </div>`;
    }
    if (item.kind === 'romm') return rommCardHtml(item.rom);
    const g = item.game;
    const sys = systemOf(g.system);
    const img = wide && g.hero ? g.hero : g.cover;
    const inner = img
      ? `<div class="card-blur" style="background-image:url('${esc(img).replace(/'/g, '%27')}')"></div><img src="${esc(img)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'placeholder',innerHTML:this.dataset.ph}))" data-ph="${esc(`<div class='ph-sys'>${esc(sys.short)}</div><div class='ph-name'>${esc(g.name)}</div>`)}">`
      : `<div class="placeholder" style="--c:${esc(sys.color)}"><div class="ph-sys">${esc(sys.short)}</div><div class="ph-name">${esc(g.name)}</div></div>`;
    const badge = g.type === 'rom' && img ? `<span class="badge">${esc(sys.short)}</span>` : '';
    const banner = img ? `<div class="card-name"><span>${esc(g.name)}</span></div>` : '';
    return inner + banner + badge + (isFav(g.id) ? `<span class="fav-star">${Icons.svg('star', 'filled')}</span>` : '');
  }

  function renderHome() {
    App.sections = buildSections();
    const wrap = $('#grid');
    // Scroll-Positionen merken, damit der Neuaufbau nicht an den Anfang springt
    const keepTop = wrap.scrollTop;
    const keepLeft = [...wrap.children].map((sec) => { const r = sec.querySelector('.shelf-items'); return r ? r.scrollLeft : 0; });
    const sameTab = App._lastRenderedTab === App.tabIndex;
    App._lastRenderedTab = App.tabIndex;
    wrap.innerHTML = '';
    const totalItems = App.sections.reduce((n, s) => n + s.items.length, 0);
    $('#empty').classList.toggle('hidden', totalItems > 0 || App.tabs[App.tabIndex].id !== 'home');
    // Fokus begrenzen
    if (App.focus.s >= App.sections.length) App.focus = { s: Math.max(0, App.sections.length - 1), i: 0 };
    const shelfOn = useShelf();
    App.sections.forEach((sec, si) => {
      const secEl = el('section', 'shelf ' + sec.layout + (sec.cls ? ' ' + sec.cls : ''));
      if (sec.console) secEl.appendChild(consoleBanner(sec.console));
      secEl.appendChild(el('h3', 'shelf-title', esc(sec.title) + (sec.more ? ` <small>+${sec.more - 30} weitere</small>` : '')));
      if (sec.note) secEl.appendChild(el('div', 'shelf-empty', esc(sec.note)));
      if (sec.carousel) secEl.appendChild(el('div', 'c3d-stage', '<div class="c3d-name"><span></span><small></small></div>'));
      const row = el('div', 'shelf-items' + (sec.wide ? ' wide' : ''));
      sec.items.forEach((item, ii) => {
        const card = el('div', 'card ' + (item.kind === 'system' ? 'system-card' : item.kind === 'action' ? 'action-card' : ''));
        if (item.kind === 'system' && item.system.id === App.moveSystem) card.classList.add('moving');
        card.innerHTML = cardHtml(item, sec.wide);
        if (shelfOn && !sec.wide && (item.kind === 'game' || item.kind === 'romm')) markBox(card, item);
        // Maus: kleine Knöpfe beim Darüberfahren (Favorit, Details / Konsolen-Menü)
        if (item.kind === 'game' || item.kind === 'system') {
          const acts = el('div', 'card-actions', item.kind === 'game'
            ? `<button data-a="x" title="Favorit">${Icons.svg('star', isFav(item.game.id) ? 'filled' : '')}</button><button data-a="y" title="Details">${Icons.svg('info')}</button>`
            : `<button data-a="y" title="Konsole: Emulator, Ordner, Bilder …">${Icons.svg('settings')}</button>`);
          acts.onclick = (e) => {
            const b = e.target.closest('button');
            e.stopPropagation();
            if (!b) return;
            setFocus(si, ii, true);
            Input.trigger(b.dataset.a, 'mouse');
          };
          card.appendChild(acts);
        }
        card.onclick = () => { setFocus(si, ii); activate(); };
        card.onmouseenter = () => setFocus(si, ii, true);
        row.appendChild(card);
      });
      if (!sec.items.length && sec.emptyText) row.appendChild(el('div', 'shelf-empty', esc(sec.emptyText)));
      secEl.appendChild(row);
      wrap.appendChild(secEl);
    });
    attachCarousel();
    document.documentElement.classList.toggle('shelf3d', shelfOn);
    if (window.Shelf3D) { if (shelfOn && wrap.querySelector('.card.box3d')) Shelf3D.attach($('#gridWrap')); else Shelf3D.detach(); }
    if (sameTab) {
      wrap.scrollTop = keepTop;
      [...wrap.children].forEach((sec, i) => { const r = sec.querySelector('.shelf-items'); if (r && keepLeft[i]) r.scrollLeft = keepLeft[i]; });
    }
    updateFocus(!sameTab);
  }

  /** Kachel als Platz für eine 3D-Spielehülle im Regal markieren (Cover, Konsole, Farbe, Name) */
  function markBox(card, item) {
    const g = item.kind === 'game' ? item.game : item.rom;
    const sys = systemOf(g.system);
    card.classList.add('box3d');
    card.dataset.cover = g.cover || '';
    card.dataset.key = ConsoleIcons.keyFor(sys.id, sys.name) || '';
    card.dataset.color = sys.color || '';
    card.dataset.short = sys.short || '';
    card.dataset.name = g.name || '';
  }

  /** 3D-Konsolen-Karussell (Theme „Schwebend“) in die Bühne der Emulatoren-Übersicht setzen */
  function attachCarousel() {
    const si = App.sections.findIndex((x) => x.carousel);
    const stage = si >= 0 && $('#grid').children[si] && $('#grid').children[si].querySelector('.c3d-stage');
    $('#home').classList.toggle('c3d-on', !!stage);
    if (!stage) { if (window.Carousel3D) Carousel3D.detach(); return; }
    const items = App.sections[si].items.map((it) => {
      if (it.kind !== 'system') return { key: 'add', label: '+ Neu', color: '#3a3350' };
      const s = it.system;
      // Switch 2 hat ein eigenes Modell (keyFor kennt nur „switch“)
      const tag = `${s.id} ${s.name} ${s.short}`;
      const key = /switch\s*2/i.test(tag) ? 'switch2' : /wii\s*u/i.test(tag) ? 'wiiu' : ConsoleIcons.keyFor(s.id, s.name);
      const pk = key === 'switch2' ? 'switch' : key;
      const photo = (window.CONSOLE_PHOTOS || []).includes(pk) ? `consoles/${pk}.webp` : '';
      return { key, label: s.short, color: s.color, image: s.logo || photo };
    });
    const focusHere = App.focus.s === si;
    Carousel3D.attach(stage, items, {
      index: focusHere ? App.focus.i : 0, jump: App._carouselTab !== App.tabIndex,
      onPick: (i) => { if (App.focus.s === si && App.focus.i === i) activate(); else setFocus(si, i); }
    });
    App._carouselTab = App.tabIndex;
    carouselName(stage, focusHere ? App.focus.i : 0);
  }
  /** Name der gewählten Konsole schwebt über ihr – bei jedem Wechsel neu eingeblendet */
  function carouselName(stage, i) {
    const box = stage && stage.querySelector('.c3d-name');
    const sec = App.sections.find((x) => x.carousel);
    const it = sec && sec.items[i];
    if (!box || !it) return;
    const name = it.kind === 'system' ? it.system.name : it.title;
    const sub = it.kind === 'system' ? `${it.system.count} Spiele` : it.sub;
    if (box.dataset.name === name) return;
    box.dataset.name = name;
    box.querySelector('span').textContent = name;
    box.querySelector('small').textContent = sub || '';
    box.classList.remove('show'); void box.offsetWidth; box.classList.add('show');
  }

  /** Kopf der Spieleseite einer Konsole: Foto, Name, Emulator, Anzahl, Zurück-Hinweis */
  function consoleBanner(c) {
    const icon = c.logo ? `<img src="${esc(c.logo)}" alt="">` : ConsoleIcons.forSystem(c.id, c.name);
    return el('div', 'console-banner', `<div class="cb-art" style="--c:${esc(c.color)}">${icon}</div>
      <div class="cb-text"><div class="cb-crumb">Emulatoren › <b>${esc(c.short)}</b></div><h2>${esc(c.name)}</h2>
      <div class="cb-meta"><span class="dot ${c.emulatorFound ? 'ok' : 'bad'}"></span>${esc(c.emulatorName)} · ${c.count} Spiele</div></div>
      <div class="cb-back mouse-keys hint">${glyph('B')} Alle Konsolen</div>`);
  }
  function openConsole(sys) {
    if (!App._navigatingForward) App.forwardStack = [];
    App.emuReturn = App.focus.i;
    App.emuOpen = sys.id;
    App.focus = { s: 0, i: 0 };
    Sounds.play('accept');
    renderHome();
    // Erstes Spiel auswählen (Platz 0 ist die Konsolen-Kachel)
    const sec = App.sections[0];
    if (sec && sec.items.length > 1) setFocus(0, 1, true);
    $('#grid').scrollTop = 0;
  }
  function closeConsole() {
    const was = App.library.systems.find((x) => x.id === App.emuOpen);
    if (was) App.pushForward(() => openConsole(was));
    App.emuOpen = null;
    renderHome();
    setFocus(0, Math.min(App.emuReturn || 0, App.sections[0].items.length - 1), true);
    Sounds.play('back');
  }

  function focusedItem() {
    const sec = App.sections[App.focus.s];
    return sec && sec.items[App.focus.i];
  }

  function setFocus(s, i, silent) {
    App.focus = { s, i };
    updateFocus(silent);
  }

  /**
   * Ansicht folgt der Auswahl: nur so weit scrollen, dass die Karte mit etwas Abstand sichtbar ist.
   * Eigene Berechnung statt scrollIntoView – das wurde durch andere Scroll-Änderungen abgebrochen und blieb stehen.
   */
  function followSelection(card, secEl, silent) {
    const behavior = silent ? 'auto' : 'smooth';
    const grid = $('#grid');
    const g = grid.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    const marginTop = 56; const marginBottom = 72;
    let top = grid.scrollTop;
    const secTop = secEl ? secEl.getBoundingClientRect().top : c.top;
    // Oberste Zeile des ersten Bereichs: ganz nach oben (Überschrift sichtbar). In großen Rastern (Steam, Alle Spiele)
    // liegen alle Spiele im ersten Bereich – dort sonst normal mitscrollen.
    if (App.focus.s === 0 && c.top - secTop < c.height * 0.9) top += secTop - g.top - 6;
    else if (c.top < g.top + marginTop) top += c.top - g.top - marginTop;
    else if (c.bottom > g.bottom - marginBottom) top += c.bottom - g.bottom + marginBottom;
    top = Math.max(0, Math.round(top));
    if (Math.abs(top - grid.scrollTop) > 1) grid.scrollTo({ top, behavior });
    // Waagerechte Reihen (Konsolen, Zuletzt gespielt …): innerhalb der Reihe mitscrollen
    const row = card.parentElement;
    if (row && row.scrollWidth > row.clientWidth + 2) {
      const r = row.getBoundingClientRect();
      const side = Math.min(160, r.width * 0.15);
      let left = row.scrollLeft;
      if (c.left < r.left + side) left += c.left - r.left - side;
      else if (c.right > r.right - side) left += c.right - r.right + side;
      left = Math.max(0, Math.min(row.scrollWidth - row.clientWidth, Math.round(left)));
      if (Math.abs(left - row.scrollLeft) > 1) row.scrollTo({ left, behavior });
    }
  }

  function updateFocus(silent) {
    document.querySelectorAll('#grid .card.selected').forEach((c) => c.classList.remove('selected'));
    const secEl = $('#grid').children[App.focus.s];
    const card = secEl && secEl.querySelector('.shelf-items').children[App.focus.i];
    if (card && card.classList.contains('card')) {
      card.classList.add('selected');
      followSelection(card, secEl, silent);
      const stage = secEl.querySelector('.c3d-stage');
      if (stage && window.Carousel3D) { Carousel3D.select(App.focus.i); carouselName(stage, App.focus.i); }
    }
    updateHero();
    renderHints();
  }

  function updateHero() {
    const item = focusedItem();
    const meta = $('#heroMeta');
    meta.innerHTML = '';
    const chip = (t, cls = '') => meta.appendChild(el('span', 'chip ' + cls, t));
    let bg = '';
    if (!item) {
      $('#heroTitle').textContent = App.library.games.length ? '' : 'Willkommen';
      $('#heroSystem').innerHTML = '';
    } else if (item.kind === 'game') {
      const g = item.game;
      const sys = systemOf(g.system);
      $('#heroSystem').innerHTML = `<span class="dot" style="background:${esc(sys.color)};color:${esc(sys.color)}"></span>${esc(sys.name)}`;
      $('#heroTitle').textContent = g.name;
      if (g.type === 'rom') chip(`${Icons.svg('gamepad')} Emulator: <b>${esc(g.emulatorName)}</b>${g.emulatorOverride ? ' (eigene Wahl)' : ''}`, 'emu');
      else chip(esc(g.source || sys.name));
      if (isFav(g.id)) chip(`${Icons.svg('star', 'filled')} Favorit`, 'fav');
      const pt = fmtPlaytime((App.cfg.playtime || {})[g.id]);
      if (pt) chip(`${Icons.svg('clock')} ${pt}`);
      const lp = fmtDate((App.cfg.lastPlayed || {})[g.id]);
      if (lp) chip(lp);
      bg = g.hero || g.cover;
    } else if (item.kind === 'system') {
      const s = item.system;
      $('#heroSystem').innerHTML = `<span class="dot" style="background:${esc(s.color)};color:${esc(s.color)}"></span>Emulator`;
      $('#heroTitle').textContent = s.name;
      chip(`${Icons.svg('gamepad')} ${esc(s.emulatorName)}`, 'emu');
      chip(s.emulatorFound ? `${Icons.svg('check')} Emulator gefunden` : `${Icons.svg('warning')} Emulator nicht gefunden`, s.emulatorFound ? 'ok' : 'bad');
      chip(`${s.count} Spiele`);
    } else if (item.kind === 'romm') {
      const r = item.rom;
      const sys = systemOf(r.system);
      $('#heroSystem').innerHTML = `<span class="dot" style="background:${esc(sys.color)};color:${esc(sys.color)}"></span>${esc(sys.name)} · RomM-Server`;
      $('#heroTitle').textContent = r.name;
      const dl = App.romm.dl[r.id];
      if (r.local || App.romm.got.has(r.id)) chip(`${Icons.svg('check')} Schon heruntergeladen`, 'ok');
      else if (dl && !dl.done && !dl.error) chip(`${Icons.svg('download')} ${rommPct(dl)}`, 'emu');
      else chip(`${Icons.svg('download')} ${fmtSize(r.size)}`, 'emu');
      if (r.year) chip(String(r.year));
      if (r.genres && r.genres.length) chip(esc(r.genres.slice(0, 2).join(' · ')));
      if (r.reason) chip(esc(r.reason));
      bg = r.cover;
    } else {
      $('#heroSystem').innerHTML = '';
      $('#heroTitle').textContent = item.title;
    }
    $('#bgImage').style.backgroundImage = bg ? `url("${bg.replace(/"/g, '%22')}")` : 'none';
  }

  // ---------- Navigation im Raster ----------
  function cardsOf(si) {
    const secEl = $('#grid').children[si];
    return secEl ? [...secEl.querySelector('.shelf-items').children].filter((c) => c.classList.contains('card')) : [];
  }

  function columns(si) {
    const cards = cardsOf(si);
    if (cards.length < 2) return 1;
    const top = cards[0].offsetTop;
    const n = cards.findIndex((c) => c.offsetTop !== top);
    return n === -1 ? cards.length : n;
  }

  function moveVertical(dir) {
    const { s, i } = App.focus;
    const sec = App.sections[s];
    if (!sec) return;
    if (sec.layout === 'grid') {
      const cols = columns(s);
      const ni = i + dir * cols;
      if (ni >= 0 && ni < sec.items.length) return setFocus(s, ni);
      if (dir > 0 && Math.floor(i / cols) < Math.floor((sec.items.length - 1) / cols)) return setFocus(s, sec.items.length - 1);
    }
    let ns = s + dir;
    while (ns >= 0 && ns < App.sections.length && !App.sections[ns].items.length) ns += dir;
    if (ns < 0 || ns >= App.sections.length) return false;
    const target = App.sections[ns];
    let ti = 0;
    if (target.layout === 'systems') ti = App.emuSystemIndex;
    else if (target.layout === 'grid' && dir < 0) {
      const cols = columns(ns);
      ti = Math.floor((target.items.length - 1) / cols) * cols + Math.min(i, cols - 1);
      ti = Math.min(ti, target.items.length - 1);
    } else ti = Math.min(sec.layout === 'grid' ? i % columns(s) : i, target.items.length - 1);
    setFocus(ns, Math.max(0, ti));
    return true;
  }

  function moveHorizontal(dir) {
    const { s, i } = App.focus;
    const sec = App.sections[s];
    if (!sec) return false;
    const ni = i + dir;
    if (ni < 0 || ni >= sec.items.length) return false;
    if (sec.layout === 'grid') {
      const cols = columns(s);
      if (Math.floor(ni / cols) !== Math.floor(i / cols)) return false;
    }
    if (sec.layout === 'systems') {
      App.emuSystemIndex = ni;
      App.focus = { s, i: ni };
      renderHome();
      return true;
    }
    setFocus(s, ni);
    return true;
  }

  function letterJump(dir) {
    const sec = App.sections[App.focus.s];
    if (!sec || sec.layout === 'systems') return;
    const letter = (it) => (it.kind === 'game' ? it.game.name[0] || '' : '').toUpperCase();
    const cur = letter(sec.items[App.focus.i]);
    let i = App.focus.i;
    if (dir > 0) { while (i < sec.items.length - 1 && letter(sec.items[i]) === cur) i++; }
    else {
      while (i > 0 && letter(sec.items[i - 1]) === cur) i--;
      if (i === App.focus.i && i > 0) { const prev = letter(sec.items[i - 1]); while (i > 0 && letter(sec.items[i - 1]) === prev) i--; }
    }
    setFocus(App.focus.s, i);
    App.toast(letter(sec.items[i]) || '#', 'info', 700);
  }

  // ---------- Aktionen ----------
  /** Spielstart-Animation: Cover zoomt heran, Hintergrund, Ladebalken (ca. 1,6 s) */
  function playLaunchAnimation(game) {
    if (App.cfg.general.launchAnimation === false) return Promise.resolve();
    const el = $('#launchAnim');
    const sys = systemOf(game.system || '');
    $('#laTitle').textContent = game.name;
    $('#laBg').style.backgroundImage = game.hero || game.cover ? `url("${String(game.hero || game.cover).replace(/"/g, '%22')}")` : 'none';
    $('#laCard').innerHTML = game.cover
      ? `<img src="${esc(game.cover)}" alt="">`
      : `<div class="placeholder" style="--c:${esc(sys.color || '#444')}"><div class="ph-sys">${esc(sys.short || '')}</div><div class="ph-name">${esc(game.name)}</div></div>`;
    el.classList.remove('hidden', 'out');
    void el.offsetWidth; // Animation neu starten
    el.classList.add('play');
    App.launchAnimating = true;
    return new Promise((resolve) => setTimeout(resolve, 1600));
  }
  function endLaunchAnimation() {
    const el = $('#launchAnim');
    App.launchAnimating = false;
    el.classList.add('out');
    setTimeout(() => { el.classList.add('hidden'); if (window.Shelf3D) Shelf3D.close(); }, 400);
    if (App.pendingRunning) { const st = App.pendingRunning; App.pendingRunning = null; showRunning(st); }
  }

  async function launch(game) {
    if (App.running) return App.toast('Es läuft bereits ein Spiel.', 'error');
    if (App.launchAnimating) return;
    // Regal-Ansicht: die Hülle kommt nach vorn und klappt auf, danach die übliche Start-Animation
    const boxCard = App.cfg.general.launchAnimation !== false && window.Shelf3D && document.querySelector('#grid .card.box3d.selected');
    let anim;
    let started;
    if (boxCard) {
      Sounds.play('boxOpen');
      App.launchAnimating = true;
      started = api.launch(game.id);
      started.catch(() => {});
      await Shelf3D.open(boxCard);
      Sounds.play('launch');
      anim = playLaunchAnimation(game);
    } else {
      Sounds.play('launch');
      anim = playLaunchAnimation(game);
    }
    try {
      const st = await (started || api.launch(game.id));
      await anim;
      if (st && st.running) App.pendingRunning = st;
      else App.toast(`${game.name} wird geöffnet …`);
    } catch (err) {
      await anim;
      Sounds.play('error');
      App.toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error', 6000);
    }
    endLaunchAnimation();
  }

  async function addGameFlow() {
    const exe = await api.pickFile();
    if (!exe) return;
    const name = exe.split(/[\\/]/).pop().replace(/\.(exe|lnk|bat|cmd|url)$/i, '');
    const id = 'pc-' + Date.now();
    App.cfg.pcGames.push({ id, name, exe, args: '', cwd: '', cover: '', killMode: 'dir', processName: '' });
    await App.save({ immediate: true, rescan: true });
    App.toast(`„${name}“ hinzugefügt – suche Cover …`, 'ok', 3000);
    // Cover gleich im Hintergrund laden
    api.scrape({ ids: [id] }).catch(() => {});
  }

  function activate() {
    const item = focusedItem();
    if (!item) return;
    if (item.kind === 'game') return launch(item.game);
    if (item.kind === 'system') return openConsole(item.system);
    if (item.kind === 'romm') return rommActivate(item.rom);
    if (item.kind === 'action') {
      Sounds.play('accept');
      if (item.id === 'addGame') return addGameFlow();
      if (item.id === 'addSystem') return App.addSystemWizard();
      if (item.id === 'sysMenu') { const c = App.library.systems.find((x) => x.id === App.emuOpen); if (c) systemDetails(c); return; }
      if (item.id === 'bigpicture') return launch({ id: 'steam-bigpicture', name: 'Steam Big Picture' });
    }
  }

  function toggleFavorite(game) {
    const favs = new Set(App.cfg.favorites || []);
    if (favs.has(game.id)) favs.delete(game.id); else favs.add(game.id);
    App.cfg.favorites = [...favs];
    App.save();
    App.toast(favs.has(game.id) ? `★ ${game.name} zu Favoriten hinzugefügt` : `${game.name} aus Favoriten entfernt`, 'info', 1800);
    const keep = { ...App.focus };
    renderHome();
    setFocus(Math.min(keep.s, App.sections.length - 1), Math.min(keep.i, (App.sections[keep.s] || { items: [1] }).items.length - 1), true);
  }

  // ---------------- Modals (Menüs) ----------------
  /** Öffnet ein Menü. items: { label, icon, action, danger, type:'select', options:[{value,label}], value, onChange, info } */
  App.menu = function ({ title, text, items, onClose, className }) {
    const m = { title, text, items, focus: Math.max(0, items.findIndex((x) => x.focus)), onClose, className };
    if (m.focus < 0) m.focus = 0;
    App.modalStack.push(m);
    renderModal();
    Sounds.play('open');
  };
  /** Oberstes Menü nach Änderungen an Text/Einträgen neu zeichnen (Auswahl bleibt) */
  App.refreshMenu = function () { renderModal(); };
  App.closeMenu = function () {
    const m = App.modalStack.pop();
    renderModal();
    if (m && m.onClose) m.onClose();
  };
  App.confirm = function (title, text, okLabel = 'Ja') {
    return new Promise((resolve) => {
      let done = false;
      App.menu({
        title, text,
        items: [
          { label: okLabel, icon: 'check', action: () => { done = true; App.closeMenu(); resolve(true); } },
          { label: 'Abbrechen', icon: 'x', action: () => App.closeMenu() }
        ],
        onClose: () => !done && resolve(false)
      });
    });
  };

  function renderModal() {
    const m = App.modalStack[App.modalStack.length - 1];
    if (App.updateNavBack) setTimeout(App.updateNavBack, 0);
    $('#overlay').classList.toggle('hidden', !m);
    renderHints();
    if (!m) return;
    const box = $('#modal');
    box.className = 'modal ' + (m.className || '');
    box.innerHTML = (m.header || '') + `<h2>${esc(m.title || '')}</h2>` + (m.text ? `<div class="modal-text">${m.text}</div>` : '');
    const list = el('div', 'menu');
    m.items.forEach((it, i) => {
      if (it.type === 'info') {
        list.appendChild(el('div', 'menu-info', `<span>${esc(it.label)}</span><b>${esc(it.value)}</b>`));
        return;
      }
      const b = el('div', 'btn' + (it.danger ? ' danger' : '') + (i === m.focus ? ' focused' : ''));
      if (it.type === 'select') {
        const opt = it.options.find((o) => o.value === it.value) || it.options[0] || { label: '-' };
        b.innerHTML = `<span class="ico">${(Icons.has(it.icon) ? Icons.svg(it.icon) : esc(it.icon || ''))}</span><span class="grow">${esc(it.label)}</span><span class="select"><span class="arrow">◀</span>${esc(opt.label)}<span class="arrow">▶</span></span>`;
      } else {
        b.innerHTML = `<span class="ico">${(Icons.has(it.icon) ? Icons.svg(it.icon) : esc(it.icon || ''))}</span><span class="grow">${esc(it.label)}</span>${it.hint ? `<small>${esc(it.hint)}</small>` : ''}`;
      }
      b.onclick = (e) => {
        m.focus = i;
        const arrow = e.target.closest && e.target.closest('.arrow');
        if (arrow && it.type === 'select') return modalAction(arrow.textContent.includes('◀') ? 'left' : 'right');
        modalAction('accept');
      };
      b.onmouseenter = () => { if (m.focus !== i) { m.focus = i; list.querySelectorAll('.btn').forEach((x) => x.classList.remove('focused')); b.classList.add('focused'); } };
      list.appendChild(b);
    });
    box.appendChild(list);
    const f = list.querySelector('.btn.focused');
    if (f) f.scrollIntoView({ block: 'nearest' });
  }

  function modalAction(a) {
    const m = App.modalStack[App.modalStack.length - 1];
    const selectable = m.items.map((x, i) => (x.type === 'info' ? -1 : i)).filter((i) => i >= 0);
    const pos = selectable.indexOf(m.focus);
    const it = m.items[m.focus];
    if (a === 'up' || a === 'down') {
      const np = Math.max(0, Math.min(selectable.length - 1, pos + (a === 'down' ? 1 : -1)));
      if (np !== pos) { m.focus = selectable[np]; Sounds.play('move'); renderModal(); }
    } else if ((a === 'left' || a === 'right') && it && it.type === 'select') {
      const idx = it.options.findIndex((o) => o.value === it.value);
      const ni = (idx + (a === 'right' ? 1 : -1) + it.options.length) % it.options.length;
      it.value = it.options[ni].value;
      Sounds.play('move');
      if (it.onChange) it.onChange(it.value);
      renderModal();
    } else if (a === 'accept' && it) {
      if (it.type === 'select') return modalAction('right');
      Sounds.play('accept');
      it.action && it.action();
    } else if (a === 'back') {
      Sounds.play('back');
      App.closeMenu();
    }
  }

  // ---------- Detailseite eines Spiels ----------
  function gameDetails(game) {
    const sys = systemOf(game.system);
    const ov = (App.cfg.gameOverrides[game.id] = App.cfg.gameOverrides[game.id] || {});
    const cleanup = () => { if (!Object.keys(ov).length) delete App.cfg.gameOverrides[game.id]; };
    const items = [
      { label: 'Spielen', icon: 'play', action: () => { App.closeMenu(); launch(game); } },
      { label: isFav(game.id) ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen', icon: 'star', action: () => { App.closeMenu(); toggleFavorite(game); } }
    ];
    if (game.type === 'rom') {
      const sysCfg = App.cfg.systems.find((s) => s.id === game.system);
      // Emulatoren dieser Konsole zuerst (Standard + weitere), danach alle anderen
      const mine = sysCfg ? [sysCfg.emulator, ...(sysCfg.emulators || [])] : [];
      const ordered = App.library.emulators.slice().sort((a, b) => (mine.includes(a.id) ? 0 : 1) - (mine.includes(b.id) ? 0 : 1));
      const options = [{ value: '', label: `Standard (${(App.library.emulators.find((e) => e.id === (sysCfg && sysCfg.emulator)) || { name: '–' }).name})` }]
        .concat(ordered.filter((e) => !sysCfg || e.id !== sysCfg.emulator).map((e) => ({ value: e.id, label: e.name + (e.found ? '' : ' (nicht gefunden)') + (mine.includes(e.id) ? '' : ' · andere Konsole') })));
      items.push({
        type: 'select', label: 'Starten mit', icon: 'gamepad', options, value: ov.emulator || '',
        onChange: (v) => { if (v) ov.emulator = v; else delete ov.emulator; cleanup(); App.save({ rescan: true }); }
      });
    }
    if (game.type === 'rom' && game.system === 'switch' && rommOn()) items.push({ label: 'Spielstände (RomM) …', icon: 'upload', hint: 'laden oder hochladen', action: () => App.savesMenu(game) });
    if (['rom', 'steam', 'epic', 'pc'].includes(game.type)) items.push({ label: game.cover ? 'Cover neu herunterladen' : 'Cover herunterladen', icon: 'download', action: async () => {
      App.closeMenu();
      App.toast(`Suche Cover für „${game.name}“ …`, 'info', 2500);
      const r = await App.scrape({ ids: [game.id], force: true });
      const now = gameById(game.id);
      App.toast(now && now.cover ? `✔ Cover für „${game.name}“ geladen` : `Kein Cover für „${game.name}“ gefunden – ${game.type === 'rom' ? 'Tipp: ROM-Datei nach No-Intro/Redump benennen oder ScreenScraper einrichten' : 'Tipp: SteamGridDB-Schlüssel unter Einstellungen → Cover eintragen oder eigenes Bild wählen'}`, now && now.cover ? 'ok' : 'error', 6000);
      return r;
    } });
    items.push({ label: 'Cover-Bild ändern …', icon: 'image', action: async () => {
      const p = await App.pickImage();
      if (p) { ov.cover = p; App.closeMenu(); await App.save({ immediate: true, rescan: true }); App.toast('Cover geändert', 'ok'); }
    } });
    if (ov.cover) items.push({ label: 'Standard-Cover verwenden', icon: 'undo', action: async () => { delete ov.cover; cleanup(); App.closeMenu(); await App.save({ immediate: true, rescan: true }); } });
    items.push({ label: game.hidden ? 'Wieder anzeigen' : 'Aus Bibliothek ausblenden', icon: 'eye', action: async () => {
      if (game.hidden) { if (game.hiddenBy === 'manual') delete ov.hidden; else ov.hidden = false; } else ov.hidden = true;
      cleanup(); App.closeMenu(); await App.save({ immediate: true, rescan: true });
      App.toast(game.hidden ? 'Spiel wird wieder angezeigt' : (game.type === 'rom' ? 'Ausgeblendet – wieder einblenden unter Einstellungen → Emulatoren → Konsolen & ROMs → Konsole' : 'Ausgeblendet – wieder einblenden unter Einstellungen → Bibliothek → Steam & Stores'), 'info', 4000);
    } });
    if (game.type === 'pc' && game.system === 'pc') {
      items.push({ label: 'Spiel entfernen', icon: 'trash', danger: true, action: async () => {
        App.closeMenu();
        if (await App.confirm('Spiel entfernen?', `„${esc(game.name)}“ wird aus AleGamestation entfernt (die Spieldateien bleiben erhalten).`, 'Entfernen')) {
          App.cfg.pcGames = App.cfg.pcGames.filter((g) => g.id !== game.id);
          await App.save({ immediate: true, rescan: true });
        }
      } });
    }
    // Infos
    const info = (label, value) => value && items.push({ type: 'info', label, value });
    info('System', sys.name);
    info('Quelle', game.type === 'rom' ? `Emulator ${game.emulatorName}` : game.source);
    const file = game.rom || game.exe || game.installDir || '';
    info('Datei', file.length > 60 ? '…' + file.slice(-58) : file);
    info('Spielzeit', fmtPlaytime((App.cfg.playtime || {})[game.id]) || 'Noch nicht gespielt');
    info('Zuletzt', fmtDate((App.cfg.lastPlayed || {})[game.id]));
    const cover = game.cover
      ? `<img class="detail-cover" src="${esc(game.cover)}">`
      : `<div class="detail-cover placeholder" style="--c:${esc(sys.color)}"><div class="ph-sys">${esc(sys.short)}</div><div class="ph-name">${esc(game.name)}</div></div>`;
    App.menu({ title: game.name, text: '', items, className: 'details' });
    App.modalStack[App.modalStack.length - 1].header = cover;
    renderModal();
  }

  function systemDetails(s) {
    if (s.standalone) return emulatorDetails(s);
    const sysCfg = App.cfg.systems.find((x) => x.id === s.id);
    const err = (e) => App.toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error', 6000);
    App.menu({
      title: s.name,
      text: s.count ? `${s.count} Spiele · Emulator: ${esc(s.emulatorName)}` : 'Noch keine Spiele gefunden – lege ROMs in den ROM-Ordner und lies die Bibliothek neu ein.',
      className: 'system-details',
      items: [
        ...(s.count && App.emuOpen !== s.id ? [{ label: 'Spiele anzeigen', icon: 'list', action: () => { App.closeMenu(); openConsole(s); } }] : []),
        // Jeden der Konsole zugeordneten Emulator einzeln starten (Haupt-Emulator zuerst)
        ...[...new Set([sysCfg.emulator, ...(sysCfg.emulators || [])].filter(Boolean))].map((id, n) => {
          const e = App.library.emulators.find((x) => x.id === id) || { id, name: id, found: false };
          return { label: `${e.name} starten`, icon: 'play', hint: !e.found ? 'Emulator nicht gefunden' : n === 0 ? 'Haupt-Emulator · ohne Spiel' : 'ohne Spiel', action: async () => {
            App.closeMenu();
            try { const st = await api.launchEmulator(s.id, e.id); if (st && st.running) showRunning(st); } catch (er) { err(er); }
          } };
        }),
        { label: 'ROM-Ordner öffnen', icon: 'folder', hint: (sysCfg.romDirs || [])[0] || '', action: async () => {
          App.closeMenu();
          try { const d = await api.openRomDir(s.id); App.toast(`Ordner geöffnet: ${d}`, 'ok'); } catch (e) { err(e); }
        } },
        { label: 'ROM-Ordner hinzufügen …', icon: 'plus', action: async () => {
          const d = await api.pickFolder();
          if (!d) return;
          sysCfg.romDirs = [...(sysCfg.romDirs || []), d];
          App.closeMenu();
          await App.save({ immediate: true, rescan: true });
          App.toast(`Ordner hinzugefügt – ${(App.library.systems.find((x) => x.id === s.id) || { count: 0 }).count} Spiele gefunden`, 'ok');
        } },
        { label: 'Bibliothek neu einlesen', icon: 'refresh', action: async () => { App.closeMenu(); await App.refreshLibrary(); } },
        {
          type: 'select', label: 'Emulator', icon: 'gamepad', value: sysCfg.emulator,
          options: App.library.emulators.map((e) => ({ value: e.id, label: e.name + (e.found ? '' : ' (nicht gefunden)') })),
          onChange: (v) => { sysCfg.emulator = v; App.save({ rescan: true }); }
        },
        { type: 'info', label: 'ROM-Ordner', value: (sysCfg.romDirs || []).join(' ; ') || '–' },
        { type: 'info', label: 'Dateiendungen', value: (sysCfg.extensions || []).join(' ') },
        { label: 'Fehlende Cover für dieses System laden', icon: 'download', action: () => { App.closeMenu(); App.scrape({ system: s.id }); } },
        { label: sysCfg.logo ? 'Logo / Abbildung ändern …' : 'Eigenes Logo / Abbildung wählen …', icon: 'image', hint: 'oben rechts auf der Kachel', action: async () => {
          const p = await App.pickImage();
          if (!p) return;
          sysCfg.logo = p;
          App.closeMenu();
          await App.save({ immediate: true, rescan: true });
          App.toast('Logo gespeichert', 'ok');
        } },
        ...(sysCfg.logo ? [{ label: 'Eingebaute Abbildung verwenden', icon: 'undo', action: async () => { delete sysCfg.logo; App.closeMenu(); await App.save({ immediate: true, rescan: true }); } }] : []),
        { label: sysCfg.tileImage ? 'Hintergrundbild ändern …' : 'Hintergrundbild für die Kachel wählen …', icon: 'image', hint: 'z.B. Foto der Konsole', action: async () => {
          const p = await App.pickImage();
          if (!p) return;
          sysCfg.tileImage = p;
          App.closeMenu();
          await App.save({ immediate: true, rescan: true });
          App.toast('Hintergrundbild gespeichert', 'ok');
        } },
        ...(sysCfg.tileImage ? [{ label: 'Hintergrundbild entfernen', icon: 'undo', action: async () => { delete sysCfg.tileImage; App.closeMenu(); await App.save({ immediate: true, rescan: true }); } }] : []),
        { label: 'Position verschieben', icon: 'extend', hint: '◀ ▶ im Emulator-Tab', action: () => startMoveSystem(s) },
        { label: 'Im Emulator-Tab ausblenden', icon: 'eye-off', action: () => hideSystem(s) },
        { label: 'In Einstellungen bearbeiten', icon: 'settings', action: () => { App.closeMenu(); openSettings('systems'); } }
      ]
    });
    const heroBg = s.tileImage ? `;background-image:linear-gradient(to top, rgba(0,0,0,.75), rgba(0,0,0,.1)),url('${esc(s.tileImage).replace(/'/g, '%27')}');background-size:cover;background-position:center` : '';
    const heroIcon = s.logo ? `<img src="${esc(s.logo)}" alt="">` : s.tileImage ? '<div style="flex:1"></div>' : ConsoleIcons.forSystem(s.id, s.name);
    App.modalStack[App.modalStack.length - 1].header = `<div class="detail-cover sys-hero" style="--c:${esc(s.color)}${heroBg}">${heroIcon}<span>${esc(s.short)}</span></div>`;
    renderModal();
  }

  /** Emulator ohne Konsole */
  function emulatorDetails(s) {
    const emuId = s.emulatorId;
    const err = (e) => App.toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error', 6000);
    App.menu({
      title: s.name,
      text: 'Dieser Emulator ist noch keiner Konsole zugeordnet. Richte ihn als Konsole ein, damit seine Spiele hier erscheinen.',
      className: 'system-details',
      items: [
        { label: 'Als Konsole einrichten …', icon: 'plus', hint: 'Konsole, ROM-Ordner', action: () => { App.closeMenu(); App.addSystemWizard(emuId); } },
        { label: `${s.name} starten`, icon: 'play', hint: s.emulatorFound ? 'ohne Spiel' : 'Programm nicht gefunden', action: async () => {
          App.closeMenu();
          try { const st = await api.launchEmulator(s.id); if (st && st.running) showRunning(st); } catch (e) { err(e); }
        } },
        { label: 'Position verschieben', icon: 'extend', hint: '◀ ▶ im Emulator-Tab', action: () => startMoveSystem(s) },
        { label: 'Im Emulator-Tab ausblenden', icon: 'eye-off', action: () => hideSystem(s) },
        { label: 'In Einstellungen bearbeiten', icon: 'settings', action: () => { App.closeMenu(); openSettings('emulators'); } }
      ]
    });
    App.modalStack[App.modalStack.length - 1].header = `<div class="detail-cover sys-hero" style="--c:${esc(s.color)}">${ConsoleIcons.forSystem('generic')}<span>${esc(s.short)}</span></div>`;
    renderModal();
  }

  // ---------- Konsole hinzufügen (Assistent) ----------
  const SYSTEM_PRESETS = [
    { id: 'nes', name: 'Nintendo Entertainment System', short: 'NES', color: '#e4002b', extensions: ['.nes', '.zip'] },
    { id: 'snes', name: 'Super Nintendo', short: 'SNES', color: '#7b5aa6', extensions: ['.sfc', '.smc', '.zip'] },
    { id: 'n64', name: 'Nintendo 64', short: 'N64', color: '#009e4f', extensions: ['.z64', '.n64', '.v64', '.zip'] },
    { id: 'gb', name: 'Game Boy / Color', short: 'GB', color: '#8b8f3a', extensions: ['.gb', '.gbc', '.zip'] },
    { id: 'gba', name: 'Game Boy Advance', short: 'GBA', color: '#4b2bb3', extensions: ['.gba', '.zip'] },
    { id: 'nds', name: 'Nintendo DS', short: 'NDS', color: '#8a8d91', extensions: ['.nds', '.zip'] },
    { id: '3ds', name: 'Nintendo 3DS', short: '3DS', color: '#c8102e', extensions: ['.3ds', '.cci', '.cia', '.3dsx'] },
    { id: 'gc', name: 'GameCube / Wii', short: 'GC/Wii', color: '#6a5acd', extensions: ['.iso', '.gcm', '.rvz', '.wbfs', '.ciso'] },
    { id: 'wiiu', name: 'Wii U', short: 'Wii U', color: '#009ac7', extensions: ['.wua', '.wux', '.wud', '.rpx'] },
    { id: 'switch', name: 'Nintendo Switch', short: 'Switch', color: '#e60012', extensions: ['.nsp', '.xci'] },
    { id: 'sms', name: 'Sega Master System', short: 'SMS', color: '#2a4fa0', extensions: ['.sms', '.zip'] },
    { id: 'md', name: 'Sega Mega Drive', short: 'Mega Drive', color: '#1f4fa3', extensions: ['.md', '.gen', '.bin', '.zip'] },
    { id: 'saturn', name: 'Sega Saturn', short: 'Saturn', color: '#3a3a6a', extensions: ['.cue', '.chd', '.iso'] },
    { id: 'dc', name: 'Sega Dreamcast', short: 'Dreamcast', color: '#e95d0f', extensions: ['.gdi', '.cdi', '.chd'] },
    { id: 'ps1', name: 'PlayStation', short: 'PS1', color: '#a3a3a3', extensions: ['.cue', '.chd', '.pbp', '.m3u'] },
    { id: 'ps2', name: 'PlayStation 2', short: 'PS2', color: '#1d3fbb', extensions: ['.iso', '.chd', '.cso'] },
    { id: 'ps3', name: 'PlayStation 3', short: 'PS3', color: '#222222', extensions: ['.iso', '.pkg'] },
    { id: 'psp', name: 'PlayStation Portable', short: 'PSP', color: '#2b2b2b', extensions: ['.iso', '.cso', '.pbp'] },
    { id: 'pce', name: 'PC Engine / TurboGrafx-16', short: 'PC Engine', color: '#d85a1a', extensions: ['.pce', '.cue', '.zip'] },
    { id: 'arcade', name: 'Arcade (MAME / FBNeo)', short: 'Arcade', color: '#b0007a', extensions: ['.zip', '.7z'] }
  ];

  /** @param {string} [preEmuId] bereits gewählter Emulator */
  App.addSystemWizard = function (preEmuId) {
    const have = new Set(App.cfg.systems.map((s) => s.id));
    const items = SYSTEM_PRESETS.filter((p) => !have.has(p.id)).map((p) => ({
      label: p.name, hint: p.extensions.join(' '), icon: 'gamepad', action: () => { App.closeMenu(); pickEmulator(p); }
    }));
    items.push({ label: 'Eigene Konsole …', icon: 'plus', hint: 'Name & Endungen später anpassen', action: () => {
      App.closeMenu();
      pickEmulator({ id: 'sys', name: 'Eigene Konsole', short: 'Eigene', color: '#5b6b8c', extensions: ['.zip', '.7z', '.iso', '.bin'] });
    } });
    App.menu({ title: 'Konsole hinzufügen', text: 'Für welche Konsole möchtest du Spiele hinzufügen?', items });

    function pickEmulator(p) {
      if (preEmuId) return pickFolder(p, preEmuId);
      const list = App.cfg.emulators.map((e) => {
        const info = (App.library.emulators || []).find((x) => x.id === e.id);
        return { label: e.name, icon: 'gamepad', hint: info && info.found ? 'gefunden' : 'Programm nicht gefunden', action: () => { App.closeMenu(); pickFolder(p, e.id); } };
      });
      list.unshift({ label: 'Neuen Emulator auswählen (.exe) …', icon: 'plus', action: async () => {
        const exe = await api.pickFile({ filters: [{ name: 'Programme', extensions: ['exe'] }] });
        if (!exe) return;
        const id = App.newEmulator(exe);
        App.closeMenu();
        pickFolder(p, id);
      } });
      App.menu({ title: `${p.short}: Emulator wählen`, text: 'Mit welchem Emulator sollen die Spiele starten? Start-Argumente (z.B. Vollbild) kannst du später unter Einstellungen → Emulatoren anpassen.', items: list });
    }

    function pickFolder(p, emuId) {
      App.menu({
        title: `${p.short}: ROM-Ordner`, text: 'Wo liegen deine Spiele für diese Konsole? Unterordner werden mit durchsucht.',
        items: [
          { label: 'Ordner auswählen …', icon: 'folder', action: async () => { const d = await api.pickFolder(); if (!d) return; App.closeMenu(); finish(p, emuId, [d]); } },
          { label: 'Später festlegen', icon: 'skip-forward', action: () => { App.closeMenu(); finish(p, emuId, []); } }
        ]
      });
    }

    async function finish(p, emuId, dirs) {
      let id = p.id;
      while (App.cfg.systems.some((s) => s.id === id)) id = p.id + '-' + Math.random().toString(36).slice(2, 6);
      App.cfg.systems.push({ id, name: p.name, short: p.short, color: p.color, extensions: p.extensions, romDirs: dirs, emulator: emuId, enabled: true });
      await App.save({ immediate: true, rescan: true });
      // Zum Emulatoren-Tab wechseln und die neue Konsole auswählen
      App.tabIndex = Math.max(0, App.tabs.findIndex((t) => t.id === 'emulators'));
      renderTabs();
      showView('home');
      const systems = emuTabSystems();
      App.emuOpen = null;
      App.focus = { s: 0, i: Math.max(0, systems.findIndex((s) => s.id === id)) };
      renderHome();
      const count = (systems.find((s) => s.id === id) || { count: 0 }).count;
      Sounds.play('accept');
      App.toast(`✔ ${p.name} eingerichtet${dirs.length ? ` – ${count} Spiele gefunden` : ' – ROM-Ordner kannst du später festlegen'}`, 'ok', 5000);
    }
  };

  // ---------- Power-Menü ----------
  // ---------- PS-Controller per Bluetooth verbinden ----------
  const btText = (st) => ({
    radio: st.ok ? 'Bluetooth gefunden …' : 'Kein Bluetooth gefunden – ist Bluetooth am PC eingeschaltet?',
    connected: `„${st.name}“ ist verbunden – bleibt verbunden`,
    removed: st.code === 0 ? `Nicht verbundenen „${st.name}“ entfernt` : `„${st.name}“ ließ sich nicht entfernen (Code ${st.code})`,
    searching: `Suche … (${st.round}/${st.rounds}) – PS + Create gedrückt halten, bis das Licht schnell blinkt`,
    found: `Gefunden: „${st.name}“ – verbinde …`,
    paired: `✔ „${st.name}“ verbunden`,
    failed: `„${st.name}“: Verbinden fehlgeschlagen (Code ${st.code})`,
    done: st.paired ? `Fertig – ${st.paired} Controller verbunden` : 'Kein Controller im Kopplungsmodus gefunden'
  })[st.t] || '';
  App.btPair = function () {
    if (api.platform === 'linux') return App.btLinux();
    const start = async () => {
      App.closeMenu();
      App.menu({
        title: 'Suche PS-Controller …',
        text: '<span id="btStatus">Starte die Bluetooth-Suche …</span><br><small>Dauert bis zu einer halben Minute. Du kannst das Fenster schließen – die Suche läuft weiter.</small>',
        items: [{ label: 'Im Hintergrund weiterlaufen lassen', icon: 'check', action: () => App.closeMenu() }]
      });
      const r = await api.btPair().catch((e) => ({ ok: false, error: String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }));
      if ($('#btStatus')) App.closeMenu();
      if (!r.ok) App.toast(r.error || 'Controller-Suche fehlgeschlagen', 'error', 7000);
      else if (r.paired) App.toast(`🎮 ${r.paired} Controller verbunden${r.names.length ? ': ' + r.names.join(', ') : ''}`, 'ok', 6000);
      else App.toast('Kein Controller gefunden – PS + Create gedrückt halten, bis das Licht schnell blinkt, und nochmal versuchen', 'error', 8000);
    };
    App.menu({
      title: 'PS5-Controller verbinden',
      text: 'Halte am Controller <b>PS + Create</b> gedrückt, bis die Lichtleiste <b>schnell blinkt</b>, dann „Suche starten“.<br><small>Gekoppelte, aber nicht verbundene PS-Controller werden vorher aus Windows entfernt (sonst klappt das Neu-Verbinden oft nicht). Verbundene Controller bleiben verbunden.</small>',
      items: [
        { label: 'Suche starten', icon: 'search', action: start },
        { label: 'Abbrechen', icon: 'x', action: () => App.closeMenu() }
      ]
    });
  };

  /** Linux: Bluetooth-Controller suchen, gefundene anzeigen, auswählen → koppeln */
  App.btLinux = function () {
    const st = { list: [], scanning: true, busy: '' };
    const label = (d) => d.connected ? '✔ verbunden' : d.paired ? 'gekoppelt – auswählen zum Verbinden' : 'gefunden – auswählen zum Koppeln';
    const items = () => [
      ...st.list.map((d) => ({
        label: d.name, icon: d.pad ? 'gamepad' : 'plug', hint: st.busy === d.mac ? 'bitte warten …' : label(d),
        action: () => (d.connected || d.paired ? deviceMenu(d) : pair(d))
      })),
      { label: st.scanning ? 'Suche läuft …' : 'Nochmal suchen', icon: 'search', action: () => { if (!st.scanning) scan(); } },
      { label: 'Schließen', icon: 'x', action: () => App.closeMenu() }
    ];
    const text = () => `Controller in den <b>Kopplungsmodus</b> bringen – er erscheint dann hier, und du wählst ihn aus:<br>
      <small><b>PS5/PS4:</b> PS + Create/Share halten, bis das Licht schnell blinkt · <b>Xbox:</b> Xbox-Taste an, dann Kopplungstaste oben halten ·
      <b>Switch Pro / 8BitDo:</b> Sync-Taste halten</small><br>
      <span id="btlStatus">${st.scanning ? '🔎 Suche …' : st.list.length ? '' : 'Nichts gefunden – Kopplungsmodus prüfen und nochmal suchen.'}</span>`;
    const refresh = () => {
      const m = App.modalStack[App.modalStack.length - 1];
      if (!m || m.id !== 'btl') return;
      const f = m.focus;
      m.items = items(); m.text = text();
      m.focus = Math.min(f, m.items.length - 1);
      renderModal();
    };
    const offDev = api.onBtlDevices((list) => { st.list = list; refresh(); });
    const scan = async () => {
      st.scanning = true; refresh();
      try { st.list = await api.btlScan(20); } catch (e) { App.toast(rommErr(e), 'error', 8000); }
      st.scanning = false; refresh();
    };
    const pair = async (d) => {
      if (st.busy) return;
      st.busy = d.mac; refresh();
      App.toast(`Verbinde ${d.name} …`, 'info', 4000);
      try { await api.btlPair(d.mac); Sounds.play('open'); App.toast(`🎮 ${d.name} verbunden`, 'ok', 6000); } catch (e) { App.toast(rommErr(e), 'error', 9000); }
      st.busy = '';
      try { st.list = await api.btlDevices(); } catch { /* */ }
      refresh();
    };
    const deviceMenu = (d) => App.menu({
      title: d.name, text: d.connected ? 'Ist verbunden.' : 'Ist gekoppelt, aber gerade nicht verbunden. Meist reicht es, die PS-/Home-Taste zu drücken.',
      items: [
        ...(d.connected ? [] : [{ label: 'Jetzt verbinden', icon: 'plug', action: () => { App.closeMenu(); pair(d); } }]),
        { label: 'Entfernen (vergessen)', icon: 'trash', danger: true, action: async () => { App.closeMenu(); try { await api.btlRemove(d.mac); App.toast(`${d.name} entfernt`, 'info'); st.list = await api.btlDevices(); refresh(); } catch (e) { App.toast(rommErr(e), 'error'); } } },
        { label: 'Zurück', icon: 'back', action: () => App.closeMenu() }
      ]
    });
    App.menu({ title: 'Bluetooth-Controller verbinden', text: text(), items: items(), onClose: () => { if (typeof offDev === 'function') offDev(); api.btlStop(); } });
    App.modalStack[App.modalStack.length - 1].id = 'btl';
    scan();
  };

  /** Konsolenmodus beenden – mit Home Assistant vorher fragen: Fernseher aus oder an lassen? */
  // ---------- RomM-Server ----------
  App.romm = { reco: [], lists: {}, dl: {}, got: new Set(), loading: {} };
  const rommOn = () => !!(App.cfg && App.cfg.romm && App.cfg.romm.enabled && App.cfg.romm.url);
  const rommHave = (r) => !!(r.local || App.romm.got.has(r.id));
  const fmtSize = (b) => (!b ? '' : b >= 1073741824 ? (b / 1073741824).toFixed(1).replace('.', ',') + ' GB' : b >= 1048576 ? Math.round(b / 1048576) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  const rommPct = (d) => (d.total ? `${Math.floor((d.received / d.total) * 100)} %` : fmtSize(d.received));
  const rommErr = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  /** Bildschirm neu aufbauen, ohne dass die Auswahl springt */
  function rerenderKeep() {
    if (App.view !== 'home' || App.modalStack.length) return;
    const f = { ...App.focus };
    renderHome();
    const sec = App.sections[Math.min(f.s, App.sections.length - 1)];
    setFocus(Math.min(f.s, Math.max(0, App.sections.length - 1)), Math.min(f.i, Math.max(0, ((sec || {}).items || [1]).length - 1)), true);
  }

  async function loadRommList(sysId) {
    if (App.romm.loading[sysId]) return;
    App.romm.loading[sysId] = true;
    try { App.romm.lists[sysId] = await api.rommList(sysId); } catch (e) { App.romm.lists[sysId] = { roms: [], error: rommErr(e) }; }
    App.romm.loading[sysId] = false;
    if (App.emuOpen === sysId) rerenderKeep();
  }
  async function loadRommReco() {
    if (!rommOn() || App.cfg.romm.recommend === false) { App.romm.reco = []; return; }
    try { App.romm.reco = await api.rommRecommend(); } catch { App.romm.reco = []; }
    if (App.tabs[App.tabIndex] && App.tabs[App.tabIndex].id === 'home') rerenderKeep();
  }
  /** Nach Einstellungen/Download: Listen neu laden */
  App.rommRefresh = function () {
    App.romm.lists = {};
    loadRommReco();
    if (App.emuOpen) loadRommList(App.emuOpen);
  };

  // ---------- RomM ohne Tipparbeit: im Heimnetz suchen, per QR-Code koppeln ----------
  /** Ist dieses Fenster gerade offen (oberstes Menü)? – ausgeblendete Menüs bleiben im DOM stehen */
  const modalShows = (id) => App.modalStack.length > 0 && !!document.querySelector(`#overlay:not(.hidden) #${id}`);
  /** Per QR-Code anmelden: RomM zeigt auf dem Handy/PC „Gerät koppeln“, nach dem Bestätigen ist die App verbunden */
  App.rommConnect = function (url) {
    // → Promise<boolean>: true, sobald in RomM bestätigt
    return new Promise((resolve) => {
      if (!url) { App.rommSearch(); resolve(false); return; }
      api.rommPairStart(url).then((p) => {
        let finished = false;
        const off = api.onRommPaired((r) => {
          finished = true;
          if (typeof off === 'function') off();
          if (modalShows('rommPairBox')) App.closeMenu();
          if (r.ok) {
            Sounds.play('open');
            App.toast(`✔ Mit RomM verbunden (${r.url}) – deine Server-Spiele erscheinen auf den Konsolen-Seiten`, 'ok', 8000);
            App.rommRefresh && App.rommRefresh();
          } else App.toast(r.error || 'Kopplung fehlgeschlagen', 'error', 9000);
          resolve(!!r.ok);
        });
        App.menu({
          title: 'Mit RomM verbinden',
          text: `<div id="rommPairBox" style="text-align:center">
            <img src="${esc(p.qr)}" alt="QR-Code" style="width:230px;height:230px;background:#fff;padding:8px;border-radius:12px">
            <div style="margin-top:10px">QR-Code mit dem Handy scannen (dort bei RomM angemeldet sein) und <b>Bestätigen</b> tippen.</div>
            <div style="margin-top:8px">Oder in RomM öffnen: <b style="user-select:all">${esc(p.link)}</b></div>
            <div style="margin-top:8px;font-size:1.6em;letter-spacing:.12em"><b>${esc(p.userCode)}</b></div>
            <small>Kein Benutzername und Passwort nötig · Code gilt ${Math.round(p.expiresIn / 60)} Minuten</small></div>`,
          items: [{ label: 'Abbrechen', icon: 'x', action: () => App.closeMenu() }],
          onClose: () => { if (!finished) { api.rommPairCancel(); if (typeof off === 'function') off(); resolve(false); } }
        });
      }).catch((e) => { App.toast(rommErr(e), 'error', 9000); resolve(false); });
    });
  };
  /** Switch: prod.keys/title.keys und Firmware aus RomMs Firmware-Bereich in Eden einspielen */
  App.edenSwitchInstall = async function (confirmed = false) {
    let st;
    try { st = await api.edenSwitchFiles(); } catch (e) { App.toast(rommErr(e), 'error', 9000); return; }
    if (!st.connected) { App.toast('Erst mit RomM verbinden (Einstellungen → Bibliothek → RomM)', 'info', 7000); return; }
    if (!st.files.length) {
      App.menu({ title: 'Keine Keys auf RomM', text: 'Auf deinem RomM liegen für die Nintendo Switch keine Keys oder Firmware.<br>In RomM: Plattform <b>Nintendo Switch</b> → <b>Firmware</b> → <b>prod.keys</b>, <b>title.keys</b> und die Firmware als <b>.zip</b> hochladen (oder in den RomM-Ordner <b>bios/switch</b> legen und neu scannen).', items: [{ label: 'OK', icon: 'check', action: () => App.closeMenu() }] });
      return;
    }
    const list = st.files.map((f) => esc(f.name)).join(', ');
    if (!confirmed && !(await App.confirm('Keys & Firmware installieren?', `Von RomM: ${list}<br>Werden in Eden eingespielt${st.installed ? ' (vorhandene Keys/Firmware werden ersetzt)' : ''}.`, 'Installieren'))) return;
    App.toast('Lade Keys & Firmware von RomM …', 'info', 4000);
    const off = api.onEdenSwitchProgress((p) => App.toast(p.text, 'info', 2500));
    try {
      const r = await api.edenInstallSwitchFiles();
      App.toast(`✔ Eden: ${r.keys.length ? r.keys.join(' + ') : 'keine Keys'}${r.firmware ? ` · Firmware (${r.firmware} Dateien)` : ''} installiert`, 'ok', 8000);
    } catch (e) { App.toast(rommErr(e), 'error', 9000); } finally { if (typeof off === 'function') off(); }
  };
  /** Spielstände eines Spiels: von RomM laden (einspielen) oder eigenen Stand hochladen */
  App.savesMenu = async function (game) {
    App.menu({ title: `Spielstände · ${game.name}`, text: '<div id="savesBox">Frage RomM nach Spielständen …</div>', items: [{ label: 'Abbrechen', icon: 'x', action: () => App.closeMenu() }] });
    let st;
    try { st = await api.savesList(game.id); } catch (e) { if (modalShows('savesBox')) App.closeMenu(); App.toast(rommErr(e), 'error', 9000); return; }
    if (!modalShows('savesBox')) return;
    App.closeMenu();
    const when = (d) => { try { return new Date(d).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } };
    const install = async (sv) => {
      if (!(await App.confirm('Spielstand einspielen?', `„${esc(sv.name)}“ ersetzt den Spielstand von ${esc(game.name)} in Eden.${st.local ? '<br>Dein bisheriger Spielstand wird vorher gesichert.' : ''}`, 'Einspielen'))) return;
      App.toast('Lade Spielstand …', 'info', 3000);
      try {
        const r = await api.savesInstall(game.id, sv.id);
        App.toast(`✔ Spielstand eingespielt${r.backup ? ' – der alte ist gesichert' : ''}`, 'ok', 7000);
      } catch (e) { App.toast(rommErr(e), 'error', 9000); }
    };
    App.menu({
      title: `Spielstände · ${game.name}`,
      text: `${st.target.ok ? '' : `<p class="err">${esc(st.target.reason)}</p>`}
        ${st.saves.length ? 'Auf RomM gespeichert – auswählen zum Einspielen in Eden:' : 'Auf RomM liegt für dieses Spiel noch kein Spielstand. Hochladen kannst du ihn hier oder in RomM auf der Spielseite unter <b>Saves</b> (als .zip des Spielstand-Ordners).'}
        <br><small>Titel-ID ${esc(st.titleId || '–')} · ${st.local ? 'auf diesem Gerät ist ein Spielstand vorhanden' : 'auf diesem Gerät noch kein Spielstand'}</small>`,
      items: [
        ...st.saves.map((sv) => ({ label: sv.name, icon: 'download', hint: `${when(sv.updated)}${sv.emulator ? ' · ' + sv.emulator : ''}`, action: () => (st.target.ok ? install(sv) : App.toast(st.target.reason, 'error', 8000)) })),
        ...(st.local ? [{ label: 'Meinen Spielstand zu RomM hochladen', icon: 'upload', action: async () => {
          App.toast('Lade Spielstand hoch …', 'info', 3000);
          try { const r = await api.savesUpload(game.id); App.closeMenu(); App.toast(`✔ Hochgeladen: ${r.name}`, 'ok', 7000); } catch (e) { App.toast(rommErr(e), 'error', 9000); }
        } }] : []),
        { label: 'Schließen', icon: 'x', action: () => App.closeMenu() }
      ]
    });
  };

  /** Heimnetz nach RomM durchsuchen und Treffer zur Auswahl anbieten */
  App.rommSearch = async function () {
    App.menu({ title: 'RomM im Heimnetz suchen', text: '<div id="rommSearchBox">Suche RomM-Server in deinem Netzwerk … (bis zu ca. 20 Sekunden)</div>', items: [{ label: 'Abbrechen', icon: 'x', action: () => App.closeMenu() }] });
    let found = [];
    try { found = await api.rommDiscover(); } catch (e) { found = []; }
    if (!modalShows('rommSearchBox')) return; // abgebrochen
    App.closeMenu();
    App.rommOffer(found, true);
  };
  /** Gefundene Server anbieten (auch automatisch nach dem ersten Start) */
  App.rommOffer = function (found, manual = false) {
    if (!found.length) {
      App.menu({ title: 'Kein RomM gefunden', text: 'In deinem Netzwerk wurde kein RomM-Server gefunden. Läuft er, und ist dieser Rechner im selben Netz? Die Adresse kannst du in den Einstellungen auch selbst eintragen.', items: [{ label: 'OK', icon: 'check', action: () => App.closeMenu() }] });
      return;
    }
    App.menu({
      title: found.length === 1 ? 'RomM-Server gefunden' : `${found.length} RomM-Server gefunden`,
      text: `${found.length === 1 ? `In deinem Netzwerk läuft RomM ${esc(found[0].version)} unter <b>${esc(found[0].url)}</b>.` : 'Welchen möchtest du verwenden?'}<br>Verbinden geht per QR-Code mit dem Handy – ohne Benutzername und Passwort.`,
      items: [
        ...found.map((f, i) => ({ label: found.length === 1 ? 'Jetzt verbinden' : f.url, icon: 'plug', hint: `RomM ${f.version}`, focus: i === 0, action: () => { App.closeMenu(); App.rommConnect(f.url); } })),
        { label: 'Später', icon: 'later', action: () => App.closeMenu() },
        ...(manual ? [] : [{ label: 'Nicht mehr fragen', icon: 'x', action: () => { App.closeMenu(); api.rommDiscoverDismiss(); } }])
      ]
    });
  };

  function rommCardHtml(r) {
    const sys = systemOf(r.system);
    const ph = `<div class='ph-sys'>${esc(sys.short)}</div><div class='ph-name'>${esc(r.name)}</div>`;
    const inner = r.cover
      ? `<img src="${esc(r.cover)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'placeholder',innerHTML:this.dataset.ph}))" data-ph="${esc(ph)}">`
      : `<div class="placeholder" style="--c:${esc(sys.color)}">${ph}</div>`;
    const dl = App.romm.dl[r.id];
    const state = rommHave(r) ? `<span class="romm-state ok">${Icons.svg('check')} Heruntergeladen</span>`
      : dl && !dl.done && !dl.error ? `<span class="romm-state dl">${Icons.svg('download')} ${rommPct(dl)}</span>`
        : `<span class="romm-state">${Icons.svg('download')} ${esc(fmtSize(r.size) || 'RomM')}</span>`;
    return `<div class="romm-card${rommHave(r) ? ' have' : ''}" data-romm="${r.id}">${inner}${r.cover ? `<div class="card-name"><span>${esc(r.name)}</span></div>` : ''}${state}</div>`;
  }

  function rommActivate(r) {
    if (rommHave(r)) {
      const g = gameById(r.local || (App.romm.gotGame || {})[r.id]);
      if (g) return launch(g);
      return App.toast('Schon heruntergeladen – Bibliothek neu einlesen, falls es fehlt', 'info', 4000);
    }
    return rommDetails(r);
  }

  function rommDetails(r) {
    const sys = systemOf(r.system);
    const dl = App.romm.dl[r.id];
    const running = dl && !dl.done && !dl.error;
    const have = rommHave(r);
    const info = [r.platform, fmtSize(r.size), r.year, (r.genres || []).slice(0, 3).join(', '), r.rating ? `★ ${Math.round(r.rating)}/100` : '', r.regions && r.regions.length ? r.regions.join(', ') : ''].filter(Boolean).join(' · ');
    const items = [];
    // Updates/DLC vom Server (z.B. Switch): Version auswählen, DLC alle/keine
    const updates = (r.extras || []).filter((x) => x.kind === 'update');
    const dlcs = (r.extras || []).filter((x) => x.kind === 'dlc');
    const sel = { update: updates.length ? updates[0].key : '', dlc: dlcs.length ? 'all' : 'none', save: null };
    const chosen = () => [...updates.filter((u) => u.key === sel.update), ...(sel.dlc === 'all' ? dlcs : [])];
    const sizeOf = (list) => list.reduce((n, x) => n + (x.size || 0), 0);
    const pickers = [];
    let dlItem = null;
    const refreshHint = () => {
      if (!dlItem) return;
      const extra = chosen();
      dlItem.hint = have ? `${fmtSize(sizeOf(extra))} → Update-Ordner` : `${fmtSize(r.size + sizeOf(extra))}${extra.length ? ` · mit ${extra.length} Update/DLC` : ''} → ${sys.short}-ROM-Ordner`;
    };
    if (updates.length) {
      pickers.push({
        type: 'select', label: 'Update', icon: 'refresh', value: sel.update,
        options: [...updates.map((u, i) => ({ value: u.key, label: `${u.version ? 'Version ' + u.version : u.name}${i === 0 ? ' (neueste)' : ''}` })), { value: '', label: 'Kein Update' }],
        onChange: (v) => { sel.update = v; refreshHint(); }
      });
    }
    if (dlcs.length) {
      pickers.push({
        type: 'select', label: 'DLC', icon: 'plus', value: sel.dlc,
        options: [{ value: 'all', label: `Alle (${dlcs.length})` }, { value: 'none', label: 'Keine' }],
        onChange: (v) => { sel.dlc = v; refreshHint(); }
      });
    }
    if (have) {
      items.push({ label: 'Spielen', icon: 'play', action: () => { App.closeMenu(); rommActivate(r); } });
      if (pickers.length && !running) {
        dlItem = { label: 'Update/DLC herunterladen', icon: 'download', focus: true, action: () => {
          const ex = chosen(); App.closeMenu();
          if (ex.length) rommDownload(r, ex, true, sel.save || null);
          else if (sel.save) api.savesInstallRom(r.id, sel.save).then(() => App.toast('✔ Spielstand eingespielt', 'ok', 6000), (e) => App.toast(rommErr(e), 'error', 9000));
          else App.toast('Nichts ausgewählt', 'info');
        } };
        items.push(...pickers, dlItem);
      }
    } else if (running) items.push({ label: 'Download abbrechen', icon: 'x', hint: rommPct(dl), action: async () => { App.closeMenu(); await api.rommCancel(r.id); } });
    else {
      dlItem = { label: 'Herunterladen', icon: 'download', focus: true, action: () => { App.closeMenu(); rommDownload(r, chosen(), false, sel.save || null); } };
      items.push(...pickers, dlItem);
    }
    refreshHint();
    App.menu({
      title: r.name,
      text: `${esc(info)}${r.reason ? `<br><small>${esc(r.reason)}</small>` : ''}${r.summary ? `<br><br>${esc(r.summary.length > 420 ? r.summary.slice(0, 420) + ' …' : r.summary)}` : ''}${have ? '<br><br>✔ Schon in deiner Bibliothek' : ''}`,
      className: 'system-details',
      items
    });
    if (r.cover) {
      App.modalStack[App.modalStack.length - 1].header = `<div class="detail-cover"><img src="${esc(r.cover)}" alt=""></div>`;
      renderModal();
    }
    // Switch: Spielstände, die du in RomM hochgeladen hast, zum Mitinstallieren anbieten (wird nachgeladen)
    const menu = App.modalStack[App.modalStack.length - 1];
    if (r.system === 'switch' && !running && api.savesForRom) {
      api.savesForRom(r.id).then(({ saves }) => {
        if (!saves || !saves.length || App.modalStack[App.modalStack.length - 1] !== menu) return;
        sel.save = saves[0].id;
        const when = (d) => { try { return new Date(d).toLocaleDateString('de-DE'); } catch { return ''; } };
        const picker = {
          type: 'select', label: 'Spielstand', icon: 'upload', value: sel.save,
          options: [...saves.map((sv, i) => ({ value: sv.id, label: `${sv.name.replace(/\.zip$/i, '')}${sv.updated ? ' · ' + when(sv.updated) : ''}${i === 0 ? ' (neuester)' : ''}` })), { value: '', label: 'Keiner' }],
          onChange: (v) => { sel.save = v ? Number(v) : null; }
        };
        const at = dlItem ? menu.items.indexOf(dlItem) : -1;
        if (at >= 0) menu.items.splice(at, 0, picker);
        else if (have) menu.items.push(picker, { label: 'Spielstand einspielen', icon: 'download', action: async () => {
          if (!sel.save) return App.toast('Kein Spielstand ausgewählt', 'info');
          if (!(await App.confirm('Spielstand einspielen?', `Ersetzt den Spielstand von ${esc(r.name)} in Eden. Der bisherige wird vorher gesichert.`, 'Einspielen'))) return;
          App.closeMenu();
          try { await api.savesInstallRom(r.id, sel.save); App.toast('✔ Spielstand eingespielt', 'ok', 6000); } catch (e) { App.toast(rommErr(e), 'error', 9000); }
        } });
        App.refreshMenu();
      }).catch(() => {});
    }
  }

  async function rommDownload(r, extras = [], extrasOnly = false, saveId = null) {
    App.romm.dl[r.id] = { id: r.id, name: r.name, received: 0, total: (extrasOnly ? 0 : r.size) + extras.reduce((n, x) => n + (x.size || 0), 0) };
    updateRommCard(r.id);
    App.toast(extrasOnly ? `Lade Update/DLC für „${r.name}“ …` : `Lade „${r.name}“ herunter${extras.length ? ` (mit ${extras.length} Update/DLC)` : ''} …`, 'info', 3000);
    try {
      const res = await api.rommDownload(r.id, r.system, { extras: extras.map(({ key, kind, romId, fileId, name, size }) => ({ key, kind, romId, fileId, name, size })), extrasOnly });
      if (!extrasOnly) {
        App.romm.got.add(r.id);
        App.romm.gotGame = App.romm.gotGame || {};
        if (res && res.gameId) { App.romm.gotGame[r.id] = res.gameId; r.local = res.gameId; }
      }
      Sounds.play('accept');
      if (saveId) {
        try { await api.savesInstallRom(r.id, saveId); App.toast(`✔ Spielstand für „${r.name}“ eingespielt`, 'ok', 6000); } catch (e) { App.toast(`Spielstand: ${rommErr(e)}`, 'error', 9000); }
      }
      const edenNote = res && res.eden && res.extras ? ' – in Eden eingetragen, wird beim Start geladen' : res && res.extras ? ' – Update/DLC liegt im Ordner „updates“' : '';
      App.toast(extrasOnly ? `✔ Update/DLC für „${r.name}“ geladen${edenNote}` : `✔ „${r.name}“ heruntergeladen – jetzt spielbar${edenNote}`, 'ok', 7000);
    } catch (e) {
      App.toast(`„${r.name}“: ${rommErr(e)}`, 'error', 8000);
    }
    delete App.romm.dl[r.id];
    rerenderKeep();
  }

  /** Nur die betroffene Karte aktualisieren (Fortschritt), ohne alles neu aufzubauen */
  function updateRommCard(id) {
    document.querySelectorAll(`.romm-card[data-romm="${id}"]`).forEach((el) => {
      const sec = App.sections.find((x) => x.items.some((it) => it.kind === 'romm' && it.rom.id === id));
      const it = sec && sec.items.find((x) => x.kind === 'romm' && x.rom.id === id);
      if (it) el.outerHTML = rommCardHtml(it.rom);
    });
    const f = focusedItem();
    if (f && f.kind === 'romm' && f.rom.id === id) { updateHero(); renderHints(); }
  }

  // ---------- AleGamestation OS (Linux) ----------
  App.os = { os: false };
  const osErr = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  App.osDesktop = async function () {
    if (!App.os.gamescope) {
      // Desktop läuft im Hintergrund: AleGamestation nur minimieren – zurück mit PS-Taste oder „Zurück zu AleGamestation“
      try { await api.osSession('desktop'); } catch (e) { App.toast(osErr(e), 'error', 8000); }
      return;
    }
    if (!(await App.confirm('Zum Linux-Desktop wechseln?', 'Der Gamescope-Spielmodus wird beendet und der Desktop startet. Zurück geht es über „Zurück zu AleGamestation“ auf dem Desktop.', 'Wechseln'))) return;
    App.toast('Wechsle zum Desktop …', 'info', 5000);
    try { await api.osSession('desktop'); } catch (e) { App.toast(osErr(e), 'error', 8000); }
  };
  App.osGameMode = async function () {
    if (!(await App.confirm('Zum Spielmodus wechseln?', 'Der Desktop wird beendet und AleGamestation startet im Spielmodus (Vollbild über Gamescope).', 'Wechseln'))) return;
    App.toast('Wechsle zum Spielmodus …', 'info', 5000);
    try { await api.osSession('game'); } catch (e) { App.toast(osErr(e), 'error', 8000); }
  };
  App.osUpdate = async function (confirmed = false) {
    if (App.osUpdating) { App.osUpdateShow(); return; }
    if (!confirmed && !(await App.confirm('System aktualisieren?', 'Lädt die neueste Version von AleGamestation OS (inkl. App). Aktiv nach dem nächsten Neustart. Das kann einige Minuten dauern.', 'Aktualisieren'))) return;
    App.osUpdating = { text: 'Suche nach System-Updates …', pct: null };
    App.osUpdateShow();
    try {
      const r = await api.osUpdate();
      App.osUpdating = null;
      if (App.modalStack.length && document.getElementById('osUpdBox')) App.closeMenu();
      if (r && r.none) { App.toast('✔ System ist aktuell – kein Update verfügbar', 'ok', 6000); return; }
      App.osRestartCountdown(r);
    } catch (e) {
      App.osUpdating = null;
      if (App.modalStack.length && document.getElementById('osUpdBox')) App.closeMenu();
      App.toast(osErr(e), 'error', 9000);
    }
  };
  /** Fortschrittsfenster (kann geschlossen werden – das Update läuft im Hintergrund weiter) */
  App.osUpdateShow = function () {
    App.menu({
      title: 'System aktualisieren',
      text: '<div id="osUpdBox" class="os-upd"><div class="os-upd-text"></div><div class="os-upd-bar"><i></i></div><small>Läuft auch weiter, wenn du dieses Fenster schließt (☰ → System aktualisieren zeigt den Stand).</small></div>',
      items: [{ label: 'Im Hintergrund weiter', icon: 'check', action: () => App.closeMenu() }]
    });
    App.osUpdateRender();
  };
  App.osUpdateRender = function () {
    const box = document.getElementById('osUpdBox');
    const st = App.osUpdating;
    if (!box || !st) return;
    box.querySelector('.os-upd-text').textContent = st.text || '';
    const bar = box.querySelector('.os-upd-bar');
    bar.classList.toggle('busy', st.pct == null);
    bar.querySelector('i').style.width = st.pct == null ? '' : `${st.pct}%`;
  };
  /** Update geladen: automatisch neu starten (15 s, abbrechbar) */
  App.osRestartCountdown = function (r) {
    let left = 15; let timer = null;
    const stop = () => { clearInterval(timer); timer = null; };
    App.menu({
      title: '✔ Update bereit',
      text: `${r && r.already ? 'Ein neues System ist bereits geladen' : 'Das neue System ist geladen'}${r && r.version ? ` (Version ${esc(r.version)})` : ''}.<br>Neustart in <b id="osRestartLeft">${left}</b> Sekunden …`,
      items: [
        { label: 'Jetzt neu starten', icon: 'restart', action: () => { stop(); App.closeMenu(); api.power('restart'); } },
        { label: 'Später', icon: 'later', hint: 'aktiv beim nächsten Neustart', action: () => { stop(); App.closeMenu(); App.toast('Update wird beim nächsten Neustart aktiv', 'info', 5000); } }
      ],
      onClose: () => stop()
    });
    timer = setInterval(() => {
      left--;
      const el = document.getElementById('osRestartLeft');
      if (!el) return stop();
      el.textContent = left;
      if (left <= 0) { stop(); App.closeMenu(); App.toast('Starte neu …', 'info', 5000); api.power('restart'); }
    }, 1000);
  };
  App.osSetup = async function () {
    App.toast('Richte Emulatoren ein – das kann einige Minuten dauern …', 'info', 6000);
    try { await api.osSetupEmulators(); App.toast('✔ Emulatoren eingerichtet', 'ok', 5000); } catch (e) { App.toast(osErr(e), 'error', 9000); }
  };

  /** Oben rechts: „EINRICHTEN“ (Einrichten-Verknüpfung) bzw. „AM PC“ */
  function updateModeBadge() {
    const b = $('#setupBadge');
    b.classList.toggle('hidden', !App.setupMode && !App.pcMode);
    b.textContent = App.pcMode ? 'AM PC' : 'EINRICHTEN';
    b.title = App.pcMode ? 'Am PC: Fernseher, Bildschirme, Hauptbildschirm und Ton bleiben unverändert' : 'Einrichtungsmodus: Fernseher, Bildschirm- und Tonumschaltung bleiben aus';
  }

  App.exitFlow = async function () {
    const H = App.cfg.homeassistant || {};
    const ask = !App.setupMode && !App.pcMode && H.enabled && H.tvEntity && H.askTvOffAtExit !== false;
    if (!ask) {
      if (App.cfg.general.confirmPowerActions && !(await App.confirm('Konsolenmodus beenden?', 'Bist du sicher?', 'Beenden'))) return;
      App.toast('Konsolenmodus beenden …');
      return api.power('exit');
    }
    while (App.modalStack.length) App.closeMenu();
    const go = (tvOff) => { App.closeMenu(); App.toast(tvOff ? 'Beenden – Fernseher wird ausgeschaltet …' : 'Beenden – Fernseher bleibt an …'); api.power('exit', { tvOff }); };
    App.menu({
      title: 'Konsolenmodus beenden',
      text: 'Soll der Fernseher ausgeschaltet werden?',
      items: [
        { label: 'Fernseher ausschalten', icon: 'power', danger: true, action: () => go(true) },
        { label: 'Fernseher anlassen', icon: 'tv', action: () => go(false) },
        { label: 'Abbrechen', icon: 'x', action: () => App.closeMenu() }
      ]
    });
  };

  function powerMenu() {
    const doPower = async (action, label) => {
      if (action === 'exit') { App.closeMenu(); return App.exitFlow(); }
      App.closeMenu();
      if (App.cfg.general.confirmPowerActions && !(await App.confirm(label + '?', 'Bist du sicher?', label))) return;
      App.toast(label + ' …');
      api.power(action);
    };
    App.menu({
      title: 'Menü',
      text: '',
      items: [
        ...(App.update && App.update.status === 'ready' ? [{ label: `Update auf v${App.update.available} installieren`, icon: 'update', hint: 'App startet neu', action: () => { App.closeMenu(); App.installUpdate(); } }] : []),
        ...(App.os && App.os.os ? [
          { label: App.os.gamescope ? 'Zum Linux-Desktop wechseln' : 'Zum Desktop (App läuft weiter)', icon: 'monitor', hint: App.os.gamescope ? 'Strg+Alt+D' : 'Strg+Alt+D · zurück mit PS-Taste', action: () => { App.closeMenu(); App.osDesktop(); } },
          { label: 'System aktualisieren', icon: 'refresh', hint: App.os.version ? `AleGamestation OS ${App.os.version}` : '', action: () => { App.closeMenu(); App.osUpdate(); } },
          { label: 'Emulatoren laden & aktualisieren', icon: 'download', hint: 'Eden, RetroArch, Dolphin …', action: () => { App.closeMenu(); openSettings('emudl'); } }
        ] : [
          { label: 'Nach Updates suchen', icon: 'refresh', hint: App.update && App.update.available ? `v${App.update.available} verfügbar` : `v${(App.update && App.update.version) || ''}`, action: () => { App.closeMenu(); App.updateDialog(true); } }
        ]),
        { label: 'Herunterfahren', icon: 'power', danger: true, action: () => doPower('shutdown', 'Herunterfahren') },
        { label: 'Neu starten', icon: 'restart', action: () => doPower('restart', 'Neu starten') },
        { label: 'Energie sparen', icon: 'moon', action: () => doPower('sleep', 'Energie sparen') },
        ...(App.os && App.os.os ? [] : [{ label: 'Zum Desktop (Konsolenmodus beenden)', icon: 'logout', action: () => doPower('exit', 'Konsolenmodus beenden') }]),
        { label: api.platform === 'linux' ? 'Bluetooth-Controller verbinden …' : 'PS5-Controller verbinden …', icon: 'gamepad', hint: 'Bluetooth', action: () => { App.closeMenu(); App.btPair(); } },
        { label: 'Maus- & Tastatursteuerung', icon: 'mouse', hint: Glyphs.comboLabel(App.cfg.controller.mouseModeCombo), action: () => { App.closeMenu(); api.toggleMouseMode(); } },
        ...(App.cfg.homeassistant && App.cfg.homeassistant.enabled ? [
          { label: 'Fernseher einschalten / Eingang wählen', icon: 'tv', action: async () => { App.closeMenu(); try { await api.haTv(true); App.toast('Fernseher angesteuert', 'ok'); } catch (e) { App.toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error', 6000); } } },
          { label: 'Fernseher ausschalten', icon: 'power', action: async () => { App.closeMenu(); try { await api.haTv(false); } catch (e) { App.toast(String(e.message || e), 'error'); } } }
        ] : []),
        { label: 'Sortieren & Filtern …', icon: 'list', hint: SORTS.find((x) => x.value === sortMode()).label, action: () => { App.closeMenu(); arrangeMenu(); } },
        { label: 'Theme …', icon: 'eye', hint: (THEMES.find((x) => x.value === (App.cfg.general.layoutTheme || 'standard')) || THEMES[0]).label.replace(/ \(.*\)/, ''), action: () => { App.closeMenu(); themeMenu(); } },
        ...(App.pcMode ? [{ label: 'Auf den Fernseher wechseln', icon: 'tv', hint: 'Konsolenmodus', action: async () => {
          App.closeMenu();
          if (await App.confirm('Auf den Fernseher wechseln?', 'AleGamestation startet neu – mit Fernseher, Bildschirm- und Tonumschaltung.', 'Wechseln')) api.startConsoleMode();
        } }] : []),
        ...(App.os && App.os.gamescope ? [] : [{ label: 'Bildschirm umschalten …', icon: 'monitor', action: displayMenu }]),
        ...(App.os && App.os.gamescope ? [] : [{ label: 'Vollbild an / aus', icon: 'extend', hint: 'F11', action: async () => { App.closeMenu(); const on = await api.toggleFullscreen(); App.toast(on ? 'Vollbild an' : 'Vollbild aus – mit F11 wieder an', 'ok'); } }]),
        { label: 'Fehlende Cover herunterladen', icon: 'download', action: () => { App.closeMenu(); App.scrape({}); } },
        { label: 'Bibliothek neu einlesen', icon: 'refresh', action: async () => { App.closeMenu(); await App.refreshLibrary(); App.toast(`${App.library.games.length} Spiele gefunden`, 'ok'); } },
        ...(App.debug ? [{ label: 'Debug-Bericht erstellen', icon: 'bolt', hint: 'Datei auf dem Desktop', action: () => { App.closeMenu(); App.debugReport(); } }] : []),
        { label: 'Einstellungen', icon: 'settings', action: () => { App.closeMenu(); openSettings(); } }
      ]
    });
  }

  function displayMenu() {
    const set = (mode, label) => { App.closeMenu(); App.closeMenu(); api.setDisplayMode(mode); App.toast(`Anzeige: ${label}`); };
    const tv = async (mode) => {
      App.closeMenu(); App.closeMenu();
      App.toast('Schalte auf den Fernseher um …', 'info', 2500);
      const r = await api.tvOnly(mode).catch((e) => ({ ok: false, error: String(e.message || e) }));
      App.toast(r && r.ok ? (mode === 'only' ? 'Nur noch der Fernseher ist aktiv' : 'Fernseher ist jetzt der Hauptbildschirm') : (r && r.error) || 'Umschalten fehlgeschlagen', r && r.ok ? 'ok' : 'error', 6000);
    };
    App.menu({
      title: 'Bildschirm', text: 'Wie Win + P. Nach dem Umschalten passt sich die Oberfläche automatisch an.',
      items: [
        ...(App.cfg.display.tv ? [
          { label: `Nur Fernseher (${App.cfg.display.tv.name})`, icon: 'tv', action: () => tv('only') },
          { label: 'Fernseher als Hauptbildschirm', icon: 'tv', hint: 'Monitore bleiben an', action: () => tv('primary') },
          { label: 'Alle Bildschirme wieder einschalten', icon: 'extend', action: async () => { App.closeMenu(); App.closeMenu(); await api.restoreDisplays(); App.toast('Bildschirme wiederhergestellt', 'ok'); } }
        ] : []),
        { label: App.cfg.display.tv ? 'Nur zweiter Bildschirm (Windows wählt)' : 'Nur zweiter Bildschirm (TV)', icon: 'tv', action: () => set('external', 'nur TV') },
        { label: 'Nur PC-Bildschirm', icon: 'monitor', action: () => set('internal', 'nur PC-Bildschirm') },
        { label: 'Duplizieren', icon: 'duplicate', action: () => set('clone', 'dupliziert') },
        { label: 'Erweitern', icon: 'extend', action: () => set('extend', 'erweitert') }
      ]
    });
  }

  function openSettings(section) {
    const i = App.tabs.findIndex((t) => t.id === 'settings');
    App.tabIndex = i;
    renderTabs();
    showView('settings');
    SettingsView.open(section);
  }
  App.openSettings = openSettings;
  // ---------- Vor/Zurück (Maus-Seitentasten, Alt+←/→, Zurück-Knopf) ----------
  App.forwardStack = [];
  App.pushForward = (fn) => { App.forwardStack.push(fn); if (App.forwardStack.length > 20) App.forwardStack.shift(); updateNavBack(); };
  function navForward() {
    const fn = App.forwardStack.pop();
    if (!fn) return false;
    App._navigatingForward = true;
    try { fn(); } finally { App._navigatingForward = false; }
    Sounds.play('move');
    updateNavBack();
    return true;
  }
  /** Gibt es etwas, wohin „Zurück“ führt? (für den Zurück-Knopf oben) */
  function canGoBack() {
    if (App.running) return false;
    return !!(App.modalStack.length || App.moveSystem || App.view === 'settings' || App.emuOpen && App.tabs[App.tabIndex].id === 'emulators' || App.tabIndex !== 0);
  }
  function updateNavBack() {
    const b = $('#navBack');
    if (b) b.classList.toggle('hidden', !canGoBack());
  }
  App.updateNavBack = updateNavBack;

  App.backToLibrary = function () {
    App.tabIndex = 0;
    renderTabs();
    showView('home');
    renderHome();
  };

  // ---------- Läuft-Anzeige ----------
  function showRunning(st) {
    // Während der Startanimation erst danach anzeigen
    if (App.launchAnimating) { App.pendingRunning = st; return; }
    App.running = st;
    $('#runningTitle').textContent = st.game.name;
    const combo = Glyphs.comboHtml(App.cfg.controller.closeGameCombo);
    const g = Glyphs.html('GUIDE', { raw: true, pad: true });
    const guide = (App.cfg.controller.guideButton !== 'off' ? ` oder ${g} drücken` : '') + (App.cfg.controller.overlayEnabled !== false ? ` · ${g} halten: Konsolen-Menü` : '');
    $('#runningHint').innerHTML = `Zum Beenden am Controller ${combo} gedrückt halten${guide}`;
    $('#running').classList.remove('hidden');
    renderHints();
  }
  function hideRunning() {
    App.running = null;
    App.pendingRunning = null; // Spiel schon beendet, während die Startanimation lief
    $('#running').classList.add('hidden');
    renderHints();
  }
  $('#btnKill').onclick = () => api.kill();

  // ---------- Hinweise ----------
  function renderHints() {
    const h = $('#hints');
    const hint = (g, t) => `<span class="hint">${g} ${t}</span>`;
    let html = '';
    if (App.running) html = hint(glyph('A'), 'Spiel beenden');
    else if (App.modalStack.length) html = hint(glyph('A'), 'Auswählen') + hint(glyph('B'), 'Zurück');
    else if (App.view === 'settings') html = SettingsView.hints(hint, glyph);
    else if (App.moveSystem) html = hint(Glyphs.arrows(), 'Verschieben') + hint(glyph('A'), 'Ablegen');
    else {
      const item = focusedItem();
      if (item && item.kind === 'game') html += hint(glyph('A'), 'Spielen') + hint(glyph('X'), 'Favorit') + hint(glyph('Y'), 'Details');
      else if (item && item.kind === 'system') html += hint(glyph('A'), 'Spiele anzeigen') + hint(glyph('Y'), 'Konsole');
      else if (item && item.kind === 'romm') html += hint(glyph('A'), rommHave(item.rom) ? 'Spielen' : App.romm.dl[item.rom.id] && !App.romm.dl[item.rom.id].done && !App.romm.dl[item.rom.id].error ? 'Download' : 'Herunterladen') + hint(glyph('Y'), 'Details');
      else if (item) html += hint(glyph('A'), 'Öffnen');
      html += hint(glyph('LB') + glyph('RB'), App.sections[App.focus.s] && App.sections[App.focus.s].letterJump ? 'Buchstabe' : 'Bereich');
      if (App.emuOpen && App.tabs[App.tabIndex].id === 'emulators') html += hint(glyph('B'), 'Alle Konsolen');
      html += hint(glyph('LT') + glyph('RT'), 'Kategorie') + hint(glyph('START'), 'Menü');
    }
    h.innerHTML = html;
    // Über offenen Menüs liegt eine eigene, anklickbare Hinweisleiste
    const mh = $('#modalHints');
    if (mh) mh.innerHTML = App.modalStack.length ? html : '';
  }
  App.renderHints = renderHints;

  // ---------------- Eingabe ----------------
  Input.on(() => setTimeout(updateNavBack, 0));
  Input.on((a, src) => {
    if (App.debug) App.log('eingabe', `${a} (${src || '?'})`, debugContext());
    if (a === 'forward') { if (!App.modalStack.length && !App.running && !App.moveSystem) navForward(); return; }
    if (App.recording) return;
    if (App.running) {
      if (a === 'accept') api.kill();
      return;
    }
    if (App.modalStack.length) return modalAction(a);
    if (App.moveSystem) {
      if (a === 'left' || a === 'right') { if (moveSystemStep(a === 'right' ? 1 : -1)) Sounds.play('move'); }
      else if (a === 'accept' || a === 'back') { Sounds.play('accept'); endMoveSystem(); }
      return;
    }
    // L2/R2: große Tabs wechseln (überall, auch in den Einstellungen)
    if (a === 'lt' || a === 'rt') return switchTab(App.tabIndex + (a === 'rt' ? 1 : -1));
    if (App.view === 'settings') return SettingsView.handle(a);
    if (a === 'start' || a === 'guide') return powerMenu();
    if (a === 'select') return openSettings();
    const item = focusedItem();
    switch (a) {
      case 'up': if (moveVertical(-1) !== false) Sounds.play('move'); break;
      case 'down': if (moveVertical(1) !== false) Sounds.play('move'); break;
      case 'left': if (moveHorizontal(-1)) Sounds.play('move'); break;
      case 'right': if (moveHorizontal(1)) Sounds.play('move'); break;
      case 'accept': activate(); break;
      case 'back':
        if (App.emuOpen && App.tabs[App.tabIndex].id === 'emulators') closeConsole();
        else if (App.tabIndex !== 0) { const prev = App.tabIndex; switchTab(0); App.pushForward(() => switchTab(prev)); }
        else if (App.focus.s || App.focus.i) { setFocus(0, 0); Sounds.play('back'); }
        break;
      case 'x': if (item && item.kind === 'game') toggleFavorite(item.game); break;
      case 'y':
        if (item && item.kind === 'game') gameDetails(item.game);
        else if (item && item.kind === 'system') systemDetails(item.system);
        else if (item && item.kind === 'romm') rommDetails(item.rom);
        break;
      // L1/R1: in langen Listen nach Anfangsbuchstaben springen, sonst zum vorherigen/nächsten Bereich
      case 'lb': case 'rb': {
        const sec = App.sections[App.focus.s];
        if (sec && sec.letterJump) letterJump(a === 'rb' ? 1 : -1);
        else if (moveVertical(a === 'rb' ? 1 : -1) !== false) Sounds.play('move');
        break;
      }
    }
  });

  // ---------------- Controller-Symbole ----------------
  function refreshGlyphs() {
    $('#tabL').outerHTML = Glyphs.html('LT').replace('class="glyph', 'id="tabL" class="glyph bumper');
    $('#tabR').outerHTML = Glyphs.html('RT').replace('class="glyph', 'id="tabR" class="glyph bumper');
    $('#killGlyph').outerHTML = Glyphs.html('A').replace('class="glyph', 'id="killGlyph" class="glyph');
    $('#emptyMenuGlyph').outerHTML = Glyphs.html('START').replace('class="glyph', 'id="emptyMenuGlyph" class="glyph');
    const pad = $('#padStatus');
    pad.innerHTML = Icons.svg(Glyphs.style() === 'keyboard' ? 'keyboard' : 'gamepad');
    pad.title = Glyphs.detected().name || 'Controller';
    if (App.running) showRunning(App.running);
    renderHints();
    if (App.view === 'settings' && SettingsView.rerender) SettingsView.rerender();
  }
  Glyphs.onChange((style, reason) => {
    refreshGlyphs();
    // Nur beim Wechsel des Controller-Typs einblenden, nicht bei jedem Wechsel Tastatur <-> Controller
    if (reason === 'controller') App.toast(`${Glyphs.NAMES[Glyphs.padStyle()]}-Controller erkannt`, 'info', 1800);
  });

  // ---------------- Start ----------------
  function tickClock() {
    $('#clock').textContent = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }
  setInterval(tickClock, 5000);
  tickClock();

  document.addEventListener('gamepads', (e) => $('#padStatus').classList.toggle('on', e.detail > 0));

  let cursorTimer = null;
  window.addEventListener('mousemove', () => {
    document.body.classList.remove('hide-cursor');
    clearTimeout(cursorTimer);
    if (App.cfg && App.cfg.general.hideCursor) cursorTimer = setTimeout(() => document.body.classList.add('hide-cursor'), 2500);
  });

  async function init() {
    App.cfg = await api.getConfig();
    try { App.emuProfiles = await api.emulatorProfiles(); } catch { App.emuProfiles = []; }
    applyConfig();
    if (App.cfg.general.hideCursor) document.body.classList.add('hide-cursor');
    App.library = await api.getLibrary();
    if (!App.library.games.length && !App.library.systems.length) App.library = await api.refreshLibrary();
    buildTabs();
    renderHome();
    const st = await api.gameStatus();
    if (st.running) showRunning(st);

    api.onGameStatus((s) => (s.running ? showRunning(s) : hideRunning()));
    api.onConfigChanged((c) => { App.cfg = c; refreshDebug(); if (App.view === 'home') { const f = { ...App.focus }; renderHome(); setFocus(Math.min(f.s, Math.max(0, App.sections.length - 1)), 0, true); } });
    api.onToast((t) => App.toast(t.text, t.type, t.ms));
    // Maus: Zurück-Knopf oben und Mausrad in den Spiele-Rastern
    $('#navBack').onclick = () => Input.trigger('back', 'mouse');
    $('#menuBtn').onclick = () => { if (!App.modalStack.length && !App.running) powerMenu(); };
    // Klick neben ein Menü (auf den abgedunkelten Hintergrund) = Zurück
    $('#overlay').addEventListener('click', (e) => { if (e.target === $('#overlay')) Input.trigger('back', 'mouse'); });
    if (api.onNavCommand) api.onNavCommand((a) => setTimeout(() => Input.navCommand(a), 60));
    $('#gridWrap').addEventListener('wheel', (e) => {
      const row = e.target.closest && e.target.closest('.shelf.strip .shelf-items');
      if (row && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) row.scrollBy({ left: e.deltaX || e.deltaY, behavior: 'auto' });
      else $('#grid').scrollBy({ top: e.deltaY, behavior: 'auto' });
      e.preventDefault();
    }, { passive: false });
    updateNavBack();
    refreshDebug();
    api.onDebugEvent(() => refreshDebug());
    // Einrichtungsmodus (Desktop-Verknüpfung): direkt die Einstellungen, ohne Fernseher & Co.
    try { App.os = (api.osInfo && (await api.osInfo())) || { os: false }; } catch { App.os = { os: false }; }
    if (api.onOsAskDesktop) api.onOsAskDesktop(() => App.osDesktop());
    // System-Update gefunden → fragen, ob gleich aktualisiert werden soll (danach Frage nach Neustart)
    // Frische Installation: Einrichtungsassistent
    if (App.cfg.general.wizard === 'pending' && App.wizard) setTimeout(() => { if (!App.running && !App.modalStack.length) App.wizard(); }, 1500);
    // Eden installiert, Keys fehlen, liegen aber auf RomM → mitinstallieren?
    if (api.onEdenOfferSwitchFiles) api.onEdenOfferSwitchFiles(async (st) => {
      if (App.running || App.wizardActive) return;
      Sounds.play('open');
      const list = st.files.map((f) => esc(f.name)).join(', ');
      if (await App.confirm('Switch-Keys von RomM mitinstallieren?', `Eden ist installiert, aber ohne Keys startet kein Switch-Spiel. Auf deinem RomM liegen: ${list}.<br>Jetzt gleich in Eden einspielen?`, 'Installieren')) App.edenSwitchInstall(true);
    });
    // Frisch eingerichtet und RomM im Heimnetz gefunden → anbieten
    if (api.onRommFound) api.onRommFound((found) => {
      if (App.running || App.wizardActive || App.cfg.general.wizard === 'pending' || App.modalStack.length || (App.cfg.romm && App.cfg.romm.url)) return;
      Sounds.play('open');
      App.rommOffer(found);
    });
    if (api.onOsUpdateAvailable) api.onOsUpdateAvailable(async () => {
      if (App.running || App.osUpdating) return;
      Sounds.play('open');
      if (await App.confirm('System-Update verfügbar', 'Eine neue Version von AleGamestation OS ist da – mit der neuesten App und allen Verbesserungen. Jetzt herunterladen? Danach kannst du direkt neu starten.', 'Jetzt aktualisieren')) App.osUpdate(true);
    });
    if (api.onOsProgress) {
      let lastToast = 0;
      api.onOsProgress((p) => {
        // System-Update: Fortschrittsfenster aktualisieren (ohne Toast-Flut)
        if (p.kind === 'update' && App.osUpdating) {
          if (p.line) App.osUpdating.text = p.line;
          if (p.pct != null) App.osUpdating.pct = p.pct;
          App.osUpdateRender();
          return;
        }
        if (p.line && Date.now() - lastToast > 1500) { lastToast = Date.now(); App.toast(p.line, 'info', 2500); }
      });
    }
    let mode = {};
    try { mode = (await api.appMode()) || {}; } catch { mode = {}; }
    App.setupMode = !!mode.setup;
    App.pcMode = !!mode.pc;
    updateModeBadge();
    if (App.setupMode) {
      openSettings('general');
      App.toast('Einrichtungsmodus: Fernseher, Bildschirme und Ton bleiben unverändert', 'info', 6000);
    }
    if (api.onOpenSettings) api.onOpenSettings((sec) => openSettings(sec || 'general'));
    if (api.onAskExit) api.onAskExit(() => App.exitFlow());
    if (api.onBtProgress) api.onBtProgress((st) => {
      const t = btText(st);
      const el = $('#btStatus');
      if (el && t) el.textContent = t;
      else if (t && ['removed', 'paired', 'failed'].includes(st.t)) App.toast(t, st.t === 'failed' ? 'error' : 'info', 4000);
    });
    window.addEventListener('error', (e) => App.log('oberfläche', `JS-Fehler: ${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`, debugContext(), 'error'));
    window.addEventListener('unhandledrejection', (e) => App.log('oberfläche', 'Promise-Fehler: ' + ((e.reason && (e.reason.stack || e.reason.message)) || e.reason), debugContext(), 'error'));
    api.onScrapeProgress(showScrapeProgress);
    api.onMouseMode((on) => {
      Input.configure({ gamepadDisabled: on });
      document.body.classList.toggle('hide-cursor', !on && App.cfg.general.hideCursor);
      App.toast(on ? '🖱 Maus- & Tastatursteuerung aktiv' : '🎮 Controller-Navigation aktiv', 'info', 2000);
    });
    api.onLibraryChanged((lib) => {
      App.library = lib;
      buildTabs();
      if (App.view === 'home' && !App.modalStack.length) {
        const f = { ...App.focus };
        renderHome();
        setFocus(Math.min(f.s, Math.max(0, App.sections.length - 1)), Math.min(f.i, Math.max(0, ((App.sections[f.s] || {}).items || [1]).length - 1)), true);
      }
    });
    api.onPadState((s) => Input.hidState(s));
    try { Input.hidConnected(await api.hidControllers()); } catch { /* ignore */ }
    api.onGamepadConnection((c) => {
      if (c.source === 'hid' && typeof c.count === 'number') {
        Input.hidConnected(c.count);
        $('#padStatus').classList.toggle('on', Input.connected() > 0);
        if (c.connected) Glyphs.setDetected('playstation', c.type === 'dualsense' ? 'DualSense' : 'DualShock 4');
      }
      if (c.connected && c.type && c.source === 'hid' && !Input.connected()) Glyphs.setDetected('playstation', c.type === 'dualsense' ? 'DualSense' : 'DualShock 4');
      if (c.connected && c.source === 'hid') $('#padStatus').classList.add('on');
    });

    // Updates
    App.update = await api.updateState();
    updateBadge();
    let announced = '';
    let announcedAvail = '';
    if (api.onRommProgress) api.onRommProgress((p) => {
      if (p.done || p.error) return; // Abschluss meldet rommDownload selbst
      App.romm.dl[p.id] = p;
      updateRommCard(p.id);
    });
    setTimeout(() => { if (rommOn()) loadRommReco(); }, 1500);
    setInterval(() => { if (rommOn() && !App.running) loadRommReco(); }, 15 * 60000);
    // Im Fenster: obere Leiste verschiebt das Fenster, Fensterknöpfe einblenden
    const applyWindowState = (st) => {
      const windowed = !!st && !st.full;
      document.documentElement.classList.toggle('windowed', windowed);
      $('#winCtl').classList.toggle('hidden', !windowed);
      $('#winMax').innerHTML = st && st.max ? '&#x2750;' : '&#x25A1;';
    };
    if (api.windowState) {
      api.windowState().then(applyWindowState).catch(() => {});
      api.onWindowState(applyWindowState);
      $('#winMin').onclick = () => api.windowControl('min');
      $('#winMax').onclick = () => api.windowControl('max');
      $('#winFull').onclick = () => api.windowControl('full');
      $('#winClose').onclick = () => api.windowControl('close');
    }
    if (api.onFullscreen) api.onFullscreen((on) => App.toast(on ? 'Vollbild an' : 'Vollbild aus – mit F11 wieder an', 'ok', 1800));
    api.onUpdateState((u) => {
      App.update = u;
      updateBadge();
      if (u.status === 'ready' && announced !== u.available) {
        announced = u.available;
        Sounds.play('accept');
        if (App.installWhenReady) { App.installWhenReady = false; App.installUpdate(); return; }
        App.toast(`⬆ Update v${u.available} ist bereit – Menü → „Nach Updates suchen“ oder es wird beim Beenden automatisch installiert.`, 'ok', 9000);
      } else if (u.status === 'available' && announcedAvail !== u.available) {
        announcedAvail = u.available;
        App.toast(`⬆ Version ${u.available} ist verfügbar – Menü → „Nach Updates suchen“`, 'ok', 7000);
      }
      if (App.updateDialogOpen) App.updateDialog(false);
      if (App.view === 'settings') SettingsView.refreshUpdate && SettingsView.refreshUpdate();
    });
    $('#updateBadge').onclick = () => App.updateDialog(false);
    playBootAnimation();
  }

  // ---------- Boot-Animation ----------
  function playBootAnimation() {
    const boot = $('#boot');
    if (App.cfg.general.bootAnimation === false) {
      boot.remove();
      if (App.cfg.general.startupSound !== false) setTimeout(() => Sounds.play('startup'), 300);
      return;
    }
    boot.classList.add('play');
    if (App.cfg.general.startupSound !== false) setTimeout(() => Sounds.play('startup'), 250);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      boot.classList.add('out');
      setTimeout(() => boot.remove(), 600);
    };
    setTimeout(finish, 2300);
    // Mit jeder Taste überspringen
    const skip = () => { finish(); window.removeEventListener('keydown', skip, true); };
    window.addEventListener('keydown', skip, true);
    Input.on(() => finish());
  }

  // ---------- Cover-Download ----------
  App.scrape = async function (opts) {
    try {
      const r = await api.scrape(opts);
      if (!r) return App.toast('Cover-Download läuft bereits', 'info');
      if (!r.total) return App.toast('Alle Spiele haben bereits Cover', 'ok');
      return r;
    } catch (err) {
      App.toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error', 6000);
    }
  };
  let scrapeHide = null;
  function showScrapeProgress(p) {
    const box = $('#scrapeStatus');
    clearTimeout(scrapeHide);
    if (p.total <= 1 && !p.finished) return; // Einzelnes Spiel: nur Toast
    box.classList.remove('hidden');
    $('#scrapeCount').textContent = `${p.done} / ${p.total}`;
    $('#scrapeBar').style.width = (p.total ? (p.done / p.total) * 100 : 0) + '%';
    if (p.finished) {
      box.classList.add('done');
      $('#scrapeCurrent').textContent = (p.cancelled ? 'Abgebrochen – ' : 'Fertig – ') + `${p.found} gefunden, ${p.missing} ohne Treffer` + (p.error ? ` · ${p.error}` : '');
      if (p.total > 1) Sounds.play('accept');
      scrapeHide = setTimeout(() => { box.classList.add('hidden'); box.classList.remove('done'); }, 7000);
    } else {
      box.classList.remove('done');
      $('#scrapeCurrent').textContent = p.current || '';
    }
  }

  // ---------- Update-Fenster ----------
  function updateBadge() {
    const u = App.update || {};
    const show = ['available', 'downloading', 'ready'].includes(u.status);
    const b = $('#updateBadge');
    b.classList.toggle('hidden', !show);
    b.innerHTML = u.status === 'downloading' ? `${Icons.svg('download')} ${u.progress || 0} %` : u.status === 'ready' ? `${Icons.svg('update')} Update bereit` : `${Icons.svg('update')} v${esc(u.available || '')}`;
  }

  function notesHtml(notes) {
    if (!notes) return '';
    const lines = notes.split('\n').filter((l) => l.trim());
    const items = lines.map((l) => {
      const m = l.match(/^\s*[-*•]\s+(.*)$/);
      return m ? `<li>${esc(m[1])}</li>` : `<li class="plain">${esc(l)}</li>`;
    }).join('');
    return `<div class="update-notes"><b>Was ist neu</b><ul>${items}</ul></div>`;
  }

  /** @param {boolean} check sofort bei GitHub nachsehen */
  App.updateDialog = function (check) {
    const u = App.update || {};
    const items = [];
    const close = () => { App.updateDialogOpen = false; App.closeMenu(); };
    if (u.status === 'checking') items.push({ type: 'info', label: 'Status', value: 'Frage GitHub nach der neuesten Version …' });
    if (u.status === 'latest') items.push({ type: 'info', label: 'Status', value: 'Du hast die neueste Version' });
    if (u.status === 'error') items.push({ type: 'info', label: 'Fehler', value: u.error || 'Unbekannt' });
    if (u.status === 'available' && u.canInstall) {
      items.push({ label: `Herunterladen & installieren`, icon: 'download', hint: `v${u.available}`, action: async () => { App.installWhenReady = true; await api.downloadUpdate(); } });
    }
    if (u.status === 'available' && !u.canInstall) {
      items.push({ label: 'Installer herunterladen', icon: 'download', hint: 'öffnet den Browser', action: () => api.openUpdatePage(u.installerUrl || u.releaseUrl) });
    }
    if (u.status === 'downloading') items.push({ label: 'Im Hintergrund weiterladen', icon: 'download', hint: `${u.progress || 0} %`, action: close });
    if (u.status === 'ready') {
      items.push({ label: 'Jetzt installieren & neu starten', icon: 'update', action: () => { close(); App.installUpdate(); } });
      items.push({ label: 'Beim nächsten Beenden installieren', icon: 'clock', action: close });
    }
    if (['latest', 'error', 'idle', 'dev', 'unsupported'].includes(u.status)) items.push({ label: 'Erneut suchen', icon: 'refresh', action: () => api.checkUpdate() });
    items.push({ label: 'Release-Seite auf GitHub öffnen', icon: 'external', action: () => api.openUpdatePage(u.releaseUrl) });
    if (!['downloading', 'ready'].includes(u.status)) items.push({ label: 'Schließen', icon: 'x', action: close });

    const progress = u.status === 'downloading' ? `<div class="progress update-progress"><div style="width:${u.progress || 0}%"></div></div>` : '';
    const versions = `<div class="update-versions"><div><small>Installiert</small><b>v${esc(u.version || '?')}</b></div><span>→</span><div><small>Neueste</small><b>${u.available ? 'v' + esc(u.available) : u.status === 'latest' ? 'v' + esc(u.version) : '…'}</b></div></div>`;
    const text = versions + progress + (u.available || u.status === 'latest' ? notesHtml(u.notes) : '');
    const top = App.modalStack[App.modalStack.length - 1];
    if (App.updateDialogOpen && top && top.className === 'update-dialog') {
      // Offenes Fenster aktualisieren, Fokus behalten
      const focusLabel = top.items[top.focus] && top.items[top.focus].label;
      top.text = text;
      top.items = items;
      const fi = items.findIndex((x) => x.label === focusLabel);
      top.focus = fi >= 0 ? fi : Math.max(0, items.findIndex((x) => x.type !== 'info'));
      renderModal();
    } else {
      App.updateDialogOpen = true;
      App.menu({ title: 'Software-Update', text, items, className: 'update-dialog', onClose: () => { App.updateDialogOpen = false; } });
      const m = App.modalStack[App.modalStack.length - 1];
      m.focus = Math.max(0, items.findIndex((x) => x.type !== 'info'));
      renderModal();
    }
    if (check) api.checkUpdate();
  };

  App.installUpdate = async function () {
    if (App.running) return App.toast('Bitte zuerst das Spiel beenden.', 'error');
    App.toast('Update wird installiert – AleGamestation startet gleich neu …', 'ok', 10000);
    Sounds.play('launch');
    setTimeout(() => api.installUpdate(), 900);
  };
  init();
})();
