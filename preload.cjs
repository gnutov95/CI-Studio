const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('ciDesktop', {
  openHttpGitlab: (url, host) => ipcRenderer.invoke('ci:open-http-gitlab', url, host),
  openProject: () => ipcRenderer.invoke('ci:open-project'),
  save: (yaml, filename) => ipcRenderer.invoke('ci:save', yaml, filename),
  downloadArtifact: (url, headers, filename) => ipcRenderer.invoke('ci:download-artifact', url, headers, filename),
  request: (url, options) => ipcRenderer.invoke('ci:fetch', url, options),
});
