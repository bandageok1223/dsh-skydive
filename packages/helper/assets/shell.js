import { renderMarkdown } from './markdown.js'
import {
  processLabel, reasoningSummary, processTitle, toolTitle, toolLabels, classifyTool, deriveSummary,
  formatToolBody, terminalCardModel, terminalFailed, terminalCopyText, readCardModel, readCopyText,
  searchCardModel, searchCopyText, webCardModel, diffCardModel, diffTotals, diffLines,
  usageLabels, tokenUsageTotal, formatTokenCount,
} from './transcript-model.js'
import { upgradeCodeBlocks } from './highlight.js'
import { typesetMath } from './math.js'
import {
  icon, THINK, CHEVRON_DOWN, CHEVRON_UP, SEARCH, GLOBE, BROWSE, EDIT, CODE, API, SPARKLE, COPY, CHECK, CLOSE, stateSpinner,
} from './icons.js'

const api = window.dshSkydive
const COLLAPSE_MS = 180
const ANIMATION_MS = 120
const HINT_MS = 2600
/** How long a final spoken prompt stays as a subtitle when no user bubble has arrived yet. */
const VOICE_CAPTION_MS = 2400
const RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i
const PERMISSION_PRESETS = ['read-only', 'workspace-write', 'danger-full-access']
const AGENT_STOP_ICON = '<rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor" stroke="none"></rect>'
const AGENT_ALERT_ICON = '<path d="M8 2.2L14.6 13.4H1.4L8 2.2Z" stroke="currentColor" stroke-linejoin="round"></path><path d="M8 6.6V9.4" stroke="currentColor"></path><path d="M8 11.4V11.5" stroke="currentColor" stroke-linecap="round"></path>'

const zh = {
  title: 'Skydive',
  stop: '停止',
  stateIdle: '待命中',
  stateThinking: '思考中…',
  stateActing: '正在操作…',
  stateWaiting: '等待你的回答…',
  stateError: '出了点问题',
  stateSpeaking: '正在播报…',
  voiceListening: '正在聆听…',
  listeningPlaceholder: '正在聆听…',
  placeholder: '告诉 Skydive 你要做什么…',
  minimize: '最小化',
  minimizeTitle: '最小化（聆听继续）',
  conversation: '对话',
  conversationOpenTitle: '展开对话',
  conversationCloseTitle: '收起对话',
  conversationEmpty: '描述你的任务，Skydive 会在这里回应。',
  voiceStart: '开始聆听',
  voiceStop: '停止聆听',
  voiceToggleTitle: '切换连续聆听（Ctrl+D 切换语音 / 打字）',
  takeover: '已由你接管，任务已停止',
  fresh: '新建',
  history: '历史',
  historyEmpty: '还没有 Computer Use 对话。',
  untitled: '未命名对话',
  accessReadOnly: '仅可查看',
  accessWrite: '工作区内修改',
  accessFull: '完全权限',
  cancel: '放弃',
  skip: '跳过',
  next: '下一题',
  submit: '提交',
  prev: '上一题',
  recommended: '推荐',
  custom: '输入你的答案',
  incomplete: '请先完成这道问题。',
  unanswered: '请选择一个选项或填写自定义答案。',
  think: '思考',
  running: '运行中',
  stopped: '已停止',
  failed: '失败',
  tooLong: '最多 8000 个字符，已保留输入。',
  truncated: '已截断',
  chipDismiss: '移除',
  lassoTitle: '圈选截图',
  lassoMeta: '{w} × {h}',
  lassoReject: '没有闭合，再画一圈',
  lassoDismissed: '已取消圈选截图',
  circleOpen: '圈选屏幕区域 · 按住 Alt 拖一圈',
  circleHint: '已圈住 · 直接说或输入发送',
  workLocked: 'Skydive 执行期间不能切换对话',
  historyLocked: 'Agent 执行期间不能查看历史对话',
  newLocked: 'Agent 执行期间不能新建对话',
  tccTitle: '使用桌面 agent 需要两项 Mac 权限',
  tccAppHint: '在列表里打开 {name}。',
  tccScreenName: '屏幕录制',
  tccScreenReason: '让 agent 看见当前窗口。',
  tccScreenPath: '系统设置 → 隐私与安全性 → 屏幕录制',
  approvalEyebrow: '跨设备审批',
  approveAllow: '允许本次',
  approveReject: '拒绝',
  approvalPurpose: '任务',
  approvalDevice: '目标设备',
  approvalOperation: '操作',
  approvalTarget: '对象',
  // The extra row carries context that is not a single directory: a working
  // directory, or an overwrite warning naming the original size and mtime.
  approvalExtra: '详情',
  tccScreenOpen: '打开「屏幕录制」设置',
  tccAccessibilityName: '辅助功能',
  tccAccessibilityReason: '让 agent 点击和输入。',
  tccAccessibilityPath: '系统设置 → 隐私与安全性 → 辅助功能',
  tccAccessibilityOpen: '打开「辅助功能」设置',
  tccStatusMissing: '未开启',
  tccStatusGranted: '已开启',
  tccStatusNeedsRelaunch: '已开启，请退出后重开',
  tccFooter: '打开开关后，请完全退出 {name} 再打开。只关主窗口无效。插件不能替你重启官方应用。',
  tccLater: '稍后',
  tccDismiss: '关闭',
  agentRunning: '运行中',
  agentDone: '已完成',
  agentStopped: '已停止',
  agentEnded: '已结束',
  agentFrom: '来自对话',
  agentDir: '工作目录',
  agentDevice: '目标设备',
  agentOpen: '点击在主窗口打开',
  agentOpenRemote: '点击在互联窗口打开',
  agentDismiss: '移除这张书签（不打开主窗口）',
  agentDismissRemote: '移除这张书签（不打开互联窗口）',
  noticeTitle: '后台任务报告',
  localBadge: '未计入对话',
  localBadgeTitle: '这段内容只在屏幕上，不进入对话历史，模型也看不到',
  jumpToLatest: '回到底部',
}
const en = {
  title: 'Skydive',
  stop: 'Stop',
  stateIdle: 'Standing by',
  stateThinking: 'Thinking…',
  stateActing: 'Working…',
  stateWaiting: 'Waiting for your answer…',
  stateError: 'Something went wrong',
  stateSpeaking: 'Speaking…',
  voiceListening: 'Listening…',
  listeningPlaceholder: 'Listening…',
  placeholder: 'Ask Skydive anything…',
  minimize: 'Minimize',
  minimizeTitle: 'Minimize (listening continues)',
  conversation: 'Conversation',
  conversationOpenTitle: 'Open conversation',
  conversationCloseTitle: 'Close conversation',
  conversationEmpty: 'Describe a task and Skydive will answer here.',
  voiceStart: 'Start listening',
  voiceStop: 'Stop listening',
  voiceToggleTitle: 'Toggle continuous listening (Ctrl+D switches Voice / Typing)',
  takeover: 'You took over — task stopped',
  fresh: 'New',
  history: 'History',
  historyEmpty: 'No Computer Use chats yet.',
  untitled: 'Untitled',
  accessReadOnly: 'Read Only',
  accessWrite: 'Workspace Write',
  accessFull: 'Full access',
  cancel: 'Dismiss',
  skip: 'Skip',
  next: 'Next',
  submit: 'Submit',
  prev: 'Previous question',
  recommended: 'Recommended',
  custom: 'Type your answer',
  incomplete: 'Please complete this question first.',
  unanswered: 'Please select an option or enter a custom answer.',
  think: 'Think',
  running: 'Running',
  stopped: 'Stopped',
  failed: 'Failed',
  tooLong: 'Limit is 8000 characters. The text was kept.',
  truncated: 'truncated',
  chipDismiss: 'Remove',
  lassoTitle: 'Screen selection',
  lassoMeta: '{w} × {h}',
  lassoReject: 'Stroke did not close — circle again',
  lassoDismissed: 'Screen selection removed',
  circleOpen: 'Select screen area · Hold Alt and draw a loop',
  circleHint: 'Circled · speak or type',
  workLocked: 'Cannot switch conversations while Skydive is working',
  historyLocked: 'History is unavailable while the agent is working',
  newLocked: 'A new conversation cannot start while the agent is working',
  tccTitle: 'Desktop agent needs two Mac permissions',
  tccAppHint: 'In the list, turn on {name}.',
  tccScreenName: 'Screen Recording',
  tccScreenReason: 'Lets the agent see the current window.',
  tccScreenPath: 'System Settings → Privacy & Security → Screen Recording',
  approvalEyebrow: 'Remote approval',
  approveAllow: 'Allow once',
  approveReject: 'Reject',
  approvalPurpose: 'Task',
  approvalDevice: 'Target device',
  approvalOperation: 'Operation',
  approvalTarget: 'Target',
  approvalExtra: 'Details',
  tccScreenOpen: 'Open Screen Recording settings',
  tccAccessibilityName: 'Accessibility',
  tccAccessibilityReason: 'Lets the agent click and type.',
  tccAccessibilityPath: 'System Settings → Privacy & Security → Accessibility',
  tccAccessibilityOpen: 'Open Accessibility settings',
  tccStatusMissing: 'Off',
  tccStatusGranted: 'On',
  tccStatusNeedsRelaunch: 'On — quit and reopen',
  tccFooter: 'After the switches are on, quit {name} completely and open it again. Closing the main window does not quit. This plugin cannot restart the official app.',
  tccLater: 'Later',
  tccDismiss: 'Dismiss',
  agentRunning: 'Running',
  agentDone: 'Done',
  agentStopped: 'Stopped',
  agentEnded: 'Ended',
  agentFrom: 'From chat',
  agentDir: 'Folder',
  agentDevice: 'Device',
  agentOpen: 'Click to open in the main window',
  agentOpenRemote: 'Click to open in the interconnect window',
  agentDismiss: 'Remove this bookmark without opening the main window',
  agentDismissRemote: 'Remove this bookmark without opening the interconnect window',
  noticeTitle: 'Background task report',
  localBadge: 'Not in the conversation',
  localBadgeTitle: 'This stays on screen only. It never enters the chat history, and the model cannot see it.',
  jumpToLatest: 'Jump to latest',
}

const PROMPT_LIMIT = 8000
// The UI language mirrors the main window's, delivered on the appearance
// message; until it arrives the page follows the system like the web client.
let messages = (navigator.language || '').toLowerCase().startsWith('zh') ? zh : en
let chatLabels = toolLabels(messages === zh)
let usageText = usageLabels(messages === zh)

/** Switch the page dictionary; refreshers re-render from the new one. */
function applyLocale(locale) {
  if (locale !== 'zh' && locale !== 'en') return
  const next = locale === 'zh' ? zh : en
  if (next === messages) return
  messages = next
  chatLabels = toolLabels(messages === zh)
  usageText = usageLabels(messages === zh)
  document.documentElement.lang = locale
}

function applyColorScheme(dark) {
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  // Theme sheets key dark overrides on body[data-ds-dark-theme], as in Harness.
  document.body.toggleAttribute('data-ds-dark-theme', dark)
}

const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
applyColorScheme(colorScheme.matches)
colorScheme.addEventListener('change', () => applyColorScheme(colorScheme.matches))

function promptText(prompt) {
  return (prompt.innerText ?? prompt.textContent ?? '')
    .replaceAll('\u00a0', ' ')
    .replace(/[\u200b\ufeff]/g, '')
}

function composeSend(instruction, selection) {
  if (selection === '') return instruction
  const joiner = '\n\n'
  const room = PROMPT_LIMIT - instruction.length - joiner.length
  if (room <= 0) return instruction
  const mark = `\n${messages.truncated}`
  let body = selection
  if (body.length > room) {
    const kept = Math.max(0, room - mark.length)
    body = kept === 0 ? mark.slice(0, room) : `${selection.slice(0, kept)}${mark}`
  }
  return `${instruction}${joiner}${body}`
}

function insertPlainText(prompt, text) {
  if (text === '') return
  if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return
  prompt.append(text)
}

function editableTarget(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement
  if (element == null || typeof element.closest !== 'function') return false
  return element.closest('input, textarea, [contenteditable="true"]') !== null
}

function isComposing(event) {
  return event.isComposing === true || event.keyCode === 229
}

function parseRecommendedLabel(label) {
  return RECOMMENDED_SUFFIX.test(label)
    ? { label: label.replace(RECOMMENDED_SUFFIX, ''), recommended: true }
    : { label, recommended: false }
}

function emptyDrafts(questions) {
  return questions.map(() => ({ selected: [], custom: '', skipped: false }))
}

function draftAnswered(draft) {
  return draft.selected.length > 0 || draft.custom.trim() !== ''
}

function draftCompleted(draft) {
  return draftAnswered(draft) || draft.skipped
}

function buildAnswer(questions, drafts) {
  return {
    answers: questions.map((item, index) => {
      const value = drafts[index]
      if (value.skipped) return { id: item.id, selected: [] }
      const custom = value.custom.trim()
      return {
        id: item.id,
        selected: custom === '' || item.multiSelect === true ? value.selected : [],
        ...(custom === '' ? {} : { custom }),
      }
    }),
  }
}

function permissionText(preset) {
  if (preset === 'read-only') return messages.accessReadOnly
  if (preset === 'workspace-write') return messages.accessWrite
  return messages.accessFull
}

function main() {
  document.documentElement.lang = messages === zh ? 'zh' : 'en'
  const stop = document.querySelector('#stop')
  const capsule = document.querySelector('#capsule')
  const capsuleMain = document.querySelector('#capsule-main')
  const minimizeButton = document.querySelector('#minimize')
  const conversationToggle = document.querySelector('#conversation-toggle')
  const circleToggle = document.querySelector('#circle-toggle')
  const voiceToggle = document.querySelector('#voice-toggle')
  const panelTitle = document.querySelector('#panel-title')
  const newConversation = document.querySelector('#new-conversation')
  const historyButton = document.querySelector('#history')
  const permissionRoot = document.querySelector('#permission')
  const permissionButton = document.querySelector('#permission-button')
  const permissionLabel = document.querySelector('#permission-label')
  const permissionMenu = document.querySelector('#permission-menu')
  const ball = document.querySelector('#ball')
  const indicator = document.querySelector('#indicator')
  const statusLine = document.querySelector('#status-line')
  const panelStop = document.querySelector('#panel-stop')
  const panel = document.querySelector('#panel')
  const transcript = document.querySelector('#transcript')
  const jumpToLatest = document.querySelector('#transcript-jump')
  /** Whether new content should pull the transcript to the bottom. */
  let followBottom = true
  /** Scroll events caused by our own writes must not be read as the reader scrolling up. */
  let programmaticScrollUntil = 0
  let bottomFrame
  const BOTTOM_EPSILON_PX = 24
  const questionRoot = document.querySelector('#question')
  const questionEyebrow = document.querySelector('#question-eyebrow')
  const questionTitle = document.querySelector('#question-title')
  const questionDetail = document.querySelector('#question-detail')
  const questionOptions = document.querySelector('#question-options')
  const questionCustom = document.querySelector('#question-custom')
  const questionError = document.querySelector('#question-error')
  const questionPager = document.querySelector('#question-pager')
  const questionProgress = document.querySelector('#question-progress')
  const questionPrev = document.querySelector('#question-prev')
  const questionNextNav = document.querySelector('#question-next-nav')
  const questionSkip = document.querySelector('#question-skip')
  const questionContinue = document.querySelector('#question-continue')
  const questionCancel = document.querySelector('#question-cancel')
  const approvalRoot = document.querySelector('#approval')
  const approvalEyebrow = document.querySelector('#approval-eyebrow')
  const approvalTitle = document.querySelector('#approval-title')
  const approvalPurpose = document.querySelector('#approval-purpose')
  const approvalDevice = document.querySelector('#approval-device')
  const approvalOperation = document.querySelector('#approval-operation')
  const approvalTarget = document.querySelector('#approval-target')
  const approvalExtra = document.querySelector('#approval-extra')
  const approvalExtraRow = document.querySelector('#approval-extra-row')
  const approvalError = document.querySelector('#approval-error')
  const approvalReject = document.querySelector('#approval-reject')
  const approvalAllow = document.querySelector('#approval-allow')
  const historyList = document.querySelector('#history-list')
  const agentStrip = document.querySelector('#agent-strip')
  const status = document.querySelector('#status')
  const hint = document.querySelector('#hint')
  const voiceCaption = document.querySelector('#voice-caption')
  const voiceCaptionText = document.querySelector('#voice-caption-text')
  const prompt = document.querySelector('#prompt')
  const composer = document.querySelector('#composer')
  applyStaticText()

  let expanded = false
  /** Whether the user opened the conversation dropdown (cards can force it visible separately). */
  let dropdownOpen = false
  let pinned = false
  let running = false
  let workLocked = false
  let indicatorError = false
  /** Last prose status sent by the host; the working capsule prefers it over the generic label. */
  let hostStatus = ''
  /** True between a user stop request and the turn ending; keeps the red error ring off. */
  let userStopRequested = false
  /** Set once a user stop ends the turn; suppresses the abort's tool errors until the next turn. */
  let userStopSuppressed = false
  /** Voice visuals: host mode, live mic level, TTS speaking flag and a transient final-prompt caption. */
  let voiceMode = 'off'
  let voiceLevel = 0
  let voiceSpeaking = false
  let voiceSpeechOpen = false
  let voiceFinal = ''
  let voiceCaptionTimer
  let hintTimer
  let markPlipTimer
  let promptComposing = false
  let attachedSelection = ''
  /** The lasso screenshot waiting to be sent with the next instruction. */
  let attachedLasso
  let lassoPressing = false
  let lassoActive = false
  let lassoPointerId
  let lassoEnabled = true
  const LASSO_SKINS = ['classic', 'glass', 'theme', 'avatar']
  const LASSO_POSITIONS = [
    'top-left', 'top', 'top-right', 'left', 'right', 'bottom-left', 'bottom', 'bottom-right',
  ]
  const LASSO_MIN_LENGTH = 26
  const LASSO_MAX_LENGTH = 56
  const LASSO_DIRECTIONS = {
    'top-left': [-Math.SQRT1_2, -Math.SQRT1_2],
    top: [0, -1],
    'top-right': [Math.SQRT1_2, -Math.SQRT1_2],
    left: [-1, 0],
    right: [1, 0],
    'bottom-left': [-Math.SQRT1_2, Math.SQRT1_2],
    bottom: [0, 1],
    'bottom-right': [Math.SQRT1_2, Math.SQRT1_2],
  }
  let lassoSatellite = {
    skin: 'classic',
    position: 'bottom',
    length: LASSO_MIN_LENGTH,
    balance: true,
    balanceText: null,
  }
  let tccGateVisible = false
  let processGroup
  let processClock
  let dragging = false
  let skipClick = false
  /**
   * Pointer bookkeeping. `pointerHeld` spans the whole time a button is down, so
   * enter/leave cannot flip the panel while a gesture is in flight. The renderer
   * never computes a window position: the main process reads the OS cursor on every
   * drag signal, so `pressAt` (client coordinates) only serves the drag threshold,
   * measured while the window is static.
   */
  let pointerHeld = false
  let pointerPointerId
  let pressAt = { x: 0, y: 0 }
  let permission = 'danger-full-access'
  let permissionOpen = false
  let historyOpen = false
  let agentItems = []
  let agentClock
  let pending
  /** One cross-device approval card at a time; host correlates by id. */
  let pendingApproval
  let sessionId = ''
  let avatarSrc = 'deepseek-whale.svg'
  let historyItems = []
  const blocks = new Map()
  // Last message per block key: the locale refresh re-renders from it.
  const blockData = new Map()
  /** Image refs riding user bubbles, and their already-fetched thumbnails. */
  const userImages = new Map()
  const userImageSrc = new Map()
  let lastTccStatus
  let lastCapsuleSignature = ''
  let layoutState
  let resizeFrame
  let resizeToken = 0
  let lastRequestedPanelHeight = -1

  /**
   * Re-apply every static label. Called at startup and on locale changes;
   * dynamic regions (permission, history, question, TCC gate, transcript) are
   * refreshed separately from their stored state.
   */
  function applyStaticText() {
    document.querySelector('#page-title').textContent = messages.title
    panelTitle.textContent = messages.conversation
    minimizeButton.setAttribute('aria-label', messages.minimize)
    minimizeButton.title = messages.minimizeTitle
    conversationToggle.setAttribute('aria-label', messages.conversation)
    if (circleToggle !== null) {
      circleToggle.setAttribute('aria-label', messages.circleOpen)
      circleToggle.title = messages.circleOpen
    }
    voiceToggle.title = messages.voiceToggleTitle
    transcript.dataset.empty = messages.conversationEmpty
    const stopButton = document.querySelector('#stop')
    stopButton.setAttribute('aria-label', messages.stop)
    stopButton.title = messages.stop
    const panelStopButton = document.querySelector('#panel-stop')
    panelStopButton.setAttribute('aria-label', messages.stop)
    panelStopButton.title = messages.stop
    const newConversationButton = document.querySelector('#new-conversation')
    newConversationButton.setAttribute('aria-label', messages.fresh)
    newConversationButton.title = messages.fresh
    const historyToggle = document.querySelector('#history')
    historyToggle.setAttribute('aria-label', messages.history)
    historyToggle.title = messages.history
    document.querySelector('#input-label').textContent = messages.placeholder
    prompt.dataset.placeholder = messages.placeholder
    if (jumpToLatest !== null) {
      jumpToLatest.textContent = messages.jumpToLatest
      jumpToLatest.setAttribute('aria-label', messages.jumpToLatest)
      jumpToLatest.title = messages.jumpToLatest
    }
    questionCancel.textContent = messages.cancel
    questionSkip.textContent = messages.skip
    approvalEyebrow.textContent = messages.approvalEyebrow
    approvalReject.textContent = messages.approveReject
    approvalAllow.textContent = messages.approveAllow
    document.querySelector('#approval-purpose-label').textContent = messages.approvalPurpose
    document.querySelector('#approval-device-label').textContent = messages.approvalDevice
    document.querySelector('#approval-operation-label').textContent = messages.approvalOperation
    document.querySelector('#approval-target-label').textContent = messages.approvalTarget
    document.querySelector('#approval-extra-label').textContent = messages.approvalExtra
    questionPrev.setAttribute('aria-label', messages.prev)
    questionNextNav.setAttribute('aria-label', messages.next)
    questionPrev.textContent = '‹'
    questionNextNav.textContent = '›'
    const chipDismiss = document.querySelector('#selection-chip-dismiss')
    chipDismiss.setAttribute('aria-label', messages.chipDismiss)
    chipDismiss.title = messages.chipDismiss
    const lassoDismiss = document.querySelector('#lasso-chip-dismiss')
    if (lassoDismiss !== null) {
      lassoDismiss.setAttribute('aria-label', messages.chipDismiss)
      lassoDismiss.title = messages.chipDismiss
    }
    document.querySelector('#tcc-screen-name').textContent = messages.tccScreenName
    document.querySelector('#tcc-screen-reason').textContent = messages.tccScreenReason
    document.querySelector('#tcc-screen-path').textContent = messages.tccScreenPath
    document.querySelector('#tcc-screen-open').textContent = messages.tccScreenOpen
    document.querySelector('#tcc-accessibility-name').textContent = messages.tccAccessibilityName
    document.querySelector('#tcc-accessibility-reason').textContent = messages.tccAccessibilityReason
    document.querySelector('#tcc-accessibility-path').textContent = messages.tccAccessibilityPath
    document.querySelector('#tcc-accessibility-open').textContent = messages.tccAccessibilityOpen
    document.querySelector('#tcc-title').textContent = messages.tccTitle
    document.querySelector('#tcc-later').textContent = messages.tccLater
    const tccClose = document.querySelector('#tcc-dismiss')
    tccClose.setAttribute('aria-label', messages.tccDismiss)
    tccClose.title = messages.tccDismiss
    for (const option of permissionMenu.querySelectorAll('button')) {
      option.textContent = permissionText(option.dataset.preset)
    }
  }

  /** Re-render every text surface after the dictionary switched. */
  function refreshAllText() {
    applyStaticText()
    applyLockedLabels()
    syncIndicator()
    renderPermission()
    renderHistory()
    renderAgentStrip()
    if (pending !== undefined) renderQuestion()
    if (pendingApproval !== undefined) renderApproval()
    if (tccGateVisible && lastTccStatus) showTccGate(lastTccStatus)
    if (attachedLasso !== undefined) applyLassoChipText(attachedLasso)
    refreshProcessLabel(processGroup)
    refreshTranscriptLocale()
    renderVoiceCaption()
    syncVoiceButton()
  }

  /** Locale-dependent labels inside the transcript, from the stored messages. */
  function refreshTranscriptLocale() {
    for (const [key, node] of blocks) {
      const block = blockData.get(key)
      if (block === undefined) continue
      // The badge is the one label a user block carries, so it refreshes before the early
      // return that skips user rows.
      syncLocalBadge(node, block)
      if (block.kind === 'user') continue
      if (block.kind === 'notice') {
        const title = node.querySelector('.think-title')
        if (title !== null) title.textContent = messages.noticeTitle
        continue
      }
      if (block.kind === 'reasoning') {
        node.querySelector('.think-title').textContent = messages.think
        node.querySelector('.visually-hidden').textContent = block.running ? messages.running : ''
      } else if (block.kind === 'tool') {
        updateToolNode(node, block)
      } else {
        updateAssistantNode(node, block)
      }
    }
    refreshProcessLabel(processGroup)
  }

  function pageClosed() {
    return globalThis.document?.body == null
  }

  function freezeGif(gif) {
    const still = () => {
      if (gif.dataset.mode !== 'still' || gif.naturalWidth === 0) return
      const canvas = document.createElement('canvas')
      canvas.width = gif.naturalWidth
      canvas.height = gif.naturalHeight
      const context = canvas.getContext('2d')
      if (context === null) return
      context.drawImage(gif, 0, 0)
      try {
        gif.src = canvas.toDataURL()
      } catch {
        // The GIF already reset to its first frame.
      }
    }
    if (gif.complete && gif.naturalWidth > 0) still()
    else gif.addEventListener('load', still, { once: true })
  }

  function asking() {
    return pending !== undefined || pendingApproval !== undefined
  }

  function syncGif() {
    if (pageClosed()) return
    syncLassoBall()
    const gif = document.querySelector('#ball-gif')
    if (gif === null) return
    const play = expanded || running || asking() || tccGateVisible || attachedSelection !== '' || attachedLasso !== undefined
    if (play) {
      if (gif.dataset.mode !== 'play') {
        gif.dataset.mode = 'play'
        gif.src = avatarSrc
      }
      return
    }
    if (gif.dataset.mode === 'still') return
    gif.dataset.mode = 'still'
    gif.src = avatarSrc
    // Only animated GIFs need the first frame frozen to canvas; the SVG cloud mark
    // and PNG presets stay crisp as they are and must not lose their aspect ratio.
    if (/\.gif(?:[?#]|$)/i.test(avatarSrc) || avatarSrc.startsWith('data:image/gif')) freezeGif(gif)
    syncLassoBall()
  }

  function setRunning(next, interrupted = false, snapshot = false) {
    running = next
    if (pageClosed()) return
    // A connection snapshot is history plus the host's current turn state, never a live
    // failure. Replayed failed tools and an old interrupted turn belong in the transcript,
    // but an idle widget opened on that conversation must stay idle rather than red.
    if (snapshot) {
      indicatorError = false
      userStopRequested = false
      userStopSuppressed = false
    }
    // A turn starting while the lasso confirm frame is still open must not let the
    // agent's first screenshot include this chrome. Cancel the frame first.
    if (next && document.body.classList.contains('lassoing')) api.lassoCancel?.()
    document.body.classList.toggle('running', running)
    if (next) {
      indicatorError = false
      userStopRequested = false
      userStopSuppressed = false
      clearVoiceFinal()
    } else if (userStopRequested || userStopSuppressed) {
      userStopRequested = false
      userStopSuppressed = true
      indicatorError = false
    } else if (interrupted && !snapshot) {
      indicatorError = true
    } else {
      // A normal turn end settles any tool error seen while it was running.
      indicatorError = false
    }
    syncCapsule()
    setWorkLocked(running)
    syncGif()
    syncIndicator()
    if (next) {
      // The compact capsule carries the stop button; the big conversation dropdown
      // stays closed unless the user (or a question/approval card) needs it.
      const group = ensureProcess()
      if (!group.live) {
        group.live = true
        group.startedAt = Date.now()
        group.elapsedMs = undefined
        setProcessOpen(group, true)
        refreshProcessLabel(group)
        startProcessClock()
      }
      return
    }
    if (interrupted) {
      for (const node of blocks.values()) {
        if (node.dataset.kind === 'tool' && node.dataset.state === 'running') {
          node.dataset.state = 'stopped'
          const summary = node.querySelector('.tool-summary')
          summary?.classList.add('tool-stopped-summary')
        }
      }
    }
    if (processGroup) {
      stopProcessClock()
      freezeProcess(processGroup)
      setProcessOpen(processGroup, false)
      refreshProcessLabel(processGroup)
    }
    schedulePanelResize()
  }

  /** Apply the main process layout: dock, mark offset, bar/dropdown geometry. */
  function applyLayout(state) {
    if (state === null || typeof state !== 'object') return
    const root = document.documentElement.style
    const px = (name, value) => {
      if (typeof value === 'number' && Number.isFinite(value)) root.setProperty(name, `${Math.round(value)}px`)
    }
    px('--indicator-left', state.indicatorLeft)
    px('--anchor-x', state.anchorX)
    px('--indicator-top', state.indicatorTop)
    px('--ball', state.indicatorSize)
    px('--bar-top', state.barTop)
    px('--panel-top', state.panelTop)
    px('--panel-height', state.panelHeight)
    px('--panel-max-height', state.panelMaxHeight)
    // The composer's final glass bar is 580px wide inside the 620px stage (20px inset).
    // This is the mark's horizontal centre expressed inside that bar's own border box.
    px('--drop-origin-x', state.anchorX - 20)
    layoutState = state
    document.body.dataset.dock = state.dock === 'left' || state.dock === 'right' ? state.dock : 'center'
    document.body.dataset.mode = state.mode === 'expanded' ? 'expanded' : 'collapsed'
    document.body.classList.toggle('pill', false)
    syncLassoSatellitePosition()
    requestAnimationFrame(() => { syncLassoSatellitePosition() })
    if (expanded) schedulePanelResize()
  }

  /**
   * A clicked mark takes one small breath: squash like a water drop, spring up,
   * and release a pair of soft ripples. Pure presentation; never changes state.
   */
  function playMarkPlip() {
    if (pageClosed()) return
    document.body.classList.remove('mark-plip')
    // Restart the CSS animations even when one expansion follows another quickly.
    void indicator?.getBoundingClientRect()
    document.body.classList.add('mark-plip')
    if (markPlipTimer !== undefined) clearTimeout(markPlipTimer)
    markPlipTimer = setTimeout(() => {
      markPlipTimer = undefined
      document.body.classList.remove('mark-plip')
    }, 900)
  }

  /**
   * Press on `element`: keep the client point the drag threshold is measured from
   * (while the window is still static), and capture the pointer so the gesture
   * survives the window moving out from under the cursor.
   */
  function beginPointer(element, event) {
    pressAt = { x: event.clientX, y: event.clientY }
    pointerPointerId = event.pointerId
    pointerHeld = true
    try {
      element.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic pointer events (visual harness) have no active OS pointer to capture.
    }
  }

  function ownsPointer(event) {
    if (pointerPointerId === undefined) return false
    return event.pointerId === undefined || event.pointerId === pointerPointerId
  }

  // A gesture that ends outside the window (or while the compositor holds the
  // capture) must never leave the drag state stuck.
  window.addEventListener('blur', () => {
    if (pointerHeld) void finishGesture()
    if (lassoPressing || lassoActive) finishLassoGesture(true)
  })

  /**
   * The gesture is over. A drag is committed by the main process, which places the
   * bar under the OS cursor and snaps it to the left / center / right dock. A press
   * without a drag is left to the activation handler, so this returns false.
   */
  async function finishGesture() {
    const moved = dragging
    pointerHeld = false
    pointerPointerId = undefined
    dragging = false
    document.body.classList.remove('dragging')
    if (!moved) return false
    skipClick = true
    try {
      applyLayout(await api.dragEnd(!(running || asking())))
    } catch {
      // A bare test bridge may omit dragEnd; the last layout stays in place.
    }
    return true
  }

  /** The indicator/capsule gesture passed the motion threshold: start horizontal drag. */
  function startBallDrag() {
    dragging = true
    document.body.classList.add('dragging')
    document.body.classList.remove('hovering')
    api.dragBegin()
  }

  // ── Input bar + compact conversation dropdown ────────────────────────
  function cardVisible() {
    return pending !== undefined || pendingApproval !== undefined || tccGateVisible
  }

  function panelShouldShow() {
    return expanded && (dropdownOpen || cardVisible())
  }

  function syncConversationToggle() {
    const open = panelShouldShow()
    conversationToggle.setAttribute('aria-expanded', String(open))
    conversationToggle.title = open ? messages.conversationCloseTitle : messages.conversationOpenTitle
    conversationToggle.setAttribute('aria-label', messages.conversation)
  }

  function syncPanelVisibility() {
    if (pageClosed()) return
    const show = panelShouldShow()
    panel.hidden = !show
    document.body.classList.toggle('conversation-open', expanded && dropdownOpen)
    syncConversationToggle()
    renderAgentStrip()
    syncCapsule()
    if (show) {
      positionJumpToLatest()
      if (followBottom) scheduleScrollToLatest()
    }
  }

  function measureDropdownHeight() {
    const max = typeof layoutState?.panelMaxHeight === 'number' && layoutState.panelMaxHeight > 0
      ? layoutState.panelMaxHeight
      : 420
    const statusHeight = status !== null && status.textContent.trim() !== '' ? 17 : 0
    // Measure the actual children, never a flex-grow container's scrollHeight: the
    // latter equals clientHeight whenever content is shorter, which would ratchet
    // the window up to the cap.
    const childrenHeight = (element, padTop, padBottom, gap = 0, empty = 0) => {
      if (element === null) return empty
      const kids = [...element.children].filter((child) => {
        if (child.hidden) return false
        return getComputedStyle(child).display !== 'none'
      })
      if (kids.length === 0) return empty
      let total = padTop + padBottom
      for (const [index, child] of kids.entries()) {
        total += child.getBoundingClientRect().height
        if (index > 0) total += gap
      }
      return total
    }
    let natural = 160
    if (tccGateVisible) {
      const gate = document.querySelector('#tcc-gate')
      natural = Math.max(210, childrenHeight(gate, 18, 22, 10, 140) + 8)
    } else if (historyOpen) {
      natural = 46 + childrenHeight(historyList, 12, 14, 8, 70) + 8 + statusHeight
    } else if (pending !== undefined) {
      natural = 46 + childrenHeight(questionRoot, 14, 14, 10, 70) + 8 + statusHeight
    } else if (pendingApproval !== undefined) {
      natural = 46 + childrenHeight(approvalRoot, 12, 14, 0, 70) + 8 + statusHeight
    } else {
      const agentHeight = agentStrip !== null && !agentStrip.hidden ? agentStrip.offsetHeight : 0
      natural = 46 + agentHeight + childrenHeight(transcript, 14, 14, 10, 128) + 8 + 8 + statusHeight
    }
    return Math.max(156, Math.min(max, Math.ceil(natural)))
  }

  /**
   * Grow/shrink the expanded window to the dropdown's real content height. The
   * main process clamps the request to 42% of the work area and returns the layout.
   */
  async function applyExpandedHeight() {
    if (pageClosed() || !expanded) return
    const show = !panel.hidden
    const desired = show ? measureDropdownHeight() : 0
    if (layoutState !== undefined && Math.abs((layoutState.panelHeight ?? 0) - desired) <= 1) return
    const token = ++resizeToken
    try {
      const state = await api.setExpanded?.(true, desired)
      if (token !== resizeToken || !expanded) return
      if (state !== null && typeof state === 'object') applyLayout(state)
    } catch {
      // Older bridge: keep the base expanded height.
    }
  }

  function schedulePanelResize() {
    if (resizeFrame !== undefined) return
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = undefined
      void applyExpandedHeight()
    })
  }

  async function setDropdownOpen(next) {
    if (next && !expanded) await setExpanded(true)
    dropdownOpen = next
    if (!next) setHistoryOpen(false)
    syncPanelVisibility()
    schedulePanelResize()
  }

  function placeCaretAtEnd() {
    try {
      const range = document.createRange()
      range.selectNodeContents(prompt)
      range.collapse(false)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    } catch {
      // Selection API is unavailable in a bare DOM; focus still works.
    }
  }

  async function openInput({ focus = true } = {}) {
    if (pageClosed()) return
    await setExpanded(true)
    if (focus && expanded) {
      prompt.focus({ preventScroll: true })
      placeCaretAtEnd()
    }
  }

  async function closeInput(force = false) {
    if (!expanded) return
    await setExpanded(false, force)
  }

  async function setExpanded(next, force = false, height) {
    if (pageClosed()) return
    if (next) {
      const wasExpanded = expanded
      const targetHeight = typeof height === 'number' && Number.isFinite(height)
        ? height
        : (wasExpanded && layoutState !== undefined ? undefined : 0)
      if (!wasExpanded) {
        resizeToken++
        lastRequestedPanelHeight = -1
        playMarkPlip()
      }
      expanded = true
      document.body.classList.add('expanded')
      composer.setAttribute('aria-hidden', 'false')
      assignPinned(true)
      let state
      try {
        state = await api.setExpanded?.(true, targetHeight)
      } catch {
        state = undefined
      }
      if (!expanded) return
      if (state !== null && typeof state === 'object') applyLayout(state)
      syncPanelVisibility()
      renderVoiceCaption()
      syncCapsule()
      syncVoiceButton()
      syncGif()
      syncIndicator()
      positionJumpToLatest()
      if (followBottom) scheduleScrollToLatest()
      schedulePanelResize()
      return
    }
    if (!force && (asking() || tccGateVisible)) return
    expanded = false
    dropdownOpen = false
    historyOpen = false
    historyList.hidden = true
    setPermissionOpen(false)
    resizeToken++
    document.body.classList.remove('expanded', 'conversation-open')
    composer.setAttribute('aria-hidden', 'true')
    if (document.activeElement === prompt || composer.contains(document.activeElement)) prompt.blur()
    syncPanelVisibility()
    assignPinned(false)
    let state
    try {
      state = await api.setExpanded?.(false)
    } catch {
      state = undefined
    }
    if (state !== null && typeof state === 'object') applyLayout(state)
    renderVoiceCaption()
    syncCapsule()
    syncVoiceButton()
    syncGif()
    syncIndicator()
  }

  /** Attachments (selection / lasso) bring the input bar and conversation into view. */
  async function showWorkPanel() {
    if (pageClosed()) return
    await setExpanded(true)
    dropdownOpen = true
    syncPanelVisibility()
    pinBall()
    schedulePanelResize()
  }

  /**
   * Lock the two conversation-switch controls while this conversation's agent works.
   */
  function setWorkLocked(locked) {
    if (pageClosed()) return
    workLocked = locked
    document.body.classList.toggle('work-locked', locked)
    applyLockedLabels()
  }

  /** Tooltips are the only explanation available to a pointer that never clicks. */
  function applyLockedLabels() {
    historyButton.title = workLocked ? messages.historyLocked : messages.history
    newConversation.title = workLocked ? messages.newLocked : messages.fresh
  }

  /**
   * One inline notice over the bar, never a dialog. A second notice restarts the timer.
   */
  function showHint(text) {
    if (pageClosed() || text === '') return
    hint.textContent = text
    hint.hidden = false
    if (hintTimer !== undefined) clearTimeout(hintTimer)
    hintTimer = setTimeout(() => {
      hintTimer = undefined
      hint.hidden = true
    }, HINT_MS)
  }

  /** Stop button, panel stop and capsule Stop all take the same bridge to the host. */
  function requestStop() {
    if (running) userStopRequested = true
    api.stop()
  }

  /**
   * Indicator state: waiting > acting/thinking > error > idle. `acting` means a
   * tool block is running; `thinking` is a running turn between tool calls.
   */
  function toolActive() {
    for (const node of blocks.values()) {
      if (node.dataset.kind === 'tool' && (node.dataset.state === 'running' || node.dataset.state === 'preparing')) return true
    }
    return false
  }

  function indicatorState() {
    if (asking()) return 'waiting'
    if (running) return toolActive() ? 'acting' : 'thinking'
    if (userStopSuppressed) return 'idle'
    if (indicatorError) return 'error'
    return 'idle'
  }

  function stateLabel(state) {
    if (state === 'thinking') return messages.stateThinking
    if (state === 'acting') return messages.stateActing
    if (state === 'waiting') return messages.stateWaiting
    if (state === 'error') return messages.stateError
    return messages.stateIdle
  }

  /**
   * What the glass capsule should show right now (null = only the mark is visible).
   * Running work always keeps its Stop button; idle speaking/listening is a waveform.
   */
  function capsuleView() {
    const state = indicatorState()
    const visual = voiceVisualState()
    if (state === 'waiting') return { kind: 'waiting', text: messages.stateWaiting, showStop: false }
    if (state === 'thinking' || state === 'acting') {
      const detail = hostStatus.trim()
      return {
        kind: 'working',
        text: detail !== '' ? detail : state === 'acting' ? messages.stateActing : messages.stateThinking,
        showStop: true,
      }
    }
    if (visual === 'speaking') return { kind: 'speaking', text: messages.stateSpeaking, showStop: false }
    if (visual === 'listening') return { kind: 'listening', text: messages.voiceListening, showStop: false }
    if (state === 'error') return { kind: 'error', text: messages.stateError, showStop: false }
    return null
  }

  function syncCapsule() {
    if (pageClosed()) return
    const view = capsuleView()
    const visual = voiceVisualState()
    const visible = view !== null
    capsule.dataset.kind = view?.kind ?? 'idle'
    capsule.dataset.voice = visual
    const text = view?.text ?? ''
    if (statusLine !== null && statusLine.textContent !== text) statusLine.textContent = text
    stop.hidden = !(view?.showStop === true)
    panelStop.hidden = !(expanded && running)
    capsule.hidden = !visible
    const onScreen = visible && (!expanded || view.kind === 'waiting')
    capsule.setAttribute('aria-hidden', String(!onScreen))
    const signature = visible ? `${view.kind}|${text}|${view.showStop ? 1 : 0}|${visual}` : ''
    if (visible && !expanded && signature !== lastCapsuleSignature) {
      capsule.classList.remove('is-morphing')
      void capsule.offsetWidth
      capsule.classList.add('is-morphing')
    }
    lastCapsuleSignature = signature
    if (visible) {
      const label = view.kind === 'listening' || view.kind === 'speaking'
        ? messages.voiceStop
        : view.kind === 'waiting'
          ? messages.stateWaiting
          : view.kind === 'working'
            ? messages.stateActing
            : messages.conversationOpenTitle
      capsuleMain.setAttribute('aria-label', label)
      capsuleMain.title = label
    }
    capsuleMain.tabIndex = onScreen ? 0 : -1
  }

  function syncIndicator() {
    if (pageClosed()) return
    const state = indicatorState()
    document.body.dataset.state = state
    if (indicator !== null) indicator.dataset.state = state
    syncCapsule()
  }

  function toggleVoice() {
    if (typeof api.toggleVoice === 'function') {
      api.toggleVoice()
      return true
    }
    return false
  }

  function activateCapsule() {
    if (pageClosed() || expanded) return
    const kind = capsule.dataset.kind
    const visual = voiceVisualState()
    if (kind === 'listening' || kind === 'speaking') {
      toggleVoice()
      return
    }
    if (kind === 'waiting') {
      void openInput({ focus: false })
      return
    }
    void openInput({ focus: true })
  }

  /**
   * Ctrl+D (host -> helper typing-toggle): listening -> pause + open typing input;
   * otherwise -> resume continuous listening + collapse the input.
   */
  function handleTypingToggle() {
    const listening = voiceMode === 'command' || voiceMode === 'interject'
    toggleVoice()
    if (listening) {
      void openInput({ focus: true })
    } else {
      prompt.blur()
      void closeInput(true)
    }
  }

  // ── Voice visuals ──────────────────────────────────────────────────────
  // Presentation only: the host owns capture, ASR, TTS and prompt dispatch.
  // `command` and `interject` listen; `wake` and `off` add no listening light.
  // Speaking is only meaningful while listening is active.
  function voiceVisualState() {
    if (voiceMode !== 'command' && voiceMode !== 'interject') return 'off'
    return voiceSpeaking ? 'speaking' : 'listening'
  }

  function stopVoiceCaptionTimer() {
    if (voiceCaptionTimer === undefined) return
    clearTimeout(voiceCaptionTimer)
    voiceCaptionTimer = undefined
  }

  function clearVoiceFinal() {
    stopVoiceCaptionTimer()
    if (voiceFinal === '') return
    voiceFinal = ''
    renderVoiceCaption()
  }

  /** A screen-reader live echo; the visible hint lives in the capsule and input placeholder. */
  function renderVoiceCaption() {
    if (pageClosed() || voiceCaption === null || voiceCaptionText === null) return
    const listening = voiceVisualState() === 'listening'
    const fromPrompt = voiceFinal !== ''
    const text = fromPrompt ? voiceFinal : listening ? messages.voiceListening : ''
    const show = expanded && text !== ''
    voiceCaption.hidden = !show
    if (voiceCaptionText.textContent !== text) voiceCaptionText.textContent = text
    const source = fromPrompt ? 'prompt' : 'listening'
    if (voiceCaption.dataset.source !== source) voiceCaption.dataset.source = source
  }

  function updatePromptPlaceholder() {
    const empty = promptText(prompt).trim() === ''
    // Contenteditable editing (Backspace/Ctrl+A/IME) often leaves <br> or
    // <div><br></div> behind even though the draft is visually empty. The ::after
    // placeholder then renders on the next line below that residue and only its top
    // half shows at the bottom of the 38px viewport. Remove empty DOM residue and
    // reset scroll before choosing the hint, including on chip dismiss/voice changes.
    if (empty && !promptComposing && prompt.childNodes.length > 0) prompt.replaceChildren()
    if (empty && !promptComposing) {
      prompt.scrollTop = 0
      prompt.scrollLeft = 0
    }
    const listening = voiceVisualState() === 'listening' && empty
    // A circled screenshot turns the empty input into a light hint: speaking now
    // sends it with the next utterance, and typing + Enter sends it with lassoId.
    const text = attachedLasso !== undefined && empty
      ? messages.circleHint
      : listening ? messages.listeningPlaceholder : messages.placeholder
    if (prompt.dataset.placeholder !== text) prompt.dataset.placeholder = text
  }

  function syncVoiceButton() {
    if (pageClosed() || voiceToggle === null) return
    const visual = voiceVisualState()
    voiceToggle.dataset.voice = visual
    const listening = visual === 'listening' || visual === 'speaking'
    voiceToggle.setAttribute('aria-pressed', String(listening))
    const label = listening ? messages.voiceStop : messages.voiceStart
    voiceToggle.setAttribute('aria-label', label)
    voiceToggle.title = messages.voiceToggleTitle
    updatePromptPlaceholder()
  }

  function syncVoiceUI() {
    if (pageClosed()) return
    const visual = voiceVisualState()
    document.body.dataset.voiceState = visual
    document.body.dataset.voiceMode = voiceMode
    document.body.dataset.voiceSpeech = voiceSpeechOpen ? 'open' : 'closed'
    document.body.classList.toggle('voice-listening', visual === 'listening')
    document.body.classList.toggle('voice-speaking', visual === 'speaking')
    if (indicator !== null) indicator.dataset.voiceState = visual
    if (visual === 'off') {
      voiceLevel = 0
      document.documentElement.style.setProperty('--voice-level', '0')
    }
    renderVoiceCaption()
    syncVoiceButton()
    syncCapsule()
  }

  function setVoiceMode(mode) {
    if (mode !== 'off' && mode !== 'wake' && mode !== 'command' && mode !== 'interject') return
    voiceMode = mode
    if (mode === 'off' || mode === 'wake') {
      voiceSpeaking = false
      voiceSpeechOpen = false
      voiceLevel = 0
      stopVoiceCaptionTimer()
      voiceFinal = ''
    }
    syncVoiceUI()
  }

  function setVoiceLevel(level) {
    if (typeof level !== 'number' || !Number.isFinite(level)) return
    if (voiceVisualState() === 'off') return
    voiceLevel = Math.max(0, Math.min(1, level))
    document.documentElement.style.setProperty('--voice-level', voiceLevel.toFixed(3))
  }

  function setVoiceSpeaking(speaking) {
    if (typeof speaking !== 'boolean') return
    const active = voiceMode === 'command' || voiceMode === 'interject'
    const next = active && speaking
    if (voiceSpeaking === next) return
    voiceSpeaking = next
    if (next) {
      stopVoiceCaptionTimer()
      voiceFinal = ''
    }
    syncVoiceUI()
  }

  function setVoiceSpeech(open) {
    if (typeof open !== 'boolean') return
    if (voiceVisualState() === 'off') return
    const next = open === true
    if (voiceSpeechOpen === next) return
    voiceSpeechOpen = next
    if (next) {
      stopVoiceCaptionTimer()
      voiceFinal = ''
    }
    syncVoiceUI()
  }

  /** A final recognized utterance: show it briefly; never write it into the real transcript. */
  function showVoiceFinal(text) {
    if (typeof text !== 'string') return
    const spoken = text.trim()
    if (spoken === '') return
    if (voiceMode !== 'command' && voiceMode !== 'interject') return
    stopVoiceCaptionTimer()
    voiceFinal = spoken
    voiceSpeechOpen = false
    syncVoiceUI()
    voiceCaptionTimer = setTimeout(() => {
      voiceCaptionTimer = undefined
      voiceFinal = ''
      renderVoiceCaption()
    }, VOICE_CAPTION_MS)
  }

  function reportPinned() {
    if (typeof api.reportPinned === 'function') api.reportPinned(pinned)
  }

  function assignPinned(next) {
    if (pinned === next) return
    pinned = next
    document.body.classList.toggle('pinned', pinned)
    reportPinned()
  }

  /** Input clicks/focus pin the voice session to this conversation. */
  function pinBall() {
    assignPinned(true)
  }

  async function pinFromHost() {
    assignPinned(true)
    await setExpanded(true)
  }

  function unpinFromHost() {
    assignPinned(false)
    if (expanded && !asking() && !tccGateVisible) void closeInput(true)
  }

  function draftOverflows() {
    return prompt.scrollHeight > prompt.clientHeight + 1
  }

  function syncComposerHeight() {
    const empty = promptText(prompt).trim() === ''
    prompt.classList.toggle('prompt-empty', empty)
    // updatePromptPlaceholder() also normalizes empty contenteditable residue and
    // resets both scroll axes so the hint never stays half-clipped at the bottom.
    updatePromptPlaceholder()
  }

  function clearPrompt() {
    prompt.replaceChildren()
    prompt.scrollTop = 0
    prompt.scrollLeft = 0
    prompt.classList.add('prompt-empty')
    updatePromptPlaceholder()
  }

  function refreshProcessLabel(group) {
    if (!group) return
    const elapsedMs = group.live
      ? group.startedAt === undefined ? undefined : Date.now() - group.startedAt
      : group.elapsedMs
    const title = !group.live && group.tools.size > 0
      ? processTitle([...group.tools], messages === zh)
      : undefined
    group.label.textContent = processLabel({
      zh: messages === zh,
      running: group.live,
      elapsedMs,
      title,
    })
  }

  function setProcessOpen(group, open) {
    if (!group) return
    group.preferredOpen = open
    const foldable = group.bodies.some((body) => body.childElementCount > 0)
    const shown = open && foldable
    group.section.toggleAttribute('data-open', shown)
    group.header.toggleAttribute('data-open', shown)
    group.header.disabled = !foldable
    group.chevron.hidden = !foldable
    if (foldable) group.header.setAttribute('aria-expanded', String(shown))
    else group.header.removeAttribute('aria-expanded')
  }

  function freezeProcess(group) {
    if (!group?.live) return
    group.elapsedMs = group.startedAt === undefined ? undefined : Date.now() - group.startedAt
    group.live = false
  }

  function stopProcessClock() {
    if (processClock === undefined) return
    clearInterval(processClock)
    processClock = undefined
  }

  function startProcessClock() {
    stopProcessClock()
    processClock = setInterval(() => {
      if (processGroup?.live) refreshProcessLabel(processGroup)
    }, 1000)
  }

  function closeProcess() {
    const group = processGroup
    if (!group) return
    stopProcessClock()
    freezeProcess(group)
    refreshProcessLabel(group)
    setProcessOpen(group, false)
    processGroup = undefined
  }

  function ensureProcess() {
    if (processGroup) return processGroup
    const section = document.createElement('section')
    section.className = 'turn'
    const header = document.createElement('button')
    header.type = 'button'
    header.className = 'process'
    const label = document.createElement('span')
    label.className = 'process-label'
    const chevron = icon(CHEVRON_DOWN)
    chevron.classList.add('process-chevron')
    header.append(label, chevron)
    section.append(header)
    const loose = []
    let anchor = null
    for (const child of transcript.children) {
      if (child.dataset?.kind === 'user') {
        loose.length = 0
        anchor = null
        continue
      }
      if (child.dataset?.kind === 'assistant') {
        if (anchor === null) anchor = child
        loose.push(child)
      }
    }
    if (anchor) transcript.insertBefore(section, anchor)
    else transcript.append(section)
    for (const node of loose) section.append(node)
    const live = running
    const group = {
      section, header, label, chevron, bodies: [], current: undefined, live,
      startedAt: live ? Date.now() : undefined,
      elapsedMs: undefined,
      preferredOpen: live,
      tools: new Set(),
    }
    processGroup = group
    header.addEventListener('click', () => {
      if (header.disabled) return
      setProcessOpen(group, !section.hasAttribute('data-open'))
    })
    setProcessOpen(group, live)
    refreshProcessLabel(group)
    if (live) startProcessClock()
    return group
  }

  function syncThinkPreview(node) {
    const summary = node.querySelector('.think-summary-text')?.textContent ?? ''
    node.toggleAttribute('data-preview', !node.hasAttribute('data-expanded') && summary !== '')
  }

  function createThink(node, options = {}) {
    const iconMarkup = options.iconMarkup ?? THINK
    node.dataset.variant = 'think'
    const status = document.createElement('span')
    status.className = 'visually-hidden'
    const disclosure = document.createElement('div')
    disclosure.className = 'think-disclosure'
    const row = document.createElement('div')
    row.className = 'think-row'
    row.setAttribute('role', 'button')
    row.tabIndex = 0
    row.setAttribute('aria-expanded', 'false')
    const leading = document.createElement('span')
    leading.className = 'think-leading'
    const idle = document.createElement('span')
    idle.className = 'think-icon-idle'
    idle.append(icon(iconMarkup))
    const hover = document.createElement('span')
    hover.className = 'think-chevron-hover'
    hover.append(icon(CHEVRON_DOWN))
    const openChevron = document.createElement('span')
    openChevron.className = 'think-chevron-open'
    openChevron.append(icon(CHEVRON_UP))
    leading.append(idle, hover, openChevron)
    const title = document.createElement('span')
    title.className = 'think-title'
    title.textContent = options.title ?? messages.think
    const separator = document.createElement('span')
    separator.className = 'think-separator'
    separator.setAttribute('aria-hidden', 'true')
    const summary = document.createElement('span')
    summary.className = 'think-summary'
    const summaryText = document.createElement('span')
    summaryText.className = 'think-summary-text'
    summary.append(summaryText)
    row.append(leading, title, separator, summary)
    const body = document.createElement('div')
    body.className = 'think-body'
    disclosure.append(row, body)
    node.append(status, disclosure)
    // A notice card ships settled: its one-line summary and body are filled here.
    if (options.summary !== undefined) {
      summaryText.textContent = options.summary
      node.dataset.preview = 'true'
    }
    if (options.body !== undefined) renderMarkdownBody(body, options.body, { compact: true })
    const toggle = () => {
      const open = !node.hasAttribute('data-expanded')
      node.toggleAttribute('data-expanded', open)
      disclosure.toggleAttribute('data-open', open)
      row.setAttribute('aria-expanded', String(open))
      syncThinkPreview(node)
    }
    row.addEventListener('click', toggle)
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      toggle()
    })
  }

  /**
   * Chronological placement, as in Harness: replies sit between the process
   * runs that produced them. Thinking and tool blocks join the trailing
   * process body; a reply closes that run, so later tools open a new one.
   */
  function placeBlock(node, kind) {
    if (kind === 'user' || kind === 'notice') {
      closeProcess()
      transcript.append(node)
      return
    }
    // With no turn section at all a reply stays loose; the next thinking/tool block scoops it in.
    if (kind === 'assistant' && processGroup === undefined) {
      transcript.append(node)
      return
    }
    const group = ensureProcess()
    if (kind === 'assistant') {
      group.current = undefined
      group.section.append(node)
      return
    }
    let body = group.current
    if (body === undefined) {
      body = document.createElement('div')
      body.className = 'process-body'
      group.section.append(body)
      group.bodies.push(body)
      group.current = body
    }
    body.append(node)
    setProcessOpen(group, group.preferredOpen === true)
  }

  const CHAT_READ_MAX_LINES = 8
  const CHAT_SEARCH_MAX_LINES = 8
  const CHAT_DIFF_MAX_LINES = 9

  function toolIcon(name) {
    if (name === 'web_search') return icon(GLOBE)
    if (name === 'web_fetch' || name === 'read' || name === 'read_image') return icon(BROWSE)
    switch (classifyTool(name)) {
      case 'bash': return icon(API)
      case 'search': return icon(SEARCH)
      case 'write':
      case 'edit': return icon(EDIT)
      case 'code': return icon(CODE)
      default: return icon(SPARKLE)
    }
  }

  async function writeClipboard(text) {
    // Main-process write: renderer clipboard APIs reject while the ball window
    // rests unfocused ("Document is not focused").
    if (typeof api?.copy === 'function') {
      api.copy(text)
      return true
    }
    if (navigator.clipboard?.writeText !== undefined) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false
      }
    }
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    let copied = false
    try {
      copied = document.execCommand('copy')
    } catch {
      copied = false
    }
    area.remove()
    return copied
  }

  function copyToClipboard(text, button) {
    const restore = () => {
      button.textContent = chatLabels.copy
      delete button.dataset.copied
    }
    const done = () => {
      button.textContent = chatLabels.copied
      button.dataset.copied = 'true'
      setTimeout(restore, 1600)
    }
    void writeClipboard(text).then((ok) => {
      if (ok) done()
      else restore()
    })
  }

  /**
   * Icon copy button for message chrome (MessageIconActions): copy glyph,
   * brief check mark once the clipboard write resolves.
   */
  function messageCopyButton(getText) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'msg-copy'
    button.title = chatLabels.copy
    button.append(icon(COPY))
    let revertTimer
    const reset = () => {
      delete button.dataset.copied
      button.title = chatLabels.copy
      button.replaceChildren(icon(COPY))
    }
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      if (button.dataset.copied === 'true') return
      void writeClipboard(getText()).then((ok) => {
        if (!ok) return
        clearTimeout(revertTimer)
        button.dataset.copied = 'true'
        button.title = chatLabels.copied
        button.replaceChildren(icon(CHECK))
        revertTimer = setTimeout(reset, 1200)
      })
    })
    return button
  }

  /** Usage pill text: "12.3K tok", hidden entirely when no usage arrived. */
  function usagePill(node, block) {
    const pill = node.querySelector('.am-usage')
    const total = block.running ? null : tokenUsageTotal(block.usage)
    pill.hidden = total === null
    if (total !== null) {
      pill.textContent = usageText.count(formatTokenCount(total))
      pill.title = usageText.title
    }
  }

  /**
   * Wire a card's own copy button (terminal, read, search) to the text it owns.
   * Cards are rebuilt on every update, so the binding happens at construction;
   * the wired flag keeps the markdown pass from re-binding the button. The
   * reader runs at click time, so the clipboard follows the rows on screen.
   */
  function copyText(button, read) {
    button.dataset.wired = 'true'
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      copyToClipboard(read(), button)
    })
  }

  function wireCopyButtons(root) {
    for (const button of root.querySelectorAll('.cb-copy, .term-copy, .search-copy')) {
      if (button.dataset.wired === 'true') continue
      button.dataset.wired = 'true'
      button.addEventListener('click', (event) => {
        event.stopPropagation()
        const block = button.closest('.cb, .term, .search')
        const code = block?.querySelector('pre')?.textContent ?? ''
        copyToClipboard(code, button)
      })
    }
  }

  function renderMarkdownBody(element, text, { compact = false, live = false } = {}) {
    element.innerHTML = renderMarkdown(text, { compact, copyLabel: chatLabels.copy, live })
    wireCopyButtons(element)
    // Shiki and KaTeX run on settled content only; re-highlighting and
    // re-typesetting every delta is too costly while streaming, and a
    // half-arrived `$` or `\frac{` would flash a typeset error mid-stream.
    if (!live) {
      void upgradeCodeBlocks(element)
      void typesetMath(element)
    }
  }

  function shimmer(element, active) {
    if (active) element.setAttribute('data-text-shimmer', '')
    else element.removeAttribute('data-text-shimmer')
  }

  /** Bounded row list with the primitives' ghost "… N more" expander. */
  function cappedRows(target, rows, cap) {
    target.replaceChildren()
    const show = rows.slice(0, cap)
    for (const row of show) target.append(row)
    if (rows.length <= cap) return
    const hidden = rows.slice(cap)
    const expand = document.createElement('button')
    expand.type = 'button'
    expand.className = 'card-expand'
    expand.textContent = `… ${hidden.length}`
    let open = false
    expand.addEventListener('click', (event) => {
      event.stopPropagation()
      open = !open
      for (const row of hidden) {
        if (open) target.insertBefore(row, expand)
        else row.remove()
      }
      expand.textContent = open ? chatLabels.collapse : `… ${hidden.length}`
    })
    target.append(expand)
  }

  function buildTerminalCard(model) {
    const card = document.createElement('div')
    card.className = 'term'
    card.setAttribute('data-body', 'true')
    const header = document.createElement('div')
    header.className = 'term-header'
    const prompt = document.createElement('div')
    prompt.className = 'term-prompt'
    const line = document.createElement('div')
    line.className = 'term-prompt-line'
    const command = document.createElement('span')
    command.className = 'term-command'
    command.textContent = model.command
    line.append(command)
    const failed = terminalFailed(model)
    const status = document.createElement('span')
    status.className = 'term-status'
    if (model.signal !== undefined) status.textContent = chatLabels.signal(model.signal)
    else if (model.exitCode === undefined || model.exitCode === null) status.textContent = chatLabels.noExitCode
    else {
      status.textContent = chatLabels.exitCode(model.exitCode)
      if (model.exitCode === 0 && !failed) status.setAttribute('data-ok', 'true')
    }
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'term-copy'
    copy.textContent = chatLabels.copy
    prompt.append(line)
    header.append(prompt, status, copy)
    card.append(header)
    const output = document.createElement('div')
    output.className = 'term-output'
    const text = model.output ?? ''
    if (text === '') {
      const empty = document.createElement('div')
      empty.className = 'term-empty'
      empty.textContent = chatLabels.noOutput
      card.append(empty)
    } else {
      for (const row of text.split('\n')) {
        const lineEl = document.createElement('div')
        lineEl.className = 'term-line'
        lineEl.textContent = row
        output.append(lineEl)
      }
      card.append(output)
    }
    copyText(copy, () => terminalCopyText(
      card.querySelector('.term-command')?.textContent ?? '',
      [...card.querySelectorAll('.term-line')].map((line) => line.textContent ?? ''),
    ))
    return card
  }

  function buildDiffCard(model) {
    const card = document.createElement('div')
    card.className = 'diff'
    const body = document.createElement('div')
    body.className = 'diff-body'
    const rows = []
    for (const hunk of model.diffs) {
      const path = document.createElement('div')
      path.className = 'diff-line diff-path'
      path.textContent = hunk.path
      rows.push(path)
      for (const line of diffLines(hunk)) {
        const row = document.createElement('div')
        row.className = `diff-line diff-${line.kind}`
        row.textContent = line.text
        rows.push(row)
      }
    }
    cappedRows(body, rows, CHAT_DIFF_MAX_LINES)
    card.append(body)
    return card
  }

  function buildReadCard(model) {
    const card = document.createElement('div')
    card.className = 'cb'
    card.setAttribute('data-code-lang', model.lang ?? '')
    const bannerWrap = document.createElement('div')
    bannerWrap.className = 'cb-banner-wrap'
    const banner = document.createElement('div')
    banner.className = 'cb-banner'
    banner.setAttribute('data-code-block-banner', '')
    const info = document.createElement('div')
    info.className = 'cb-infostring'
    info.textContent = `${model.label} · ${chatLabels.readWindow(Math.min(model.lines.length, CHAT_READ_MAX_LINES), model.totalLines)}`
    const action = document.createElement('div')
    action.className = 'cb-action'
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'cb-copy'
    copy.textContent = chatLabels.copy
    action.append(copy)
    banner.append(info, action)
    bannerWrap.append(banner)
    card.append(bannerWrap)
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    const rows = model.lines.map((line) => {
      const row = document.createElement('div')
      row.className = 'read-line'
      const gutter = document.createElement('span')
      gutter.className = 'read-gutter'
      gutter.textContent = String(line.number)
      const content = document.createElement('span')
      content.className = 'read-content'
      content.textContent = line.text
      row.append(gutter, content)
      return row
    })
    const gutterWidth = `${String(model.totalLines).length + 1}ch`
    card.style.setProperty('--dsl-read-gutter', gutterWidth)
    cappedRows(code, rows, CHAT_READ_MAX_LINES)
    pre.append(code)
    card.append(pre)
    copyText(copy, () => readCopyText(
      [...card.querySelectorAll('.read-content')].map((content) => content.textContent ?? ''),
    ))
    return card
  }

  function buildSearchCard(cardModel) {
    const card = document.createElement('div')
    card.className = 'search'
    const header = document.createElement('div')
    header.className = 'search-header'
    const summary = document.createElement('div')
    summary.className = 'search-summary'
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'search-copy'
    copy.textContent = chatLabels.copy
    header.append(summary, copy)
    card.append(header)
    const body = document.createElement('div')
    body.className = 'search-body'
    const rows = []
    if (cardModel.kind === 'matches') {
      const shown = cardModel.files.reduce((total, file) => total + file.matches.length, 0)
      summary.textContent = chatLabels.matchesSummary(shown, cardModel.total, cardModel.files.length, cardModel.truncated)
      for (const file of cardModel.files) {
        const group = document.createElement('div')
        group.className = 'search-file-header'
        const path = document.createElement('span')
        path.className = 'search-file-path'
        path.textContent = file.path
        const count = document.createElement('span')
        count.className = 'search-file-count'
        count.textContent = String(file.matches.length)
        group.append(path, count)
        rows.push(group)
        for (const match of file.matches) {
          const line = document.createElement('div')
          line.className = 'search-line'
          const number = document.createElement('span')
          number.className = 'search-line-number'
          number.textContent = `${match.lineNumber}  `
          line.append(number)
          line.append(document.createTextNode(match.line))
          rows.push(line)
        }
      }
    } else {
      summary.textContent = chatLabels.pathsSummary(cardModel.paths.length, cardModel.total, cardModel.truncated)
      for (const path of cardModel.paths) {
        const line = document.createElement('div')
        line.className = 'search-line'
        line.textContent = path
        rows.push(line)
      }
    }
    if (rows.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'search-empty'
      empty.textContent = chatLabels.noResults
      card.append(empty)
    } else {
      cappedRows(body, rows, CHAT_SEARCH_MAX_LINES)
      card.append(body)
    }
    copyText(copy, () => searchCopyText(
      summary.textContent,
      [...card.querySelectorAll('.search-file-path, .search-line')].map((row) => row.textContent ?? ''),
    ))
    return card
  }

  function linkOrText(className, url, label) {
    if (!/^https?:\/\//i.test(url)) return document.createTextNode(label)
    const link = document.createElement('a')
    link.className = className
    link.href = url
    link.textContent = label
    return link
  }

  function buildWebCard(model) {
    const card = document.createElement('div')
    card.className = 'web'
    if (model.kind === 'fetch') {
      const fetch = document.createElement('div')
      fetch.className = 'web-fetch'
      fetch.append(linkOrText('web-fetch-url', model.url, model.url))
      const meta = document.createElement('div')
      meta.className = 'web-fetch-meta'
      const status = document.createElement('span')
      status.className = 'web-status'
      status.textContent = `HTTP ${model.statusCode}`
      meta.append(status)
      if (model.truncated) {
        const truncated = document.createElement('span')
        truncated.className = 'web-truncated'
        truncated.textContent = chatLabels.contentTruncated
        meta.append(truncated)
      }
      fetch.append(meta)
      card.append(fetch)
      return card
    }
    if (model.answer) {
      const answer = document.createElement('div')
      answer.className = 'web-answer'
      renderMarkdownBody(answer, model.answer)
      card.append(answer)
    }
    if (model.sources.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'web-empty'
      empty.textContent = chatLabels.webNoResults
      card.append(empty)
      return card
    }
    const sources = document.createElement('ol')
    sources.className = 'web-sources'
    for (const source of model.sources) {
      const item = document.createElement('li')
      item.className = 'web-source'
      item.append(linkOrText('web-source-link', source.url, source.title !== undefined && source.title !== '' ? source.title : source.url))
      if (source.snippet !== undefined && source.snippet !== '') {
        const snippet = document.createElement('div')
        snippet.className = 'web-snippet'
        snippet.textContent = source.snippet
        item.append(snippet)
      }
      if (source.publishedAt !== undefined && source.publishedAt !== '') {
        const published = document.createElement('div')
        published.className = 'web-published'
        published.textContent = source.publishedAt
        item.append(published)
      }
      sources.append(item)
    }
    card.append(sources)
    if (model.truncated) {
      const truncated = document.createElement('div')
      truncated.className = 'web-truncated'
      truncated.textContent = chatLabels.sourcesTruncated
      card.append(truncated)
    }
    return card
  }

  function buildIoCard(inputText, outputText, isError) {
    const card = document.createElement('div')
    card.className = 'tool-io-card'
    if (inputText !== null) {
      const section = document.createElement('div')
      section.className = 'tool-io-section'
      const label = document.createElement('span')
      label.className = 'tool-io-label'
      label.textContent = chatLabels.input
      const text = document.createElement('span')
      text.className = 'tool-io-text'
      text.textContent = inputText
      section.append(label, text)
      card.append(section)
    }
    if (inputText !== null && outputText !== null) {
      const divider = document.createElement('span')
      divider.className = 'tool-io-divider'
      card.append(divider)
    }
    if (outputText !== null) {
      const section = document.createElement('div')
      section.className = 'tool-io-section'
      const label = document.createElement('span')
      label.className = 'tool-io-label'
      label.textContent = chatLabels.output
      const text = document.createElement('span')
      text.className = 'tool-io-text'
      text.textContent = outputText
      if (isError) text.setAttribute('data-error', 'true')
      section.append(label, text)
      card.append(section)
    }
    return card
  }

  function updateToolNode(node, block) {
    const detail = block.detail
    const name = block.text
    const root = node.querySelector('.tool')
    const variant = classifyTool(name)
    const state = block.running === true
      ? detail?.args ? 'running' : 'preparing'
      : detail?.isError === true ? 'error' : node.dataset.state === 'stopped' ? 'stopped' : 'ok'
    root.dataset.tool = name
    root.dataset.variant = variant
    root.dataset.state = state
    node.dataset.state = state
    if (state === 'error' && !userStopSuppressed) indicatorError = true
    syncIndicator()

    node.querySelector('.visually-hidden').textContent = state === 'error' ? messages.failed
      : state === 'stopped' ? messages.stopped
        : state === 'running' || state === 'preparing' ? messages.running
          : ''

    const title = node.querySelector('.tool-title')
    title.textContent = toolTitle(name, messages === zh)
    shimmer(title, state === 'running' || state === 'preparing')

    const meta = parseMeta(detail?.meta)
    const terminal = terminalCardModel(name, detail?.args ?? '', detail?.result ? [{ type: 'text', text: detail.result }] : [])
    const read = terminal === null ? readCardModel(meta, detail?.result ? [{ type: 'text', text: detail.result }] : []) : null
    const search = read === null && terminal === null ? searchCardModel(meta) : null
    const web = search === null && read === null && terminal === null ? webCardModel(meta) : null
    const diff = terminal === null && read === null && search === null && web === null
      ? diffCardModel(name, detail?.args ?? '', detail?.isError === true, meta)
      : null

    const expandable = state !== 'preparing'
      && (Boolean(detail?.args) || Boolean(detail?.result) || terminal !== null || read !== null || search !== null || web !== null || diff !== null)
    const row = node.querySelector('.tool-row')
    root.toggleAttribute('data-expandable', expandable)
    row.toggleAttribute('data-expandable', expandable)
    if (!expandable) {
      root.removeAttribute('data-open')
      row.setAttribute('aria-expanded', 'false')
    }

    let summaryText
    if (state === 'error') {
      const first = firstLineOf(detail?.result ?? '')
      summaryText = first !== '' ? first : summaryFor(name, detail?.args ?? '')
    } else if (state === 'stopped') {
      summaryText = summaryFor(name, detail?.args ?? '')
    } else {
      summaryText = summaryFor(name, detail?.args ?? '')
    }
    const sep = node.querySelector('.tool-sep')
    const summary = node.querySelector('.tool-summary')
    const fileLink = node.querySelector('.tool-file-link')
    const suffix = node.querySelector('.tool-summary-suffix')
    const showCollapsed = summaryText !== '' && state !== 'preparing'
    sep.hidden = !showCollapsed
    summary.hidden = !showCollapsed
    summary.textContent = summaryText
    fileLink.hidden = true
    shimmer(summary, state === 'running')

    if (diff !== null && state !== 'error' && state !== 'stopped') {
      const totals = diffTotals(diff.diffs)
      suffix.hidden = false
      suffix.textContent = `+${totals.added} -${totals.removed}`
      suffix.className = 'tool-summary-suffix tool-diff-stat'
    } else {
      suffix.hidden = true
      suffix.textContent = ''
      suffix.className = 'tool-summary-suffix'
    }

    const bodyWrap = node.querySelector('.tool-body')
    bodyWrap.replaceChildren()
    if (terminal !== null) {
      bodyWrap.className = 'tool-body tool-terminal-body'
      bodyWrap.append(buildTerminalCard(terminal))
    } else if (diff !== null) {
      bodyWrap.className = 'tool-body tool-diff-body'
      bodyWrap.append(buildDiffCard(diff))
    } else if (read !== null) {
      bodyWrap.className = 'tool-body tool-read-body'
      bodyWrap.append(buildReadCard(read))
    } else if (search !== null) {
      bodyWrap.className = 'tool-body tool-search-body'
      bodyWrap.append(buildSearchCard(search.card))
      if (search.recovery !== undefined) {
        const recovery = document.createElement('div')
        recovery.className = 'tool-search-recovery'
        recovery.textContent = search.recovery
        bodyWrap.append(recovery)
      }
    } else if (web !== null) {
      bodyWrap.className = 'tool-body tool-web-body'
      bodyWrap.append(buildWebCard(web))
    } else {
      bodyWrap.className = 'tool-body'
      const input = formatToolBody(variant, detail?.args ?? '')
      const output = detail?.result ? detail.result : null
      if (input !== null || output !== null) {
        bodyWrap.append(buildIoCard(input, output, detail?.isError === true))
      }
    }
    if (processGroup !== undefined) processGroup.tools.add(name)
    refreshProcessLabel(processGroup)
  }

  function parseMeta(text) {
    if (typeof text !== 'string' || text === '') return null
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }

  function firstLineOf(text) {
    const newline = text.indexOf('\n')
    return newline === -1 ? text : text.slice(0, newline)
  }

  function summaryFor(name, argsRaw) {
    const variant = classifyTool(name)
    const base = deriveSummary(variant, argsRaw)
    if (variant !== 'others') return base
    return base === '' ? name : `${name} · ${base}`
  }

  function createToolNode(block) {
    const node = document.createElement('article')
    node.className = 'block'
    node.dataset.kind = 'tool'
    const root = document.createElement('div')
    root.className = 'tool'
    const status = document.createElement('span')
    status.className = 'visually-hidden'
    const row = document.createElement('div')
    row.className = 'tool-row'
    row.setAttribute('role', 'button')
    row.tabIndex = 0
    row.setAttribute('aria-expanded', 'false')
    const leading = document.createElement('span')
    leading.className = 'tool-leading'
    const idle = document.createElement('span')
    idle.className = 'tool-icon-idle'
    idle.append(toolIcon(block.text))
    const hover = document.createElement('span')
    hover.className = 'tool-chevron-hover'
    hover.append(icon(CHEVRON_DOWN))
    const open = document.createElement('span')
    open.className = 'tool-chevron-open'
    open.append(icon(CHEVRON_UP))
    leading.append(idle, hover, open)
    const title = document.createElement('span')
    title.className = 'tool-title'
    const sep = document.createElement('span')
    sep.className = 'tool-sep'
    sep.setAttribute('aria-hidden', 'true')
    const summary = document.createElement('span')
    summary.className = 'tool-summary'
    const suffix = document.createElement('span')
    suffix.className = 'tool-summary-suffix'
    suffix.hidden = true
    const fileLink = document.createElement('span')
    fileLink.className = 'tool-file-link'
    fileLink.hidden = true
    row.append(leading, title, sep, summary, suffix, fileLink)
    const body = document.createElement('div')
    body.className = 'tool-body'
    root.append(status, row, body)
    node.append(root)
    const toggle = () => {
      if (root.hasAttribute('data-expandable') === false) return
      const isOpen = !root.hasAttribute('data-open')
      root.toggleAttribute('data-open', isOpen)
      row.setAttribute('aria-expanded', String(isOpen))
    }
    row.addEventListener('click', toggle)
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      toggle()
    })
    return node
  }

  /** Per-node raw text the message copy button writes (raw markdown, as Harness). */
  const messageCopyText = new WeakMap()

  function updateAssistantNode(node, block) {
    const body = node.querySelector('.am-body')
    renderMarkdownBody(body, block.text, { live: block.running === true })
    const record = messageCopyText.get(node)
    if (record) record.text = block.text
    const actions = node.querySelector('.am-actions')
    if (actions) actions.hidden = block.running === true
    usagePill(node, block)
    const existing = node.querySelector('.am-stopped')
    if (block.interrupted === true) {
      const chip = existing ?? document.createElement('span')
      chip.className = 'am-stopped'
      chip.textContent = messages.stopped
      if (existing === null) body.append(chip)
    } else {
      existing?.remove()
    }
  }

  /** The notice card's one-line summary: its first non-empty line. */
  function noticeSummary(text) {
    return String(text).split('\n').find((line) => line.trim() !== '') ?? ''
  }

  /**
   * Mark a block as display-only.
   *
   * A translation is shown like any other exchange but is not in the conversation, so the
   * reader needs one visible cue that the model cannot see it. The badge lives inside the
   * block, which keeps it moving with the block through folding and re-renders.
   */
  function syncLocalBadge(node, block) {
    const wanted = block.local === true
    let badge = node.querySelector('.local-badge')
    if (!wanted) {
      badge?.remove()
      return
    }
    if (badge === null) {
      badge = document.createElement('span')
      badge.className = 'local-badge'
      node.append(badge)
    }
    badge.textContent = messages.localBadge
    badge.title = messages.localBadgeTitle
  }

  function userImageKey(image) {
    return `${image.attachmentId}:${image.bytes}`
  }

  function syncUserImage(node, image) {
    const shot = node.querySelector('.user-shot')
    if (shot === null) return
    if (image === null || typeof image !== 'object' || typeof image.attachmentId !== 'string') {
      shot.hidden = true
      userImages.delete(node)
      return
    }
    userImages.set(node, image)
    shot.hidden = false
    const picture = shot.querySelector('img')
    const key = userImageKey(image)
    if (picture.dataset.imageKey === key) return
    picture.dataset.imageKey = key
    picture.removeAttribute('src')
    const cached = userImageSrc.get(key)
    if (cached !== undefined) {
      picture.src = cached
      return
    }
    void (async () => {
      let src = await api.loadImage?.(image, true)
      // Older hosts may fail the compressed-thumbnail projection; the durable
      // original is still the exact screenshot and must remain visible in history.
      if ((typeof src !== 'string' || src === '') && typeof api.loadImage === 'function') src = await api.loadImage(image, false)
      if (typeof src !== 'string' || src === '') return
      userImageSrc.set(key, src)
      if (picture.dataset.imageKey === key) picture.src = src
    })()
  }

  function upsertBlock(block) {
    if (typeof block?.key !== 'string' || typeof block.text !== 'string') return
    blockData.set(block.key, block)
    let node = blocks.get(block.key)
    if (node === undefined) {
      if (block.kind === 'user') {
        node = document.createElement('div')
        node.className = 'user-row'
        node.dataset.kind = 'user'
        const shot = document.createElement('button')
        shot.type = 'button'
        shot.className = 'user-shot'
        shot.hidden = true
        const picture = document.createElement('img')
        picture.alt = ''
        shot.append(picture)
        shot.addEventListener('click', () => {
          const image = userImages.get(node)
          if (image !== undefined) void api.previewImage?.(image)
        })
        const bubble = document.createElement('div')
        bubble.className = 'user-bubble'
        const actions = document.createElement('div')
        actions.className = 'user-actions'
        actions.append(messageCopyButton(() => bubble.textContent ?? ''))
        node.append(shot, bubble, actions)
      } else if (block.kind === 'notice') {
        node = document.createElement('article')
        node.className = 'block'
        node.dataset.kind = 'notice'
        // Folded like the main window's process cards: one summary line until clicked.
        createThink(node, {
          iconMarkup: SPARKLE,
          title: messages.noticeTitle,
          summary: noticeSummary(block.text),
          body: block.text,
        })
      } else if (block.kind === 'assistant') {
        node = document.createElement('article')
        node.className = 'block'
        node.dataset.kind = 'assistant'
        const root = document.createElement('div')
        root.className = 'am'
        const body = document.createElement('div')
        body.className = 'am-body'
        const actions = document.createElement('div')
        actions.className = 'am-actions'
        actions.hidden = true
        const copyRecord = { text: '' }
        messageCopyText.set(node, copyRecord)
        actions.append(messageCopyButton(() => copyRecord.text))
        const usage = document.createElement('span')
        usage.className = 'am-usage'
        usage.hidden = true
        actions.append(usage)
        root.append(body, actions)
        node.append(root)
      } else if (block.kind === 'tool') {
        node = createToolNode(block)
      } else {
        node = document.createElement('article')
        node.className = 'block'
        node.dataset.kind = 'reasoning'
        createThink(node)
      }
      blocks.set(block.key, node)
      placeBlock(node, block.kind)
      // Late layout inside a block (highlighting, math, an image) must re-anchor the
      // transcript bottom; observing each block catches that without polling.
      transcriptResize.observe(node)
    }
    if (block.kind !== 'tool') node.dataset.state = block.running ? 'running' : 'ok'
    // A local block is display-only: a translation the ball rendered without putting it
    // in the conversation. The badge is what tells the reader the model never saw it.
    node.toggleAttribute('data-local', block.local === true)
    syncLocalBadge(node, block)
    // A folded turn keeps only the final answer visible (Harness turn-process fold).
    node.toggleAttribute('data-response', block.response === true)
    if (block.kind === 'user') {
      node.querySelector('.user-bubble').textContent = block.text
      syncUserImage(node, block.image)
    } else if (block.kind === 'notice') {
      // Settled at creation; nothing per-update.
    } else if (block.kind === 'reasoning') {
      const summary = reasoningSummary(block.text, block.running === true)
      node.querySelector('.think-summary-text').textContent = summary
      const preview = node.querySelector('.think-summary')
      if (block.running) preview.setAttribute('data-streaming', 'true')
      else preview.removeAttribute('data-streaming')
      node.querySelector('.visually-hidden').textContent = block.running ? messages.running : ''
      renderMarkdownBody(node.querySelector('.think-body'), block.text, { compact: true, live: block.running === true })
      syncThinkPreview(node)
    } else if (block.kind === 'tool') {
      updateToolNode(node, block)
    } else {
      updateAssistantNode(node, block)
    }
  }

  /**
   * Transcript events apply in arrival order on one animation frame, so a turn
   * marker never lands before the blocks queued ahead of it. The view follows the
   * newest content while the reader is at the bottom; scrolling up pauses it and
   * brings back the "jump to latest" pill.
   */
  const staged = []
  let stagedFrame

  function positionJumpToLatest() {
    if (jumpToLatest === null || jumpToLatest.hidden) return
    // Offsets are layout values, so the pill keeps its place while the panel scales in
    // or out; getBoundingClientRect would apply that transform twice.
    jumpToLatest.style.right = `${Math.max(12, panel.clientWidth - transcript.offsetLeft - transcript.offsetWidth + 12)}px`
    jumpToLatest.style.bottom = `${Math.max(12, panel.clientHeight - transcript.offsetTop - transcript.offsetHeight + 12)}px`
  }

  function updateJumpToLatest() {
    if (jumpToLatest === null) return
    const overflowing = transcript.scrollHeight > transcript.clientHeight + 1
    jumpToLatest.hidden = !overflowing || followBottom
    if (!jumpToLatest.hidden) positionJumpToLatest()
  }

  function scrollToLatest({ smooth = false } = {}) {
    if (!followBottom) return
    programmaticScrollUntil = performance.now() + (smooth ? 600 : 120)
    transcript.scrollTo({
      top: transcript.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    })
    updateJumpToLatest()
  }

  function scheduleScrollToLatest() {
    if (bottomFrame !== undefined) return
    bottomFrame = requestAnimationFrame(() => {
      bottomFrame = undefined
      if (followBottom) scrollToLatest()
    })
  }

  /** Force the next frames to follow the bottom, even if the reader was scrolled up. */
  function pinToLatest({ smooth = false } = {}) {
    followBottom = true
    updateJumpToLatest()
    if (smooth) scrollToLatest({ smooth: true })
    else scheduleScrollToLatest()
  }

  updateJumpToLatest()

  transcript.addEventListener('scroll', () => {
    if (performance.now() < programmaticScrollUntil) return
    const next = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= BOTTOM_EPSILON_PX
    if (next === followBottom) return
    followBottom = next
    updateJumpToLatest()
  }, { passive: true })

  // A block can grow after its frame (Shiki, KaTeX, images, a tool card), and the
  // transcript itself changes size when the composer or the panel grows. Re-anchor on
  // either so a late layout pass cannot leave the newest line below the fold.
  const transcriptResize = new ResizeObserver(() => {
    positionJumpToLatest()
    if (followBottom) scheduleScrollToLatest()
    else updateJumpToLatest()
    schedulePanelResize()
  })
  transcriptResize.observe(transcript)

  if (jumpToLatest !== null) {
    jumpToLatest.addEventListener('click', () => { pinToLatest() })
  }

  function stage(message) {
    staged.push(message)
    stagedFrame ??= requestAnimationFrame(() => {
      stagedFrame = undefined
      const list = staged.splice(0)
      let forceFollow = false
      for (const item of list) {
        // A card that fails to render must not swallow the rest of the frame.
        try {
          // A user block is something the reader just did: their message, a translation,
          // or the echo of a send. It must be brought into view even if they were reading
          // older content when it arrived.
          if (item.type === 'block' && item.kind === 'user') {
            forceFollow = true
            // The real sent bubble supersedes the temporary spoken-prompt subtitle.
            clearVoiceFinal()
          }
          if (item.type === 'block') upsertBlock(item)
          else if (item.type === 'block-drop') removeBlock(item.key)
          else if (item.type === 'turn') setRunning(item.running === true, item.interrupted === true, item.snapshot === true)
          else if (item.type === 'takeover') {
            // The user touched the keyboard or mouse: the host is stopping the turn. Keep the
            // indicator idle rather than red, and say so above the composer.
            userStopSuppressed = true
            indicatorError = false
            showHint(messages.takeover)
            syncIndicator()
          }
          else if (item.type === 'reset') clearTranscript()
        } catch (error) {
          console.error('dsh-skydive: transcript frame item failed', item, error)
        }
      }
      if (forceFollow) followBottom = true
      if (followBottom) scrollToLatest()
      else updateJumpToLatest()
      syncIndicator()
      schedulePanelResize()
    })
  }

  function removeBlock(key) {
    const node = blocks.get(key)
    if (node === undefined) return
    blocks.delete(key)
    blockData.delete(key)
    transcriptResize.unobserve(node)
    node.remove()
  }

  function renderHistory() {
    historyList.replaceChildren()
    if (historyItems.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'history-empty'
      empty.textContent = messages.historyEmpty
      historyList.append(empty)
      return
    }
    for (const item of historyItems) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = item.sessionId === sessionId ? 'history-row current' : 'history-row'
      button.setAttribute('role', 'option')
      button.setAttribute('aria-selected', String(item.sessionId === sessionId))
      button.textContent = typeof item.title === 'string' && item.title !== '' ? item.title : messages.untitled
      button.addEventListener('click', () => {
        setHistoryOpen(false)
        if (item.sessionId !== sessionId) api.openSession(item.sessionId)
      })
      historyList.append(button)
    }
  }

  function agentStateText(state) {
    if (state === 'completed') return messages.agentDone
    if (state === 'stopped') return messages.agentStopped
    if (state === 'ended') return messages.agentEnded
    return messages.agentRunning
  }

  function agentDurationText(totalMs) {
    const minutes = Math.floor(Math.max(0, totalMs) / 60_000)
    if (minutes < 1) return '<1m'
    if (minutes < 100) return `${minutes}m`
    return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`
  }

  function agentElapsedText(item) {
    const start = typeof item.startedAt === 'number' ? item.startedAt : 0
    const end = item.state === 'running'
      ? Date.now()
      : (typeof item.endedAt === 'number' ? item.endedAt : Date.now())
    return agentDurationText(end - start)
  }

  function agentTip(item) {
    const parts = [`${agentStateText(item.state)} · ${agentElapsedText(item)}`]
    if (typeof item.task === 'string' && item.task !== '') parts.push(item.task)
    if (typeof item.deviceName === 'string' && item.deviceName !== '') parts.push(`${messages.agentDevice}: ${item.deviceName}`)
    if (typeof item.callerTitle === 'string' && item.callerTitle !== '') parts.push(`${messages.agentFrom}: ${item.callerTitle}`)
    if (typeof item.cwd === 'string' && item.cwd !== '') parts.push(`${messages.agentDir}: ${item.cwd}`)
    if (typeof item.outcome === 'string' && item.outcome !== '') parts.push(item.outcome)
    parts.push(item.remote === true ? messages.agentOpenRemote : messages.agentOpen)
    if (item.unread === true) parts.push(item.remote === true ? messages.agentDismissRemote : messages.agentDismiss)
    return parts.join('\n')
  }

  function agentChip(item) {
    // The chip is a row, not a button: a finished stretch carries a second control (the dismiss
    // ×), and a button inside a button is invalid markup and swallows the inner click. So each
    // control is its own button and the row is only the hover target that expands them.
    const chip = document.createElement('div')
    chip.className = 'agent-chip'
    chip.dataset.state = typeof item.state === 'string' ? item.state : 'running'
    chip.dataset.remote = item.remote === true ? 'true' : 'false'
    const color = Number(item.colorIndex)
    chip.style.setProperty('--agent-color', item.remote === true
      ? 'var(--agent-remote)'
      : `var(--agent-c${Number.isFinite(color) ? Math.abs(color) % 4 : 0})`)
    chip.setAttribute('role', 'listitem')
    const status = document.createElement('span')
    status.className = 'agent-chip-status'
    if (item.state === 'completed') {
      status.replaceChildren(icon(CHECK))
    } else if (item.state === 'stopped') {
      status.replaceChildren(icon(AGENT_STOP_ICON))
    } else if (item.state === 'ended') {
      status.replaceChildren(icon(AGENT_ALERT_ICON))
    } else {
      const spinner = document.createElement('span')
      spinner.className = 'agent-spinner'
      status.append(spinner)
    }
    const time = document.createElement('span')
    time.className = 'agent-chip-time'
    time.dataset.state = chip.dataset.state
    time.dataset.startedAt = String(item.startedAt ?? '')
    time.dataset.endedAt = String(item.endedAt ?? '')
    time.textContent = agentElapsedText(item)
    const name = document.createElement('span')
    name.className = 'agent-chip-name'
    name.textContent = typeof item.task === 'string' ? item.task : ''
    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'agent-chip-open'
    open.title = agentTip(item)
    open.setAttribute('aria-label', `${agentStateText(item.state)}: ${name.textContent}`)
    open.append(status, time, name)
    open.addEventListener('click', () => {
      if (typeof item.sessionId === 'string') api.openAgent?.(item.sessionId)
    })
    chip.append(open)
    // Only a finished stretch can be dismissed: while it runs, the chip is the only trace of the
    // task. The × sits where the unread marker used to be, which is why it replaces it.
    if (item.unread === true) {
      chip.dataset.dismiss = 'true'
      const dismiss = document.createElement('button')
      dismiss.type = 'button'
      dismiss.className = 'agent-chip-dismiss'
      const dismissLabel = item.remote === true ? messages.agentDismissRemote : messages.agentDismiss
      dismiss.title = dismissLabel
      dismiss.setAttribute('aria-label', dismissLabel)
      dismiss.append(icon(CLOSE, 12))
      dismiss.addEventListener('click', () => {
        if (typeof item.sessionId === 'string') api.dismissAgent?.(item.sessionId)
      })
      chip.append(dismiss)
    }
    return chip
  }

  function renderAgentStrip() {
    if (agentStrip === null) return
    agentStrip.replaceChildren()
    const visible = !panel.hidden && expanded && agentItems.length > 0
    agentStrip.hidden = !visible
    if (!visible) {
      stopAgentClock()
      return
    }
    for (const item of agentItems) agentStrip.append(agentChip(item))
    startAgentClock()
  }

  /** Ask the main process for the layout it actually applied (heals a missed state message). */
  async function syncLayout() {
    try {
      const state = await api.layout?.()
      if (state !== null && typeof state === 'object') applyLayout(state)
    } catch {
      // The main process is gone; the page keeps its last layout until the next expand.
    }
  }

  function startAgentClock() {
    stopAgentClock()
    agentClock = setInterval(refreshAgentTimes, 1000)
  }

  function stopAgentClock() {
    if (agentClock === undefined) return
    clearInterval(agentClock)
    agentClock = undefined
  }

  function refreshAgentTimes() {
    if (agentStrip === null) return
    for (const time of agentStrip.querySelectorAll('.agent-chip-time')) {
      const start = Number(time.dataset.startedAt)
      const endedAt = Number(time.dataset.endedAt)
      const end = time.dataset.state === 'running' || !Number.isFinite(endedAt) || endedAt <= 0
        ? Date.now()
        : endedAt
      time.textContent = agentDurationText(end - (Number.isFinite(start) ? start : 0))
    }
  }

  function sortAgentItems(items) {
    items.sort((left, right) => {
      const leftRunning = left.state === 'running'
      const rightRunning = right.state === 'running'
      if (leftRunning !== rightRunning) return leftRunning ? -1 : 1
      if (leftRunning) return (left.startedAt ?? 0) - (right.startedAt ?? 0)
      return (right.endedAt ?? 0) - (left.endedAt ?? 0)
    })
    return items
  }

  function clearTranscript() {
    stopProcessClock()
    processGroup = undefined
    for (const node of blocks.values()) transcriptResize.unobserve(node)
    blocks.clear()
    blockData.clear()
    transcript.replaceChildren()
    // A fresh conversation opens on its latest message, not on whatever scroll offset
    // the previous transcript happened to have.
    followBottom = true
    programmaticScrollUntil = 0
    updateJumpToLatest()
    pending = undefined
    pendingApproval = undefined
    indicatorError = false
    clearLassoChip(true)
    setLassoing(false)
    syncQuestion()
    syncApproval()
    // A switch can land while the previous conversation's turn was still running: the host sends
    // `turn: false` right behind this, but the lock must not outlive the transcript it described.
    setRunning(false)
  }

  function setHistoryOpen(next) {
    historyOpen = next
    historyList.hidden = !historyOpen
    historyButton.setAttribute('aria-pressed', String(historyOpen))
    if (historyOpen) {
      renderHistory()
      api.requestHistory()
      setPermissionOpen(false)
    }
    syncQuestion()
    syncApproval()
    syncPanelVisibility()
    schedulePanelResize()
  }

  function setPermissionOpen(next) {
    permissionOpen = next
    permissionMenu.hidden = !permissionOpen
    permissionButton.setAttribute('aria-expanded', String(permissionOpen))
  }

  function renderPermission() {
    permissionLabel.textContent = permissionText(permission)
    for (const option of permissionMenu.querySelectorAll('button')) {
      option.setAttribute('aria-selected', String(option.dataset.preset === permission))
    }
  }

  function syncContinue() {
    const draft = pending.drafts[pending.index]
    questionContinue.textContent = pending.index === pending.questions.length - 1
      ? messages.submit
      : messages.next
    questionContinue.disabled = pending.busy || !draftAnswered(draft)
    questionSkip.disabled = pending.busy
    questionCancel.disabled = pending.busy
    questionPrev.disabled = pending.busy || pending.index === 0
    questionNextNav.disabled = pending.busy || pending.index === pending.questions.length - 1
    questionCustom.disabled = pending.busy
    questionCustom.hidden = false
    questionCustom.placeholder = messages.custom
    if (document.activeElement !== questionCustom) questionCustom.value = draft.custom
  }

  function renderQuestion() {
    const item = pending.questions[pending.index]
    const draft = pending.drafts[pending.index]
    const hasHeader = typeof item.header === 'string' && item.header !== ''
    questionEyebrow.hidden = !hasHeader
    questionEyebrow.textContent = hasHeader ? item.header : ''
    questionTitle.textContent = item.question
    const hasDetail = typeof item.detail === 'string' && item.detail !== ''
    questionDetail.hidden = !hasDetail
    questionDetail.textContent = hasDetail ? item.detail : ''
    questionOptions.replaceChildren()
    const options = item.options ?? []
    questionOptions.setAttribute('role', item.multiSelect === true ? 'group' : 'radiogroup')
    for (const [optionIndex, option] of options.entries()) {
      const selected = draft.selected.includes(option.label)
      const display = parseRecommendedLabel(option.label)
      const button = document.createElement('button')
      button.type = 'button'
      button.className = selected ? 'question-option selected' : 'question-option'
      button.setAttribute('role', item.multiSelect === true ? 'checkbox' : 'radio')
      button.setAttribute('aria-checked', String(selected))
      button.disabled = pending.busy
      const mark = document.createElement('span')
      mark.className = 'question-option-mark'
      mark.textContent = item.multiSelect === true ? (selected ? '\u2713' : '') : String(optionIndex + 1)
      const copy = document.createElement('span')
      copy.className = 'question-option-copy'
      const label = document.createElement('span')
      label.className = 'question-option-label'
      label.textContent = display.label
      copy.append(label)
      if (display.recommended) {
        const badge = document.createElement('span')
        badge.className = 'question-recommended'
        badge.textContent = messages.recommended
        copy.append(badge)
      }
      if (typeof option.description === 'string' && option.description !== '') {
        const description = document.createElement('span')
        description.className = 'question-option-description'
        description.textContent = option.description
        copy.append(description)
      }
      button.append(mark, copy)
      button.addEventListener('click', () => { chooseOption(option.label) })
      questionOptions.append(button)
    }
    questionPager.hidden = pending.questions.length <= 1
    questionProgress.textContent = `${String(pending.index + 1)} / ${String(pending.questions.length)}`
    const hasError = typeof pending.error === 'string' && pending.error !== ''
    questionError.hidden = !hasError
    questionError.textContent = hasError ? pending.error : ''
    syncContinue()
  }

  function syncQuestion() {
    const showCard = pending !== undefined && !historyOpen
    document.body.classList.toggle('asking', pending !== undefined)
    questionRoot.hidden = !showCard
    transcript.hidden = historyOpen
    if (showCard) renderQuestion()
    syncGif()
    syncIndicator()
    syncPanelVisibility()
    schedulePanelResize()
  }

  function chooseOption(label) {
    if (pending === undefined || pending.busy) return
    const item = pending.questions[pending.index]
    const draft = pending.drafts[pending.index]
    if (item.multiSelect === true) {
      draft.selected = draft.selected.includes(label)
        ? draft.selected.filter((entry) => entry !== label)
        : [...draft.selected, label]
    } else {
      draft.selected = [label]
      draft.custom = ''
      if (pending.index < pending.questions.length - 1) pending.index += 1
    }
    draft.skipped = false
    pending.error = undefined
    renderQuestion()
  }

  function submitPending() {
    const missing = pending.drafts.findIndex((draft) => !draftCompleted(draft))
    if (missing >= 0) {
      pending.index = missing
      pending.error = messages.incomplete
      renderQuestion()
      return
    }
    pending.busy = true
    pending.error = undefined
    renderQuestion()
    api.answerQuestion(pending.id, buildAnswer(pending.questions, pending.drafts).answers)
  }

  function continueFlow() {
    if (pending === undefined || pending.busy) return
    const draft = pending.drafts[pending.index]
    if (!draftAnswered(draft)) {
      pending.error = messages.unanswered
      renderQuestion()
      return
    }
    if (pending.index < pending.questions.length - 1) {
      pending.index += 1
      pending.error = undefined
      renderQuestion()
      return
    }
    submitPending()
  }

  function skipQuestion() {
    if (pending === undefined || pending.busy) return
    pending.drafts[pending.index] = { selected: [], custom: '', skipped: true }
    pending.error = undefined
    if (pending.index < pending.questions.length - 1) {
      pending.index += 1
      renderQuestion()
      return
    }
    submitPending()
  }

  function cancelQuestion() {
    if (pending === undefined || pending.busy) return
    pending.busy = true
    pending.error = undefined
    renderQuestion()
    api.cancelQuestion(pending.id)
  }

  function showQuestion(payload) {
    if (!payload || typeof payload.id !== 'string' || !Array.isArray(payload.questions) || payload.questions.length === 0) return
    if (pending?.id === payload.id) {
      syncQuestion()
      return
    }
    pending = { id: payload.id, questions: payload.questions, drafts: emptyDrafts(payload.questions), index: 0, busy: false }
    setHistoryOpen(false)
    syncQuestion()
    void setExpanded(true)
  }

  function clearQuestion(id) {
    if (pending === undefined || pending.id !== id) return
    pending = undefined
    syncQuestion()
  }

  function syncApproval() {
    const showCard = pendingApproval !== undefined && !historyOpen
    document.body.classList.toggle('approving', pendingApproval !== undefined)
    approvalRoot.hidden = !showCard
    transcript.hidden = historyOpen
    if (showCard) renderApproval()
    syncGif()
    syncIndicator()
    syncPanelVisibility()
    schedulePanelResize()
  }

  function renderApproval() {
    const card = pendingApproval
    if (card === undefined) return
    approvalTitle.textContent = typeof card.title === 'string' ? card.title : messages.approvalEyebrow
    approvalPurpose.textContent = typeof card.purpose === 'string' ? card.purpose : ''
    approvalDevice.textContent = typeof card.device === 'string' && card.device !== '' ? card.device : '—'
    approvalOperation.textContent = typeof card.operation === 'string' && card.operation !== '' ? card.operation : '—'
    approvalTarget.textContent = typeof card.target === 'string' ? card.target : ''
    const extra = typeof card.extra === 'string' ? card.extra : ''
    approvalExtraRow.hidden = extra === ''
    approvalExtra.textContent = extra
    const hasError = typeof card.error === 'string' && card.error !== ''
    approvalError.hidden = !hasError
    approvalError.textContent = hasError ? card.error : ''
    approvalAllow.disabled = card.busy === true
    approvalReject.disabled = card.busy === true
  }

  function showApproval(payload) {
    if (!payload || typeof payload.id !== 'string') return
    if (pendingApproval?.id === payload.id) {
      syncApproval()
      return
    }
    pendingApproval = {
      id: payload.id,
      title: payload.title,
      purpose: payload.purpose,
      device: payload.device,
      operation: payload.operation,
      target: payload.target,
      extra: payload.extra,
      busy: false,
    }
    setHistoryOpen(false)
    syncApproval()
    void setExpanded(true)
  }

  function answerApproval(outcome) {
    if (pendingApproval === undefined || pendingApproval.busy) return
    pendingApproval.busy = true
    renderApproval()
    api.answerApproval(pendingApproval.id, outcome)
  }

  function clearApproval(id) {
    if (pendingApproval === undefined || pendingApproval.id !== id) return
    pendingApproval = undefined
    syncApproval()
  }

  function isPrimaryButton(event) {
    return event.button === 0
  }

  function primaryButtonHeld(event) {
    return (event.buttons & 1) === 1
  }

  // ── OS click-through hit regions ─────────────────────────────────────────
  // The transparent helper window is much larger than its visible chrome. The main
  // process keeps it ignoring the mouse and polls the OS cursor against these
  // window-relative rectangles. Only the visible mark (plus ring/hover-X halo), the
  // capsule, the composer and an open panel opt actual mouse input back in.
  let mouseButtonHeld = false
  let hitRegionsSignature = ''
  let hitRefreshFrame
  const HIT_SURFACES = ['indicator', 'capsule', 'composer', 'panel']
  const INDICATOR_HALO = 12

  function collectHitRegions() {
    const regions = []
    for (const id of HIT_SURFACES) {
      const element = document.getElementById(id)
      if (!element) continue
      const style = getComputedStyle(element)
      if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') continue
      if (Number(style.opacity || '1') <= 0.02) continue
      const rect = element.getBoundingClientRect()
      if (!(rect.width > 0 && rect.height > 0)) continue
      const halo = id === 'indicator' ? INDICATOR_HALO : 0
      regions.push({
        x: Math.round(rect.left - halo),
        y: Math.round(rect.top - halo),
        width: Math.round(rect.width + halo * 2),
        height: Math.round(rect.height + halo * 2),
      })
    }
    return regions
  }

  function publishHitRegions(force = false) {
    if (hitRefreshFrame !== undefined) {
      cancelAnimationFrame(hitRefreshFrame)
      hitRefreshFrame = undefined
    }
    const regions = collectHitRegions()
    const hold = pointerHeld || dragging || mouseButtonHeld
    const signature = JSON.stringify([regions, hold])
    if (!force && signature === hitRegionsSignature) return
    hitRegionsSignature = signature
    api.setHitRegions?.(regions, hold)
  }

  function scheduleHitRegionsRefresh() {
    if (hitRefreshFrame !== undefined) return
    hitRefreshFrame = requestAnimationFrame(() => {
      hitRefreshFrame = undefined
      publishHitRegions()
    })
  }

  window.addEventListener('pointerdown', () => {
    mouseButtonHeld = true
    scheduleHitRegionsRefresh()
  }, true)
  const releaseMouseButton = () => {
    if (!mouseButtonHeld) return
    mouseButtonHeld = false
    scheduleHitRegionsRefresh()
  }
  window.addEventListener('pointerup', releaseMouseButton, true)
  window.addEventListener('pointercancel', releaseMouseButton, true)
  window.addEventListener('mouseup', releaseMouseButton, true)
  window.addEventListener('blur', () => {
    if (!mouseButtonHeld) return
    mouseButtonHeld = false
    scheduleHitRegionsRefresh()
  })
  window.addEventListener('resize', scheduleHitRegionsRefresh)
  // Layout/state changes (collapsed↔expanded, capsule show/hide, dropdown, hover gate)
  // republish regions; main also re-tests a stationary cursor when regions arrive.
  if (typeof MutationObserver === 'function') {
    const hitObserver = new MutationObserver(scheduleHitRegionsRefresh)
    hitObserver.observe(document.body, {
      attributes: true,
      subtree: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'aria-expanded', 'data-mode', 'data-kind'],
    })
  }
  // Collapsing/expanding animates #indicator's CSS left/top for ~320ms. A rAF
  // scheduled at the start of that transition captures stale mid-flight rects, so
  // republish when transitions settle and via a cheap low-frequency safety beat.
  document.addEventListener('transitionend', scheduleHitRegionsRefresh, true)
  setInterval(() => publishHitRegions(), 500)
  // Publish immediately and once after the initial layout / intro transition settles.
  publishHitRegions(true)
  requestAnimationFrame(() => publishHitRegions(true))
  setTimeout(() => publishHitRegions(true), 380)

  document.body.addEventListener('pointerenter', (event) => {
    document.body.classList.add('hovering')
    // A dropped pointerup (capture stolen, window hidden mid-gesture) would leave the
    // press flags stuck. Only a reported
    // "no buttons" counts: an absent field must not end a live drag.
    if (pointerHeld && typeof event.buttons === 'number' && event.buttons === 0) void finishGesture()
  })
  document.body.addEventListener('pointerleave', () => {
    document.body.classList.remove('hovering')
  })

  /**
   * One drag/click gesture for the mark and the capsule main area. Signals only:
   * main reads the OS cursor for every tick; activation fires only when no drag
   * passed the 4px threshold. Stop / minimize / voice / conversation controls are
   * separate buttons and never enter this handler.
   */
  function bindDragHandle(element, activate) {
    element.addEventListener('pointerdown', (event) => {
      if (!isPrimaryButton(event)) return
      dragging = false
      skipClick = false
      beginPointer(element, event)
      api.dragPress()
    })
    element.addEventListener('pointermove', (event) => {
      if (!ownsPointer(event)) return
      if (!primaryButtonHeld(event)) {
        void finishGesture()
        return
      }
      if (!dragging) {
        if (Math.hypot(event.clientX - pressAt.x, event.clientY - pressAt.y) <= 4) return
        startBallDrag()
      }
      api.dragMove(!(running || asking()))
    })
    element.addEventListener('pointerup', async (event) => {
      if (!isPrimaryButton(event)) {
        void finishGesture()
        return
      }
      const dragged = await finishGesture()
      if (dragged || skipClick) {
        skipClick = false
        return
      }
      void activate()
    })
    element.addEventListener('pointercancel', () => { void finishGesture() })
    element.addEventListener('lostpointercapture', () => { void finishGesture() })
    // Keyboard activation (Enter / Space) arrives as a click with detail 0.
    element.addEventListener('click', (event) => {
      if (event.detail === 0) void activate()
    })
  }

  bindDragHandle(ball, () => openInput({ focus: true }))
  bindDragHandle(capsuleMain, () => activateCapsule())

  // Hover X: hide the widget window only (listening / running continue in the host).
  minimizeButton.addEventListener('pointerdown', (event) => { event.stopPropagation() })
  minimizeButton.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    api.minimizeWidget?.()
  })

  conversationToggle.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    void setDropdownOpen(!dropdownOpen)
  })

  voiceToggle.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    toggleVoice()
    if (expanded) prompt.focus({ preventScroll: true })
  })

  // Camera / viewfinder button (expanded input bar only): arm the fullscreen
  // circle overlay right away. It never touches voice state or the panel.
  circleToggle?.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (typeof api.openCircle === 'function') api.openCircle()
  })

  // Skydive has no right-click menu anywhere on the floating bar.
  window.addEventListener('contextmenu', (event) => { event.preventDefault() })

  // Esc dismisses an open menu/history first, then collapses the whole input state.
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || isComposing(event)) return
    if (permissionOpen) {
      event.preventDefault()
      setPermissionOpen(false)
      return
    }
    if (historyOpen) {
      event.preventDefault()
      setHistoryOpen(false)
      return
    }
    if (expanded && !asking() && !tccGateVisible) {
      event.preventDefault()
      void closeInput(true)
    }
  })

  const selectionChip = document.querySelector('#selection-chip')
  const selectionChipText = document.querySelector('#selection-chip-text')
  const selectionChipDismiss = document.querySelector('#selection-chip-dismiss')
  selectionChipDismiss.textContent = '\u00d7'
  const lassoBall = document.querySelector('#lasso-ball')
  const lassoBalance = document.querySelector('#lasso-balance')
  const lassoChip = document.querySelector('#lasso-chip')
  const lassoChipImage = document.querySelector('#lasso-chip-image')
  const lassoChipTitle = document.querySelector('#lasso-chip-title')
  const lassoChipMeta = document.querySelector('#lasso-chip-meta')
  const lassoChipDismiss = document.querySelector('#lasso-chip-dismiss')
  lassoChipDismiss.textContent = '\u00d7'
  const tccGate = document.querySelector('#tcc-gate')
  const tccDismiss = document.querySelector('#tcc-dismiss')
  const tccTitle = document.querySelector('#tcc-title')
  const tccApp = document.querySelector('#tcc-app')
  const tccScreenStatus = document.querySelector('#tcc-screen-status')
  const tccScreenOpen = document.querySelector('#tcc-screen-open')
  const tccAccessibilityStatus = document.querySelector('#tcc-accessibility-status')
  const tccAccessibilityOpen = document.querySelector('#tcc-accessibility-open')
  const tccFooter = document.querySelector('#tcc-footer')
  const tccLater = document.querySelector('#tcc-later')
  tccDismiss.textContent = '\u00d7'
  document.querySelector('#tcc-relaunch').hidden = true

  function setAttachedSelection(text) {
    attachedSelection = text
    const show = text !== ''
    selectionChip.hidden = !show
    document.body.classList.toggle('has-selection-chip', show)
    selectionChipText.textContent = text
    syncGif()
  }

  function syncLassoBall() {
    const button = document.querySelector('#lasso-ball')
    if (button === null) return
    const hidden = !lassoEnabled
    const disabled = hidden || running || asking() || tccGateVisible || lassoActive
    const wasHidden = button.classList.contains('is-hidden')
    button.classList.toggle('is-hidden', hidden)
    button.setAttribute('aria-hidden', String(hidden))
    button.classList.toggle('disabled', disabled)
    button.setAttribute('aria-disabled', String(disabled))
    // A re-enabled handle may have missed a window resize while it was display:none.
    if (wasHidden && !hidden) requestAnimationFrame(() => { syncLassoSatellitePosition() })
  }

  function readLassoSatellite(payload) {
    if (payload === null || typeof payload !== 'object') return undefined
    const length = payload.length
    return {
      skin: LASSO_SKINS.includes(payload.skin) ? payload.skin : 'classic',
      position: LASSO_POSITIONS.includes(payload.position) ? payload.position : 'bottom-right',
      length: typeof length === 'number' && Number.isFinite(length)
        ? Math.min(LASSO_MAX_LENGTH, Math.max(LASSO_MIN_LENGTH, Math.round(length)))
        : LASSO_MIN_LENGTH,
      balance: typeof payload.balance === 'boolean' ? payload.balance : true,
      balanceText: typeof payload.balanceText === 'string' && payload.balanceText !== '' ? payload.balanceText : null,
    }
  }

  /** Apply the chosen skin, length, balance, and rim position to the lasso handle. */
  function syncLassoSatellite() {
    if (lassoBall === null) return
    const showBalance = lassoSatellite.balance && lassoSatellite.balanceText !== null
    lassoBall.dataset.skin = lassoSatellite.skin
    lassoBall.classList.toggle('has-balance', showBalance)
    lassoBalance.textContent = showBalance ? lassoSatellite.balanceText : ''
    // Skydive draw: the handle is a fixed quiet dot on the rim, not a second
    // floating ball sized by the legacy `length` slider. The balance capsule
    // (text beside the dot) is styled by floating.css and only opens while the
    // indicator is hovered. The chosen `length` stays in the saved settings.
    lassoBall.style.width = ''
    lassoBall.style.minWidth = ''
    lassoBall.style.maxWidth = ''
    lassoBall.style.padding = ''
    lassoBall.style.backgroundImage = lassoSatellite.skin === 'avatar'
      ? `url("${avatarSrc.replaceAll('"', '%22')}")`
      : ''
    lassoBall.setAttribute('aria-label', showBalance
      ? `${messages.lassoTitle} · ${lassoSatellite.balanceText}`
      : messages.lassoTitle)
    syncLassoSatellitePosition()
  }

  /**
   * Put the handle on the main ball's rim. The ball moves inside the window as the
   * panel expands to one side, so this reads the live ball rect instead of relying
   * on the static right/bottom corner rules.
   */
  function syncLassoSatellitePosition() {
    if (lassoBall === null || ball === null) return
    const width = lassoBall.offsetWidth || lassoSatellite.length
    const height = lassoBall.offsetHeight || LASSO_MIN_LENGTH
    const direction = LASSO_DIRECTIONS[lassoSatellite.position] ?? LASSO_DIRECTIONS['bottom-right']
    const rect = ball.getBoundingClientRect()
    const radius = rect.width / 2
    const targetX = rect.left + rect.width / 2 + direction[0] * radius
    const targetY = rect.top + rect.height / 2 + direction[1] * radius
    const maxLeft = Math.max(2, window.innerWidth - width - 2)
    const maxTop = Math.max(2, window.innerHeight - height - 2)
    lassoBall.style.left = `${Math.min(maxLeft, Math.max(2, targetX - width / 2))}px`
    lassoBall.style.top = `${Math.min(maxTop, Math.max(2, targetY - height / 2))}px`
    lassoBall.style.right = 'auto'
    lassoBall.style.bottom = 'auto'
  }

  function setLassoing(next) {
    document.body.classList.toggle('lassoing', next)
  }

  function clearLassoChip(notifyHost = false) {
    if (attachedLasso !== undefined && notifyHost && typeof api.lassoDismiss === 'function') {
      api.lassoDismiss(attachedLasso.selectionId)
    }
    attachedLasso = undefined
    lassoChip.hidden = true
    lassoChip.classList.remove('is-popping')
    lassoChip.removeAttribute('title')
    lassoChipImage.removeAttribute('src')
    document.body.classList.remove('has-lasso-chip')
    updatePromptPlaceholder()
    syncGif()
    syncLassoBall()
  }

  /** Chip copy for a circled screenshot: thumbnail + 「圈选截图」+ W×H + ×. */
  function applyLassoChipText(payload) {
    lassoChipTitle.textContent = messages.lassoTitle
    const width = typeof payload.size?.width === 'number' ? Math.round(payload.size.width) : Math.round(payload.image.width ?? 0)
    const height = typeof payload.size?.height === 'number' ? Math.round(payload.size.height) : Math.round(payload.image.height ?? 0)
    lassoChipMeta.textContent = messages.lassoMeta.replace('{w}', String(width)).replace('{h}', String(height))
    lassoChip.title = messages.circleHint
  }

  function setLassoChip(payload) {
    if (payload === null || typeof payload !== 'object') return
    if (typeof payload.selectionId !== 'string' || typeof payload.image !== 'object' || payload.image === null) return
    attachedLasso = payload
    lassoChip.hidden = false
    document.body.classList.add('has-lasso-chip')
    applyLassoChipText(payload)
    // Replay the spring each time a fresh circle lands (hidden -> flex alone does
    // not reliably restart an animation on an existing node).
    lassoChip.classList.remove('is-popping')
    void lassoChip.offsetWidth
    lassoChip.classList.add('is-popping')
    lassoChipImage.removeAttribute('src')
    const selectionId = payload.selectionId
    void api.loadImage?.(payload.image, true).then((src) => {
      if (attachedLasso?.selectionId === selectionId && typeof src === 'string' && src !== '') {
        lassoChipImage.src = src
      }
    })
    updatePromptPlaceholder()
    syncGif()
    syncLassoBall()
  }

  /**
   * Circle-to-Ask attach: show only the expanded input bar + chip — never the
   * conversation dropdown unless the user already opened it — focus the prompt
   * for typing, and leave the host-owned voice state untouched so continuous
   * listening stays hot and the next utterance carries this screenshot.
   */
  async function revealCircleAttachment(payload) {
    if (pageClosed()) return
    await setExpanded(true)
    if (!expanded) return
    setLassoChip(payload)
    syncComposerHeight()
    prompt.focus({ preventScroll: true })
    placeCaretAtEnd()
  }

  function tccReady(tccStatus) {
    return tccStatus == null || tccStatus.applicable === false
      || (tccStatus.screen === 'granted' && tccStatus.accessibility === 'granted')
  }

  function tccStatusLabel(state) {
    if (state === 'granted') return messages.tccStatusGranted
    if (state === 'needsRelaunch') return messages.tccStatusNeedsRelaunch
    return messages.tccStatusMissing
  }

  function hideTccGate() {
    tccGateVisible = false
    tccGate.hidden = true
    document.body.classList.remove('tcc-gating')
    syncGif()
    syncPanelVisibility()
    schedulePanelResize()
  }

  function showTccGate(tccStatus) {
    tccGateVisible = true
    lastTccStatus = tccStatus
    const name = typeof tccStatus.appName === 'string' ? tccStatus.appName : ''
    tccApp.textContent = messages.tccAppHint.replaceAll('{name}', name)
    tccFooter.textContent = messages.tccFooter.replaceAll('{name}', name)
    tccScreenStatus.textContent = tccStatusLabel(tccStatus.screen)
    tccAccessibilityStatus.textContent = tccStatusLabel(tccStatus.accessibility)
    tccScreenOpen.hidden = tccStatus.screen === 'granted'
    tccAccessibilityOpen.hidden = tccStatus.accessibility === 'granted'
    tccGate.hidden = false
    document.body.classList.add('tcc-gating')
    syncGif()
    syncPanelVisibility()
    schedulePanelResize()
    if (!expanded) void setExpanded(true)
  }

  async function refreshTccGate(options = {}) {
    if (typeof api.tccStatus !== 'function') return true
    let tccStatus
    try {
      tccStatus = await api.tccStatus()
    } catch {
      return true
    }
    if (tccReady(tccStatus)) {
      hideTccGate()
      return true
    }
    if (options.forceShow || tccGateVisible) showTccGate(tccStatus)
    return false
  }

  async function openTccRight(right) {
    if (typeof api.openTcc !== 'function') return
    let tccStatus
    try {
      tccStatus = await api.openTcc(right)
    } catch {
      return
    }
    if (tccReady(tccStatus)) hideTccGate()
    else showTccGate(tccStatus)
  }

  composer.addEventListener('submit', (event) => {
    event.preventDefault()
    void submitComposer()
  })
  async function submitComposer() {
    const text = promptText(prompt).trim()
    if (text === '') return
    if (text.length > PROMPT_LIMIT) {
      status.textContent = messages.tooLong
      schedulePanelResize()
      return
    }
    const ready = await refreshTccGate({ forceShow: true })
    if (!ready) {
      await setExpanded(true)
      return
    }
    const payload = composeSend(text, attachedSelection)
    const lassoId = attachedLasso?.selectionId
    clearPrompt()
    setAttachedSelection('')
    clearLassoChip()
    setHistoryOpen(false)
    setPermissionOpen(false)
    pinToLatest()
    api.send(payload, lassoId)
  }
  prompt.addEventListener('input', () => {
    syncComposerHeight()
    if (typeof api.reportActivity === 'function') api.reportActivity()
  })
  prompt.addEventListener('compositionstart', () => { promptComposing = true })
  prompt.addEventListener('compositionend', () => {
    promptComposing = false
    syncComposerHeight()
    if (typeof api.reportActivity === 'function') api.reportActivity()
  })
  prompt.addEventListener('focus', () => { syncComposerHeight() })
  prompt.addEventListener('keydown', (event) => {
    if (typeof api.reportActivity === 'function') api.reportActivity()
    if (event.key !== 'Enter' || event.shiftKey || isComposing(event)) return
    event.preventDefault()
    if (typeof composer.requestSubmit === 'function') composer.requestSubmit()
    else composer.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  prompt.addEventListener('paste', (event) => {
    event.preventDefault()
    insertPlainText(prompt, event.clipboardData?.getData('text/plain') ?? '')
    syncComposerHeight()
    if (typeof api.reportActivity === 'function') api.reportActivity()
  })
  // Clicking into the input pins the panel, so a draft survives the pointer leaving.
  prompt.addEventListener('click', () => { pinBall() })
  composer.addEventListener('click', (event) => {
    if (event.target === composer) {
      prompt.focus()
      pinBall()
    }
  })

  for (const preset of PERMISSION_PRESETS) {
    const item = document.createElement('li')
    const option = document.createElement('button')
    option.type = 'button'
    option.dataset.preset = preset
    option.setAttribute('role', 'option')
    option.textContent = permissionText(preset)
    option.addEventListener('click', () => {
      permission = preset
      setPermissionOpen(false)
      renderPermission()
      api.setPermission(preset)
    })
    item.append(option)
    permissionMenu.append(item)
  }
  renderPermission()
  permissionButton.addEventListener('click', (event) => {
    event.stopPropagation()
    setHistoryOpen(false)
    setPermissionOpen(!permissionOpen)
  })
  document.addEventListener('pointerdown', (event) => {
    if (permissionRoot.contains(event.target)) return
    setPermissionOpen(false)
  })
  historyButton.addEventListener('click', () => {
    if (workLocked) {
      showHint(messages.workLocked)
      return
    }
    setHistoryOpen(!historyOpen)
  })
  newConversation.addEventListener('click', () => {
    if (workLocked) {
      showHint(messages.workLocked)
      return
    }
    setHistoryOpen(false)
    setPermissionOpen(false)
    api.newSession()
    prompt.focus()
  })
  stop.addEventListener('click', () => { requestStop() })
  panelStop.addEventListener('click', () => { requestStop() })
  questionCancel.addEventListener('click', cancelQuestion)
  questionSkip.addEventListener('click', skipQuestion)
  questionContinue.addEventListener('click', continueFlow)
  approvalAllow.addEventListener('click', () => { answerApproval('allowed-once') })
  approvalReject.addEventListener('click', () => { answerApproval('rejected') })
  questionPrev.addEventListener('click', () => {
    if (pending === undefined || pending.busy || pending.index === 0) return
    pending.index -= 1
    pending.error = undefined
    renderQuestion()
  })
  questionNextNav.addEventListener('click', () => {
    if (pending === undefined || pending.busy || pending.index === pending.questions.length - 1) return
    pending.index += 1
    pending.error = undefined
    renderQuestion()
  })
  questionCustom.addEventListener('input', () => {
    if (pending === undefined || pending.busy) return
    const item = pending.questions[pending.index]
    const draft = pending.drafts[pending.index]
    draft.custom = questionCustom.value
    draft.skipped = false
    if (item.multiSelect !== true) draft.selected = []
    pending.error = undefined
    questionError.hidden = true
    syncContinue()
  })
  questionCustom.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || isComposing(event)) return
    event.preventDefault()
    continueFlow()
  })

  api.onBlock((block) => { stage(block) })
  api.onBlockDrop((key) => { stage({ type: 'block-drop', key }) })
  api.onTurn((turn) => { stage({ type: 'turn', ...(turn ?? {}) }) })
  api.onTakeover?.(() => { stage({ type: 'takeover' }) })
  api.onSession((id) => { sessionId = typeof id === 'string' ? id : '' })
  api.onHistory((items) => {
    historyItems = Array.isArray(items) ? items : []
    if (historyOpen) {
      renderHistory()
      schedulePanelResize()
    }
  })
  api.onAgents?.((items) => {
    agentItems = sortAgentItems(Array.isArray(items)
      ? items.filter((item) => item !== null && typeof item === 'object' && typeof item.sessionId === 'string')
      : [])
    renderAgentStrip()
    schedulePanelResize()
  })
  api.onExpandState?.((state) => {
    if (state !== null && typeof state === 'object') applyLayout(state)
  })
  api.onPermission((preset) => {
    if (typeof preset !== 'string') return
    permission = preset
    renderPermission()
  })
  api.onReset(() => { stage({ type: 'reset' }) })
  api.onPin?.(() => { void pinFromHost() })
  api.onUnpin?.(() => { unpinFromHost() })
  // Thin Skydive voice layer: state lights + one transient caption. These hooks only
  // read host-owned state; they never open/pin the panel, send a prompt or edit the
  // transcript. `onVoiceSpeaking` is optional so an older preload keeps working.
  api.onVoiceMode?.((mode) => { setVoiceMode(mode) })
  api.onVoiceLevel?.((level) => { setVoiceLevel(level) })
  api.onVoiceSpeech?.((open) => { setVoiceSpeech(open) })
  api.onVoicePrompt?.((text) => { showVoiceFinal(text) })
  api.onVoiceSpeaking?.((speaking) => { setVoiceSpeaking(speaking) })
  api.onTypingToggle?.(() => { handleTypingToggle() })
  api.onAttach((text) => {
    if (typeof text !== 'string' || text === '') return
    // "Send to Agent" is the user asking to talk to it, so this must land where a turn does:
    // expanded *and* pinned, so the panel stays open when the pointer leaves.
    void showWorkPanel().then(() => {
      setAttachedSelection(text)
      prompt.focus()
    })
  })
  selectionChipDismiss.addEventListener('click', () => { setAttachedSelection('') })
  api.onLassoAttach?.((payload) => {
    setLassoing(false)
    void revealCircleAttachment(payload)
  })
  api.onLassoClear?.((selectionId) => {
    // The host consumed (or dropped) this screenshot for a turn, including a voice
    // turn whose text never passed through this composer. Remove only the matching
    // chip so a newer circle landing concurrently is not cleared by an old event.
    if (typeof selectionId === 'string' && attachedLasso?.selectionId === selectionId) {
      clearLassoChip(false)
    }
  })
  api.onLassoDone?.(() => {
    setLassoing(false)
    syncGif()
    syncLassoBall()
  })
  api.onLassoReject?.(() => {
    setLassoing(false)
    showHint(messages.lassoReject)
    syncGif()
    syncLassoBall()
  })
  api.onLassoEnabled?.((enabled) => {
    lassoEnabled = enabled === true
    syncLassoBall()
  })
  api.onLassoSatellite?.((payload) => {
    const next = readLassoSatellite(payload)
    if (next === undefined) return
    lassoSatellite = next
    syncLassoSatellite()
  })
  lassoChipDismiss.addEventListener('click', () => { clearLassoChip(true) })
  lassoChipImage.addEventListener('click', () => {
    if (attachedLasso !== undefined && typeof api.previewImage === 'function') {
      void api.previewImage(attachedLasso.image)
    }
  })

  /**
   * Lasso drag. The satellite owns the pointer capture; the main process draws the
   * trail in its own overlay and runs the closure geometry. We keep the panel hidden
   * from the moment the stroke passes the threshold until the confirm frame reports.
   */
  function finishLassoGesture(cancel = false) {
    if (!lassoPressing && !lassoActive) return
    const wasActive = lassoActive
    lassoPressing = false
    lassoActive = false
    pointerHeld = false
    pointerPointerId = undefined
    lassoPointerId = undefined
    if (wasActive) {
      if (cancel) api.lassoCancel?.()
      else api.lassoEnd?.()
    }
    syncGif()
    syncLassoBall()
  }

  lassoBall.addEventListener('pointerdown', (event) => {
    if (!isPrimaryButton(event)) return
    if (!lassoEnabled || running || asking() || tccGateVisible || lassoActive) return
    event.preventDefault()
    event.stopPropagation()
    lassoPressing = true
    lassoActive = false
    lassoPointerId = event.pointerId
    beginPointer(lassoBall, event)
  })
  lassoBall.addEventListener('pointermove', (event) => {
    if (!lassoPressing || event.pointerId !== lassoPointerId) return
    if (!primaryButtonHeld(event)) {
      finishLassoGesture()
      return
    }
    if (!lassoActive) {
      if (Math.hypot(event.clientX - pressAt.x, event.clientY - pressAt.y) <= 4) return
      lassoActive = true
      setLassoing(true)
      syncGif()
      syncLassoBall()
      api.lassoStart?.()
      return
    }
    // The main process reads the OS cursor for every point; the renderer only
    // reports that the pointer moved, exactly like the ball drag.
    api.lassoPoint?.()
  })
  lassoBall.addEventListener('pointerup', (event) => {
    if (!lassoPressing) return
    if (!isPrimaryButton(event)) {
      finishLassoGesture()
      return
    }
    finishLassoGesture()
  })
  lassoBall.addEventListener('pointercancel', () => finishLassoGesture(true))
  lassoBall.addEventListener('lostpointercapture', () => {
    if (lassoPressing) finishLassoGesture(true)
  })
  syncLassoBall()
  syncLassoSatellite()
  window.addEventListener('resize', () => { syncLassoSatellitePosition() })
  requestAnimationFrame(() => { syncLassoSatellitePosition() })
  tccDismiss.addEventListener('click', () => { hideTccGate() })
  tccLater.addEventListener('click', () => { hideTccGate() })
  tccScreenOpen.addEventListener('click', () => { void openTccRight('screen') })
  tccAccessibilityOpen.addEventListener('click', () => { void openTccRight('accessibility') })
  api.onAvatar((src) => {
    avatarSrc = typeof src === 'string' && src !== '' ? src : 'deepseek-whale.svg'
    const gif = document.querySelector('#ball-gif')
    if (!gif) return
    delete gif.dataset.mode
    syncGif()
    syncLassoSatellite()
  })
  api.onStatus((text) => {
    hostStatus = typeof text === 'string' ? text : ''
    status.textContent = hostStatus
    syncIndicator()
    schedulePanelResize()
  })
  // The theme arrives as the helper's nativeTheme (the prefers-color-scheme
  // query above follows it); the locale switches the whole page dictionary.
  if (typeof api.onAppearance === 'function') {
    api.onAppearance((appearance) => {
      if (appearance !== null && typeof appearance === 'object') {
        applyLocale(appearance.locale)
        refreshAllText()
      }
    })
  }
  transcript.addEventListener('click', (event) => {
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (anchor === null) return
    const href = anchor.getAttribute('href') ?? ''
    if (!/^https?:\/\//i.test(href)) return
    event.preventDefault()
    api.openExternal(href)
  })
  api.onQuestion((payload) => { showQuestion(payload) })
  api.onQuestionClear((id) => { clearQuestion(id) })
  api.onQuestionError((payload) => {
    if (pending === undefined || pending.id !== payload?.id) return
    pending.busy = false
    pending.error = typeof payload.text === 'string' ? payload.text : messages.incomplete
    renderQuestion()
  })
  api.onApproval((payload) => { showApproval(payload) })
  api.onApprovalClear((id) => { clearApproval(id) })
  api.onApprovalError((payload) => {
    if (pendingApproval === undefined || pendingApproval.id !== payload?.id) return
    pendingApproval.busy = false
    pendingApproval.error = typeof payload.text === 'string' ? payload.text : messages.incomplete
    renderApproval()
  })
  syncGif()
  // A fresh page starts unpinned. Say so even when nothing changed here: the host may still
  // hold the previous page's pin, and a pinned host would listen for commands with no page.
  reportPinned()
  // A fresh page starts with collapsed CSS defaults while the main process keeps whatever
  // layout it applied: ask for the layout once, before the first hover.
  void syncLayout()
  syncIndicator()
  syncVoiceUI()
  syncPanelVisibility()
  syncComposerHeight()
}

main()
