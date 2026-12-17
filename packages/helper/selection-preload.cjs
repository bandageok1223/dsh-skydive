const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dshSkydive', {
  selection: {
    search() {
      ipcRenderer.send('skydive:selection-action', { action: 'search' })
    },
    translate() {
      ipcRenderer.send('skydive:selection-action', { action: 'translate' })
    },
    sendToAgent() {
      ipcRenderer.send('skydive:selection-action', { action: 'send' })
    },
    setLanguage(language) {
      ipcRenderer.send('skydive:selection-action', { action: 'language', language })
    },
    setContentSize(size) {
      return ipcRenderer.invoke('skydive:selection-size', size)
    },
    onState(callback) {
      ipcRenderer.on('skydive:selection-state', (_event, state) => callback(state))
    },
    onAppearance(callback) {
      ipcRenderer.on('skydive:appearance', (_event, appearance) => callback(appearance))
    },
  },
})
