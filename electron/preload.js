const { contextBridge, ipcRenderer } = require('electron');
const info = ipcRenderer.sendSync('app:info') || {};
/* Exposed to the page as window.WB_NATIVE (index.html + cloud.js know how to use it). */
contextBridge.exposeInMainWorld('WB_NATIVE', {
  platform: process.platform,
  version: info.version || '',
  apiBase: info.apiBase || '',
  store: {
    get: k => ipcRenderer.sendSync('store:get', k),
    set: (k, v) => ipcRenderer.sendSync('store:set', k, v),
    remove: k => ipcRenderer.sendSync('store:remove', k)
  },
  auth: {
    getToken: () => ipcRenderer.sendSync('auth:get'),
    setToken: t => ipcRenderer.sendSync('auth:set', String(t || '')),
    clearToken: () => ipcRenderer.sendSync('auth:clear')
  },
  setChrome: dark => ipcRenderer.send('chrome-dark', !!dark),
  openApp: name => ipcRenderer.invoke('open-app', String(name)),
  openExternal: url => ipcRenderer.send('open-external', String(url)),
  updateRequired: () => ipcRenderer.send('update:required')
});
