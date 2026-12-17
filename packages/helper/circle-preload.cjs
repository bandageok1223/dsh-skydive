const { contextBridge, ipcRenderer } = require('electron')

// Circle-to-Ask overlay bridge. All channels use the `skydive:` namespace.
// The page can only report its own drawing state; the helper main process owns
// the window, converts DIP → physical pixels and writes the lasso-action.
contextBridge.exposeInMainWorld('dshSkydiveCircle', {
  complete(payload) {
    const record = payload !== null && typeof payload === 'object' ? payload : {}
    const rect = record.rect !== null && typeof record.rect === 'object' ? record.rect : undefined
    const points = Array.isArray(record.points) ? record.points.slice(0, 8192) : undefined
    // 0.9.2: final outline (overlay-local DIP vertices) + snapped shape id.
    const polygon = Array.isArray(record.polygon)
      ? record.polygon.slice(0, 4096).map((point) => (point !== null && typeof point === 'object' ? { x: point.x, y: point.y } : point))
      : undefined
    const shape = record.shape === 'free' || record.shape === 'ellipse' || record.shape === 'rect' ? record.shape : undefined
    ipcRenderer.send('skydive:circle-complete', {
      ...(rect === undefined ? {} : {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      }),
      ...(points === undefined ? {} : { points }),
      ...(polygon === undefined ? {} : { polygon }),
      ...(shape === undefined ? {} : { shape }),
    })
  },
  cancel() {
    ipcRenderer.send('skydive:circle-cancel')
  },
  hide() {
    ipcRenderer.send('skydive:circle-hide')
  },
  phase(value) {
    if (value === 'idle' || value === 'drawing' || value === 'adjust' || value === 'confirming') {
      ipcRenderer.send('skydive:circle-phase', value)
    }
  },
  onArm(callback) {
    ipcRenderer.on('skydive:circle-arm', (_event, payload) => callback(payload))
  },
  onDisarm(callback) {
    ipcRenderer.on('skydive:circle-disarm', () => callback())
  },
  onCommit(callback) {
    ipcRenderer.on('skydive:circle-commit', (_event, payload) => callback(payload))
  },
  onAppearance(callback) {
    ipcRenderer.on('skydive:circle-appearance', (_event, payload) => callback(payload))
  },
})
