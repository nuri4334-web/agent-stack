// The three buttons of the local status pages. Nothing is exposed to any other page.
const { contextBridge, ipcRenderer } = require('electron');

if (window.location.protocol === 'file:' && window.location.pathname.endsWith('/status/status.html')) {
  contextBridge.exposeInMainWorld('agentStack', {
    retry: () => ipcRenderer.send('status:retry'),
    openLog: () => ipcRenderer.send('status:open-log'),
    exit: () => ipcRenderer.send('status:exit'),
  });
}
