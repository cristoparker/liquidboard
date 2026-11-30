const { contextBridge, ipcRenderer } = require('electron');
/* Exposed to the page as window.WB_NATIVE (index.html already knows how to use it). */
contextBridge.exposeInMainWorld('WB_NATIVE', {
  platform: process.platform,
  store: {
    get: k => ipcRenderer.sendSync('store:get', k),
    set: (k, v) => ipcRenderer.sendSync('store:set', k, v),
    remove: k => ipcRenderer.sendSync('store:remove', k)
  },
  setChrome: dark => ipcRenderer.send('chrome-dark', !!dark),
  openApp: name => ipcRenderer.invoke('open-app', String(name))
});
