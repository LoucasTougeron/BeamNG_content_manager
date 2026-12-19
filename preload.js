const { contextBridge, ipcRenderer, webUtils } = require('electron');

const api = { pathOf: (file) => webUtils.getPathForFile(file) };
for (const c of ['list', 'install', 'toggle', 'remove', 'pick', 'chooseDir', 'openDir', 'play']) {
  api[c] = (...args) => ipcRenderer.invoke(c, ...args);
}
contextBridge.exposeInMainWorld('api', api);
