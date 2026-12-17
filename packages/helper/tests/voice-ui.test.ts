import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The floating page is browser-only. This file pins the voice presentation
 * contract at source level; tools/visual-harness exercises the same contract
 * end-to-end with the real preload and synthetic host IPC (waveform capsule,
 * --voice-level halo scaling, input toggle, Ctrl+D, screen-reader caption).
 */
const here = fileURLToPath(new URL('.', import.meta.url))
function source(relative: string): string {
  return readFileSync(join(here, relative), 'utf8').replaceAll('\r\n', '\n')
}
const shell = source('../assets/shell.js')
const code = shell.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')
const css = source('../assets/floating.css')
const barCss = source('../assets/skydive-bar.css')
const html = source('../assets/floating.html')
const preload = source('../preload.cjs')

describe('voice visual layer (Skydive minimal)', () => {
  it('boots off on the new bar document and derives listening only from command/interject while not speaking', () => {
    assert.match(html, /<body data-state="idle" data-voice-state="off" data-voice-mode="off" data-dock="center" data-mode="collapsed">/)
    assert.match(html, /data-voice-state="off"/)
    assert.match(css, /--voice-level: 0;/)
    assert.match(code, /function voiceVisualState\(\) \{\n\s+if \(voiceMode !== 'command' && voiceMode !== 'interject'\) return 'off'\n\s+return voiceSpeaking \? 'speaking' : 'listening'\n\s+\}/)
    assert.match(code, /function setVoiceMode\(mode\) \{\n\s+if \(mode !== 'off' && mode !== 'wake' && mode !== 'command' && mode !== 'interject'\) return/)
    assert.match(code, /if \(mode === 'off' \|\| mode === 'wake'\) \{\n\s+voiceSpeaking = false\n\s+voiceSpeechOpen = false\n\s+voiceLevel = 0\n\s+stopVoiceCaptionTimer\(\)\n\s+voiceFinal = ''/)
    assert.match(code, /document\.body\.dataset\.voiceState = visual/)
    assert.match(code, /document\.body\.dataset\.voiceMode = voiceMode/)
    assert.match(code, /document\.body\.classList\.toggle\('voice-listening', visual === 'listening'\)/)
    assert.match(code, /document\.body\.classList\.toggle\('voice-speaking', visual === 'speaking'\)/)
    assert.match(code, /if \(visual === 'off'\) \{\n\s+voiceLevel = 0\n\s+document\.documentElement\.style\.setProperty\('--voice-level', '0'\)/)
  })

  it('drives the listening halo from --voice-level with a non-zero base scale and the 2.4s calm glow', () => {
    assert.match(code, /function setVoiceLevel\(level\) \{\n\s+if \(typeof level !== 'number' \|\| !Number\.isFinite\(level\)\) return\n\s+if \(voiceVisualState\(\) === 'off'\) return\n\s+voiceLevel = Math\.max\(0, Math\.min\(1, level\)\)\n\s+document\.documentElement\.style\.setProperty\('--voice-level', voiceLevel\.toFixed\(3\)\)/)
    const base = barCss.slice(barCss.indexOf('body #widget #voice-ring {'), barCss.indexOf('/* ── State motion'))
    assert.match(base, /inset: -2px;/)
    assert.match(base, /border: 1\.6px solid transparent;/)
    assert.match(base, /visibility: hidden;/)
    assert.match(base, /transform: scale\(calc\(1 \+ var\(--voice-level, 0\) \* 0\.06\)\);/)
    assert.match(base, /transition: transform 90ms linear/)
    const listening = barCss.slice(barCss.indexOf('body[data-voice-state="listening"] #widget #voice-ring {'), barCss.indexOf('body[data-voice-state="listening"] #widget #ball-aurora'))
    assert.match(listening, /visibility: visible;/)
    assert.match(listening, /border-color: rgba\(111, 222, 255, 0\.86\);/)
    assert.match(listening, /animation: sk-listen-glow 2\.4s ease-in-out infinite;/)
    assert.match(barCss, /box-shadow:\s*\n\s+0 0 calc\(10px \+ var\(--voice-level, 0\) \* 24px\) rgba\(72, 208, 255, 0\.6\)/)
    // Level 0 is scale(1), never scale(0): the ring does not vanish when the mic is quiet.
    assert.equal(barCss.includes('scale(var(--voice-level'), false)
    assert.equal(css.includes('scale(var(--voice-level'), false)
    // Listening aura opacity/scale also respond to the level without touching the work ring.
    assert.match(barCss, /body\[data-voice-state="listening"\] #widget #ball-aurora \{\s+animation: none;\s+opacity: calc\(0\.36 \+ var\(--voice-level, 0\) \* 0\.46\);\s+transform: scale\(calc\(0\.95 \+ var\(--voice-level, 0\) \* 0\.08\)\);/)
    // Four-bar waveform lives in the glass capsule and the input button.
    assert.match(html, /<span id="capsule-wave" class="sk-wave" aria-hidden="true"><i><\/i><i><\/i><i><\/i><i><\/i><\/span>/)
    assert.match(barCss, /#capsule\[data-kind="listening"\] #capsule-wave,\s*\n#capsule\[data-kind="speaking"\] #capsule-wave,\s*\n#capsule\[data-kind="working"\]\[data-voice="listening"\] #capsule-wave,\s*\n#capsule\[data-kind="working"\]\[data-voice="speaking"\] #capsule-wave \{\s*\n\s+display: inline-flex;\s*\n\}/)
    assert.match(barCss, /animation: sk-wave-bar 0\.94s ease-in-out infinite;/)
    assert.match(barCss, /#voice-toggle\[data-voice="listening"\] \.sk-vicon-wave,\s*\n#voice-toggle\[data-voice="speaking"\] \.sk-vicon-wave \{\s*\n\s+display: inline-flex;\s*\n\}/)
    assert.match(barCss, /body #widget #voice-toggle\[data-voice="listening"\] \{[\s\S]{0,260}?background: linear-gradient\(145deg, #6fdcff 0%, #3b95ff 55%, #2e75ff 100%\);/)
  })

  it('speaks with faster ripples, a mark tremor and waveform, while the work rings keep their own spin', () => {
    const speakingRing = barCss.slice(barCss.indexOf('body[data-voice-state="speaking"] #widget #voice-ring {'), barCss.indexOf('body[data-voice-state="speaking"] #widget #ball-aurora'))
    assert.match(speakingRing, /visibility: visible;/)
    assert.match(speakingRing, /border-color: rgba\(190, 244, 255, 0\.96\);/)
    assert.match(speakingRing, /animation: sk-speak-pulse 0\.78s ease-in-out infinite;/)
    assert.match(barCss, /@keyframes sk-speak-pulse \{\s+0%, 100% \{ opacity: 0\.7; \}\s+50% \{ opacity: 1; \}/)
    assert.match(barCss, /body\[data-voice-state="speaking"\] #widget #ball-avatar \{\s+animation: sk-mark-breathe 0\.78s cubic-bezier\(0\.37, 0, 0\.63, 1\) infinite, sk-mark-tremble 0\.46s ease-in-out infinite;/)
    assert.match(barCss, /@keyframes sk-mark-tremble \{\s+0%, 100% \{ rotate: -0\.9deg; \}[\s\S]{0,360}?rotate: 1\.1deg;/)
    assert.match(barCss, /body\[data-voice-state="speaking"\] #widget #ball-ripple i \{[\s\S]{0,200}?animation: sk-ripple 0\.96s cubic-bezier\(0\.2, 0\.66, 0\.3, 1\) infinite;/)
    assert.match(barCss, /body\[data-voice-state="speaking"\] #widget #ball-holo \{\s+animation-duration: 0\.95s;\s+opacity: 0\.92;/)
    assert.match(barCss, /body #widget #voice-toggle\[data-voice="speaking"\] \{[\s\S]{0,280}?animation: sk-voice-btn-pulse 1\.02s ease-in-out infinite;/)
    assert.match(barCss, /#voice-toggle\[data-voice="speaking"\] \.sk-vicon-wave i \{\s+animation-duration: 0\.58s;/)
    // Voice selectors only add #voice-ring/#voice-ripple/#ball-avatar motion; the state ring rules still spin.
    assert.equal(/body\[data-voice-state="speaking"\] #widget #ball-ring\b/.test(barCss), false)
    assert.match(barCss, /body\[data-state="thinking"\] #widget #ball-ring \{[\s\S]{0,600}?animation: sk-ring-spin 1\.25s linear infinite;/)
    assert.match(barCss, /body\[data-state="acting"\] #widget #ball-ring \{[\s\S]{0,650}?animation: sk-ring-spin 0\.82s linear infinite;/)
    assert.match(html, /<span id="ball-avatar"[^>]*><img id="ball-gif"/)
    assert.match(barCss, /body #widget #ball-avatar \{[^}]*will-change: scale, rotate;/s)
  })

  it('keeps listening state separate from the five state-ring flags and wires every host voice signal', () => {
    assert.match(code, /function indicatorState\(\) \{\n\s+if \(asking\(\)\) return 'waiting'\n\s+if \(running\) return toolActive\(\) \? 'acting' : 'thinking'\n\s+if \(userStopSuppressed\) return 'idle'\n\s+if \(indicatorError\) return 'error'\n\s+return 'idle'/)
    for (const hook of ['onVoiceMode', 'onVoiceLevel', 'onVoiceSpeech', 'onVoicePrompt', 'onVoiceSpeaking']) {
      assert.match(code, new RegExp(`api\\.${hook}\\?\\.\\(\\(`))
    }
    assert.match(code, /api\.onVoiceMode\?\.\(\(mode\) => \{ setVoiceMode\(mode\) \}\)/)
    assert.match(code, /api\.onVoiceLevel\?\.\(\(level\) => \{ setVoiceLevel\(level\) \}\)/)
    assert.match(code, /api\.onVoiceSpeech\?\.\(\(open\) => \{ setVoiceSpeech\(open\) \}\)/)
    assert.match(code, /api\.onVoicePrompt\?\.\(\(text\) => \{ showVoiceFinal\(text\) \}\)/)
    assert.match(code, /api\.onVoiceSpeaking\?\.\(\(speaking\) => \{ setVoiceSpeaking\(speaking\) \}\)/)
    assert.match(code, /api\.onTypingToggle\?\.\(\(\) => \{ handleTypingToggle\(\) \}\)/)
    assert.equal(code.includes('api.onVoiceHold'), false)
    assert.equal(html.includes('voice-meter'), false)
    assert.equal(barCss.includes('voice-meter'), false)
    assert.match(preload, /onVoiceSpeaking\(callback\) \{\s+ipcRenderer\.on\('skydive:voice-speaking', \(_event, speaking\) => callback\(speaking === true\)\)\s+\}/)
    assert.match(preload, /onVoiceMode\(callback\) \{\s+ipcRenderer\.on\('skydive:voice-mode'/)
    assert.match(preload, /onVoiceLevel\(callback\) \{\s+ipcRenderer\.on\('skydive:voice-level'/)
    assert.match(preload, /onVoiceSpeech\(callback\) \{\s+ipcRenderer\.on\('skydive:voice-speech'/)
    assert.match(preload, /onVoicePrompt\(callback\) \{\s+ipcRenderer\.on\('skydive:voice-prompt'/)
    assert.match(preload, /onTypingToggle\(callback\) \{\s+ipcRenderer\.on\('skydive:typing-toggle', \(\) => callback\(\)\)\s+\}/)
  })

  it('drives the visible capsule/placeholder/button from derived voice state', () => {
    // Capsule: waiting > working > speaking > listening > error > hidden.
    assert.match(code, /function capsuleView\(\) \{[\s\S]*?if \(visual === 'speaking'\) return \{ kind: 'speaking', text: messages\.stateSpeaking, showStop: false \}\s*\n\s+if \(visual === 'listening'\) return \{ kind: 'listening', text: messages\.voiceListening, showStop: false \}/)
    assert.match(code, /function syncVoiceButton\(\) \{\s*\n\s+if \(pageClosed\(\) \|\| voiceToggle === null\) return\s*\n\s+const visual = voiceVisualState\(\)\s*\n\s+voiceToggle\.dataset\.voice = visual\s*\n\s+const listening = visual === 'listening' \|\| visual === 'speaking'\s*\n\s+voiceToggle\.setAttribute\('aria-pressed', String\(listening\)\)/)
    assert.match(code, /function updatePromptPlaceholder\(\) \{\s*\n\s+const empty = promptText\(prompt\)\.trim\(\) === ''[\s\S]{0,520}?const listening = voiceVisualState\(\) === 'listening' && empty\s*\n[\s\S]{0,260}?const text = attachedLasso !== undefined && empty\s*\n\s+\? messages\.circleHint\s*\n\s+: listening \? messages\.listeningPlaceholder : messages\.placeholder\s*\n\s+if \(prompt\.dataset\.placeholder !== text\) prompt\.dataset\.placeholder = text/)
    assert.match(html, /<button id="voice-toggle" type="button" data-voice="off" aria-label="开始聆听" aria-pressed="false"/)
    assert.match(html, /<span class="sk-vicon sk-vicon-wave" aria-hidden="true"><i><\/i><i><\/i><i><\/i><i><\/i><\/span>/)
    assert.match(html, /<svg class="sk-vicon sk-vicon-mic"[^>]*aria-hidden="true"/)
    // The input button always calls toggleVoice and keeps focus in the prompt.
    assert.match(code, /voiceToggle\.addEventListener\('click', \(event\) => \{\s*\n\s+event\.preventDefault\(\)\s*\n\s+event\.stopPropagation\(\)\s*\n\s+toggleVoice\(\)\s*\n\s+if \(expanded\) prompt\.focus\(\{ preventScroll: true \}\)/)
    // Ctrl+D: pause listening + open typing; otherwise resume listening + close input.
    assert.match(code, /function handleTypingToggle\(\) \{\s*\n\s+const listening = voiceMode === 'command' \|\| voiceMode === 'interject'\s*\n\s+toggleVoice\(\)\s*\n\s+if \(listening\) \{\s*\n\s+void openInput\(\{ focus: true \}\)\s*\n\s+\} else \{\s*\n\s+prompt\.blur\(\)\s*\n\s+void closeInput\(true\)\s*\n\s+\}/)
  })

  it('keeps the spoken caption as a screen-reader live region; visible feedback is the capsule and placeholder', () => {
    assert.match(shell, /const VOICE_CAPTION_MS = 2400/)
    assert.match(shell, /voiceListening: '正在聆听…'/)
    assert.match(shell, /voiceListening: 'Listening…'/)
    assert.match(shell, /listeningPlaceholder: '正在聆听…'/)
    assert.match(shell, /listeningPlaceholder: 'Listening…'/)
    assert.match(shell, /placeholder: '告诉 Skydive 你要做什么…'/)
    assert.match(shell, /placeholder: 'Ask Skydive anything…'/)
    assert.match(html, /<div id="voice-caption" role="status" aria-live="polite" hidden>/)
    assert.match(html, /<span id="voice-caption-bars" aria-hidden="true"><i><\/i><i><\/i><i><\/i><i><\/i><\/span>/)
    assert.match(html, /<span id="voice-caption-text"><\/span>/)
    assert.match(code, /const text = fromPrompt \? voiceFinal : listening \? messages\.voiceListening : ''/)
    assert.match(code, /const show = expanded && text !== ''/)
    assert.match(code, /voiceCaption\.hidden = !show/)
    assert.match(code, /if \(voiceCaptionText\.textContent !== text\) voiceCaptionText\.textContent = text/)
    assert.equal(code.includes('voiceCaption.innerHTML'), false)
    // Visually hidden (sr-only) in the new stylesheet; old panel padding hacks are no longer in force.
    const caption = barCss.slice(barCss.indexOf('body #widget #voice-caption {'), barCss.indexOf('/* Work lock keeps'))
    assert.match(caption, /position: absolute !important;/)
    assert.match(caption, /width: 1px;/)
    assert.match(caption, /height: 1px;/)
    assert.match(caption, /clip: rect\(0 0 0 0\);/)
    assert.match(caption, /clip-path: inset\(50%\);/)
    assert.match(caption, /opacity: 0;/)
    assert.equal(barCss.includes('has-voice-caption'), false)
    // Final prompt: only in transcription mode, trimmed, rendered as textContent, retired on its timer,
    // on speaking, on the real user bubble, or when a new turn takes over.
    assert.match(code, /function showVoiceFinal\(text\) \{\n\s+if \(typeof text !== 'string'\) return\n\s+const spoken = text\.trim\(\)\n\s+if \(spoken === ''\) return\n\s+if \(voiceMode !== 'command' && voiceMode !== 'interject'\) return/)
    assert.match(code, /voiceFinal = spoken\n\s+voiceSpeechOpen = false\n\s+syncVoiceUI\(\)\n\s+voiceCaptionTimer = setTimeout\(\(\) => \{\n\s+voiceCaptionTimer = undefined\n\s+voiceFinal = ''\n\s+renderVoiceCaption\(\)\n\s+\}, VOICE_CAPTION_MS\)/)
    assert.match(shell, /\/\/ The real sent bubble supersedes the temporary spoken-prompt subtitle\.\n\s+clearVoiceFinal\(\)/)
    assert.match(code, /if \(item\.type === 'block' && item\.kind === 'user'\) \{\n\s+forceFollow = true\n\s+clearVoiceFinal\(\)\n\s+\}/)
    assert.match(code, /if \(next\) \{\n\s+indicatorError = false\n\s+userStopRequested = false\n\s+userStopSuppressed = false\n\s+clearVoiceFinal\(\)\n\s+\} else if/)
    assert.match(code, /if \(next\) \{\n\s+stopVoiceCaptionTimer\(\)\n\s+voiceFinal = ''\n\s+\}\n\s+syncVoiceUI\(\)/)
    assert.equal(code.includes('voiceFull') || code.includes('voiceTranscript'), false)
  })
})
