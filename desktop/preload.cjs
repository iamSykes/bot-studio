const { contextBridge, ipcRenderer } = require('electron');
const on = (channel) => (f) => { const g = (_e, v) => f(v); ipcRenderer.on(channel, g); return () => ipcRenderer.removeListener(channel, g); };
const arg = process.argv.find((a) => a.startsWith('--studio-version='));
contextBridge.exposeInMainWorld('studio', {
  version: arg ? arg.split('=')[1] : '',
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  prefs: () => ipcRenderer.invoke('prefs'),
  setPrefs: (p) => ipcRenderer.invoke('setPrefs', p),
  updateState: () => ipcRenderer.invoke('updateState'),
  checkForUpdate: () => ipcRenderer.invoke('checkForUpdate'),
  installUpdate: () => ipcRenderer.invoke('installUpdate'),
  onUpdate: on('update'),
  onGo: on('go'),
});
