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
  deepStart: () => ipcRenderer.invoke('deep:start'),
  deepCancel: () => ipcRenderer.invoke('deep:cancel'),
  mapGet: () => ipcRenderer.invoke('map:get'),
  mapDir: p => ipcRenderer.invoke('map:dir', p),
  open: p => ipcRenderer.invoke('open', p),
  lockedReboot: () => ipcRenderer.invoke('locked:reboot'),
  onScanDone: on('scan:done'), onScanBusy: on('scan:busy'), onScanError: on('scan:error'),
  onCleanBusy: on('clean:busy'), onCleanProgress: on('clean:progress'), onDisk: on('disk'), onUpdate: on('update-ready'),
  onDeepBusy: on('deep:busy'), onDeepProgress: on('deep:progress'), onDeepDone: on('deep:done'),
});
