const { contextBridge, ipcRenderer } = require('electron');
/* window.LBUpdate for electron/update.html */
contextBridge.exposeInMainWorld('LBUpdate', {
  info: () => ipcRenderer.sendSync('update:get-info'),
  start: () => ipcRenderer.send('update:start'),
  download: () => ipcRenderer.send('update:download'),
  later: () => ipcRenderer.send('update:later'),
  quit: () => ipcRenderer.send('update:quit'),
  onState: cb => ipcRenderer.on('update:state', (_e, s) => cb(s)),
  onInfo: cb => ipcRenderer.on('update:info', (_e, s) => cb(s))
});
