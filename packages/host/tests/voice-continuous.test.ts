import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_VOICE_SETTINGS, type VoiceSettings } from '@dsh-skydive/voice/settings'
import { classifyVoiceUtterance, type VoiceRouteDecision } from '@dsh-skydive/voice/utterance'
import { VoiceController, type VoiceLink, type VoicePageMessage } from '../src/voice.ts'
import {
  VOICE_HOTKEY_ID,
  VOICE_HOTKEY_MODIFIERS,
  VOICE_HOTKEY_VK,
  VOICE_TYPING_HOTKEY_ID,
  VOICE_TYPING_HOTKEY_MODIFIERS,
  VOICE_TYPING_HOTKEY_VK,
  voiceHotkeyChords,
  type VoiceHotkeyStarter,
} from '../src/voice-hotkey.ts'

function settingsContinuous(patch: Partial<VoiceSettings> = {}): VoiceSettings {
  return {
    ...DEFAULT_VOICE_SETTINGS,
    voiceEnabled: true,
    continuous: true,
    wakeWords: [...DEFAULT_VOICE_SETTINGS.wakeWords],
    dismissPhrases: [...DEFAULT_VOICE_SETTINGS.dismissPhrases],
    ...patch,
  }
}

/** A link that never touches a microphone. `emit` is the child speaking; `die` is a crash. */
function fakeChild() {
  const sent: Record<string, unknown>[] = []
  let message: ((value: unknown) => void) | undefined
  const exits = new Set<() => void>()
  const link: VoiceLink = {
    send(value) { sent.push(value as Record<string, unknown>) },
    close() {},
    onMessage(handler) { message = handler },
    onExit(handler) { exits.add(handler) },
  }
  return {
    sent,
    link,
    emit(value: unknown) { message?.(value) },
    die() { for (const exit of exits) exit() },
  }
}

function harness(options: {
  settings?: VoiceSettings
  presence?: { wake: boolean, asr: boolean, tts: boolean }
  hotkey?: VoiceHotkeyStarter | false
  route?: (text: string) => VoiceRouteDecision
  queue?: (text: string) => void
} = {}) {
  const settings = options.settings ?? settingsContinuous()
  const presence = options.presence ?? { wake: true, asr: true, tts: true }
  const child = fakeChild()
  const page: VoicePageMessage[] = []
  const heard: string[] = []
  const notices: string[] = []
  const clock = { now: 0 }
  const state = { stops: 0 }
  const voice = new VoiceController({
    settings: () => settings,
    presence: () => presence,
    now: () => clock.now,
    send: (message) => { page.push(message) },
    open: () => child.link,
    interject: (text) => { heard.push(text) },
    ...(options.route ? { route: options.route } : {}),
    ...(options.queue ? { queue: options.queue } : {}),
    stopTurn: () => { state.stops += 1 },
    hotkey: options.hotkey ?? false,
    notice: (text) => { notices.push(text) },
  })
  const lastListen = () => child.sent.filter((item) => item.type === 'listen').at(-1) as { mode: string, device: boolean } | undefined
  const speaks = () => child.sent.filter((item) => item.type === 'speak') as { type: string, id: string, text: string }[]
  const stops = () => child.sent.filter((item) => item.type === 'stop-speak')
  const configure = () => child.sent.filter((item) => item.type === 'configure').at(-1) as { settings: VoiceSettings }
  const lastMode = () => page.filter((message) => message.type === 'voice-mode').at(-1)?.mode
  const lastSpeaking = () => page.filter((message) => message.type === 'voice-speaking').at(-1)?.speaking
  return { settings, presence, child, page, heard, notices, clock, state, voice, lastListen, speaks, stops, configure, lastMode, lastSpeaking }
}

describe('continuous voice conversation', () => {
  it('listens on its own without the wake word, the interject keyword, or the pin', () => {
    const h = harness({ settings: settingsContinuous({ wakeEnabled: false, commandEnabled: false, interjectKeyword: '大肥鱼' }) })
    h.voice.start()
    const sent = h.configure().settings
    assert.equal(sent.voiceEnabled, true)
    assert.equal(sent.continuous, true)
    assert.equal(sent.wakeEnabled, false, 'the wake column is off in continuous mode')
    assert.equal(sent.commandEnabled, true, 'the transcription column runs even when the stored legacy switch is off')
    assert.equal(sent.interjectKeyword, '', 'interjection needs no keyword in continuous mode')
    assert.equal(sent.commandEnabled, true)
    assert.equal(h.lastListen()?.device, true, 'the device is requested before the mic reports open')
    h.child.emit({ type: 'mic', open: true, aec: true })
    assert.equal(h.voice.listenMode(), 'command')
    assert.equal(h.lastListen()?.mode, 'command')
    assert.equal(h.lastListen()?.device, true)
    assert.equal(h.lastMode(), 'command')
    assert.equal(h.voice.microphone(), true)
    assert.deepEqual(h.notices, [], 'nothing is degraded when every model and the mic are ready')
    h.voice.close()
  })

  it('sends every VAD/ASR utterance as raw user text, without wake stripping or a second prompt', () => {
    const h = harness()
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    h.child.emit({ type: 'speech', open: true })
    assert.equal(h.page.some((message) => message.type === 'voice-speech' && message.open === true), true)
    assert.equal(h.voice.speaking(), true)
    h.child.emit({ type: 'utterance', text: '你好大肥鱼，打开设置', mode: 'command' })
    assert.deepEqual(h.heard, ['你好大肥鱼，打开设置'], 'the wake-like prefix is kept: the whole phrase is the user message')
    assert.equal(h.page.some((message) => message.type === 'voice-prompt'), false, 'continuous speech is sent by the host, not left for the page to submit')
    assert.equal(h.page.some((message) => message.type === 'voice-speech' && message.open === false), true)

    // A clear sentence while the agent runs is an interjection, with no keyword in it.
    h.voice.beginTurn()
    assert.equal(h.voice.listenMode(), 'interject')
    h.voice.noteAssistant('b:1:0:0', '好的，我来打开。')
    const first = h.speaks()[0]
    assert.ok(first)
    h.child.emit({ type: 'playback', id: first.id, phase: 'start' })
    assert.equal(h.lastSpeaking(), true)
    h.child.emit({ type: 'utterance', text: '先别打开，改成搜索', mode: 'interject' })
    assert.deepEqual(h.heard, ['你好大肥鱼，打开设置', '先别打开，改成搜索'])
    assert.equal(h.stops().some((item) => item.id === first.id), true, 'the playing sentence is stopped at once')
    assert.equal(h.lastSpeaking(), false)
    assert.equal(h.voice.talking(), false)
    assert.equal(h.voice.listenMode(), 'off', 'the mic waits while the old turn is being cancelled')
    assert.deepEqual(h.voice.snapshot().queued, [])

    // Late text from the cancelled turn stays silent; its end hands the mic back as command.
    const speaksBefore = h.speaks().length
    h.voice.noteAssistant('b:1:0:1', '旧回合残余。')
    assert.equal(h.speaks().length, speaksBefore)
    h.voice.endTurn()
    assert.equal(h.voice.listenMode(), 'command')
    h.voice.close()
  })

  it('routes continuous finals: ignores noise, soft-queues additions, and only stops on explicit stop words', () => {
    const queued: string[] = []
    const h = harness({
      route: (text) => {
        const decision = classifyVoiceUtterance(text, { busy: true })
        if (decision.action === 'ignore') return { action: 'ignore', text: decision.text, reason: decision.reason }
        if (decision.action === 'stop') return { action: 'stop', text: decision.text }
        if (decision.action === 'interrupt') return { action: 'interject', text: decision.text, reason: 'correction' }
        return { action: 'queue', text: decision.text, reason: 'busy-additive' }
      },
      queue: (text) => { queued.push(text) },
    })
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    h.voice.beginTurn()
    h.voice.noteAssistant('b:1:0:0', '正在处理。')
    const first = h.speaks()[0]
    assert.ok(first)
    h.child.emit({ type: 'playback', id: first.id, phase: 'start' })
    const stopsBefore = h.stops().length

    // Backchannels/fillers are dropped without stopping TTS, muting, or sending a task.
    h.child.emit({ type: 'utterance', text: '嗯。', mode: 'interject' })
    h.child.emit({ type: 'utterance', text: '好的。', mode: 'interject' })
    assert.deepEqual(h.heard, [])
    assert.deepEqual(queued, [])
    assert.equal(h.stops().length, stopsBefore)
    assert.equal(h.voice.talking(), true)
    assert.equal(h.state.stops, 0)
    assert.equal(h.voice.listenMode(), 'interject')

    // An additive follow-up during a running turn is queued, never preempted.
    h.child.emit({ type: 'utterance', text: '嗯，然后把字体再放大一点。', mode: 'interject' })
    assert.deepEqual(queued, ['然后把字体再放大一点。'])
    assert.deepEqual(h.heard, [])
    assert.equal(h.stops().some((item) => item.id === first.id), false)
    assert.equal(h.voice.talking(), true, 'queued additions leave the current reply playing')
    assert.equal(h.state.stops, 0, 'queued additions do not cancel the agent turn')
    assert.equal(h.voice.snapshot().queued.some((line) => line.includes('正在处理')), true, 'the current reply stays in the playback queue')

    // Only an explicit stop silently stops playback and asks the host to cancel.
    h.child.emit({ type: 'utterance', text: '停下吧。', mode: 'interject' })
    assert.equal(h.state.stops, 1)
    assert.equal(h.stops().some((item) => item.id === first.id), true)
    assert.deepEqual(h.heard, [])
    h.voice.endTurn()
    assert.equal(h.voice.listenMode(), 'command')
    h.voice.close()
  })

  it('tracks voice-speaking from playback start to end and returns to listening when the reply finishes', () => {
    const h = harness()
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    h.voice.beginTurn()
    assert.equal(h.voice.listenMode(), 'interject')
    h.voice.noteAssistant('b:1:0:0', '第一句。')
    const first = h.speaks()[0]
    assert.ok(first)
    assert.equal(first.text, '第一句。')

    // Nothing is spoken yet: the animation must wait for the child's playback start.
    h.child.emit({ type: 'playback', id: 'stale-id', phase: 'start' })
    assert.equal(h.voice.talking(), false)
    h.child.emit({ type: 'playback', id: first.id, phase: 'start' })
    assert.equal(h.voice.talking(), true)
    assert.equal(h.lastSpeaking(), true)

    // The turn settles, but its closing line still holds the speaker and the mic stays in interject.
    h.voice.noteAssistant('b:1:0:0', '第一句。第二句。')
    h.voice.endTurn()
    assert.equal(h.voice.listenMode(), 'interject')
    assert.equal(h.voice.talking(), true)
    h.child.emit({ type: 'playback', id: first.id, phase: 'end' })
    assert.equal(h.voice.talking(), false, 'the gap while the closing line is synthesized is not "speaking"')
    assert.equal(h.lastSpeaking(), false)
    const closing = h.speaks().at(-1)
    assert.ok(closing)
    assert.equal(closing.text, '第二句。')
    h.child.emit({ type: 'playback', id: closing.id, phase: 'start' })
    assert.equal(h.lastSpeaking(), true)
    assert.equal(h.voice.listenMode(), 'interject')
    h.child.emit({ type: 'playback', id: closing.id, phase: 'end' })
    assert.equal(h.lastSpeaking(), false)
    assert.equal(h.voice.listenMode(), 'command', 'after the reply has been read aloud the ears come back automatically')
    assert.equal(h.lastListen()?.mode, 'command')
    assert.equal(h.lastListen()?.device, true)
    h.voice.close()
  })

  it('Stop (button / double Esc) halts speech and the turn only: it never pauses continuous listening', () => {
    const h = harness()
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    h.voice.beginTurn()
    h.voice.noteAssistant('b:1:0:0', '旧任务播报。')
    const playing = h.speaks()[0]
    assert.ok(playing)
    h.child.emit({ type: 'playback', id: playing.id, phase: 'start' })
    assert.equal(h.voice.talking(), true)
    h.child.emit({ type: 'speech', open: true })
    assert.equal(h.voice.speaking(), true)

    // skydive.ts handles both the stop button, double Esc and takeover through haltSpeech().
    h.voice.haltSpeech()
    assert.equal(h.stops().some((item) => item.id === playing.id), true)
    assert.equal(h.voice.talking(), false)
    assert.equal(h.lastSpeaking(), false)
    assert.equal(h.voice.speaking(), false, 'the ASR lamp goes dark while the turn is stopping')
    assert.equal(h.voice.isPaused(), false, 'Stop is not an explicit mute')
    assert.equal(h.voice.snapshot().pinned, false)
    // While the cancelled turn has not settled the state machine holds the ears off,
    // but it keeps the device (paused is false): this is the ordinary stopping state.
    assert.equal(h.voice.listenMode(), 'off')
    assert.equal(h.lastListen()?.mode, 'off')
    assert.equal(h.lastListen()?.device, true)
    assert.equal(h.lastMode(), 'off')
    assert.equal(h.page.filter((message) => message.type === 'voice-speech').at(-1)?.open, false)
    assert.equal(h.page.filter((message) => message.type === 'voice-level').at(-1)?.value, 0)
    assert.deepEqual(h.notices, [], 'Stop is not a microphone failure')

    // A sentence already being decoded when Stop was pressed must not start a new turn.
    h.child.emit({ type: 'utterance', text: '这句话不该发送', mode: 'interject' })
    assert.deepEqual(h.heard, [])
    // The turn settles on its own; no hotkey or settings save is needed to resume listening.
    h.voice.endTurn()
    assert.equal(h.voice.isPaused(), false)
    assert.equal(h.voice.listenMode(), 'command')
    assert.equal(h.lastListen()?.mode, 'command')
    assert.equal(h.lastListen()?.device, true)
    assert.equal(h.lastMode(), 'command')

    // Stop pressed while idle only drops speech/queue and leaves the listening state alone.
    h.voice.haltSpeech()
    assert.equal(h.voice.isPaused(), false)
    assert.equal(h.voice.listenMode(), 'command')
    assert.equal(h.lastMode(), 'command')
    h.voice.close()
  })

  it('Ctrl+Space broadcasts widget-visibility only: before or after a takeover stop, listening is never paused', () => {
    for (const order of ['hotkey-first', 'takeover-first'] as const) {
      const h = harness()
      h.voice.start()
      h.child.emit({ type: 'mic', open: true, aec: true })
      h.voice.beginTurn()
      h.voice.noteAssistant('b:1:0:0', '播报中的任务。')
      const playing = h.speaks()[0]
      assert.ok(playing)
      h.child.emit({ type: 'playback', id: playing.id, phase: 'start' })
      const pinsBefore = h.page.filter((message) => message.type === 'pin').length

      if (order === 'hotkey-first') {
        h.voice.pressHotkey()
        assert.deepEqual(h.page.at(-1), { type: 'widget-visibility', action: 'toggle' })
        assert.equal(h.voice.isPaused(), false, 'minimizing is not muting')
        assert.equal(h.voice.listenMode(), 'interject', 'the running turn keeps listening while minimized')
        assert.equal(h.voice.talking(), true, 'hiding the widget does not touch a reply that is playing')
        // The same physical chord also tripped the takeover watcher: it stops the turn and speech.
        h.voice.haltSpeech()
      } else {
        h.voice.haltSpeech()
        h.voice.pressHotkey()
        assert.deepEqual(h.page.at(-1), { type: 'widget-visibility', action: 'toggle' })
      }
      assert.equal(h.voice.talking(), false)
      assert.equal(h.voice.isPaused(), false)
      assert.equal(h.stops().some((item) => item.id === playing.id), true)
      assert.equal(h.page.filter((message) => message.type === 'pin').length, pinsBefore, 'Ctrl+Space no longer pins/expands')
      assert.equal(h.page.filter((message) => message.type === 'unpin').length, 0)
      assert.equal(h.voice.listenMode(), 'off', 'the turn is still stopping')
      h.voice.endTurn()
      // Result after a Ctrl+Space press during a turn: widget minimized + turn stopped + still listening.
      assert.equal(h.voice.isPaused(), false)
      assert.equal(h.voice.listenMode(), 'command')
      assert.equal(h.lastListen()?.mode, 'command')
      assert.equal(h.lastMode(), 'command')
      // Any number of later presses only asks for visibility; paused still never changes.
      h.voice.pressHotkey()
      h.voice.pressHotkey()
      assert.equal(h.voice.isPaused(), false)
      assert.equal(h.voice.listenMode(), 'command')
      h.voice.close()
    }
  })

  it('toggleVoice (mic / waveform) explicitly mutes and resumes continuous listening, and keeps text turns independent', () => {
    const h = harness()
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    assert.equal(h.voice.listenMode(), 'command')
    h.voice.toggleVoice()
    assert.equal(h.voice.isPaused(), true)
    assert.equal(h.voice.listenMode(), 'off')
    assert.equal(h.lastListen()?.mode, 'off')
    assert.equal(h.lastListen()?.device, false, 'explicit mute releases the microphone device')
    assert.equal(h.lastMode(), 'off')
    assert.equal(h.voice.snapshot().pinned, false, 'toggleVoice never pins the panel')
    assert.equal(h.page.filter((message) => message.type === 'pin').length, 0)
    // A sentence already being decoded when muted is dropped.
    h.child.emit({ type: 'utterance', text: '静音后不该发送', mode: 'command' })
    assert.deepEqual(h.heard, [])
    // Another click resumes immediately without a wake word.
    h.voice.toggleVoice()
    assert.equal(h.voice.isPaused(), false)
    assert.equal(h.voice.listenMode(), 'command')
    assert.equal(h.lastListen()?.mode, 'command')
    assert.equal(h.lastListen()?.device, true)
    // Typed turns still work while muted: TTS plays, only listening stays off until resumed.
    h.voice.toggleVoice()
    h.voice.beginTurn()
    assert.equal(h.voice.listenMode(), 'off')
    h.voice.noteAssistant('b:2:0:0', '文字回合的回答。')
    const typed = h.speaks().find((item) => item.text === '文字回合的回答。')
    assert.ok(typed)
    h.child.emit({ type: 'playback', id: typed.id, phase: 'start' })
    h.child.emit({ type: 'playback', id: typed.id, phase: 'end' })
    h.voice.endTurn()
    assert.equal(h.voice.listenMode(), 'off', 'a finished typed turn does not silently lift the explicit mute')
    assert.equal(h.voice.isPaused(), true)
    h.voice.toggleVoice()
    assert.equal(h.voice.listenMode(), 'command')
    h.voice.close()
  })

  it('resuming with toggleVoice during a turn returns to interject, and pausing leaves an ongoing reply alone', () => {
    const h = harness()
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    h.voice.beginTurn()
    h.voice.noteAssistant('b:1:0:0', '正在播报的内容。')
    const line = h.speaks()[0]
    assert.ok(line)
    h.child.emit({ type: 'playback', id: line.id, phase: 'start' })
    assert.equal(h.voice.listenMode(), 'interject')
    h.voice.toggleVoice()
    assert.equal(h.voice.listenMode(), 'off')
    assert.equal(h.voice.isPaused(), true)
    assert.equal(h.voice.talking(), true, 'muting the mic does not stop speech that is already playing')
    h.voice.toggleVoice()
    assert.equal(h.voice.isPaused(), false)
    assert.equal(h.voice.listenMode(), 'interject', 'resuming during a turn listens for a redirection without a keyword')
    assert.equal(h.lastListen()?.mode, 'interject')
    assert.equal(h.lastListen()?.device, true)
    h.voice.close()
  })

  it('reads the question prompt, shuts the ears for the card, and returns to interject once it closes', () => {
    const h = harness()
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    h.voice.beginTurn()
    assert.equal(h.voice.listenMode(), 'interject')
    h.voice.questionOpened()
    assert.equal(h.voice.listenMode(), 'off')
    assert.equal(h.lastListen()?.device, false)
    assert.equal(h.voice.snapshot().queued.includes('我有几个问题，你来选一下'), true)
    assert.equal(h.voice.snapshot().hold, true)
    const prompt = h.speaks().find((item) => item.text === '我有几个问题，你来选一下')
    assert.ok(prompt)
    h.child.emit({ type: 'playback', id: prompt.id, phase: 'start' })
    assert.equal(h.voice.talking(), true)
    assert.equal(h.lastSpeaking(), true)
    h.voice.questionClosed()
    assert.equal(h.voice.talking(), false)
    assert.equal(h.lastSpeaking(), false)
    assert.equal(h.stops().some((item) => item.id === prompt.id), true)
    assert.equal(h.voice.listenMode(), 'interject', 'the waiting answer keeps the turn busy, so the mic listens for a redirection')
    assert.equal(h.lastListen()?.device, true)
    // The child confirms the stopped prompt with its playback end, as the real child does.
    h.child.emit({ type: 'playback', id: prompt.id, phase: 'end', stopped: true })
    assert.deepEqual(h.voice.snapshot().queued, [])
    h.voice.close()
  })

  it('dismisses by phrase: stops the turn and speech, speaks the goodbye, unpins, and keeps listening', () => {
    const h = harness()
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    h.voice.beginTurn()
    h.voice.noteAssistant('b:1:0:0', '还在执行。')
    const playing = h.speaks()[0]
    assert.ok(playing)
    h.child.emit({ type: 'playback', id: playing.id, phase: 'start' })
    h.child.emit({ type: 'utterance', text: '退下吧', mode: 'interject' })
    assert.equal(h.state.stops, 1)
    assert.deepEqual(h.heard, [])
    assert.equal(h.stops().some((item) => item.id === playing.id), true)
    const bye = h.speaks().find((item) => item.text === '好的，再见')
    assert.ok(bye, 'the dismiss reply still uses the TTS queue')
    assert.equal(h.voice.snapshot().pinned, false, 'the ball was never pinned in this run')
    assert.equal(h.voice.isPaused(), false, 'the dismiss phrase is not an explicit mute')
    assert.equal(h.voice.listenMode(), 'off')
    assert.equal(h.lastListen()?.mode, 'off', 'the goodbye and the stopping turn hold the ears off for a moment')
    assert.equal(h.lastListen()?.device, true, 'the microphone device is kept while the goodbye plays')
    h.child.emit({ type: 'playback', id: bye.id, phase: 'end' })
    h.voice.endTurn()
    assert.equal(h.voice.isPaused(), false)
    assert.equal(h.voice.listenMode(), 'command', 'after the goodbye the ears come back on their own')
    assert.equal(h.lastListen()?.mode, 'command')
    assert.equal(h.lastMode(), 'command')
    h.voice.close()
  })

  it('resumes only when voiceEnabled or continuous has just become effective', () => {
    const h = harness()
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    h.voice.toggleVoice()
    assert.equal(h.voice.isPaused(), true)
    // A volume/speed edit is not "turn it back on".
    h.settings.ttsSpeed = 1.8
    h.voice.applySettings()
    assert.equal(h.voice.isPaused(), true)
    assert.equal(h.voice.listenMode(), 'off')

    // Switching continuous off returns to the stored legacy columns (wake first, collapsed).
    h.settings.continuous = false
    h.voice.applySettings()
    assert.equal(h.voice.isPaused(), false)
    assert.equal(h.voice.listenMode(), 'wake')
    assert.equal(h.configure().settings.wakeEnabled, true)
    assert.equal(h.configure().settings.interjectKeyword, '大肥鱼')

    // Turning continuous back on counts as enabling continuous listening again.
    h.settings.continuous = true
    h.voice.applySettings()
    assert.equal(h.voice.listenMode(), 'command')
    assert.equal(h.configure().settings.wakeEnabled, false)
    assert.equal(h.configure().settings.interjectKeyword, '')

    // Master switch off → on also resumes; off closes every column on the live child.
    h.voice.toggleVoice()
    assert.equal(h.voice.isPaused(), true)
    h.settings.voiceEnabled = false
    h.voice.applySettings()
    const off = h.configure().settings
    assert.equal(off.wakeEnabled, false)
    assert.equal(off.commandEnabled, false)
    assert.equal(off.ttsEnabled, false)
    assert.equal(h.voice.listenMode(), 'off')
    assert.equal(h.lastListen()?.device, false)
    assert.deepEqual(h.voice.snapshot().queued, [])
    h.settings.voiceEnabled = true
    h.voice.applySettings()
    assert.equal(h.voice.listenMode(), 'command')
    assert.equal(h.voice.isPaused(), false)

    // An explicit mute on the live continuous profile: the master switch off → on is a new
    // effective enable and clears it again.
    h.voice.toggleVoice()
    assert.equal(h.voice.isPaused(), true)
    assert.equal(h.voice.listenMode(), 'off')
    h.settings.voiceEnabled = false
    h.voice.applySettings()
    assert.equal(h.voice.listenMode(), 'off')
    h.settings.voiceEnabled = true
    h.voice.applySettings()
    assert.equal(h.voice.listenMode(), 'command')
    assert.equal(h.voice.isPaused(), false)
    h.voice.close()
  })

  it('degrades gracefully with models missing: text turns keep working, missing TTS only silences speech', () => {
    // ASR model missing: listening is off and released, continuous never opens a half decoder.
    const noAsr = harness({ presence: { wake: false, asr: false, tts: true } })
    noAsr.voice.start()
    noAsr.child.emit({ type: 'mic', open: true, aec: true })
    assert.equal(noAsr.voice.listenMode(), 'off')
    assert.equal(noAsr.lastListen()?.device, false)
    assert.equal(noAsr.voice.microphone(), null)
    assert.match(noAsr.notices.at(-1) ?? '', /语音识别模型/)
    assert.equal(noAsr.configure().settings.commandEnabled, true, 'the stored switches are not rewritten by a missing model')
    // A typed turn still runs and its reply still plays (TTS is present here).
    noAsr.voice.beginTurn()
    noAsr.voice.noteAssistant('b:1:0:0', '模型缺失时文字照常。')
    assert.equal(noAsr.speaks().some((item) => item.text === '模型缺失时文字照常。'), true)
    noAsr.voice.close()

    // Local TTS missing: no speech, no speaking animation, but ASR auto-send and listening keep working.
    const noTts = harness({ presence: { wake: true, asr: true, tts: false } })
    noTts.voice.start()
    noTts.child.emit({ type: 'mic', open: true, aec: true })
    assert.equal(noTts.voice.listenMode(), 'command')
    assert.match(noTts.notices.at(-1) ?? '', /本地语音播报模型未就绪/)
    noTts.voice.beginTurn()
    noTts.voice.noteAssistant('b:1:0:0', '这句只显示在屏幕上。')
    assert.deepEqual(noTts.speaks(), [], 'an unready local backend behaves like TTS off')
    assert.equal(noTts.voice.listenMode(), 'interject', 'agentBusy alone keeps the ears open')
    noTts.voice.endTurn()
    assert.equal(noTts.voice.listenMode(), 'command', 'nothing plays, so the mic is back at once')
    assert.equal(noTts.voice.talking(), false)
    noTts.child.emit({ type: 'utterance', text: '没有播报也能继续说话', mode: 'command' })
    assert.deepEqual(noTts.heard, ['没有播报也能继续说话'])
    noTts.voice.close()

    // Empty memory of the mic until the child reports: then a failed open is named, not silent.
    const badMic = harness()
    badMic.voice.start()
    assert.deepEqual(badMic.notices, [], 'no verdict before the child has reported')
    badMic.child.emit({ type: 'mic', open: false })
    assert.equal(badMic.voice.listenMode(), 'off')
    assert.equal(badMic.voice.microphone(), false)
    assert.match(badMic.notices.at(-1) ?? '', /麦克风不可用/)
    assert.equal(badMic.lastListen()?.device, false, 'the failed device is released instead of being re-requested in a tight loop')
    assert.equal(badMic.page.some((message) => message.type === 'voice-mode' && message.mode === 'command'), false)
    // Ordinary state pushes while the mic is known broken never re-request capture.
    const listensWhileBroken = badMic.child.sent.filter((item) => item.type === 'listen').length
    badMic.voice.setPinned(true)
    badMic.voice.setPinned(false)
    badMic.voice.beginTurn()
    badMic.voice.endTurn()
    assert.equal(badMic.child.sent.filter((item) => item.type === 'listen').length, listensWhileBroken, 'no retry storm on mode edges')
    assert.equal(badMic.notices.filter((text) => text.includes('麦克风不可用')).length, 1, 'the warning is sent once, not per retry')
    // A single low-rate probe after the retry interval asks for the device again.
    badMic.clock.now = 5_000
    badMic.voice.poll()
    assert.equal(badMic.lastListen()?.device, true)
    assert.equal(badMic.lastListen()?.mode, 'off')
    const probes = badMic.child.sent.filter((item) => item.type === 'listen').length
    badMic.voice.poll()
    assert.equal(badMic.child.sent.filter((item) => item.type === 'listen').length, probes, 'only one probe per interval')
    // Still denied: release again; the notice is not repeated.
    badMic.child.emit({ type: 'mic', open: false })
    assert.equal(badMic.lastListen()?.device, false)
    assert.equal(badMic.notices.filter((text) => text.includes('麦克风不可用')).length, 1)
    // Once the device opens on a later retry the notice is cleared.
    badMic.child.emit({ type: 'mic', open: true, aec: true })
    assert.equal(badMic.voice.listenMode(), 'command')
    assert.equal(badMic.lastListen()?.device, true)
    assert.equal(badMic.voice.microphone(), true)
    assert.equal(badMic.notices.at(-1), '')
    badMic.voice.close()
  })

  it('Ctrl+Space reports widget-visibility, Ctrl+D reports typing-toggle; registration notices clear and close stops the worker', () => {
    let press: (() => void) | undefined
    let typingPress: (() => void) | undefined
    let report: ((status: { registered: boolean, detail: string }) => void) | undefined
    let typingReport: ((status: { registered: boolean, detail: string }) => void) | undefined
    let requestedTyping: boolean | undefined
    let stopped = 0
    const starter: VoiceHotkeyStarter = (options) => {
      press = options.onPress
      typingPress = options.onTypingPress
      report = options.onStatus
      typingReport = options.onTypingStatus
      requestedTyping = options.typing
      return { stop() { stopped += 1 } }
    }
    const h = harness({ hotkey: starter })
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    assert.equal(typeof press, 'function')
    assert.equal(typeof typingPress, 'function')
    assert.equal(typeof report, 'function')
    assert.equal(typeof typingReport, 'function')
    assert.equal(requestedTyping, true, 'continuous voice asks the worker for the Ctrl+D chord too')
    report?.({ registered: false, detail: 'RegisterHotKey failed (already registered)' })
    assert.match(h.notices.at(-1) ?? '', /Ctrl\+Space/)
    typingReport?.({ registered: false, detail: 'Ctrl+D is owned by another program' })
    assert.match(h.notices.at(-1) ?? '', /Ctrl\+Space/)
    assert.match(h.notices.at(-1) ?? '', /Ctrl\+D/)
    const failedNotices = h.notices.length
    typingReport?.({ registered: false, detail: 'Ctrl+D is owned by another program' })
    assert.equal(h.notices.length, failedNotices, 'a repeated Ctrl+D failure is not announced again')
    typingReport?.({ registered: true, detail: '' })
    assert.match(h.notices.at(-1) ?? '', /Ctrl\+Space/)
    assert.equal((h.notices.at(-1) ?? '').includes('Ctrl+D'), false, 'Ctrl+D warning clears on its own')
    report?.({ registered: true, detail: '' })
    assert.equal(h.notices.at(-1), '', 'the warning disappears once both chords are available')

    press?.()
    assert.deepEqual(h.page.at(-1), { type: 'widget-visibility', action: 'toggle' })
    assert.equal(h.voice.isPaused(), false, 'Ctrl+Space no longer toggles listening')
    assert.equal(h.voice.listenMode(), 'command')
    typingPress?.()
    assert.deepEqual(h.page.at(-1), { type: 'typing-toggle' })
    assert.equal(h.voice.isPaused(), false, 'Ctrl+D only asks the helper to switch Voice ⇄ Typing')
    assert.equal(h.voice.listenMode(), 'command')
    h.voice.close()
    assert.equal(stopped, 1)
  })

  it('asks for Ctrl+D only while continuous voice is effective and replaces the hotkey worker when that changes', () => {
    const requests: { typing: boolean | undefined, stopped: number }[] = []
    const starter: VoiceHotkeyStarter = (options) => {
      const entry = { typing: options.typing, stopped: 0 }
      requests.push(entry)
      return { stop() { entry.stopped += 1 } }
    }
    const h = harness({ hotkey: starter })
    h.voice.start()
    h.child.emit({ type: 'mic', open: true, aec: true })
    assert.deepEqual(requests.map((entry) => entry.typing), [true])
    // Switching the mic off/on (voice-toggle) is not a settings change and keeps the worker.
    h.voice.toggleVoice()
    h.voice.toggleVoice()
    assert.equal(requests.length, 1, 'pausing/resuming does not re-register hotkeys')
    // Turning continuous off hands Ctrl+D back to normal editing; Ctrl+Space stays registered.
    h.settings.continuous = false
    h.voice.applySettings()
    assert.deepEqual(requests.map((entry) => entry.typing), [true, false])
    assert.equal(requests[0]?.stopped, 1, 'the worker that owned Ctrl+D was stopped')
    // Turning continuous back on registers Ctrl+D again in a fresh worker.
    h.settings.continuous = true
    h.voice.applySettings()
    assert.deepEqual(requests.map((entry) => entry.typing), [true, false, true])
    assert.equal(requests[1]?.stopped, 1)
    // Saving an unrelated setting keeps the current worker.
    h.settings.ttsSpeed = 1.7
    h.voice.applySettings()
    assert.equal(requests.length, 3)
    h.voice.close()
    assert.equal(requests[2]?.stopped, 1)

    // A legacy non-continuous profile never requests Ctrl+D.
    const legacy = harness({ settings: settingsContinuous({ continuous: false }), hotkey: starter })
    legacy.voice.start()
    assert.equal(requests.at(-1)?.typing, false)
    legacy.voice.close()
  })

  it('plans Ctrl+Space and Ctrl+D as two distinct RegisterHotKey chords, Ctrl+D present only when requested', () => {
    const visibilityOnly = voiceHotkeyChords(false)
    assert.deepEqual(visibilityOnly, [{ kind: 'visibility', id: VOICE_HOTKEY_ID, modifiers: VOICE_HOTKEY_MODIFIERS, vk: VOICE_HOTKEY_VK }])
    const both = voiceHotkeyChords(true)
    assert.equal(both.length, 2)
    assert.deepEqual(both[1], { kind: 'typing', id: VOICE_TYPING_HOTKEY_ID, modifiers: VOICE_TYPING_HOTKEY_MODIFIERS, vk: VOICE_TYPING_HOTKEY_VK })
    assert.equal(VOICE_HOTKEY_MODIFIERS, 0x0002 | 0x4000, 'Ctrl + no-repeat')
    assert.equal(VOICE_TYPING_HOTKEY_MODIFIERS, 0x0002 | 0x4000, 'Ctrl + no-repeat')
    assert.equal(VOICE_HOTKEY_VK, 0x20, 'Space')
    assert.equal(VOICE_TYPING_HOTKEY_VK, 0x44, 'D')
    assert.notEqual(VOICE_HOTKEY_ID, VOICE_TYPING_HOTKEY_ID, 'the two chords must use different RegisterHotKey ids')
    assert.notEqual(VOICE_HOTKEY_VK, VOICE_TYPING_HOTKEY_VK)
  })

  it('a non-continuous profile keeps the legacy wake/command/keyword rules untouched', () => {
    const h = harness({ settings: settingsContinuous({ continuous: false }) })
    h.voice.start()
    const sent = h.configure().settings
    assert.equal(sent.wakeEnabled, true)
    assert.equal(sent.interjectKeyword, '大肥鱼')
    h.child.emit({ type: 'mic', open: true, aec: true })
    assert.equal(h.voice.listenMode(), 'wake')
    h.child.emit({ type: 'utterance', text: '打开设置', mode: 'wake' })
    assert.deepEqual(h.heard, [])
    h.voice.setPinned(true)
    h.child.emit({ type: 'utterance', text: '打开设置', mode: 'command' })
    assert.deepEqual(h.heard, [], 'legacy command mode still goes through voice-prompt instead of auto-send')
    assert.equal(h.page.some((message) => message.type === 'voice-prompt' && message.text === '打开设置'), true)
    // The mic/waveform toggle is a continuous-voice control: legacy rules stay untouched.
    h.voice.toggleVoice()
    assert.equal(h.voice.isPaused(), false)
    assert.equal(h.voice.listenMode(), 'command')
    h.voice.setPinned(false)
    assert.equal(h.voice.listenMode(), 'wake')
    // Ctrl+Space still asks for visibility; in legacy mode it never touches the old pin flow either.
    h.voice.pressHotkey()
    assert.deepEqual(h.page.at(-1), { type: 'widget-visibility', action: 'toggle' })
    assert.equal(h.voice.snapshot().pinned, false)
    assert.equal(h.voice.listenMode(), 'wake')
    h.voice.close()
  })
})

describe('voice lifecycle wiring in skydive and helper', () => {
  const here = import.meta.dirname
  const text = (path: string): string => readFileSync(join(here, path), 'utf8').replace(/\r\n/g, '\n')
  const skydive = text('../src/skydive.ts')
  const hostVoice = text('../src/voice.ts')
  const helperMain = text('../../helper/src/main.ts')
  const preload = text('../../helper/preload.cjs')

  it('skydive drives the voice lifecycle from the settings instead of a hard-coded off switch', () => {
    assert.equal(/VOICE_ENABLED\s*=\s*false/.test(skydive), false)
    assert.equal(/VOICE_ENABLED/.test(skydive), false)
    assert.match(skydive, /applyVoiceSettings\(\): void \{\n\s+if \(!this\.voiceLifecycle\) return\n\s+if \(!this\.store\.voice\(\)\.voiceEnabled\) \{\n(?:.*\n){0,8}?\s+this\.voice\.close\(\)\n\s+this\.voice\.startHotkeys\(\)\n\s+return\n\s+\}\n\s+if \(!this\.voice\.isRunning\(\)\) \{/)
    // The open/minimize shortcut stays available while the voice conversation is switched off.
    assert.match(skydive, /this\.voiceLifecycle = true\n\s+if \(this\.store\.voice\(\)\.voiceEnabled\) \{[\s\S]{0,260}?\} else \{\n\s+\/\/ Voice off still keeps Skydive's open\/minimize shortcut alive\.\n\s+this\.voice\.startHotkeys\(\)/)
    assert.match(skydive, /this\.voice\.start\(\{\n\s+agentBusy: this\.turnRunning,\n\s+questionOpen: this\.pending !== undefined,\n\s+\}\)/)
    assert.match(skydive, /this\.voice\.applySettings\(\)\n\s+\}\n\n\s+\/\*\* Whether a helper socket is connected/)
    assert.match(skydive, /this\.voiceLifecycle = true\n\s+if \(this\.store\.voice\(\)\.voiceEnabled\) \{\n\s+this\.voice\.start\(/)
    assert.match(skydive, /this\.selection\.stop\(\)\n\s+this\.voice\.close\(\)\n\s+this\.voiceLifecycle = false/)
    assert.match(skydive, /this\.voice\.setPinned\(record\.pinned\)/)
    assert.match(skydive, /this\.voice\.activity\(\)/)
  })

  it('voice interjections carry the latest pending lasso into preempt while typed prompts keep their explicit id', () => {
    const interject = /private async onInterject\(text: string\): Promise<void> \{([\s\S]*?)\n  \}\n/.exec(skydive)
    assert.ok(interject)
    assert.match(interject[1] ?? '', /const lassoId = this\.lasso\.claimLatest\(this\.sessionId\)\n\s+await this\.preempt\(trimmed, key, lassoId\)/)
    assert.match(interject[1] ?? '', /this\.block\(key, 'user', trimmed, false, 'set'\)/, 'the spoken user bubble is still shown')

    const prompt = /private async onPrompt\(text: string, lassoId\?: string\): Promise<void> \{([\s\S]*?)\n  \}\n/.exec(skydive)
    assert.ok(prompt)
    assert.match(prompt[1] ?? '', /await this\.preempt\(trimmed, key, lassoId\)/, 'the typed path still forwards the helper-supplied lasso id')
  })

  it('skydive seeds the new voice-speaking state for a reloaded page and stops speech on takeover', () => {
    assert.match(skydive, /this\.send\(socket, \{ type: 'voice-speaking', speaking: this\.voice\.talking\(\) \}\)/)
    const takeover = /private onUserTakeover\(source: 'key' \| 'mouse'\): void \{([\s\S]*?)\n  \}\n/.exec(skydive)
    assert.ok(takeover)
    assert.match(takeover[1] ?? '', /this\.voice\.haltSpeech\(\)/, 'takeover stops TTS and pauses continuous listening')
    assert.match(takeover[1] ?? '', /this\.stopTurn\(epoch\)/)
    assert.match(skydive, /if \(record\.type === 'stop'\) \{\n(?:\s*\/\/[^\n]*\n)*\s+this\.voice\.haltSpeech\(\)/)
  })

  it('host publishes voice-speaking with a boolean field and resets it on stop/close', () => {
    assert.match(hostVoice, /readonly type: 'pin' \| 'unpin' \| [^\n]*'voice-speaking'/)
    assert.match(hostVoice, /readonly speaking\?: boolean/)
    assert.equal(hostVoice.includes('private setTalking(talking: boolean): void {'), true)
    assert.equal(hostVoice.includes("if (this.speakingAudio === talking) return"), true, 'only a real edge sends the message')
    assert.equal(hostVoice.includes("this.options.send({ type: 'voice-speaking', speaking: talking })"), true)
    assert.equal(hostVoice.includes('private resetTalking(): void {'), true)
    assert.match(hostVoice, /this\.resetTalking\(\)\n\s+this\.link\?\.send\(\{ type: 'stop-speak', id: effect\.id \}\)/)
    assert.match(hostVoice, /this\.queue = createQueue\(this\.ttsOn\(\)\)\n\s+this\.resetTalking\(\)/)
  })

  it('host routes Ctrl+Space to widget-visibility and decouples Stop / takeover / dismiss from paused', () => {
    const press = /pressHotkey\(\): void \{([\s\S]*?)\n  \}\n/.exec(hostVoice)
    assert.ok(press)
    assert.match(press[1] ?? '', /this\.options\.send\(\{ type: 'widget-visibility', action: 'toggle' \}\)/)
    assert.equal(press[1]?.includes("type: 'pin'"), false, 'Ctrl+Space no longer pins or expands the panel')
    assert.equal(/paused\s*=/.test(press[1] ?? ''), false, 'Ctrl+Space no longer toggles paused')
    assert.equal(hostVoice.includes('pauseContinuous'), false, 'no Stop/takeover path pauses continuous listening any more')
    assert.equal(hostVoice.includes('HOTKEY_TAKEOVER_GUARD_MS'), false, 'the 500ms hotkey takeover guard is gone')
    const halt = /haltSpeech\(\): void \{([\s\S]*?)\n  \}\n/.exec(hostVoice)
    assert.ok(halt)
    assert.equal(/paused\s*=/.test(halt[1] ?? ''), false, 'haltSpeech only stops speech/queue')
    const dismiss = /private dismiss\(\): void \{([\s\S]*?)\n  \}\n/.exec(hostVoice)
    assert.ok(dismiss)
    assert.equal(/paused\s*=/.test(dismiss[1] ?? ''), false, 'dismiss only stops the turn/speech and does not mute listening')
    assert.match(hostVoice, /toggleVoice\(\): void \{[\s\S]*?if \(!this\.continuousOn\(\)\) return\n\s+this\.paused = !this\.paused/)
    assert.match(hostVoice, /pressTypingHotkey\(\): void \{[\s\S]*?this\.options\.send\(\{ type: 'typing-toggle' \}\)/)
    const typingStatus = /private onTypingStatus\(status: VoiceHotkeyStatus\): void \{([\s\S]*?)\n  \}\n/.exec(hostVoice)
    assert.ok(typingStatus)
    assert.match(typingStatus[1] ?? '', /console\.error\(`dsh-skydive: voice hotkey Ctrl\+D unavailable: \$\{detail\}`\)/)
    assert.match(typingStatus[1] ?? '', /if \(this\.typingHotkeyDetail !== detail\)/)
    assert.match(skydive, /if \(record\.type === 'voice-toggle'\) \{\n(?:\s*\/\/[^\n]*\n)*\s+this\.voice\.toggleVoice\(\)\n\s+return\n\s+\}/)
    const takeover = /private onUserTakeover\(source: 'key' \| 'mouse'\): void \{([\s\S]*?)\n  \}\n/.exec(skydive)
    assert.ok(takeover)
    assert.equal(/paused/.test(takeover[1] ?? ''), false)
  })

  it('helper forwards voice-speaking to skydive:voice-speaking and preload exposes onVoiceSpeaking', () => {
    assert.match(helperMain, /if \(record\.type === 'voice-speaking'\) \{\n(?:.*\n){0,2}?\s+win\.webContents\.send\('skydive:voice-speaking', \(record as \{ speaking\?: unknown \}\)\.speaking === true\)\n\s+return\n\s+\}/)
    assert.match(preload, /onVoiceSpeaking\(callback\) \{\n\s+ipcRenderer\.on\('skydive:voice-speaking', \(_event, speaking\) => callback\(speaking === true\)\)\n\s+\},/)
  })

  it('helper main and preload carry widget-visibility, minimize-widget, voice-toggle and typing-toggle under the agreed names', () => {
    assert.match(helperMain, /ipcMain\.on\('skydive:minimize-widget', \(event\) => \{\n\s+if \(!fromBall\(event\)\) return\n\s+hideWidget\(\)\n\}\)/)
    assert.match(helperMain, /ipcMain\.on\('skydive:toggle-voice', \(event\) => \{\n\s+if \(!fromBall\(event\)\) return\n\s+write\(\{ type: 'voice-toggle' \}\)\n\}\)/)
    assert.match(helperMain, /if \(record\.type === 'widget-visibility'\) \{[\s\S]*?action === 'toggle'\) toggleWidgetVisibility\(\)/)
    assert.match(helperMain, /if \(record\.type === 'typing-toggle'\) \{[\s\S]*?win\.webContents\.send\('skydive:typing-toggle'\)/)
    assert.match(helperMain, /function hideWidget\(\): void \{[\s\S]*?win\.hide\(\)/)
    assert.match(helperMain, /function toggleWidgetVisibility\(\): void \{[\s\S]*?win\.isVisible\(\)\) win\.hide\(\)[\s\S]{0,220}win\.showInactive\(\)/)
    assert.match(preload, /minimizeWidget\(\) \{\n\s+ipcRenderer\.send\('skydive:minimize-widget'\)\n\s+\},/)
    assert.match(preload, /toggleVoice\(\) \{\n\s+ipcRenderer\.send\('skydive:toggle-voice'\)\n\s+\},/)
    assert.match(preload, /onTypingToggle\(callback\) \{\n\s+ipcRenderer\.on\('skydive:typing-toggle', \(\) => callback\(\)\)\n\s+\},/)
  })
})
