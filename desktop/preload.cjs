// Minimal preload script for Electron contextIsolation
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopApp', {
  platform: process.platform,
  isElectron: true,
  schoolWebsite: {
    read: (request) => ipcRenderer.invoke('school:read', request),
    cancel: (request) => ipcRenderer.send('school:cancel', request),
  },
  setAppIcon: (iconId) => ipcRenderer.send('app:set-icon', String(iconId || 'porcelain')),
  openCampusPortal: (url) => ipcRenderer.invoke('portal:open-and-extract', String(url || '')),
});
