'use strict';
/* global inst */
const $ = (s) => document.querySelector(s);
const st = { releases: [], version: '', kind: '', variant: 'amd', disks: [], disk: null, busy: false, source: 'github', local: null };
const USB_MIN = 24 * 1024 ** 3;
const GB = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1).replace('.', ',') + ' GB' : Math.round(b / 1e6) + ' MB');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mins = (s) => (s == null ? '' : s < 90 ? `noch ca. ${Math.max(1, Math.round(s))} s` : `noch ca. ${Math.round(s / 60)} Min.`);

function show(view) {
  for (const v of ['viewLoading', 'viewChoose', 'viewProgress', 'viewDone']) $('#' + v).classList.toggle('hidden', v !== view);
}
const rel = () => st.releases.find((r) => r.version === st.version);
/** Sticks: Release mit Abbild – die gewählte Version oder (wenn sie keins hat) die neueste ältere mit Abbild.
 *  ISO und USB-Abbild werden nur bei Änderungen neu gebaut; das System darauf aktualisiert sich danach selbst. */
const stickRel = (k) => {
  const i = st.releases.findIndex((r) => r.version === st.version);
  return st.releases.slice(Math.max(0, i)).find((r) => Object.keys(r[k] || {}).length) || null;
};
const item = () => {
  const r = rel(); if (!r || !st.kind) return null;
  if (st.kind === 'win') return r.win;
  const sr = stickRel(st.kind);
  return sr ? (sr[st.kind] || {})[st.variant] || null : null;
};

async function loadReleases() {
  show('viewLoading');
  $('#loadText').textContent = 'Frage bei GitHub nach den neuesten Versionen …';
  const r = await inst.releases();
  if (!r.ok) {
    $('#loadText').innerHTML = `<span class="err">${esc(r.error)}</span><br><br><button id="retry" class="primary">Nochmal versuchen</button>`;
    $('#retry').onclick = loadReleases;
    return;
  }
  st.releases = r.releases;
  if (!st.releases.length) { $('#loadText').textContent = 'Keine Versionen gefunden.'; return; }
  const keep = st.releases.some((x) => x.version === st.version) ? st.version : st.releases[0].version;
  $('#version').innerHTML = st.releases.map((x, i) => `<option value="${esc(x.version)}">Version ${esc(x.version)}${i === 0 ? ' (neueste)' : ''}${x.date ? ' · ' + new Date(x.date).toLocaleDateString('de-DE') : ''}</option>`).join('');
  $('#version').value = keep;
  st.version = keep;
  show('viewChoose');
  render();
}

async function loadDisks() {
  $('#disks').innerHTML = '<div class="empty">Suche USB-Sticks …</div>';
  const r = await inst.disks();
  st.disks = r.ok ? r.disks : [];
  if (st.disk && !st.disks.some((d) => d.index === st.disk.index && d.size === st.disk.size)) st.disk = null;
  $('#disks').innerHTML = r.ok ? '' : `<div class="empty err">${esc(r.error)}</div>`;
  render();
}

function render() {
  const r = rel();
  // Karten: was gibt es in dieser Version?
  for (const c of document.querySelectorAll('.card')) {
    const k = c.dataset.kind;
    const sr = k === 'win' ? r : stickRel(k);
    const has = r && (k === 'win' ? !!r.win : !!sr);
    c.disabled = !has && k === 'win'; // Sticks gehen auch ohne Download (vorhandene Datei)
    c.classList.toggle('sel', st.kind === k && !c.disabled);
    let note = '';
    if (!has) note = k === 'win' ? 'In dieser Version nicht verfügbar' : 'Nicht in dieser Version – nur mit vorhandener Datei';
    else if (k === 'win') note = GB(r.win.size) + ' Download';
    else note = Object.values(sr[k]).map((x) => GB(x.size)).filter((v, i, a) => a.indexOf(v) === i)[0] + ' Download' + (sr.version !== r.version ? ` · ${r.version} hat kein eigenes Abbild – nimmt das von ${sr.version}, danach automatisch auf dem neuesten Stand` : '');
    c.querySelector('.note').textContent = note;
  }
  if (st.kind === 'win' && !(r && r.win)) st.kind = '';
  const srk = st.kind && st.kind !== 'win' ? stickRel(st.kind) : null;
  const remote = !!(r && srk);
  // Kein Abbild auf GitHub → automatisch „Vorhandene Datei“; wieder zurück, sobald eins da ist (außer selbst gewählt)
  if ((st.kind === 'usb' || st.kind === 'iso') && !remote) { if (st.source !== 'local') { st.source = 'local'; st.sourceAuto = true; } } else if (remote && st.sourceAuto) { st.source = 'github'; st.sourceAuto = false; }
  const stickKind = st.kind === 'usb' || st.kind === 'iso';
  $('#stickOpts').classList.toggle('hidden', !stickKind);
  if (stickKind) {
    for (const b of document.querySelectorAll('#sources button')) { b.classList.toggle('sel', st.source === b.dataset.source); if (b.dataset.source === 'github') b.disabled = !remote; }
    $('#localInfo').textContent = st.local ? `${st.local.name} · ${GB(st.local.size)}${st.local.sha256File ? ' · mit Prüfsumme' : ''}` : '.img.gz, Teile (.part00 …), .img oder .iso';
    $('#variantBox').classList.toggle('hidden', st.source === 'local');
    for (const b of document.querySelectorAll('#variants button')) {
      const ok = !!(srk && (srk[st.kind] || {})[b.dataset.variant]);
      b.disabled = !ok;
      b.classList.toggle('sel', st.variant === b.dataset.variant && ok);
    }
    if (remote && !(srk[st.kind] || {})[st.variant]) st.variant = Object.keys(srk[st.kind])[0];
    const min = st.kind === 'usb' ? USB_MIN : (item() ? item().size : 0);
    if (!st.disks.length) {
      if (!/Suche|err/.test($('#disks').innerHTML) || !$('#disks').innerHTML) $('#disks').innerHTML = '<div class="empty">Kein USB-Stick gefunden. Stick einstecken und „Sticks neu suchen“ klicken.</div>';
    } else {
      $('#disks').innerHTML = st.disks.map((d) => {
        const small = d.size < min;
        return `<button class="disk${small ? ' small' : ''}${st.disk && st.disk.index === d.index ? ' sel' : ''}" data-index="${d.index}" ${small ? 'disabled' : ''}>
          <span><b>${esc(d.name)}</b> <span class="meta">${d.letters ? '· ' + esc(d.letters) : ''}</span></span>
          <span class="meta">${GB(d.size)}${small ? ' · zu klein' : ''}</span></button>`;
      }).join('');
      for (const b of document.querySelectorAll('.disk')) b.onclick = () => { st.disk = st.disks.find((d) => d.index === Number(b.dataset.index)); render(); };
    }
  }
  // Zusammenfassung + Knopf
  const it = item();
  let sum = '';
  let ready = false;
  if (st.kind === 'win' && it) {
    sum = `Lädt <b>${esc(it.name)}</b> (${GB(it.size)}) und startet die Installation.`;
    ready = true;
  } else if (stickKind && st.source === 'local') {
    const what = st.kind === 'usb' ? 'USB-Stick zum Mitnehmen' : 'Installations-Stick';
    if (!st.local) sum = `<b>${what}</b> · aus vorhandener Datei – bitte oben „Vorhandene Datei …“ wählen.`;
    else {
      sum = `<b>${what}</b> · aus <b>${esc(st.local.name)}</b>${st.local.files.length > 1 ? ` (${st.local.files.length} Teile)` : ''} · ${GB(st.local.size)} · kein Download`;
      sum += st.local.sha256File ? '<br>Wird vorher mit der Prüfsumme geprüft.' : '<br>Keine Prüfsummen-Datei daneben – wird ohne Prüfung geschrieben.';
      if (st.disk) { sum += `<br>Ziel: <b>${esc(st.disk.name)}</b> (${GB(st.disk.size)}) – <span class="err">alles darauf wird gelöscht</span>`; ready = true; } else sum += '<br>Bitte einen USB-Stick auswählen.';
    }
  } else if (stickKind && it) {
    const what = st.kind === 'usb' ? 'USB-Stick zum Mitnehmen' : 'Installations-Stick';
    sum = `<b>${what}</b> · ${st.variant === 'nvidia' ? 'NVIDIA' : 'AMD / Intel'} · Version ${esc(it.version)} · Download ${GB(it.size)}`;
    if (st.kind === 'usb') sum += '<br>Die Teile werden automatisch zusammengesetzt, entpackt und direkt auf den Stick geschrieben.';
    if (st.disk) { sum += `<br>Ziel: <b>${esc(st.disk.name)}</b> (${GB(st.disk.size)}) – <span class="err">alles darauf wird gelöscht</span>`; ready = true; } else sum += '<br>Bitte einen USB-Stick auswählen.';
  } else sum = 'Wähle oben aus, was du installieren möchtest.';
  $('#summary').innerHTML = sum;
  $('#go').disabled = !ready;
  $('#go').textContent = st.kind === 'win' ? 'Herunterladen & installieren' : stickKind ? 'Auf den Stick schreiben' : 'Weiter';
}

async function go() {
  const local = (st.kind === 'usb' || st.kind === 'iso') && st.source === 'local';
  const it = item();
  if (!it && !(local && st.local)) return;
  if (st.kind !== 'win') {
    const ok = await inst.confirm({
      title: 'Stick wirklich überschreiben?',
      text: `Alles auf „${st.disk.name}“ (${GB(st.disk.size)}${st.disk.letters ? ', ' + st.disk.letters : ''}) wird gelöscht.\n\nGleich fragt Windows nach Administratorrechten – die braucht das Schreiben auf den Stick.`,
      ok: 'Überschreiben'
    });
    if (!ok) return;
  }
  st.busy = true;
  show('viewProgress');
  $('#progTitle').textContent = st.kind === 'win' ? 'AleGamestation für Windows' : st.kind === 'usb' ? 'USB-Stick zum Mitnehmen wird erstellt' : 'Installations-Stick wird erstellt';
  $('#progHint').textContent = st.kind === 'win' ? '' : 'Windows meldet zwischendurch evtl. „Datenträger muss formatiert werden“ – einfach mit Abbrechen schließen, nicht formatieren.';
  setProgress({ phase: 'download', text: 'Starte …' });
  const r = await inst.run({ kind: st.kind, variant: st.variant, version: it && st.kind !== 'win' ? it.version : st.version, disk: st.disk ? { index: st.disk.index, size: st.disk.size } : null, localFile: local ? st.localFile : '' });
  st.busy = false;
  done(r);
}

function setProgress(p) {
  const bar = $('#progBar');
  $('.bar').classList.toggle('busy', p.pct == null);
  if (p.pct != null) bar.style.width = p.pct + '%';
  let t = p.text || '';
  if (p.phase === 'download') t = `Lade herunter: ${p.total ? `${GB(p.received)} von ${GB(p.total)} (${p.pct} %)` : '…'}${p.eta ? ' – ' + mins(p.eta) : ''}`;
  if (p.phase === 'verify') t = `Prüfe den Download … ${p.pct != null ? p.pct + ' %' : ''}`;
  if (p.phase === 'write') t = `Schreibe auf den Stick: ${p.pct} %${p.written ? ` (${GB(p.written)} geschrieben)` : ''}${p.eta ? ' – ' + mins(p.eta) : ''}`;
  $('#progText').textContent = t;
  $('#cancel').classList.toggle('hidden', p.phase === 'sync' || p.phase === 'install');
}

function done(r) {
  show('viewDone');
  $('#clean').classList.add('hidden');
  if (!r.ok) {
    $('#doneTitle').innerHTML = '<span class="err">Das hat nicht geklappt</span>';
    $('#doneText').innerHTML = `<p>${esc(r.error)}</p><p class="hint">Ein angefangener Download geht beim nächsten Versuch dort weiter.<br>
      Ausführliches Protokoll (zum Mitschicken): <b style="user-select:all">%TEMP%\\AleGamestation-Installer-Protokoll.txt</b></p>`;
    return;
  }
  const res = r.result;
  if (res.kind === 'win') {
    $('#doneTitle').textContent = '✔ Der Windows-Installer wurde gestartet';
    $('#doneText').innerHTML = `<p>Folge dem Fenster „AleGamestation Setup“ (Version ${esc(res.version)}). Danach findest du AleGamestation im Startmenü und auf dem Desktop.</p>`;
  } else if (res.kind === 'usb') {
    $('#doneTitle').textContent = '✔ Dein AleGamestation-USB-Stick ist fertig';
    $('#doneText').innerHTML = `<ol>
      <li>Stick an den PC stecken, an dem du spielen willst.</li>
      <li>Im BIOS <b>Secure Boot ausschalten</b> und vom Stick starten (Boot-Menü meist F12, F11, F8 oder Esc).</li>
      <li>Der erste Start dauert länger (der Stick richtet sich ein und startet evtl. einmal neu).</li>
      <li>Benutzer: <b>spieler</b>, Passwort: <b>alegamestation</b> (wird automatisch angemeldet).</li></ol>`;
  } else {
    $('#doneTitle').textContent = '✔ Dein Installations-Stick ist fertig';
    $('#doneText').innerHTML = `<ol>
      <li>Den Ziel-PC per LAN-Kabel ans Internet anschließen und vom Stick starten (Secure Boot aus).</li>
      <li>Im Installer die Festplatte wählen, einen Benutzer anlegen, „Installation beginnen“.</li>
      <li>AleGamestation OS wird dabei aus dem Internet geladen (ca. 8 GB).</li></ol>`;
  }
  if (res.cacheSize && !res.local) {
    $('#clean').textContent = `Heruntergeladene Dateien löschen (${GB(res.cacheSize)})`;
    $('#clean').classList.remove('hidden');
  }
}

$('#version').onchange = () => { st.version = $('#version').value; render(); };
$('#reload').onclick = loadReleases;
for (const c of document.querySelectorAll('.card')) c.onclick = () => {
  st.kind = c.dataset.kind;
  if ((st.kind === 'usb' || st.kind === 'iso') && !st.disks.length) loadDisks(); else render();
};
for (const b of document.querySelectorAll('#sources button')) b.onclick = async () => {
  st.sourceAuto = false;
  if (b.dataset.source === 'local') {
    const r = await inst.pickLocal();
    if (r.canceled) return;
    if (!r.ok) { alert(r.error); return; }
    st.local = r.image; st.localFile = r.file; st.source = 'local';
    if (r.image.kind && r.image.kind !== st.kind) st.kind = r.image.kind; // ISO gewählt → Installations-Stick
  } else st.source = 'github';
  render();
};
for (const b of document.querySelectorAll('#variants button')) b.onclick = () => { st.variant = b.dataset.variant; render(); };
$('#refreshDisks').onclick = loadDisks;
$('#go').onclick = go;
$('#cancel').onclick = () => { inst.cancel(); $('#progText').textContent = 'Breche ab …'; };
$('#again').onclick = () => { show('viewChoose'); loadDisks(); };
$('#clean').onclick = async () => { await inst.clean(); $('#clean').classList.add('hidden'); };
inst.onProgress(setProgress);
inst.info().then((i) => { if (i && i.version) $('#instVer').textContent = `· Installer ${i.version}`; }).catch(() => {});
loadReleases();
