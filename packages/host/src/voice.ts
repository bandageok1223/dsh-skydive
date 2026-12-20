/**
 * Host-side voice controller.
 * The page owns the pin gesture. This decides whether the microphone feeds the
 * wake word or a command, and which sentence the speaker may play.
 * The child process only captures, recognizes, synthesizes, and plays.
 */

import { fork, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { isDismiss, isInterject, normalizeUtterance } from '@dsh-skydive/voice/dismiss'
import type { VoiceRouteDecision } from '@dsh-skydive/voice/utterance'
import { createIdle, stepIdle, type IdleClock } from '@dsh-skydive/voice/idle'
import { holdsDevice, listenMode, transcribing, type ListenMode } from '@dsh-skydive/voice/listen'
import {
  bodyBusy,
  createQueue,
  localBusy,
  queueView,
  reduceQueue,
  voiceHold,
  type QueueEffect,
  type QueueEvent,
  type QueueState,
} from '@dsh-skydive/voice/queue'
import { hasWakeWord, ttsReady, type VoiceSettings } from '@dsh-skydive/voice/settings'
import { startVoiceHotkey, type VoiceHotkeyHandle, type VoiceHotkeyStarter, type VoiceHotkeyStatus } from './voice-hotkey.ts'

export interface VoicePresence {
  readonly wake: boolean
  readonly asr: boolean
  readonly tts: boolean
}

export interface VoicePageMessage {
  readonly type: 'pin' | 'unpin' | 'voice-hold' | 'voice-prompt' | 'voice-mode' | 'voice-level' | 'voice-speech' | 'voice-speaking'
    | 'widget-visibility' | 'typing-toggle'
  readonly hold?: boolean
  readonly text?: string
  readonly mode?: ListenMode
  readonly value?: number
  /** `widget-visibility`: show the helper window if hidden, hide it if visible. */
  readonly action?: 'toggle'
  /** `voice-speech`: a VAD speech segment is open and this audio is going to ASR. */
  readonly open?: boolean
  /** `voice-speaking`: the speaker is audibly playing a synthesized line (agent reply, prompt, or local reply). */
  readonly speaking?: boolean
}

export interface VoiceLink {
  send(message: unknown): void
  close(): void
  onMessage(handler: (message: unknown) => void): void
  onExit(handler: () => void): void
}

export interface VoiceControllerOptions {
  settings(): VoiceSettings
  /** Model files on disk. A missing model turns that column off without changing the switch. */
  presence(): VoicePresence
  now(): number
  /** Model directories. Absent until the host knows where DeepSeek Harness keeps them. */
  paths?(): { kws: string, asrModel: string, asrTokens: string, asrVad: string, tts: string }
  send(message: VoicePageMessage): void
  /** Fork the voice child. Undefined means this host has no voice runtime. */
  open(): VoiceLink | undefined
  /** 插话原话。skydive 会硬停旧轮，再把这句话当作新任务发送。 */
  interject?(text: string): void
  /** True if the host handled this final transcript outside the ball's session. */
  forwardTranscript?(text: string): boolean
  /**
   * Optional deterministic gate for continuous-mode final transcripts. When absent,
   * every utterance keeps the legacy interject behaviour. The host maps noisy input
   * to ignore, explicit corrections to interject, and additive work while busy to
   * the soft queue instead of cancelling the running turn.
   */
  route?(text: string): VoiceRouteDecision
  /** Enqueue a cleaned follow-up without cancelling the running turn. */
  queue?(text: string): void
  /** 和点「停止」相同的执行停止。没有在执行时不做事。 */
  stopTurn?(): void
  /**
   * 全局快捷键 Ctrl+Space / Ctrl+D 的注册方式。undefined 用真实的 Windows RegisterHotKey；
   * false 不注册；测试可以注入假的 starter。
   */
  hotkey?: VoiceHotkeyStarter | false
  /** 降级提示文案（模型/麦克风/快捷键不可用）。空字符串表示先前的提示已恢复。 */
  notice?(text: string): void
}

const RESTART_LIMIT = 3
/**
 * 麦克风打开失败后的重试间隔。失败会触发 `mic:false` → 模式 off → 新的 listen 消息；
 * 如果每条 listen 都立刻重新打开设备，就会形成紧循环（刷 voice-mode/status、狂起采集进程）。
 * 失败期间普通状态推送不再重新请求设备，只由 poll 每 5 秒探一次（或启动/保存设置时重试）。
 */
const MIC_RETRY_MS = 5_000
/**
 * A child that cannot start is usually waiting on something outside the plugin
 * (a model still downloading, a dependency being installed, a transient crash).
 * The fast budget above stops a crash loop from spinning; this slow retry is what
 * lets the feature come up by itself later instead of staying dead until the app
 * is restarted.
 */
const SLOW_RETRY_MS = 30_000

const VOICE_DEBUG_MARKER = join(tmpdir(), 'dsh-skydive-voice-debug.on')
const VOICE_DEBUG_LOG = join(tmpdir(), 'dsh-skydive-voice-debug.log')

/** Opt-in tracing for "the answer is on screen but nothing is spoken" reports. */
function debug(message: string): void {
  if (!existsSync(VOICE_DEBUG_MARKER)) return
  try {
    appendFileSync(VOICE_DEBUG_LOG, `${new Date().toISOString()} host ${message}\n`)
  } catch {
    // Diagnostics must never take speech down.
  }
}

type BlockOrder = readonly [turn: number, step: number, index: number]

/** `b:turn:step:index` is the skydive's assistant block key. Test-only keys parse to undefined. */
function blockOrder(key: string): BlockOrder | undefined {
  const match = /^b:(\d+):(\d+):(\d+)$/.exec(key)
  if (!match) return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function compareBlockOrder(left: BlockOrder, right: BlockOrder): number {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export class VoiceController {
  private queue: QueueState = createQueue(false)
  private idle: IdleClock = createIdle()
  private link: VoiceLink | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private live = false
  private closing = false
  private restarts = 0
  private failed = false
  /** Slow retry for a child that could not start at all; cleared on every new lifecycle. */
  private slowRetry: ReturnType<typeof setTimeout> | undefined
  private pinned = false
  private agentBusy = false
  /**
   * A selection-toolbar translation is streaming. It is not an agent turn, so it must not
   * set {@link agentBusy}: that flag would make the ball look like it owns the session. It
   * only needs the two side effects a translation wants back — a shut microphone and a
   * paused idle clock.
   */
  private translationBusy = false
  /**
   * The last translation finished and the ball is still showing its answer. A translation
   * is not a conversation, so the ball keeps its command decoder shut until the user asks
   * for one on purpose — a wake word, a key, or a new prompt. Without this the pin that
   * keeps the answer visible would reopen the microphone the moment the stream settled.
   */
  private translationQuiet = false
  private questionOpen = false
  private speechOpen = false
  private micOpen = false
  private micKnown = false
  /** 最近一次子进程报告麦克风打不开的时刻（options.now）；undefined 表示没有失败待重试。 */
  private micFailedAt: number | undefined
  private mode: ListenMode = 'off'
  /** 子进程最近一次采集带不带回声消除。还没收到 mic 时按没有算。 */
  private echoCancel = false
  /** 上次发给子进程的设备占用。提问卡关掉后重新打开时用来把种子清零。 */
  private device = false
  /** 停止或退下之后，被停的那一轮剩下的正文都不播，直到下一轮开始。 */
  private muted = false
  /** 停止或退下已经发出、执行还没真正停下。这段时间不听。 */
  private stopping = false
  /** 插话那一刻正在进行的步（`b:${turn}:${step}`）。这些步里的正文只上屏，不出声。 */
  private readonly silencedSteps = new Set<string>()
  /**
   * Audio from just before a command starts, kept so the first syllable survives the switch.
   * Factory 300; one wake with a spoken reply uses zero so that reply is not echoed.
   */
  private commandSeed = 300
  private hold = false
  private seen = new Map<string, string>()
  /** The assistant block currently streaming; a new key starts a new block. */
  private assistantKey: string | undefined
  /** Keys that belonged to a previous turn; late updates must not reach the new queue. */
  private staleKeys = new Set<string>()
  /** 连续语音在最近一次 applySettings 时是否生效，用来识别「重新开启」。 */
  private continuousArmed = false
  /** 连续监听被显式静音（麦克风/波形切换，或设置重新开启前的暂停）；停止、接管、退下不改它。 */
  private paused = false
  /** 子进程报告 playback start 之后、end/stop 之前为 true。 */
  private speakingAudio = false
  /** 正在出声的队列项。晚到的旧 end 不能关掉新一项的动效。 */
  private voicedId: string | undefined
  private hotkeyHandle: VoiceHotkeyHandle | undefined
  private hotkeyTried = false
  /** Whether the live worker was asked to own Ctrl+D as well as Ctrl+Space. */
  private hotkeyWantsTyping = false
  private hotkeyDetail = ''
  private typingHotkeyDetail = ''
  private lastNotice = ''

  constructor(private readonly options: VoiceControllerOptions) {
    this.queue = createQueue(this.ttsOn())
  }

  /**
   * The master switch gates the three columns without rewriting them. The stored column
   * switches keep their values, so turning voice back on restores the user's combination.
   * Reads that do not drive voice behavior (the idle clock) still get the raw values.
   */
  private settings(): VoiceSettings {
    const settings = this.options.settings()
    if (settings.voiceEnabled === false) {
      return {
        ...settings,
        wakeEnabled: false,
        commandEnabled: false,
        ttsEnabled: false,
      }
    }
    if (settings.continuous === true) {
      // 连续对话不需要唤醒词或插话关键词：唤醒列收起，转写列与插话一直可用。
      // 存储里的 wakeEnabled/commandEnabled/interjectKeyword 保持原值，关掉 continuous 即恢复。
      return {
        ...settings,
        wakeEnabled: false,
        commandEnabled: true,
        interjectKeyword: '',
      }
    }
    return settings
  }

  /** 连续语音链路是否应当生效（总开关打开且 continuous 为 true）。 */
  private continuousWanted(): boolean {
    const raw = this.options.settings()
    return raw.voiceEnabled !== false && raw.continuous === true
  }

  private continuousOn(): boolean {
    return this.continuousWanted()
  }

  /** 语音子进程当前是否活着。skydive 用它决定是 applySettings 还是重新 start。 */
  isRunning(): boolean {
    return this.live
  }

  /** 连续监听是否停在暂停态（voice-mode=off）。非连续模式下恒为 false。 */
  isPaused(): boolean {
    return this.continuousOn() && this.paused
  }

  /** TTS 是否正在实际出声。给 voice-speaking 种子与测试用。 */
  talking(): boolean {
    return this.speakingAudio
  }

  /**
   * Register the global shortcuts without starting microphone/ASR/TTS. The open/minimize
   * shortcut belongs to the Skydive widget, so it stays available while voice is off.
   */
  startHotkeys(): void {
    if (this.closing) return
    this.ensureHotkey()
  }

  /**
   * 全局 Ctrl+Space：显示 ⇄ 最小化悬浮控件。
   * 不再改 paused、不再发 `pin`：最小化只是藏起 helper 窗口，监听、TTS 队列与当前回合照常运行。
   */
  pressHotkey(): void {
    debug('hotkey widget-visibility toggle')
    this.options.send({ type: 'widget-visibility', action: 'toggle' })
  }

  /**
   * 悬浮控件的麦克风/波形（helper `voice-toggle`）：显式静音 ⇄ 恢复连续聆听。
   * 只在连续语音生效时有意义；不改固定/展开状态，也不停掉正在执行的回合或正在播的回复。
   * 从暂停恢复不需要唤醒词：空闲回 command，执行/播报中回 interject。
   */
  toggleVoice(): void {
    debug(`voice-toggle continuous=${this.continuousOn()} paused=${this.paused}`)
    if (!this.continuousOn()) return
    this.paused = !this.paused
    if (!this.paused) this.translationQuiet = false
    this.pushListen(false)
    this.poll()
  }

  /** 全局 Ctrl+D（仅连续语音生效期间注册）：请 helper 在 Voice ⇄ Typing 之间切换。 */
  pressTypingHotkey(): void {
    debug('hotkey typing-toggle')
    this.options.send({ type: 'typing-toggle' })
  }

  /**
   * Start the child. A second call while it is up does nothing.
   *
   * `initial` is the state of the ball when this lifecycle starts. The helper is freshly
   * launched and its page starts unpinned, so the pin is always false here; a turn or a
   * question can already exist when the ball is switched back on.
   */
  start(initial: { agentBusy?: boolean, questionOpen?: boolean } = {}): void {
    if (this.live) return
    this.fresh(initial)
    this.launchChild()
  }

  /**
   * Stop the child for this lifecycle. A later {@link start} is a new lifecycle: it must
   * not inherit `closing` or a spent restart budget, or switching the ball off and on
   * would leave voice dead until the whole app restarts.
   */
  close(): void {
    this.closing = true
    this.live = false
    this.stopHotkey()
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    if (this.slowRetry) clearTimeout(this.slowRetry)
    this.slowRetry = undefined
    this.link?.close()
    this.link = undefined
    this.resetPlayback()
    this.micOpen = false
    this.micKnown = false
    this.micFailedAt = undefined
    this.echoCancel = false
    this.device = false
    this.mode = 'off'
    this.hold = false
    this.translationQuiet = false
    this.paused = false
    this.continuousArmed = false
    this.hotkeyDetail = ''
    this.typingHotkeyDetail = ''
    this.hotkeyWantsTyping = false
    this.setSpeech(false)
    this.options.send({ type: 'voice-hold', hold: false })
    this.options.send({ type: 'voice-mode', mode: 'off' })
    this.options.send({ type: 'voice-level', value: 0 })
    this.notice('')
  }

  /**
   * Null until the child reports, or while the current pin/turn state does not need
   * an open microphone. False means the device is needed but could not be opened.
   */
  microphone(): boolean | null {
    if (!this.deviceWanted()) return null
    if (!this.live || !this.micKnown) return null
    return this.micOpen
  }

  /**
   * Whether the current pin/turn state has a column that can actually listen.
   * A wake-only ball is released while pinned, and a command-only ball while
   * collapsed, so the system does not show a microphone no decoder reads.
   */
  private deviceWanted(settings = this.settings(), presence = this.options.presence()): boolean {
    return holdsDevice({
      continuous: this.continuousOn(),
      paused: this.paused,
      wakeEnabled: settings.wakeEnabled,
      wakeWords: settings.wakeWords,
      wakeModel: presence.wake,
      commandEnabled: settings.commandEnabled,
      asrModel: presence.asr,
      pinned: this.pinned,
      agentBusy: this.agentBusy,
      translationBusy: this.translationBusy,
      translationQuiet: this.translationQuiet,
      questionOpen: this.questionOpen,
      bodyBusy: bodyBusy(this.queue),
      interjectEnabled: this.interjectEnabled(),
      echoCancel: this.echoCancel,
    })
  }

  /** Whether the page should keep the panel up and the stop button for a closing line or prompt. */
  holdState(): boolean {
    return this.hold
  }

  /** The settings file changed. Switches take effect without reloading a model. */
  applySettings(): void {
    debug(`apply-settings live=${this.live} tts=${this.ttsOn()} enabled=${this.queue.enabled} continuous=${this.continuousWanted()} paused=${this.paused}`)
    if (this.closing) return
    // 连续语音从「未生效」变「生效」（总开关或 continuous 刚打开）是一次明确的重新开启：
    // 解除显式静音留下的暂停。只改语速、音量、音色时保持暂停不变。
    const armed = this.continuousWanted()
    if (armed && !this.continuousArmed) {
      this.paused = false
      this.translationQuiet = false
    }
    this.continuousArmed = armed
    if (!this.live) {
      // The child died or never started. A settings save — including the one that
      // follows a finished model download — is the user telling us the cause may be
      // gone, so open a fresh lifecycle instead of staying silent until a restart.
      if (this.options.settings().voiceEnabled === false) {
        this.reportNotices()
        return
      }
      this.start()
      return
    }
    const enabled = this.ttsOn()
    if (enabled !== this.queue.enabled) this.apply({ type: 'enabled', enabled })
    this.pushConfigure()
    this.pushListen(true)
    // Ctrl+D belongs to the continuous lifecycle: turn it on/off with the setting.
    this.ensureHotkey()
    this.poll()
  }

  /** The page owns the gesture; keep the state even while the child is restarting. */
  setPinned(pinned: boolean): void {
    if (this.pinned === pinned) return
    this.pinned = pinned
    if (!pinned) this.idle = createIdle()
    // Unpinning is the user dismissing the ball, and pinning it again is them asking for it
    // back — that pair is one of the ways out of a finished translation's quiet. Only the
    // unpin half lifts it: the host pins the ball itself when a turn or a translation shows
    // its work, and that report arrives asynchronously, so reacting to a pin would let the
    // translation's own auto-pin cancel the quiet it had just set.
    if (!pinned) this.beginInteraction()
    this.pushListen(false)
    this.poll()
  }

  /** A keystroke, or a text command that was just sent. */
  activity(): void {
    if (!this.live) return
    const step = stepIdle(this.idle, { ...this.sample(), activity: true })
    this.idle = step.clock
  }

  /**
   * A selection-toolbar translation started or ended.
   *
   * The microphone shuts for its duration even though no agent turn is running. The ball is
   * pinned while it streams, and a pinned idle ball would otherwise listen for a command.
   *
   * Ending it does not hand the microphone back: the answer stays on a pinned ball, and a
   * translation is not a conversation, so the ball drops to the wake word and waits for the
   * user to start talking on purpose. {@link beginInteraction} lifts that state.
   * @param busy - whether a translation is now streaming.
   */
  setTranslationBusy(busy: boolean): void {
    if (this.translationBusy === busy) return
    this.translationBusy = busy
    // The idle clock treats this like work: it must not unpin the ball mid-translation.
    if (busy) {
      // A translation starting is itself the user asking for something, and any quiet from
      // an earlier one must not outlive it — otherwise this answer would settle into a
      // state the previous one had already left behind.
      this.translationQuiet = false
      this.idle = createIdle()
      this.pushListen(false)
      this.poll()
      return
    }
    this.translationQuiet = true
    this.pushListen(false)
    this.poll()
  }

  /**
   * Drop the translation state without leaving the after-translation quiet behind.
   *
   * Resetting or switching the conversation is not a translation finishing: there is no
   * answer on screen to protect from the microphone, so the ordinary pin rules apply again
   * straight away. This is also why it does not go through {@link setTranslationBusy},
   * whose whole point is to leave that quiet set.
   */
  clearTranslation(): void {
    this.translationBusy = false
    this.translationQuiet = false
    this.pushListen(false)
    this.poll()
  }

  /**
   * The user asked for the ball's attention again.
   *
   * Any deliberate input lifts the quiet that a finished translation leaves behind: a wake
   * word, or unpinning the ball and pinning it again. Nothing here opens the microphone by
   * itself — it only stops the finished translation from holding the command decoder shut.
   */
  beginInteraction(): void {
    if (!this.translationQuiet) return
    this.translationQuiet = false
    this.pushListen(false)
    this.poll()
  }

  beginTurn(): void {
    debug('beginTurn')
    // A real turn is the strongest sign the user started a conversation, so any quiet left
    // by a finished translation ends here as well.
    this.translationQuiet = false
    this.agentBusy = true
    this.muted = false
    this.stopping = false
    this.silencedSteps.clear()
    this.assistantKey = undefined
    // Anything already seen belongs to an older turn. Late updates for those blocks
    // must not leak into the new queue.
    this.staleKeys = new Set(this.seen.keys())
    // A new command owns the speaker: stop the previous closing and drop its queue before
    // the first sentence of this turn arrives.
    this.apply({ type: 'stop' })
    if (this.live) this.link?.send({ type: 'stop-speak', id: 'new-turn' })
    this.pushListen(false)
    this.poll()
  }

  /**
   * A new user command arrived while the old turn may still be running. Stop the old
   * speaker immediately and keep the old turn's remaining text silent until {@link beginTurn}.
   */
  prepareNewTurn(): void {
    debug('prepareNewTurn')
    this.muted = true
    this.stopping = this.agentBusy
    this.assistantKey = undefined
    this.apply({ type: 'stop' })
    if (this.live) this.link?.send({ type: 'stop-speak', id: 'new-turn' })
    this.pushListen(false)
    this.poll()
  }

  /** The turn's assistant text is already in the queue. Fold the tail into a closing line. */
  endTurn(): void {
    debug(`endTurn live=${this.live} agentBusy=${this.agentBusy}`)
    this.agentBusy = false
    this.stopping = false
    // With no live child there is no speaker to drain; queueing here would leave a
    // `playing` item that never ends after the restart.
    if (!this.live) {
      this.pushListen(false)
      return
    }
    this.apply({ type: 'turn-end' })
    this.poll()
  }

  /** Full assistant text for one block. Only the newly arrived suffix is spoken. */
  noteAssistant(key: string, text: string): void {
    if (this.staleKeys.has(key)) {
      debug(`stale key=${key}`)
      return
    }
    if (this.assistantKey !== undefined && this.assistantKey !== key) {
      const previous = blockOrder(this.assistantKey)
      const next = blockOrder(key)
      if (previous !== undefined && next !== undefined && compareBlockOrder(next, previous) <= 0) {
        // Settled blocks can arrive out of order at turn end. An old block must not clear
        // the newest block's held tail; only a strictly newer block starts a new segment.
        debug(`skip-old key=${key} newest=${this.assistantKey}`)
        return
      }
      // A new assistant block supersedes anything the previous block left in the holding
      // area. The sentence already playing caught the speaker and keeps going.
      this.apply({ type: 'block' })
    }
    this.assistantKey = key
    const previous = this.seen.get(key) ?? ''
    const starts = text.startsWith(previous)
    // Track text even while the child is restarting; otherwise the first update after the
    // restart would feed the whole block to the speaker again.
    this.seen.set(key, text)
    const silenced = this.silencedSteps.has(stepOf(key))
    debug(`note key=${key} prev=${previous.length} next=${text.length} starts=${starts} muted=${this.muted} silenced=${silenced} live=${this.live} enabled=${this.queue.enabled}`)
    if (this.muted || silenced) return
    // A settled message may rewrite what was streamed (formatting, a trimmed prefix, a
    // retry). Requiring startsWith used to drop the whole final answer with no sound.
    let delta = ''
    if (starts) {
      delta = text.slice(previous.length)
    } else {
      let common = 0
      const limit = Math.min(previous.length, text.length)
      while (common < limit && previous[common] === text[common]) common += 1
      delta = text.slice(common)
      debug(`rewrite common=${common} speak=${delta.length}`)
    }
    if (delta && this.live) this.apply({ type: 'text', text: delta })
  }

  tool(): void {
    if (!this.live) return
    this.apply({ type: 'tool' })
  }

  questionOpened(): void {
    this.questionOpen = true
    // Without a live child the card still closes the ears once the child is back; there is
    // no speaker to queue the prompt for yet.
    if (!this.live) {
      this.pushListen(false)
      return
    }
    this.apply({ type: 'question', text: this.settings().questionPrompt })
    this.poll()
  }

  questionClosed(): void {
    if (!this.questionOpen) return
    this.questionOpen = false
    if (!this.live) {
      this.pushListen(false)
      return
    }
    this.apply({ type: 'question-closed' })
    this.poll()
  }

  /** Stop button: drop speech. The caller stops the agent turn separately when one is running. */
  haltSpeech(): void {
    debug(`haltSpeech live=${this.live} busy=${this.agentBusy}`)
    // 停止只停当前任务与播报（静默并清空队列）；连续监听不因此暂停，回合收尾后
    // voice-mode 按原有状态机自动回到 command / interject。显式静音只来自 voice-toggle 等入口。
    // Remember the mute before the liveness check. A child that is restarting must not
    // speak the rest of the stopped turn once it comes back.
    if (this.agentBusy) {
      this.muted = true
      this.stopping = true
    }
    if (!this.live) return
    this.apply({ type: 'stop' })
    this.poll()
  }

  /** The panel moved to another conversation. */
  clearSession(): void {
    this.seen.clear()
    this.assistantKey = undefined
    this.staleKeys.clear()
    this.muted = false
    this.stopping = false
    this.silencedSteps.clear()
    this.questionOpen = false
    this.agentBusy = false
    if (!this.live) {
      this.pushListen(false)
      return
    }
    this.apply({ type: 'stop' })
    this.poll()
  }

  /** Advance the idle clock. Tests call this instead of waiting. */
  poll(): void {
    if (!this.live) return
    // 麦克风失败后的低频重试：一次只探一次，失败回来会重置 micFailedAt。
    if (this.micKnown && !this.micOpen && this.micFailedAt !== undefined && this.deviceWanted()
      && this.options.now() - this.micFailedAt >= MIC_RETRY_MS) {
      this.micFailedAt = this.options.now()
      this.pushListen(true)
    }
    const step = stepIdle(this.idle, this.sample())
    this.idle = step.clock
    if (step.unpin) this.requestUnpin()
  }

  /** What the child was last told to listen for. Tests read this. */
  listenMode(): ListenMode {
    return this.mode
  }

  /** Whether the child has an open VAD speech segment. A reloaded page seeds its ASR lamp from this. */
  speaking(): boolean {
    return this.speechOpen
  }

  snapshot(): { hold: boolean, pinned: boolean, mode: ListenMode, queued: readonly string[], talking: boolean } {
    const view = queueView(this.queue)
    return {
      hold: this.hold,
      pinned: this.pinned,
      mode: this.mode,
      talking: this.speakingAudio,
      queued: [
        ...view.playing ? [view.playing.text] : [],
        ...view.queued.map((item) => item.text),
      ],
    }
  }

  private onChild(message: unknown): void {
    const record = asRecord(message)
    const type = record?.type
    if (type === 'mic') {
      this.micKnown = true
      this.micOpen = record?.open === true
      this.echoCancel = record?.aec === true
      this.micFailedAt = this.micOpen ? undefined : this.options.now()
      debug(`mic open=${this.micOpen} aec=${this.echoCancel}`)
      this.pushListen(false)
      return
    }
    if (type === 'wake') {
      this.onWake()
      return
    }
    if (type === 'speech') {
      // A late `speech: true` from a transcription mode that has already ended must not
      // pause the idle clock forever. A falling edge is what releases a listen change
      // that waited out the rest of the sentence.
      const open = record?.open === true
      this.setSpeech(open && transcribing(this.mode))
      if (!open) this.pushListen(false)
      this.poll()
      return
    }
    if (type === 'level' && typeof record?.value === 'number') {
      // The child measures the same microphone the page is waiting on. Forward it only
      // while transcription is open; never during wake or playback.
      if (transcribing(this.mode)) {
        const value = Math.max(0, Math.min(1, record.value))
        this.options.send({ type: 'voice-level', value })
      }
      return
    }
    if (type === 'utterance' && typeof record?.text === 'string') {
      this.onUtterance(record.text, record.mode, record.keyword === true)
      return
    }
    if (type === 'playback' && typeof record?.id === 'string') {
      if (record.phase === 'start') {
        // Only the line the queue is actually playing may turn the talking animation on.
        // A late start from a line that was already stopped is ignored.
        if (this.queue.playing?.id === record.id) {
          this.voicedId = record.id
          this.setTalking(true)
        }
        return
      }
      if (record.phase === 'end') {
        debug(`playback-end id=${record.id}`)
        if (this.voicedId === record.id || this.queue.playing?.id === record.id) this.resetTalking()
        this.apply({ type: 'playback-ended', id: record.id })
        this.poll()
      }
    }
  }

  /**
   * Forward the VAD speech edge to the page's ASR lamp. The lamp means "this audio is being
   * fed to the recognizer", so a segment that opened before transcription ended must go dark
   * with the mode, and a repeated close must not send another message.
   */
  private setSpeech(open: boolean): void {
    if (this.speechOpen === open) return
    this.speechOpen = open
    this.options.send({ type: 'voice-speech', open })
  }

  /** `voice-speaking`: true from the child's playback start until that line ends or is stopped. */
  private setTalking(talking: boolean): void {
    if (this.speakingAudio === talking) return
    this.speakingAudio = talking
    this.options.send({ type: 'voice-speaking', speaking: talking })
  }

  private resetTalking(): void {
    this.voicedId = undefined
    this.setTalking(false)
  }

  private onWake(): void {
    if (this.mode !== 'wake') return
    // The wake word is the user asking for a conversation, which is how they get one back
    // after a finished translation. Drop the quiet before the reply, so the pin this is
    // about to set opens the command decoder rather than being swallowed by it.
    this.translationQuiet = false
    this.pinned = true
    this.options.send({ type: 'pin' })
    const reply = this.localReply(this.settings().wakeReply)
    // The reply is about to play in the same room; do not hand its tail to the recognizer.
    this.commandSeed = reply ? 0 : 300
    if (reply) this.apply({ type: 'local', text: reply })
    else this.pushListen(false)
    this.poll()
  }

  private onUtterance(text: string, tagged: unknown, keyword = false): void {
    const mode: ListenMode = tagged === 'command' || tagged === 'interject' ? tagged : this.mode
    this.setSpeech(false)
    if (mode !== 'command' && mode !== 'interject') return this.poll()
    const finishable = this.canFinish(mode)
    debug(`utterance mode=${mode} finishable=${finishable} keyword=${keyword} mic=${this.micOpen} stopping=${this.stopping} text=${text.slice(0, 60)}`)
    if (!finishable) return this.poll()
    const settings = this.settings()
    if (this.continuousOn()) {
      // 连续模式：整句最终转写（partial 从不执行）先经过 host 的零模型开销路由：
      // 噪声/应酬词忽略；明确“停”只停当前任务；明确纠偏抢占；其余忙时排队。
      // 没有 route 的旧调用/测试保持原话直接 interject 的兼容行为。
      const spoken = text.trim()
      if (!spoken) return this.poll()
      if (isDismiss(spoken, settings.dismissPhrases)) return this.dismiss()
      if (this.options.forwardTranscript?.(spoken)) return this.poll()
      const routed = this.options.route?.(spoken)
      if (routed) {
        debug(`route action=${routed.action} reason=${routed.reason ?? ''} text=${(routed.text ?? spoken).slice(0, 60)}`)
        if (routed.action === 'ignore') return this.poll()
        if (routed.action === 'stop') return this.stopFromVoice()
        if (routed.action === 'queue') {
          this.options.queue?.(routed.text ?? spoken)
          return this.poll()
        }
        return this.interject(routed.text ?? spoken)
      }
      return this.interject(spoken)
    }
    if (mode === 'command') {
      const spoken = stripWakePrefix(text, settings.wakeWords)
      if (!spoken) return this.poll()
      if (isDismiss(spoken, settings.dismissPhrases)) return this.dismiss()
      if (this.options.forwardTranscript?.(spoken)) return this.poll()
      this.options.send({ type: 'voice-prompt', text: spoken })
      this.activity()
      return this.poll()
    }
    // interject：用原话判，不去唤醒词前缀。否则「你好大肥鱼，……」会被剥掉关键词。
    const spoken = text.trim()
    if (isDismiss(spoken, settings.dismissPhrases)) return this.dismiss()
    // `keyword` is the acoustic spotter's evidence that the name was actually spoken;
    // the transcript mangles it («下培鱼» for «大肥鱼») often enough to need both.
    if (keyword || isInterject(spoken, settings.interjectKeyword)) {
      if (this.options.forwardTranscript?.(spoken)) return this.poll()
      return this.interject(spoken)
    }
    this.poll()
  }

  /** 开口之后出现了「硬性关掉」的情况，这句就不要了。只是执行结束、正文播完这种变化不算。 */
  private canFinish(mode: 'command' | 'interject'): boolean {
    if (this.continuousOn() && this.paused) return false
    if (this.questionOpen || this.stopping || localBusy(this.queue) || !this.micOpen) return false
    return mode === 'command' ? this.commandEnabled() : this.interjectEnabled()
  }

  private commandEnabled(): boolean {
    const settings = this.settings()
    return settings.commandEnabled && this.options.presence().asr
  }

  private interjectEnabled(): boolean {
    // 连续模式的插话不需要关键词：任何清晰的整句都可以打断/重定向。
    if (this.continuousOn()) return this.commandEnabled()
    return this.commandEnabled() && normalizeUtterance(this.settings().interjectKeyword) !== ''
  }

  private dismiss(): void {
    debug(`dismiss busy=${this.agentBusy} live=${this.live}`)
    // 退下短语只停当前任务、播报并收回面板，不关掉连续聆听（也不解除用户的显式静音）；
    // 告别语播完（或回合结束后）按状态机自动回到 command / interject。
    if (this.agentBusy) {
      this.muted = true
      this.stopping = true
      this.options.stopTurn?.()
    }
    this.apply({ type: 'stop' })
    const reply = this.localReply(this.settings().dismissReply)
    if (reply) this.apply({ type: 'local', text: reply })
    this.requestUnpin()
    this.poll()
  }

  private interject(text: string): void {
    debug(`interject busy=${this.agentBusy} live=${this.live}`)
    // The old turn is about to be cancelled. Re-entering transcription must not seed the
    // speaker tail of the task that is being stopped.
    this.commandSeed = 0
    if (this.agentBusy) {
      this.muted = true
      this.stopping = true
    }
    for (const key of this.seen.keys()) this.silencedSteps.add(stepOf(key))
    this.apply({ type: 'stop' })
    this.options.interject?.(text)
    this.poll()
  }

  /**
   * Explicit stop words in continuous mode: cancel the task and silence speech,
   * but do not unpin/Hide the panel or say goodbye like a dismiss phrase does.
   * The host clears queued follow-ups together with the cancelled turn.
   */
  private stopFromVoice(): void {
    debug(`stopFromVoice busy=${this.agentBusy}`)
    if (this.agentBusy) {
      this.muted = true
      this.stopping = true
    }
    this.apply({ type: 'stop' })
    this.options.stopTurn?.()
    this.poll()
  }

  /**
   * The hard interjection could not cancel the old turn. Undo the muted/stopping state
   * so the turn that is still running keeps speaking and listening.
   */
  resumeAfterInterjectFailure(): void {
    this.muted = false
    this.stopping = false
    this.commandSeed = 300
    this.silencedSteps.clear()
    if (!this.live) return
    this.pushListen(false)
    this.poll()
  }

  private onChildExit(link?: VoiceLink): void {
    // A replaced lifecycle closed this link; its late exit must not take the new one down.
    if (link !== undefined && link !== this.link) return
    debug(`child-exit closing=${this.closing} restarts=${this.restarts}`)
    this.link = undefined
    this.live = false
    this.micOpen = false
    this.micKnown = false
    this.micFailedAt = undefined
    this.echoCancel = false
    this.device = false
    this.setSpeech(false)
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    if (this.closing) return
    // The dead child will not send the playback end this queue is waiting for.
    // Clearing it here keeps the microphone from staying shut after a crash.
    this.resetPlayback()
    this.idle = createIdle()
    this.commandSeed = 300
    this.options.send({ type: 'voice-mode', mode: 'off' })
    this.restartChild()
  }

  /** A new lifecycle starts with no inherited queue, pin, speech edge, or restart budget. */
  private fresh(initial: { agentBusy?: boolean, questionOpen?: boolean }): void {
    this.closing = false
    this.restarts = 0
    this.failed = false
    if (this.slowRetry) clearTimeout(this.slowRetry)
    this.slowRetry = undefined
    this.pinned = false
    this.agentBusy = initial.agentBusy === true
    this.questionOpen = initial.questionOpen === true
    this.setSpeech(false)
    this.micOpen = false
    this.micKnown = false
    this.micFailedAt = undefined
    this.echoCancel = false
    this.device = false
    this.mode = 'off'
    this.commandSeed = 300
    this.hold = false
    this.idle = createIdle()
    this.assistantKey = undefined
    this.staleKeys.clear()
    // 新生命周期从「正在监听」开始；上一轮由显式静音留下的暂停不带进来。
    this.paused = false
    this.continuousArmed = this.continuousWanted()
    if (this.hotkeyHandle === undefined) {
      this.hotkeyTried = false
      this.hotkeyDetail = ''
      this.typingHotkeyDetail = ''
      this.hotkeyWantsTyping = false
    }
    this.resetTalking()
    // `seen` follows the displayed conversation, not the child lifecycle. Clearing it here
    // would make the first block update after a ball toggle replay a whole assistant answer.
    this.queue = createQueue(this.ttsOn())
    this.options.send({ type: 'voice-hold', hold: false })
    this.options.send({ type: 'voice-mode', mode: 'off' })
    this.options.send({ type: 'voice-level', value: 0 })
  }

  private launchChild(): void {
    if (this.live) return
    let link: VoiceLink | undefined
    try {
      link = this.options.open()
    } catch {
      link = undefined
    }
    if (link === undefined) {
      debug('launch failed: no link')
      this.failed = true
      this.mode = 'off'
      this.scheduleSlowRetry()
      this.reportNotices()
      return
    }
    this.live = true
    this.link = link
    debug(`launch ok tts=${this.ttsOn()}`)
    // A settings edit during a crash/restart may have changed whether speech is allowed.
    const enabled = this.ttsOn()
    if (enabled !== this.queue.enabled) this.queue = createQueue(enabled)
    // Messages and exits from a link that a later lifecycle replaced must be ignored.
    link.onMessage((message) => { if (this.link === link) this.onChild(message) })
    this.timer = setInterval(() => this.poll(), 250)
    this.timer.unref()
    link.onExit(() => this.onChildExit(link))
    this.pushConfigure()
    this.pushListen(true)
    this.ensureHotkey()
  }

  /** A crashed child gets a fresh process, up to the documented limit. */
  private restartChild(): void {
    if (this.closing) return
    this.restarts += 1
    if (this.restarts > RESTART_LIMIT) {
      this.failed = true
      this.mode = 'off'
      this.scheduleSlowRetry()
      this.reportNotices()
      return
    }
    this.launchChild()
  }

  /**
   * Keep a low-rate retry alive after the fast budget is spent. A missing model
   * download, an environment fix, or a one-off crash all heal on their own at the
   * next tick; a permanently broken install costs one fork every 30 seconds.
   */
  private scheduleSlowRetry(): void {
    if (this.closing || this.slowRetry !== undefined) return
    this.slowRetry = setTimeout(() => {
      this.slowRetry = undefined
      if (this.closing || this.live) return
      this.restarts = 0
      this.failed = false
      this.launchChild()
    }, SLOW_RETRY_MS)
    this.slowRetry.unref?.()
  }

  private resetPlayback(): void {
    this.queue = createQueue(this.ttsOn())
    this.resetTalking()
    if (this.hold) {
      this.hold = false
      this.options.send({ type: 'voice-hold', hold: false })
    }
  }

  private requestUnpin(): void {
    if (!this.pinned) return
    this.pinned = false
    this.idle = createIdle()
    this.options.send({ type: 'unpin' })
    this.pushListen(false)
  }

  private apply(event: QueueEvent): void {
    const step = reduceQueue(this.queue, event)
    this.queue = step.state
    this.dispatch(step.effects)
    this.syncHold()
    this.pushListen(false)
  }

  private dispatch(effects: readonly QueueEffect[]): void {
    for (const effect of effects) {
      debug(`dispatch ${effect.type} id=${effect.id}${effect.type === 'play' ? ` text=${effect.text.length}` : ''} link=${this.link !== undefined} live=${this.live}`)
      if (effect.type === 'play') this.link?.send({ type: 'speak', id: effect.id, text: effect.text })
      else {
        this.resetTalking()
        this.link?.send({ type: 'stop-speak', id: effect.id })
      }
    }
  }

  private syncHold(): void {
    const hold = voiceHold(this.queue)
    if (hold === this.hold) return
    this.hold = hold
    this.options.send({ type: 'voice-hold', hold })
  }

  private pushConfigure(): void {
    this.link?.send({
      type: 'configure',
      settings: this.settings(),
      paths: this.options.paths?.(),
    })
  }

  private pushListen(force: boolean): void {
    const settings = this.settings()
    const presence = this.options.presence()
    const mode = listenMode({
      continuous: this.continuousOn(),
      paused: this.paused,
      pinned: this.pinned,
      agentBusy: this.agentBusy,
      translationBusy: this.translationBusy,
      translationQuiet: this.translationQuiet,
      questionOpen: this.questionOpen,
      bodyBusy: bodyBusy(this.queue),
      localBusy: localBusy(this.queue),
      stopping: this.stopping,
      // An empty wake list means there is no wake word, even when the switch and the model are ready.
      wakeEnabled: settings.wakeEnabled && hasWakeWord(settings.wakeWords) && presence.wake,
      commandEnabled: this.commandEnabled(),
      interjectEnabled: this.interjectEnabled(),
      echoCancel: this.echoCancel,
      micOpen: this.micOpen,
    })
    // 设备已知打不开时，普通的状态推送只把设备请求降为 false（让页面看到 off、释放设备），
    // 不重新请求采集；force（启动 / 保存设置 / 模型就绪）或 poll 的 5 秒探针才真正重试。
    const micFailed = this.micKnown && !this.micOpen
    const device = this.deviceWanted(settings, presence) && (!micFailed || force)
    this.reportNotices()
    // The user is mid-sentence. Leaving transcription now would drop it, so wait until
    // the child reports the edge closed. A hard close (question, reply, stop, mic, setting)
    // still switches immediately because canFinish is false.
    if ((this.mode === 'command' || this.mode === 'interject') && !transcribing(mode) && this.speechOpen && this.canFinish(this.mode)) return
    if (!force && mode === this.mode && device === this.device) return
    if (transcribing(this.mode) && !transcribing(mode)) this.setSpeech(false)
    const entering = transcribing(mode) && !transcribing(this.mode)
    let seedMs = entering ? this.commandSeed : 0
    // Only the switch right after a spoken reply uses zero. Later entries get the normal
    // pre-roll back, so the first syllable after an agent turn is not clipped.
    if (entering) this.commandSeed = 300
    // Audio buffered before a question card must not prefix the first sentence after it.
    if (!this.device && device) seedMs = 0
    this.mode = mode
    this.device = device
    this.link?.send({ type: 'listen', mode, seedMs, device })
    this.options.send({ type: 'voice-mode', mode })
    if (!transcribing(mode)) this.options.send({ type: 'voice-level', value: 0 })
  }

  /**
   * Register Ctrl+Space once per lifecycle, after the first child has come up.
   * Ctrl+D joins the same worker only while continuous voice is effective; when that
   * changes, the worker is replaced so Ctrl+D is released (or acquired) cleanly.
   */
  private ensureHotkey(): void {
    if (this.options.hotkey === false) {
      this.hotkeyTried = true
      return
    }
    const typing = this.continuousWanted()
    if (this.hotkeyHandle !== undefined) {
      if (this.hotkeyWantsTyping === typing) return
      this.stopHotkey()
      if (!typing) this.typingHotkeyDetail = ''
      this.reportNotices()
    } else if (this.hotkeyTried) {
      return
    }
    let starter: VoiceHotkeyStarter | undefined
    starter = this.options.hotkey ?? startVoiceHotkey
    this.hotkeyTried = true
    this.hotkeyWantsTyping = typing
    try {
      this.hotkeyHandle = starter({
        onPress: () => { this.pressHotkey() },
        onTypingPress: () => { this.pressTypingHotkey() },
        typing,
        onStatus: (status) => { this.onHotkeyStatus(status) },
        onTypingStatus: (status) => { this.onTypingStatus(status) },
      }) ?? undefined
    } catch (error) {
      this.onHotkeyStatus({ registered: false, detail: error instanceof Error ? error.message : String(error) })
    }
  }

  private onHotkeyStatus(status: VoiceHotkeyStatus): void {
    if (status.registered) {
      this.hotkeyDetail = ''
      debug('hotkey Ctrl+Space registered')
    } else {
      const detail = status.detail || 'unavailable'
      if (this.hotkeyDetail !== detail) console.error(`dsh-skydive: voice hotkey Ctrl+Space unavailable: ${detail}`)
      this.hotkeyDetail = detail
    }
    this.reportNotices()
  }

  private onTypingStatus(status: VoiceHotkeyStatus): void {
    if (status.registered) {
      this.typingHotkeyDetail = ''
      debug('hotkey Ctrl+D registered')
    } else {
      const detail = status.detail || 'unavailable'
      if (this.typingHotkeyDetail !== detail) console.error(`dsh-skydive: voice hotkey Ctrl+D unavailable: ${detail}`)
      this.typingHotkeyDetail = detail
    }
    this.reportNotices()
  }

  private stopHotkey(): void {
    const handle = this.hotkeyHandle
    this.hotkeyHandle = undefined
    this.hotkeyTried = false
    this.hotkeyWantsTyping = false
    try {
      handle?.stop()
    } catch {
      // Already gone.
    }
  }

  private notice(text: string): void {
    if (this.lastNotice === text) return
    this.lastNotice = text
    try {
      this.options.notice?.(text)
    } catch {
      // A status line is advisory; it must never take the voice path down.
    }
  }

  /**
   * Degradation is reported through the existing `status` broadcast, once per change:
   * a missing STT/TTS model, a microphone that could not be opened, a child that could
   * not start, or a chord another program already owns. Text chat keeps working in all of them.
   */
  private reportNotices(): void {
    const raw = this.options.settings()
    if (raw.voiceEnabled === false) {
      this.notice('')
      return
    }
    const settings = this.settings()
    const presence = this.options.presence()
    const messages: string[] = []
    if (settings.commandEnabled && !presence.asr) messages.push('语音识别模型未就绪，语音输入不可用；文本对话仍可使用')
    else if (settings.wakeEnabled && hasWakeWord(settings.wakeWords) && !presence.wake) messages.push('唤醒模型未就绪，唤醒词不可用；文本对话仍可使用')
    if (raw.ttsEnabled && !ttsReady(raw, presence.tts)) {
      messages.push(raw.ttsBackend === 'qwen'
        ? '语音播报未启用：请填写千问 API Key；文本与语音输入仍可使用'
        : '本地语音播报模型未就绪，回复只显示文字；文本与语音输入仍可使用')
    }
    if (this.live) {
      if (this.deviceWanted(settings, presence) && this.micKnown && !this.micOpen) {
        messages.push('麦克风不可用，语音监听已关闭；文本对话仍可使用')
      }
    } else if (this.failed) {
      messages.push('语音服务未能启动，文本对话仍可使用')
    }
    if (this.hotkeyDetail !== '') messages.push('全局快捷键 Ctrl+Space 不可用（可能被其他程序占用）')
    if (this.typingHotkeyDetail !== '') messages.push('全局快捷键 Ctrl+D 不可用（可能被其他程序占用）')
    this.notice(messages.join('；'))
  }

  private localReply(text: string): string {
    const reply = text.trim()
    if (!reply || !this.ttsOn()) return ''
    return reply
  }

  private ttsOn(): boolean {
    // The selected backend decides readiness: Qwen only needs its key, local needs
    // the downloaded files. An unready backend behaves exactly like the TTS switch off.
    return ttsReady(this.settings(), this.options.presence().tts)
  }

  private sample() {
    return {
      now: this.options.now(),
      pinned: this.pinned,
      agentBusy: this.agentBusy,
      translationBusy: this.translationBusy,
      questionOpen: this.questionOpen,
      playbackBusy: queueView(this.queue).playbackBusy,
      speechOpen: this.speechOpen,
      idleMs: this.settings().idleMs,
    }
  }
}

/** `b:${turn}:${step}:${index}` → `b:${turn}:${step}`. Any other key is returned unchanged. */
function stepOf(key: string): string {
  return /^b:\d+:\d+:\d+$/.test(key) ? key.slice(0, key.lastIndexOf(':')) : key
}

/** A leading wake word is not a command. An empty remainder is dropped by the caller. */
export function stripWakePrefix(text: string, words: readonly string[]): string {
  const spoken = text.trim()
  for (const word of words) {
    const phrase = word.trim()
    if (!phrase || !spoken.startsWith(phrase)) continue
    return spoken.slice(phrase.length).trim()
  }
  return spoken
}

/**
 * Fork the voice child when this install has one beside the host.
 * A test run does not start it; the voice tests pass their own script.
 */
export function openVoiceChild(): VoiceLink | undefined {
  if (process.env.NODE_TEST_CONTEXT) return undefined
  const built = fileURLToPath(new URL('../voice/child.js', import.meta.url))
  if (existsSync(built)) return forkChild(built, [])
  const source = fileURLToPath(new URL('../../voice/src/child.ts', import.meta.url))
  if (existsSync(source)) {
    return forkChild(source, ['--experimental-transform-types', '--disable-warning=ExperimentalWarning'])
  }
  return undefined
}

function forkChild(script: string, execArgv: string[]): VoiceLink {
  // The desktop host is the Electron binary in Node mode. The child must keep that
  // marker, or Electron opens another app window instead of running the script.
  const child = fork(script, [], {
    execArgv,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'inherit', 'ipc'],
  })
  return linkProcess(child)
}

/** NDJSON over a child process's stdin and stdout. Lines that arrive before a handler are kept. */
export function linkProcess(child: ChildProcess): VoiceLink {
  const pending: unknown[] = []
  let handler: ((message: unknown) => void) | undefined
  const exits = new Set<() => void>()
  let exited = false
  const finish = () => {
    if (exited) return
    exited = true
    for (const exit of exits) exit()
  }
  if (child.stdout) {
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      if (!line.trim()) return
      let message: unknown
      try {
        message = JSON.parse(line) as unknown
      } catch {
        return
      }
      if (handler) handler(message)
      else pending.push(message)
    })
  }
  // A spawn failure may never produce `exit`. Both mean the link is gone.
  child.once('error', finish)
  child.once('exit', finish)
  // A write racing a dying child (stop → kill → queued speak/listen) reports EPIPE on the
  // stdin pipe asynchronously. Treat it as the child being gone instead of an uncaught error.
  child.stdin?.on('error', finish)
  return {
    send(message) {
      if (exited || child.stdin === null || child.stdin.destroyed) return
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`)
      } catch {
        finish()
      }
    },
    close() {
      child.kill()
    },
    onMessage(next) {
      handler = next
      const queued = pending.splice(0)
      for (const message of queued) next(message)
    },
    onExit(exit) {
      // The child may already have died between fork() and this registration. Defer so the
      // starting caller can finish wiring the link before the exit path runs.
      if (exited) queueMicrotask(exit)
      else exits.add(exit)
    },
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}
