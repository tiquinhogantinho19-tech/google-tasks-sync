const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('portalToolbar', {
  navigate: (url) => ipcRenderer.send('portal:toolbar-action', { type: 'go', url }),
  back: () => ipcRenderer.send('portal:toolbar-action', { type: 'back' }),
  forward: () => ipcRenderer.send('portal:toolbar-action', { type: 'forward' }),
  reload: () => ipcRenderer.send('portal:toolbar-action', { type: 'reload' }),
  clearSession: () => ipcRenderer.send('portal:toolbar-action', { type: 'clear-session' }),
  toggleAutoExtract: () => ipcRenderer.send('portal:toolbar-action', { type: 'toggle-auto' }),
  extract: () => ipcRenderer.send('portal:toolbar-action', { type: 'extract' }),
  cancel: () => ipcRenderer.send('portal:toolbar-action', { type: 'cancel' }),
  onState: (cb) => {
    const handler = (_event, state) => cb(state);
    ipcRenderer.on('portal:state', handler);
    return () => ipcRenderer.removeListener('portal:state', handler);
  },
});
