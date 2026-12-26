// Minimal preload script for Electron contextIsolation
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopApp', {
  platform: process.platform,
  isElectron: true,
  setAppIcon: (iconId) => ipcRenderer.send('app:set-icon', String(iconId || 'porcelain')),
  openCampusPortal: (url) => ipcRenderer.invoke('portal:open-and-extract', String(url || '')),
});
