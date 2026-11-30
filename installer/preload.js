'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('inst', {
  info: () => ipcRenderer.invoke('info'),
  releases: () => ipcRenderer.invoke('releases'),
  disks: () => ipcRenderer.invoke('disks'),
  run: (opts) => ipcRenderer.invoke('run', opts),
  cancel: () => ipcRenderer.invoke('cancel'),
  pickLocal: () => ipcRenderer.invoke('pickLocal'),
  clean: () => ipcRenderer.invoke('clean'),
  confirm: (o) => ipcRenderer.invoke('confirm', o),
  openUrl: (u) => ipcRenderer.invoke('openUrl', u),
  onProgress: (fn) => ipcRenderer.on('progress', (_e, p) => fn(p))
});
