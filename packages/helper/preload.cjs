const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dshSkydive', {
  // Visible interactive chrome rectangles (window-relative DIP) for the main-process
  // cursor poll. `hold` keeps the window interactive while a pointer gesture is captured.
  setHitRegions(regions, hold) {
    ipcRenderer.send('skydive:hit-regions', Array.isArray(regions) ? regions : [], hold === true)
  },
  // Drag signals only: the main process reads the cursor itself, so no coordinates cross IPC.
  dragPress() {
    ipcRenderer.send('skydive:drag-press')
  },
  dragBegin() {
    ipcRenderer.send('skydive:drag-begin')
  },
  dragMove(canDock) {
    ipcRenderer.send('skydive:drag-move', canDock !== false)
  },
  dragEnd(canDock) {
    return ipcRenderer.invoke('skydive:drag-end', canDock !== false)
  },
  unsnap() {
    return ipcRenderer.invoke('skydive:unsnap')
  },
  setExpanded(expanded, height) {
    return ipcRenderer.invoke('skydive:expand', Boolean(expanded), typeof height === 'number' && Number.isFinite(height) ? height : undefined)
  },
  setHover(pill) {
    return ipcRenderer.invoke('skydive:hover', pill === true)
  },
  layout() {
    return ipcRenderer.invoke('skydive:layout')
  },
  syncStrip() {
    return ipcRenderer.invoke('skydive:sync-strip')
  },
  send(text, lassoId) {
    ipcRenderer.send('skydive:prompt', text, typeof lassoId === 'string' ? lassoId : undefined)
  },
  answerQuestion(id, answers) {
    ipcRenderer.send('skydive:question-answer', { id, answers })
  },
  answerApproval(id, outcome) {
    ipcRenderer.send('skydive:approval-answer', { id, outcome })
  },
  cancelApproval(id) {
    ipcRenderer.send('skydive:approval-cancel', id)
  },
  cancelQuestion(id) {
    ipcRenderer.send('skydive:question-cancel', id)
  },
  requestHistory() {
    ipcRenderer.send('skydive:history')
  },
  openSession(id) {
    ipcRenderer.send('skydive:open', id)
  },
  openAgent(id) {
    ipcRenderer.send('skydive:agent-open', id)
  },
  dismissAgent(id) {
    ipcRenderer.send('skydive:agent-dismiss', id)
  },
  newSession() {
    ipcRenderer.send('skydive:new')
  },
  setPermission(preset) {
    ipcRenderer.send('skydive:permission', preset)
  },
  stop() {
    ipcRenderer.send('skydive:stop')
  },
  // Hover X: minimize the widget window (hide only — listening and the task keep running).
  minimizeWidget() {
    ipcRenderer.send('skydive:minimize-widget')
  },
  // Microphone / waveform: toggle continuous listening. The host answers with voice-mode.
  toggleVoice() {
    ipcRenderer.send('skydive:toggle-voice')
  },
  // Camera button: arm the fullscreen Circle-to-Ask overlay without an Alt chord.
  // Completion arrives later as `skydive:lasso-attach` (chip), exactly like Alt-circle.
  openCircle() {
    ipcRenderer.send('skydive:circle-open')
  },
  clearAnnotation() {
    ipcRenderer.send('skydive:annotation-clear')
  },
  reportPinned(pinned) {
    ipcRenderer.send('skydive:pinned', pinned === true)
  },
  reportActivity() {
    ipcRenderer.send('skydive:activity')
  },
  lassoStart() {
    ipcRenderer.send('skydive:lasso-start')
  },
  lassoPoint() {
    ipcRenderer.send('skydive:lasso-point')
  },
  lassoEnd() {
    ipcRenderer.send('skydive:lasso-end')
  },
  lassoCancel() {
    ipcRenderer.send('skydive:lasso-cancel')
  },
  lassoDismiss(id) {
    ipcRenderer.send('skydive:lasso-dismiss', id)
  },
  loadImage(ref, thumb) {
    return ipcRenderer.invoke('skydive:load-image', ref, thumb === true)
  },
  previewImage(ref) {
    return ipcRenderer.invoke('skydive:preview-image', ref)
  },
  copy(text) {
    ipcRenderer.send('skydive:copy', text)
  },
  openMenu() {
    return ipcRenderer.invoke('skydive:menu')
  },
  openExternal(url) {
    ipcRenderer.send('skydive:open-external', url)
  },
  tccStatus() {
    return ipcRenderer.invoke('skydive:tcc-status')
  },
  openTcc(right) {
    return ipcRenderer.invoke('skydive:tcc-open', right)
  },
  onBlock(callback) {
    ipcRenderer.on('skydive:block', (_event, block) => callback(block))
  },
  onBlockDrop(callback) {
    ipcRenderer.on('skydive:block-drop', (_event, key) => callback(key))
  },
  onTurn(callback) {
    ipcRenderer.on('skydive:turn', (_event, turn) => callback(turn))
  },
  onTakeover(callback) {
    ipcRenderer.on('skydive:takeover', () => callback())
  },
  onStatus(callback) {
    ipcRenderer.on('skydive:status', (_event, text) => callback(text))
  },
  onSession(callback) {
    ipcRenderer.on('skydive:session', (_event, sessionId) => callback(sessionId))
  },
  onQuestion(callback) {
    ipcRenderer.on('skydive:question', (_event, question) => callback(question))
  },
  onQuestionClear(callback) {
    ipcRenderer.on('skydive:question-clear', (_event, id) => callback(id))
  },
  onQuestionError(callback) {
    ipcRenderer.on('skydive:question-error', (_event, payload) => callback(payload))
  },
  onApproval(callback) {
    ipcRenderer.on('skydive:approval', (_event, approval) => callback(approval))
  },
  onApprovalClear(callback) {
    ipcRenderer.on('skydive:approval-clear', (_event, id) => callback(id))
  },
  onApprovalError(callback) {
    ipcRenderer.on('skydive:approval-error', (_event, payload) => callback(payload))
  },
  onHistory(callback) {
    ipcRenderer.on('skydive:history', (_event, items) => callback(items))
  },
  onAgents(callback) {
    ipcRenderer.on('skydive:agents', (_event, items) => callback(items))
  },
  onExpandState(callback) {
    ipcRenderer.on('skydive:expand-state', (_event, state) => callback(state))
  },
  onPermission(callback) {
    ipcRenderer.on('skydive:permission', (_event, preset) => callback(preset))
  },
  onReset(callback) {
    ipcRenderer.on('skydive:reset', () => callback())
  },
  onAvatar(callback) {
    ipcRenderer.on('skydive:avatar', (_event, src) => callback(src))
  },
  onAttach(callback) {
    ipcRenderer.on('skydive:attach', (_event, text) => callback(text))
  },
  onLassoAttach(callback) {
    ipcRenderer.on('skydive:lasso-attach', (_event, payload) => callback(payload))
  },
  // The host consumed/dropped this pending screenshot for a prompt (typed or voice).
  onLassoClear(callback) {
    ipcRenderer.on('skydive:lasso-clear', (_event, selectionId) => callback(selectionId))
  },
  onLassoDone(callback) {
    ipcRenderer.on('skydive:lasso-done', () => callback())
  },
  onLassoReject(callback) {
    ipcRenderer.on('skydive:lasso-reject', () => callback())
  },
  onLassoEnabled(callback) {
    ipcRenderer.on('skydive:lasso-enabled', (_event, enabled) => callback(enabled === true))
  },
  onLassoSatellite(callback) {
    ipcRenderer.on('skydive:lasso-satellite', (_event, payload) => callback(payload))
  },
  onAppearance(callback) {
    ipcRenderer.on('skydive:appearance', (_event, appearance) => callback(appearance))
  },
  onPin(callback) {
    ipcRenderer.on('skydive:pin', () => callback())
  },
  onUnpin(callback) {
    ipcRenderer.on('skydive:unpin', () => callback())
  },
  onVoiceHold(callback) {
    ipcRenderer.on('skydive:voice-hold', (_event, hold) => callback(hold === true))
  },
  onVoiceMode(callback) {
    ipcRenderer.on('skydive:voice-mode', (_event, mode) => callback(mode))
  },
  onVoiceLevel(callback) {
    ipcRenderer.on('skydive:voice-level', (_event, level) => callback(level))
  },
  onVoiceSpeech(callback) {
    ipcRenderer.on('skydive:voice-speech', (_event, open) => callback(open === true))
  },
  onVoiceSpeaking(callback) {
    ipcRenderer.on('skydive:voice-speaking', (_event, speaking) => callback(speaking === true))
  },
  onVoicePrompt(callback) {
    ipcRenderer.on('skydive:voice-prompt', (_event, text) => callback(text))
  },
  onTypingToggle(callback) {
    ipcRenderer.on('skydive:typing-toggle', () => callback())
  },
})
