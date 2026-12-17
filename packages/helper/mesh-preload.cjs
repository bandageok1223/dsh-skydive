const { contextBridge, ipcRenderer } = require('electron')

// The Mesh window is a separate renderer. It only sees these calls: the main process
// validates every path against the host's `/.dsh-skydive/mesh/*` surface and adds the
// helper token itself, so no credential enters this page.
contextBridge.exposeInMainWorld('dshMesh', {
  request(method, path, body) {
    return ipcRenderer.invoke('skydive:mesh-request', { method, path, body })
  },
  openSettings() {
    ipcRenderer.send('skydive:mesh-open-settings')
  },
  openExternal(url) {
    ipcRenderer.send('skydive:open-external', url)
  },
  copy(text) {
    ipcRenderer.send('skydive:copy', text)
  },
  onAppearance(callback) {
    ipcRenderer.on('mesh:appearance', (_event, appearance) => callback(appearance))
  },
  onOpenSession(callback) {
    ipcRenderer.on('mesh:open-session', (_event, target) => callback(target))
  },
})