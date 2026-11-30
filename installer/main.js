'use strict';
/**
 * AleGamestation Universal-Installer (Windows): holt bei jedem Start alle Versionen von GitHub und installiert
 *  - die Windows-App (Desktop-Version),
 *  - AleGamestation OS als USB-Stick zum Mitnehmen,
 *  - oder einen Installations-Stick für AleGamestation OS auf einer Festplatte.
 * Teilt sich Laden/Prüfen/Schreiben mit der App (src/main/os-stick.js).
 */
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const { OsStick } = require('../src/main/os-stick');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null;
// AGS_GITHUB_API: nur für Tests (nachgebauter GitHub-Server)
const stick = new OsStick({ github: process.env.AGS_GITHUB_API || undefined });
stick.on('progress', (p) => { if (win && !win.isDestroyed()) win.webContents.send('progress', p); });

const errMsg = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

ipcMain.handle('releases', async () => {
  try { return { ok: true, releases: await stick.releases() }; } catch (e) { return { ok: false, error: errMsg(e) }; }
});
// AGS_FAKE_DISK: nur für Tests – eine Datei spielt den USB-Stick
const FAKE = process.env.AGS_FAKE_DISK || '';
ipcMain.handle('disks', async () => {
  if (FAKE) return { ok: true, disks: [{ index: 99, name: 'Test-Stick', size: 64e9, letters: 'E:' }] };
  try { return { ok: true, disks: await stick.disks() }; } catch (e) { return { ok: false, error: errMsg(e) }; }
});
ipcMain.handle('run', async (_e, opts) => {
  try { return { ok: true, result: await stick.run(FAKE ? { ...opts, target: FAKE } : opts) }; } catch (e) { return { ok: false, error: errMsg(e) }; }
});
ipcMain.handle('pickLocal', async () => {
  const r = process.env.AGS_FAKE_LOCAL ? { canceled: false, filePaths: [process.env.AGS_FAKE_LOCAL] } : await dialog.showOpenDialog(win, {
    title: 'Vorhandenes Abbild wählen', properties: ['openFile'],
    filters: [
      { name: 'AleGamestation-Abbilder', extensions: ['gz', 'img', 'iso', 'raw', 'part00', 'part01', 'part02', 'part03', 'part04', 'part05'] },
      { name: 'Alle Dateien', extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  try { return { ok: true, image: stick.localImage(r.filePaths[0]), file: r.filePaths[0] }; } catch (e) { return { ok: false, error: errMsg(e) }; }
});
ipcMain.handle('cancel', () => stick.cancel());
ipcMain.handle('clean', () => { try { stick.clean(); return true; } catch { return false; } });
ipcMain.handle('confirm', async (_e, { title, text, ok }) => {
  if (FAKE) return true;
  const r = await dialog.showMessageBox(win, { type: 'warning', title, message: title, detail: text, buttons: [ok || 'OK', 'Abbrechen'], defaultId: 1, cancelId: 1, noLink: true });
  return r.response === 0;
});
ipcMain.handle('openUrl', (_e, url) => { if (/^https:\/\/github\.com\//.test(url)) shell.openExternal(url); });
ipcMain.handle('info', () => ({ version: app.getVersion(), platform: process.platform }));

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 980, height: 760, minWidth: 760, minHeight: 600, backgroundColor: '#07070c', title: 'AleGamestation Installer',
    icon: path.join(__dirname, '..', 'build', 'icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.removeMenu();
  win.on('close', (e) => {
    if (!stick.busy) return;
    const r = dialog.showMessageBoxSync(win, { type: 'warning', title: 'Noch nicht fertig', message: 'Es läuft noch ein Vorgang.', detail: 'Wird jetzt abgebrochen, ist ein Stick unvollständig und muss neu geschrieben werden. Ein Download geht beim nächsten Mal dort weiter.', buttons: ['Abbrechen und beenden', 'Weiterlaufen lassen'], defaultId: 1, cancelId: 1, noLink: true });
    if (r === 1) e.preventDefault(); else stick.cancel();
  });
  win.loadFile(path.join(__dirname, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
