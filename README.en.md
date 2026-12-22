<div align="center">

<p><img src="packages/helper/assets/deepseek-whale.svg" width="116" alt="Skydive glass whale mark"></p>

# Skydive

### Say it — or simply circle it on screen.
**Skydive listens, sees, and gets its hands on the desktop for you.**

An open-source, local-first **voice + Computer Use companion** built for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

[![Release](https://img.shields.io/github/v/release/bandageok1223/dsh-skydive?style=for-the-badge&label=release&color=5B8CFF)](https://github.com/bandageok1223/dsh-skydive/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-101828?style=for-the-badge)](#quick-start)
[![For DSH](https://img.shields.io/badge/for-DeepSeek%20Harness-3B82F6?style=for-the-badge)](https://github.com/deepseek-ai/deepseek-harness)
[![License](https://img.shields.io/badge/license-MIT-22C55E?style=for-the-badge)](LICENSE)

<a href="docs/assets/demo-open.mp4"><img src="docs/assets/demo-open.gif" alt="Click the Skydive mark and a glass input bar unfolds like a water droplet" width="920"></a>

**Tap the mark → spring up → form a droplet → unfold the input bar**

[▶ Unfold](docs/assets/demo-open.mp4) · [▶ Dock](docs/assets/demo-dock.mp4) · [中文](README.md) · [Changelog](CHANGELOG.md) · [Latest release](https://github.com/bandageok1223/dsh-skydive/releases/latest) · [DSH community showcase](https://github.com/deepseek-ai/deepseek-harness/discussions/16297)

</div>

---

## More than another chat box

Most assistants stop at telling you what to do. Skydive lives at the edge of your screen: **speak or circle an area, and it turns understanding into real desktop actions, then brings the evidence back.**

- **Voice first.** No wake word. Keep talking, refine the request mid-task, and let clear queue/preemption semantics carry the new instruction forward.
- **Perceive what is actually there.** Windows, owned native popups, OCR text with real coordinates, and a cautious memory of verified controls — not just a screenshot and a guess.
- **Act with receipts.** Click, type, scroll, fill forms, annotate. A receipt such as `dispatched:true` is not treated as proof that the desktop changed.
- **Open and inspectable.** Core code, deterministic fixtures, latency analyzers and failure notes are in this repository. Windows has the deepest real-machine coverage; macOS retains its desktop helper and native capture path.

> Not an API wrapper. An open-source desktop perception and execution layer that gives DeepSeek Harness ears, eyes and reliable hands.

## Why it stands out

| | |
| --- | --- |
| 🎙 **Continuous voice that can be interrupted** | Local SenseVoice recognition and Matcha speech. Filters filler/noise, queues additions while work is in flight and promotes them when safe. |
| ⭕ **Circle it, ask about it** | Hold `Alt`, drag a circle, release. The selected screen region becomes an attachment for your next spoken or typed instruction. |
| 🖱 **Real GUI input** | Built on the official DeepSeek Harness Computer Use runtime. The target window gets a cobalt outline and virtual pointer; real user input returns control immediately. |
| 👁 **Native window & owned-popup perception (`sky_ui`)** | Windows `EnumWindows` exposes owned tool windows, menus and popups that ordinary window lists omit — with real screen/client rectangles, owner, class, PID and DPI. Useful for Qt/WeChat-style apps with sparse accessibility trees. |
| 🔎 **Optional local OCR grounding** | RapidOCR returns text boxes, centers, confidence and normalized similarity for visible buttons and labels. A miss returns `not_found`, never an invented click point. Same-image cache and a persistent worker reduce repeated startup cost. |
| 🧠 **Evidence-backed app memory** | Versioned fingerprints (exe/version/window class/DPI/locale/theme/main-window size) store generic control geometry and bounded recipes. Relocation is supported; version/DPI mismatches refuse stale coordinates. No chat content is stored. |
| ⚡ **Adaptive pacing + blind-wait guard** | `sky-pace` waits for meaningful, stable content change instead of a guessed 2.5 seconds. `sky-speed-guard` rejects fixed numeric waits ≥800 ms and unbounded yt-dlp in `cua_run_code`/shell with corrective receipts. |
| 🫧 **A living mark on your screen** | A glass whale mark, a droplet-stretched input bar and curve-matched edge docking. Transparent areas pass clicks through; only visible controls receive input. |

## What changed in 1.7

### Stop guessing how long an action takes

- `sky-pace` provides `goto / act / title / snap` to the official `cua_run_code` REPL. Navigation waits for both title and settled content. A click waits for a **meaningful RGB change below the window chrome**, followed by three consistent samples spanning ≥450 ms.
- Title-bar focus flicker and DWM alpha-channel noise are ignored. Real small icon changes inside the content still register.
- Explicit `dispatched:false` returns immediately. A dispatched action with no visible effect returns a typed `timeout, changed:false` receipt; callers must inspect current state and never blind-retry.

**Controlled real Microsoft Edge fixture through official CUA:**

| Action | Execution time | Evidence returned |
| --- | ---: | --- |
| Reload a new URL under the same title | **1.535 s** | New URL's IDLE frame |
| Click Like (immediate animation, confirmation after 900 ms) | **2.356 s** | Final `LIKE CONFIRMED`, not the transient |
| Click Coin to open an overlay | **1.196 s** | Real dialog and Confirm button |
| Deliberately click empty coordinates | 2.990 s | `timeout, changed:false`; no fake success |
| Click the observed Confirm position | **1.266 s** | `COIN CONFIRMED`, dialog closed |

### Faster recognition that knows when to say no

- In an independent synthetic GUI benchmark with 64 images and 768 targets, RapidOCR text achieved **98.6% center hit rate** and **91.0% IoU≥0.5**. Strict IoU at 150%–200% scaling was **96.9%–99.2%**.
- On three real Edge UI states, eight queries — including two absent labels — were **8/8 correct**. Predicted Like/Coin/Confirm centers matched clickable positions within about 1–1.5 px.
- Reusing detections across different questions about one screenshot reduced an eight-query workload from **12.067 s to 4.073 s (about −66%)**, with accuracy unchanged.
- After a cold first image, the persistent OCR worker returned a new 1500×990 image in about **1.03 s**, and smaller new screenshots in roughly **0.4–0.8 s**. Same-image cache hits are about 1 ms. New images still pay real inference cost; cache hits and warm worker reuse are reported separately.
- Closed-set template icons scored 240/240 without occlusion but only 31.2% on truly occluded cases. That is a documented limitation, not “general icon understanding”. Open-set icons and OmniParser integration are not included. See the [grounding lab](tools/grounding-lab/README.md).

> Reproduce it yourself: `tools/speed-lab` contains the real browser fixture, `tools/grounding-lab` the synthetic accuracy benchmark, and `tools/perf` the session latency analyzers. Synthetic, controlled real-desktop and live-site measurements are kept separate.

## Demo: dock smoothly

Drag the open input bar toward a screen edge. The mark and bar glide along one continuous curve into the nearest dock.

<div align="center">

<a href="docs/assets/demo-dock.mp4"><img src="docs/assets/demo-dock.gif" alt="Skydive input bar and mark glide smoothly to the left edge" width="920"></a>

</div>

> The helper's motion is captured frame by frame from the real app; the aurora wallpaper and pointer are composed for presentation. The product itself stays translucent over your desktop.

## Who it is for

- **DeepSeek Harness users** who want a voice-first desktop entry point that can act without switching windows.
- **GUI / Computer Use developers** looking for a runnable reference implementation of perception, action receipts, OCR, memory and latency engineering.
- **Anyone with repetitive desktop workflows**: research, file organization, form entry, page checks, turning spoken intent into real input.
- **Local-first users**: optional local OCR inference; no requirement to upload screenshots to a third-party vision API.

If you try it on a real workflow and something is misrecognized, clicked at the wrong place or left incomplete, please open an [Issue](https://github.com/bandageok1223/dsh-skydive/issues) with sanitized reproduction details. Honest failure reports are more valuable than vague praise.

## Quick start

**Requirements:** Windows x64 or macOS; built and verified against DeepSeek Harness `0.3.0-rc.2`, compatible range `>=0.1.7-rc.2 <0.4.0-0`. Linux can load host plugins; the top overlay is provided on Windows/macOS.

Install the current [v1.7.4 prebuilt bundle](https://github.com/bandageok1223/dsh-skydive/releases/download/v1.7.4/dsh-skydive-1.7.4.tgz) directly:

```sh
dsh plugin add https://github.com/bandageok1223/dsh-skydive/releases/download/v1.7.4/dsh-skydive-1.7.4.tgz
```

Alternatively download the `.tgz` from [GitHub Releases](https://github.com/bandageok1223/dsh-skydive/releases/latest) and run `dsh plugin add ./dsh-skydive-1.7.4.tgz`, or choose the file in Desktop **Plugins → Add plugin**. The bundle contains the prebuilt plugin and platform runtimes, so no compile step is needed on the user's machine. On first launch it still downloads and verifies the Electron helper runtime (about 124–150 MB, resumable).

### Optional: local OCR grounding

The release ships the OCR worker script but **does not vendor the roughly 274 MB Python inference environment**. Voice, official CUA, native window discovery and verified memory work without it. For `sky_ui locate` on Windows, install into an isolated per-user directory rather than global Python:

```powershell
py -3.12 -m pip install --target "$env:USERPROFILE\.dsh\dsh-skydive\ocr-runtime\site" rapidocr-onnxruntime==1.4.4
```

Skydive discovers that directory automatically. Override with `DSH_SKYDIVE_OCR_PYTHON`, `DSH_SKYDIVE_OCR_DEPS` or `DSH_SKYDIVE_OCR_WORKER` if needed. Without the runtime, OCR returns a typed `unavailable` receipt while the rest continues to work.

<details>
<summary><b>Build from source</b></summary>

Requires Node.js `^22.19.0 || >=24.0.0` and pnpm `11.7.0`.

```sh
git clone https://github.com/bandageok1223/dsh-skydive.git
cd dsh-skydive
pnpm install
pnpm build
pnpm --filter dsh-skydive run pack -- --version 1.7.4
dsh plugin add ./dsh-skydive-1.7.4.tgz
```

You can also add the generated tarball from the desktop plugin page. On first launch the helper downloads and verifies its Electron runtime (about 124–150 MB, resumable). On Windows, disable a running helper before replacing its bundle; after updating, restart DeepSeek Harness normally so the new modules and prompt are loaded.

</details>

macOS asks for Screen Recording and Accessibility permission for **DeepSeek Harness** or the terminal running `dsh web`. The new native-window and adaptive-pacing tools have their deepest real-machine coverage on Windows; please report platform-specific results.

## Controls at a glance

| Input | What happens |
| --- | --- |
| Click the top mark | The mark springs; the input bar unfolds like a droplet. Type and press `Enter`, or `Esc` to collapse. |
| Click the capsule waveform / microphone | Pause or resume continuous listening; typing stays available. |
| `Ctrl` + `Space` | Show or minimize the top controls without stopping listening or background work. |
| `Ctrl` + `D` | Toggle voice and typing while continuous voice is active. |
| Hold `Alt` and drag a loop (Windows) | Circle a screen region; the closed selection becomes an attachment for the next spoken or typed instruction. |
| Drag the mark | Move along the top; release to dock left, center or right. Position is remembered. |
| Hover the top-right `X` | Hide the overlay while background tasks and listening continue. |
| Round `Stop` / using your own mouse or keyboard | `Stop` cancels only the current task; real input takes over and stops automation while listening continues. |

## Verification and known limits

| Area | Current evidence |
| --- | --- |
| Computer Use / perception / policy suite | **518 passed**; three pre-existing lasso screen-capture environment failures remain and are not counted as passes. |
| Bundle installation contract | **11/11**, including portable prompt paths, plugin entries and release layout. |
| Execution-overhead analyzer | **4/4**, separating provider TTFT, tool work, blind waits and blocking network calls in real logs. |
| Synthetic text/icon grounding | 768 targets; OCR center hit 98.6%, strict IoU 91.0%. Occluded closed-set icons remain a clear weakness. |
| Real Edge dynamic fixture | Navigation, delayed confirmation, overlay, wrong-coordinate rejection and correct confirmation all returned expected frames. This is not a live Bilibili/YouTube benchmark. |
| Not promised | Logged-in automation of arbitrary sites, open-set icon semantics, universal UIA reliability, flawless model-provider availability or equal real-machine coverage on every OS. |

We prefer failures to appear in receipts and regression tests rather than disappear from the launch copy. Evidence: [execution speed & OCR notes](docs/EXECUTION-SPEED-2026-12-18.md), [Sky UI / OCR reference](docs/SKY-UI.md), [real browser fixture](tools/speed-lab/README.md), [quality verification](docs/QA.md), [CHANGELOG](CHANGELOG.md).

## Project map

```text
DeepSeek Harness ── Cordis Host ── local socket ── Electron Helper
                       │                            ├─ glass mark / input bar / conversation panel
                       ├─ sessions, models, tasks    └─ circle capture, annotations, voice UI
                       ├─ continuous voice / local models
                       ├─ sky_ui / OCR / app memory / sky-pace
                       └─ official Computer Use + optional structured browser tools
```

| Path | Responsibility |
| --- | --- |
| [`packages/host`](packages/host) | Session bridge, voice queue/preemption, model inheritance, workspace and updates |
| [`packages/helper`](packages/helper) | Transparent overlay, liquid motion, docking, circle capture and annotations |
| [`packages/computer-use`](packages/computer-use) | Official CUA integration, `sky_ui` native/OCR/memory, `sky-pace`, `sky-speed-guard`, optional browser/file-dialog tools |
| [`packages/voice`](packages/voice) | Microphone capture, ASR/TTS bridge, filtering and queues |
| [`packages/client-settings`](packages/client-settings) | **Settings → Skydive** UI |
| [`packages/bundle`](packages/bundle) | `cordis.patch.yml` and assembled plugin |
| [`tools/speed-lab`](tools/speed-lab) | Real browser dynamic fixture and execution receipt measurements |
| [`tools/grounding-lab`](tools/grounding-lab) | Reproducible synthetic GUI grounding accuracy/latency benchmark |
| [`tools/perf`](tools/perf) | Provider/tool/blind-wait analyzers for real sessions |

## Development and contributing

```sh
pnpm typecheck
pnpm build
pnpm --filter @dsh-skydive/computer-use test -- --reporter=dot
node --test packages/bundle/tests/install.test.mjs packages/bundle/tests/cua-fast-path.test.mjs
node --test tools/perf/execution-overhead.test.mjs
```

- **Real-world feedback:** open an [Issue](https://github.com/bandageok1223/dsh-skydive/issues) with OS, DeepSeek Harness version, intended action, actual receipt and sanitized logs. Never upload private chats, tokens or OTPs.
- **Improvements:** Pull Requests welcome. GUI actions and prompt changes should include a reproducible test or state clearly what was not measured.
- If Skydive saves you a few clicks, please **Star**, **Watch Releases**, or share it with someone building desktop agents. That is the most direct way to support an independent open-source project right now.

## Attribution and license

This is an unofficial, independently maintained project with no affiliation with or endorsement by DeepSeek AI or OpenAI.

Skydive's plugin implementation, interaction design and interface code were developed independently for this project, without consulting or using the plugin architecture or implementation of other projects with the same or a similar name. References to public research are distinguished from our own measurements and identified by their original sources.

Released under [MIT](LICENSE). Upstream code, assets, names and attribution details are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

<div align="center">

**Skydive · Say it — or circle it on screen.**

[⬆ Back to top](#skydive) · [Download](https://github.com/bandageok1223/dsh-skydive/releases/latest) · [Contribute](https://github.com/bandageok1223/dsh-skydive/issues)

</div>
