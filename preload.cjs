const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('ciDesktop', {
  openProject: () => ipcRenderer.invoke('ci:open-project'),
  save: (yaml, filename) => ipcRenderer.invoke('ci:save', yaml, filename),
  request: (url, options) => ipcRenderer.invoke('ci:fetch', url, options),
});
