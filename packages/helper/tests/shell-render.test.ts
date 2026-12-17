import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The indicator page is a browser-only module (window/document at import time), so
 * these rendering fixes are pinned at the source level, the way drag-input and
 * transcript-model guard shell.js. Comments are stripped: only live code counts.
 */
const here = fileURLToPath(new URL('.', import.meta.url))

/**
 * An asset as the pins below read it, with its line endings normalized. The patterns anchor on
 * `\n`, and a Windows checkout (`core.autocrlf=true`) has CRLF on disk, which is not what any of
 * them are pinning.
 * @param relative - asset path relative to this test file.
 * @returns the asset text with `\r\n` folded to `\n`.
 */
function source(relative: string): string {
  return readFileSync(join(here, relative), 'utf8').replaceAll('\r\n', '\n')
}

const shell = source('../assets/shell.js')
const code = shell.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')
const highlight = source('../assets/highlight.js')
const barCss = source('../assets/skydive-bar.css')

describe('indicator page render guards', () => {
  it('appends the web-fetch meta without the undefined url reference', () => {
    assert.match(code, /fetch\.append\(meta\)/)
    assert.equal(code.includes('fetch.append(url'), false)
  })

  it('keeps drawing the rest of a frame when one item fails', () => {
    assert.match(code, /for \(const item of list\) \{\s*try \{/)
    assert.match(code, /catch \(error\) \{\s*console\.error\(/)
  })

  it('builds chip icons as nodes instead of innerHTML strings', () => {
    assert.match(code, /status\.replaceChildren\(icon\(/)
    assert.equal(code.includes('status.innerHTML = icon('), false)
  })

  it('keeps the card expander mounted while it toggles the hidden rows', () => {
    assert.equal(code.includes('expand.remove()'), false)
    assert.match(code, /target\.insertBefore\(row, expand\)/)
    assert.match(code, /expand\.textContent = open \? chatLabels\.collapse/)
  })

  it('copies the rows the tool cards show, read at click time', () => {
    // The reader runs on click, so the clipboard follows the cap and the expander.
    assert.match(code, /copyText\(copy, \(\) => terminalCopyText\(/)
    assert.match(code, /querySelectorAll\('\.term-line'\)/)
    assert.match(code, /copyText\(copy, \(\) => readCopyText\(/)
    assert.match(code, /querySelectorAll\('\.read-content'\)/)
    assert.match(code, /copyText\(copy, \(\) => searchCopyText\(/)
    assert.match(code, /querySelectorAll\('\.search-file-path, \.search-line'\)/)
  })

  it('pins the transcript to the latest content and offers a jump pill', () => {
    const html = source('../assets/floating.html')
    const css = source('../assets/floating.css')
    assert.match(html, /id="transcript-jump"/)
    assert.match(css, /#transcript-jump \{/)
    // Sending is an explicit action: it forces the bottom even when the reader had
    // scrolled up, which the old near-bottom gate refused to do.
    assert.match(code, /function pinToLatest/)
    assert.match(code, /pinToLatest\(\)\n\s*api\.send/)
    assert.match(code, /item\.kind === 'user'/)
    assert.equal(code.includes('nearBottom'), false)
    // Late layout (highlighting, math, images, composer growth) re-anchors the view.
    assert.match(code, /new ResizeObserver/)
    assert.match(code, /transcriptResize\.observe\(node\)/)
  })

  it('re-upgrades tracked roots once a lazy grammar lands', () => {
    assert.match(highlight, /const root = ref\.deref\(\)/)
    assert.match(highlight, /upgradeCodeBlocks\(root, \{ track: false \}\)/)
  })

  it('tracks a re-rendered root once instead of once per render', () => {
    assert.match(highlight, /known = new WeakSet\(\)/)
    assert.match(highlight, /if \(track && !known\.has\(root\)\)/)
    assert.equal(highlight.includes('if (track) tracked.add(new WeakRef(root))'), false)
  })

  it('lays the indicator and panel out from the layout state, not from side expansion classes', () => {
    const html = source('../assets/floating.html')
    assert.match(html, /<div id="indicator" data-state="idle" data-voice-state="off">/)
    assert.match(html, /<div id="mark-shell">[\s\S]{0,160}?<button id="ball" type="button"/)
    assert.match(html, /<div id="capsule" data-kind="idle"[^>]*hidden/)
    assert.match(html, /<button id="capsule-main"[^>]*>[\s\S]{0,240}?<span id="status-line"/)
    assert.match(html, /<button id="stop" type="button" hidden/)
    assert.match(html, /<button id="panel-stop" type="button" hidden/)
    assert.match(html, /<form id="composer" aria-hidden="true">/)
    assert.match(html, /<section id="panel" hidden>/)
    assert.equal(html.includes('dock-tab'), false)
    // The new sheet overrides the legacy skydive chrome: mark, capsule, input and dropdown share one anchor.
    assert.match(barCss, /body #widget #indicator \{[\s\S]{0,260}?top: var\(--indicator-top, 10px\);\s+left: var\(--indicator-left, 157px\);\s+display: block;\s+width: var\(--ball, 86px\);\s+height: var\(--ball, 86px\);/)
    assert.match(barCss, /#capsule \{[\s\S]{0,220}?top: var\(--bar-top, 108px\);\s+left: var\(--anchor-x, 200px\);[\s\S]{0,300}?height: 52px;[\s\S]{0,260}?width: 252px;/)
    assert.match(barCss, /body #widget #composer \{[\s\S]{0,260}?top: var\(--bar-top, 108px\);\s+left: 50%;[\s\S]{0,160}?width: 580px;\s+max-width: calc\(100vw - 32px\);\s+height: 52px;/)
    assert.match(barCss, /body #widget #panel \{[\s\S]{0,260}?top: var\(--panel-top, 170px\);[\s\S]{0,220}?width: 580px;[\s\S]{0,140}?height: var\(--panel-height, 180px\);/)
    // The renderer applies the layout numbers the main process reports.
    assert.match(code, /px\('--indicator-left', state\.indicatorLeft\)/)
    assert.match(code, /px\('--anchor-x', state\.anchorX\)/)
    assert.match(code, /px\('--panel-top', state\.panelTop\)/)
    assert.match(code, /px\('--panel-height', state\.panelHeight\)/)
    assert.match(code, /px\('--ball', state\.indicatorSize\)/)
    assert.match(code, /document\.body\.dataset\.dock = state\.dock === 'left' \|\| state\.dock === 'right' \? state\.dock : 'center'/)
    assert.match(code, /document\.body\.dataset\.mode = state\.mode === 'expanded' \? 'expanded' : 'collapsed'/)
    // Light theme stays the default; dark theme flips capsule and dropdown to deep ice-blue glass.
    assert.match(barCss, /:root \{[\s\S]*?--sk-panel-bg: rgba\(248, 252, 255, 0\.9\)/)
    assert.ok(barCss.includes('body[data-ds-dark-theme] {\n  --sk-bar-ink: #f4f9ff;'))
    assert.ok(barCss.includes('--sk-panel-bg: rgba(13, 23, 43, 0.91);'))
    assert.match(barCss, /--sk-bar-blue: #3b7dff/)
  })

  it('keeps the expanded text input bar flat: no drop shadow beneath it at rest, focused or while listening', () => {
    // 0.8.2: the broad shadow under the input bar smeared on solid wallpapers and is gone.
    assert.equal(barCss.includes('--sk-input-shadow'), false)
    assert.equal(barCss.includes('--sk-input-focus-shadow'), false)
    const composer = barCss.slice(barCss.indexOf('body #widget #composer {'), barCss.indexOf('#conversation-toggle {'))
    assert.ok(composer.length > 200)
    assert.match(composer, /body #widget #composer \{[\s\S]{0,700}?box-shadow: none;/)
    assert.match(composer, /:focus-within \{\n\s+border-color: var\(--sk-input-focus-border\);\n\s+box-shadow: none;\n\}/)
    assert.match(composer, /data-voice-state="listening"\] #widget #composer \{\n\s+border-color: rgba\(122, 214, 255, 0\.86\);\n\s+box-shadow: none;\n\}/)
  })

  it('re-syncs the applied layout once on load so a missed state message heals', () => {
    assert.match(code, /async function syncLayout\(\)/)
    assert.match(code, /const state = await api\.layout\?\.\(\)/)
    assert.match(code, /if \(state !== null && typeof state === 'object'\) applyLayout\(state\)/)
    assert.match(code, /void syncLayout\(\)\n\s*syncIndicator\(\)/)
    assert.match(source('../preload.cjs'), /layout\(\) \{\s*return ipcRenderer\.invoke\('skydive:layout'\)/)
    assert.match(source('../src/main.ts'), /ipcMain\.handle\('skydive:layout'/)
  })

  it('keeps the mark and its glass capsule together at both dock edges through data-dock, never a hover pill', () => {
    assert.match(code, /document\.body\.dataset\.dock = state\.dock === 'left' \|\| state\.dock === 'right' \? state\.dock : 'center'/)
    assert.match(code, /document\.body\.classList\.toggle\('pill', false\)/)
    assert.equal(code.includes('pillSide'), false)
    assert.ok(barCss.includes('--sk-mini-scroll-hover: rgba(71, 101, 148, 0.56);'))
    assert.ok(barCss.includes('top: var(--indicator-top, 10px);\n  left: var(--indicator-left, 157px);'))
    assert.match(barCss, /body #widget #indicator \{[\s\S]{0,300}?border: 0;/)
    assert.match(barCss, /#capsule \{[\s\S]{0,160}?top: var\(--bar-top, 108px\);\s+left: var\(--anchor-x, 200px\);/)
  })

  it('flattens the status capsule and the conversation dropdown: no shadows in light or dark themes', () => {
    assert.equal(barCss.includes('--sk-capsule-shadow'), false)
    assert.equal(barCss.includes('--sk-panel-shadow'), false)
    // Base capsule + listening/speaking, waiting and error in the light theme; three dark-theme variants.
    const capsule = barCss.slice(barCss.indexOf('/* ── Glass status capsule'), barCss.indexOf('body #widget #stop {'))
    assert.equal((capsule.match(/box-shadow: none;/g) ?? []).length, 7)
    // The dropdown card itself is flat; its inner Access popup and the hint toast as well.
    const panel = barCss.slice(barCss.indexOf('body #widget #panel {'), barCss.indexOf('#conversation-toggle', barCss.indexOf('body #widget #panel {')))
    assert.match(panel, /box-shadow: none;/)
    assert.equal(panel.includes('var(--sk-panel-shadow)'), false)
    assert.match(barCss, /body #panel #permission-menu \{[\s\S]{0,400}?box-shadow: none;/)
    assert.match(barCss, /body #widget #hint \{[\s\S]{0,600}?box-shadow: none;/)
    // No large blur radii remain anywhere in the bar sheet.
    assert.doesNotMatch(barCss, /0 1[246]px (?:3[0-9]|60)px|0 2[46]px (?:56|60)px/)
  })

  it('retires the legacy lasso-screenshot dot: hidden and click-through, never shown on hover or expand', () => {
    const css = barCss
    assert.match(css, /body #lasso-ball \{\n  display: none !important;\n  visibility: hidden !important;\n  pointer-events: none !important;/)
    // The node stays in the page because shell.js still wires it; it is simply never rendered.
    assert.match(css, /body #lasso-ball \{[\s\S]{0,420}?z-index: 2;[\s\S]{0,260}?background: linear-gradient\(145deg, #8ee3ff 0%, #3b7dff 100%\);/)
    assert.match(css, /body\.hovering #lasso-ball,\s*\nbody\.expanded #lasso-ball,\s*\n#lasso-ball:focus-visible \{\s*\n\s+opacity: 1;\s*\n\s+pointer-events: auto;\s*\n\s+transform: scale\(1\);/)
    assert.match(css, /body\.dragging #lasso-ball,\s*\nbody\.lassoing #lasso-ball \{\s*\n\s+opacity: 0;\s*\n\s+pointer-events: none;/)
    // The legacy length slider no longer sets a visible diameter for the dot.
    assert.equal(code.includes('lassoBall.style.width = `${lassoSatellite.length}px`'), false)
    // A late window resize must not leave the dot at the collapsed ball's rim.
    assert.match(code, /syncLassoSatellitePosition\(\)\n\s*requestAnimationFrame\(\(\) => \{ syncLassoSatellitePosition\(\) \}\)/)
  })

  it('uses the remote hue and remote wording for cross-device bookmarks', () => {
    const css = source('../assets/floating.css')
    assert.match(code, /item\.remote === true\s*\? 'var\(--agent-remote\)'/)
    assert.match(code, /messages\.agentOpenRemote/)
    assert.match(code, /messages\.agentDismissRemote/)
    assert.match(css, /--agent-remote: #d43f8d/)
  })

  it('dismisses a finished chip from its own control instead of the chip body', () => {
    const css = source('../assets/floating.css')
    const preload = source('../preload.cjs')
    const main = source('../src/main.ts')
    // A button inside a button is invalid markup and swallows the inner click, so the row is a
    // container and each control is a button of its own.
    assert.match(code, /const chip = document\.createElement\('div'\)/)
    assert.equal(code.includes("const chip = document.createElement('button')"), false)
    assert.match(code, /open\.className = 'agent-chip-open'/)
    assert.match(code, /dismiss\.className = 'agent-chip-dismiss'/)
    assert.match(code, /api\.dismissAgent\?\.\(item\.sessionId\)/)
    // Only a finished stretch has anything to dismiss.
    assert.match(code, /if \(item\.unread === true\) \{\n\s+chip\.dataset\.dismiss = 'true'\n\s+const dismiss = document\.createElement\('button'\)/)
    assert.equal(code.includes('agent-chip-unread'), false)
    assert.equal(css.includes('agent-chip-unread'), false)
    assert.match(css, /\.agent-chip-dismiss \{/)
    // The collapsed row cannot hold status + elapsed + ×, so the elapsed time steps aside.
    assert.match(css, /\.agent-chip\[data-dismiss="true"\]:not\(:hover\):not\(:focus-within\) \.agent-chip-time \{\n\s+display: none;/)
    assert.match(css, /\.agent-chip:hover,\n\.agent-chip:focus-within \{\n\s+width: 100%;/)
    // The click has a bridge: page → preload → helper → host.
    assert.match(preload, /ipcRenderer\.send\('skydive:agent-dismiss', id\)/)
    assert.match(main, /ipcMain\.on\('skydive:agent-dismiss',[\s\S]{0,160}?type: 'agent-dismiss'/)
  })

  it('ships a minimal voice layer instead of the old voice meter and subscribes to host voice state', () => {
    const html = source('../assets/floating.html')
    assert.equal(html.includes('voice-meter'), false)
    assert.equal(barCss.includes('voice-meter'), false)
    assert.equal(source('../assets/floating.css').includes('voice-meter'), false)
    assert.equal(html.includes('voice-card'), false)
    assert.equal(html.includes('wake-word'), false)
    assert.equal(code.includes('api.onVoiceHold'), false)
    assert.equal(code.includes('acceptVoicePrompt'), false)
    // State-only subscriptions: they never open the panel, send a prompt or own a wake-word UI.
    for (const hook of ['onVoiceMode', 'onVoiceLevel', 'onVoiceSpeech', 'onVoicePrompt', 'onVoiceSpeaking']) {
      assert.match(code, new RegExp(`api\\.${hook}\\?\\.\\(\\(`))
    }
    assert.match(html, /id="voice-ring"/)
    assert.match(html, /id="capsule-wave" class="sk-wave" aria-hidden="true"><i><\/i><i><\/i><i><\/i><i><\/i><\/span>/)
    assert.match(html, /id="voice-toggle"[^>]*data-voice="off" aria-label="开始聆听" aria-pressed="false"/)
    assert.match(html, /<span class="sk-vicon sk-vicon-wave" aria-hidden="true"><i><\/i><i><\/i><i><\/i><i><\/i><\/span>/)
    assert.match(html, /id="voice-caption"[^>]*hidden/)
    assert.equal(code.includes('api.sendVoice'), false)
    assert.equal(code.includes('acceptVoicePrompt'), false)
    assert.equal(code.includes("api.onTypingToggle?.(() => { handleTypingToggle() })"), true)
  })
})

/**
 * A turn in the conversation on screen must be visible: the panel opens below the
 * indicator and stays pinned. The page only ever sees the displayed conversation's
 * turns — the host streams that one session — so this cannot fire for a background
 * conversation's agent.
 */
describe('agent work keeps the panel on screen', () => {
  const setRunningBlock = code.slice(code.indexOf('function setRunning('), code.indexOf('function applyLayout(', code.indexOf('function setRunning(')))

  it('keeps the bar compact when a turn starts; work shows in the capsule with Stop and never auto-opens the dropdown', () => {
    assert.ok(setRunningBlock.length > 500)
    assert.equal(setRunningBlock.includes('showWorkPanel'), false)
    assert.equal(setRunningBlock.includes('setExpanded('), false)
    assert.equal(setRunningBlock.includes('dropdownOpen'), false)
    assert.match(setRunningBlock, /document\.body\.classList\.toggle\('running', running\)/)
    assert.match(setRunningBlock, /clearVoiceFinal\(\)/)
    assert.match(setRunningBlock, /syncCapsule\(\)\s*\n\s+setWorkLocked\(running\)\s*\n\s+syncGif\(\)\s*\n\s+syncIndicator\(\)/)
    assert.match(setRunningBlock, /const group = ensureProcess\(\)/)
    // The working capsule always carries Stop; the dropdown's own Stop is only for an expanded bar.
    assert.match(code, /stop\.hidden = !\(view\?\.showStop === true\)\s*\n\s+panelStop\.hidden = !\(expanded && running\)/)
    assert.match(code, /if \(state === 'thinking' \|\| state === 'acting'\) \{[\s\S]{0,260}?kind: 'working',[\s\S]{0,240}?showStop: true/)
  })

  it('opens and pins input + conversation only for explicit work surfaces (attachments, lasso, host pin)', () => {
    assert.match(code, /async function showWorkPanel\(\) \{\s*\n\s+if \(pageClosed\(\)\) return\s*\n\s+await setExpanded\(true\)\s*\n\s+dropdownOpen = true\s*\n\s+syncPanelVisibility\(\)\s*\n\s+pinBall\(\)\s*\n\s+schedulePanelResize\(\)\s*\n\s+\}/)
    assert.match(code, /async function pinFromHost\(\) \{\s*\n\s+assignPinned\(true\)\s*\n\s+await setExpanded\(true\)\s*\n\s+\}/)
  })

  it('pins the panel when the selection toolbar sends text to the agent', () => {
    assert.match(code, /api\.onAttach\(\(text\) => \{\n\s+if \(typeof text !== 'string' \|\| text === ''\) return\n(?:\s*\/\/[^\n]*\n)*\s+void showWorkPanel\(\)\.then\(\(\) => \{/)
    assert.match(code, /void showWorkPanel\(\)\.then\(\(\) => \{\n\s+setAttachedSelection\(text\)\n\s+prompt\.focus\(\)/)
    assert.doesNotMatch(code, /api\.onAttach[\s\S]{0,400}?void setExpanded\(true\)/)
  })

  it('has no hover auto-collapse; the input stays until Esc/close or host unpin, while cards can still force it open', () => {
    assert.equal(code.includes('scheduleCollapse'), false)
    assert.equal(code.includes('function stopShown'), false)
    assert.match(code, /async function setExpanded\(next, force = false, height\) \{[\s\S]{0,120}?if \(pageClosed\(\)\) return[\s\S]{0,480}?if \(!wasExpanded\) \{\s*\n\s+resizeToken\+\+/)
    assert.match(code, /if \(!force && \(asking\(\) \|\| tccGateVisible\)\) return\s*\n\s+expanded = false\s*\n\s+dropdownOpen = false/)
    assert.match(code, /function cardVisible\(\) \{\s*\n\s+return pending !== undefined \|\| pendingApproval !== undefined \|\| tccGateVisible\s*\n\s+\}/)
    assert.match(code, /function panelShouldShow\(\) \{\s*\n\s+return expanded && \(dropdownOpen \|\| cardVisible\(\)\)\s*\n\s+\}/)
    assert.match(code, /api\.dragEnd\(!\(running \|\| asking\(\)\)\)/)
    assert.match(code, /api\.dragMove\(!\(running \|\| asking\(\)\)\)/)
    assert.match(code, /function unpinFromHost\(\) \{\s*\n\s+assignPinned\(false\)\s*\n\s+if \(expanded && !asking\(\) && !tccGateVisible\) void closeInput\(true\)\s*\n\s+\}/)
    assert.match(code, /prompt\.addEventListener\('keydown', \(event\) => \{\n\s+if \(typeof api\.reportActivity === 'function'\) api\.reportActivity\(\)/)
  })

  it('locks only the two conversation-switch controls, and only while running', () => {
    assert.match(code, /function setWorkLocked\(locked\) \{[\s\S]{0,220}document\.body\.classList\.toggle\('work-locked', locked\)/)
    assert.match(code, /setWorkLocked\(running\)/)
    assert.match(code, /function clearTranscript\(\) \{[\s\S]{0,600}setRunning\(false\)/)
    assert.match(code, /historyButton\.addEventListener\('click', \(\) => \{\n\s+if \(workLocked\) \{\n\s+showHint\(messages\.workLocked\)/)
    assert.match(code, /newConversation\.addEventListener\('click', \(\) => \{\n\s+if \(workLocked\) \{\n\s+showHint\(messages\.workLocked\)/)
    assert.match(code, /hintTimer = setTimeout\(\(\) => \{\n\s+hintTimer = undefined\n\s+hint\.hidden = true\n\s+\}, HINT_MS\)/)
    assert.equal(code.includes('confirm('), false)
    assert.equal(code.includes('alert('), false)
  })

  it('gives both locked controls a tooltip that explains the refusal', () => {
    assert.match(code, /historyButton\.title = workLocked \? messages\.historyLocked : messages\.history/)
    assert.match(code, /newConversation\.title = workLocked \? messages\.newLocked : messages\.fresh/)
    assert.match(code, /function refreshAllText\(\) \{\n\s+applyStaticText\(\)\n\s+applyLockedLabels\(\)/)
  })

  it('ships the notice element and its styles', () => {
    const html = source('../assets/floating.html')
    const css = source('../assets/floating.css')
    assert.match(html, /<p id="hint" role="status" hidden><\/p>/)
    assert.match(css, /body\.work-locked #history,\nbody\.work-locked #new-conversation \{\n\s+opacity: 0\.45;/)
  })

  it('ships the cross-device approval card and its allow/reject bridge', () => {
    const html = source('../assets/floating.html')
    const css = source('../assets/floating.css')
    const preload = source('../preload.cjs')
    const main = source('../src/main.ts')
    assert.match(html, /id="approval" hidden/)
    assert.match(html, /id="approval-allow"/)
    assert.match(html, /id="approval-reject"/)
    assert.match(css, /#approval-reject,\n#approval-allow/)
    assert.match(code, /approvalTarget\.textContent =/)
    assert.match(code, /api\.answerApproval\(pendingApproval\.id, outcome\)/)
    assert.match(code, /api\.onApproval\(\(payload\) =>/)
    assert.match(preload, /answerApproval\(id, outcome\)/)
    assert.match(preload, /skydive:approval-answer/)
    assert.match(main, /skydive:approval-answer/)
    assert.match(main, /type: 'approval-answer'/)
    assert.match(code, /function asking\(\)\s*\{\s*return pending !== undefined \|\| pendingApproval !== undefined/)
    assert.match(code, /pendingApproval = undefined[\s\S]*?syncApproval\(\)/)
  })
})
