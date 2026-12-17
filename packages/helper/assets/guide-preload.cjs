const { contextBridge, ipcRenderer } = require('electron')

// Guide annotation layer: main process forwards host `annotation` messages here.
contextBridge.exposeInMainWorld('skydiveGuide', {
  onAnnotation(callback) {
    ipcRenderer.on('guide:annotation', (_event, payload) => callback(payload))
  },
  onClear(callback) {
    ipcRenderer.on('guide:clear', () => callback())
  },
})
