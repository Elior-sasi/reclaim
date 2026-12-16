const { contextBridge, ipcRenderer } = require('electron');
const on = ch => cb => ipcRenderer.on(ch, (_e, v) => cb(v));
contextBridge.exposeInMainWorld('rc', {
  state: () => ipcRenderer.invoke('state'),
  scan: () => ipcRenderer.invoke('scan'),
  clean: ids => ipcRenderer.invoke('clean', ids),
  settings: patch => ipcRenderer.invoke('settings', patch),
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  reveal: p => ipcRenderer.invoke('reveal', p),
  testPush: () => ipcRenderer.invoke('testPush'),
  newTopic: () => ipcRenderer.invoke('newTopic'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onScanDone: on('scan:done'), onScanBusy: on('scan:busy'), onScanError: on('scan:error'),
  onCleanBusy: on('clean:busy'), onCleanProgress: on('clean:progress'), onDisk: on('disk'), onUpdate: on('update-ready'),
});
