<div align="center">

<p><img src="packages/helper/assets/deepseek-whale.svg" width="116" alt="Skydive glass whale mark"></p>

# Skydive

### Say it — or simply circle it on screen.
**Skydive listens, sees, and gets things done for you.**

A voice, text and Computer Use layer for the desktop, built for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

[![Release](https://img.shields.io/badge/release-v1.2.0-5B8CFF?style=for-the-badge)](CHANGELOG.md)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-101828?style=for-the-badge)](#quick-start)
[![For DSH](https://img.shields.io/badge/for-DeepSeek%20Harness-3B82F6?style=for-the-badge)](https://github.com/deepseek-ai/deepseek-harness)
[![License](https://img.shields.io/badge/license-MIT-22C55E?style=for-the-badge)](LICENSE)

<a href="docs/assets/demo-open.mp4"><img src="docs/assets/demo-open.gif" alt="Click the Skydive mark and watch a glass bead stretch into a smooth typing bar" width="920"></a>

**Touch the mark → lively plip → a bead of glass → the typing bar unfolds**

[▶ Waterdrop bloom · MP4](docs/assets/demo-open.mp4) · [▶ Fluid docking · MP4](docs/assets/demo-dock.mp4) · [中文](README.md)

</div>

---

An ice-blue glass whale lives at the top of your desktop. Click it and the typing bar blooms from a single bead of glass beneath the mark. Speak naturally, or hold `Alt` and circle a region on screen: Skydive takes your words, voice and screenshot to understand what you mean — then acts on your computer.

> Not another chat box. A desktop companion that lives at the edge of your screen, always ready to lend a hand.

## Highlights

| | |
| --- | --- |
| 🎙 **Continuous voice, interrupt by speaking** | No wake word. Always listening, understanding, and working while you talk. Local SenseVoice recognition and Matcha speech; backchannels and media hallucinations are ignored, busy-time additions wait in a soft queue and merge into the next turn. |
| 🖱 **It actually operates the computer** | Built on official Computer Use: inspect windows, click, drag, type and fill forms. The target window glows with a cobalt border and a visible virtual pointer. Touch your keyboard or mouse and the task stops, handing control straight back. |
| ⭕ **Circle it. Skydive sees it.** | Hold `Alt`, draw a loop and release. A screenshot chip appears in the typing bar. Your next spoken or typed instruction carries that exact region with it. |
| 🫧 **A desktop mark that breathes** | A glass whale with a weightless squash-and-lift plip and two ripple rings. The typing bar stretches from a waterdrop through a fluid clip-path; docked or dragged, the mark, bar and native window glide along one continuous trajectory. |
| 🧠 **Built for long tasks** | Fast inherited reasoning by default, while explicit Skydive model choices stay untouched. Long sessions automatically refresh into a fresh conversation before the next prompt, keeping history intact; long single turns compact earlier. |
| 🪶 **Always there, never in the way** | Only the visible mark, capsule and typing bar accept clicks; transparent space passes through to your desktop. Minimize, stop or take over at any moment. No right-click menus — every setting lives in **DSH Settings → Skydive**. |

## Demos

**Docking should feel just as fluid.** Drag an expanded widget toward an edge: the typing bar travels as a whole with the window, arriving along a silky curve while the mark stays anchored under your gesture.

<div align="center">

<a href="docs/assets/demo-dock.mp4"><img src="docs/assets/demo-dock.gif" alt="The expanded Skydive typing bar and mark glide smoothly to the left dock" width="920"></a>

</div>

> Widget frames are captured from the real running helper. The aurora desktop backdrop and cursor are composited for presentation; the product itself is transparent glass over your real desktop.

## Quick start

**Requirements**: Windows x64 or macOS. Built and tested against DeepSeek Harness `0.3.0-rc.2`; declared range `>=0.1.7-rc.2 <0.4.0-0`. On Linux the plugin loads and background code sessions work; the top desktop widget targets Windows and macOS.

Download the latest `dsh-skydive-1.2.0.tgz` from [GitHub Releases](https://github.com/bandageok1223/dsh-skydive/releases/latest), then:

```sh
dsh plugin add ./dsh-skydive-1.2.0.tgz
```

<details>
<summary><b>Build and install from source</b></summary>

Requires Node.js `^22.19.0 || >=24.0.0` and pnpm `11.7.0`.

```sh
git clone https://github.com/bandageok1223/dsh-skydive.git
cd dsh-skydive
pnpm install
pnpm build
pnpm --filter dsh-skydive run pack -- --version 1.2.0
dsh plugin add ./dsh-skydive-1.2.0.tgz
```

You can also add the generated tarball from the desktop plugin page. The first launch downloads and checks the Electron helper runtime (~124–150 MB, resumable). On Windows, disable the running Skydive helper from the plugin page before replacing an installed version.

</details>

On macOS the first screen operation asks for **Screen Recording** and **Accessibility** permission for **DeepSeek Harness** (desktop app) or your terminal (`dsh web`); the widget shows a permission gate. Windows needs no extra permission setup.

## Controls at a glance

| Input | What happens |
| --- | --- |
| Click the mark | A springy plip; the typing bar blooms like a drop of water. Type and press `Enter` to send, `Esc` to collapse. |
| Click the capsule waveform / microphone button | Pause or resume continuous listening. Text input stays available. |
| `Ctrl` + `Space` | Show or minimize the top widget without pausing listening or stopping a task. |
| `Ctrl` + `D` | With continuous voice active, switch between Voice and Typing. |
| Hold `Alt` and draw a loop (Windows) | Capture a screen region; the closed outline's screenshot travels with your next spoken or typed instruction. |
| Drag the mark | Move freely along the top; release to dock left, centre or right — the nearest anchor wins and is remembered. |
| Hover `X` at the mark's top-right | Hide only the floating window; tasks and listening continue. |
| Round `Stop` / touch keyboard or mouse elsewhere during a task | `Stop` ends only the current task. Physical input elsewhere takes over and stops it; listening keeps running. |

## Project map

```text
DeepSeek Harness ── Cordis Host ── local socket ── Electron Helper
                       │                            ├─ glass mark / typing bar / panel
                       ├─ sessions, models, tasks   └─ circle overlay, annotations, voice UI
                       ├─ continuous voice / local models
                       └─ Computer Use / background Agent
```

| Package | Responsibility |
| --- | --- |
| [`packages/host`](packages/host) | Session bridge, voice control and routing, model inheritance, workspace, history and updates |
| [`packages/helper`](packages/helper) | Transparent widget, fluid motion, docking, capsule/panel, screen annotations |
| [`packages/computer-use`](packages/computer-use) | Official CUA integration, captured first frames, guidance, batch forms, tool boundaries |
| [`packages/voice`](packages/voice) | Microphone capture, ASR/TTS child bridge, command filtering and queueing |
| [`packages/client-settings`](packages/client-settings) | The **Settings → Skydive** page |
| [`packages/bundle`](packages/bundle) | `cordis.patch.yml` and the assembled plugin |
| [`packages/desktop`](packages/desktop) · [`native-selection`](packages/native-selection) | Native window helpers and selection capture |
| [`docs`](docs) · [`tools`](tools) | Design notes, verification, demo assets, debugging and performance tools |

## Development and verification

```sh
pnpm typecheck   # TypeScript across the workspace
pnpm build       # Build packages and assemble the plugin bundle
pnpm test        # Unit and regression suites
```

**1.2.0 release verification**: typecheck and build pass; helper suite **302/302**, host runtime **69/69**. Fluid motion, history snapshots, docking, voice queueing and captured CUA frames all have regression coverage. See [Quality & verification](docs/QA.md), [CHANGELOG](CHANGELOG.md) and [DESIGN.skydive.md](DESIGN.skydive.md).

## Attribution and license

Personal, unofficial project. Not affiliated with or endorsed by DeepSeek AI or OpenAI.

> Architecture based on [dsh-orb-cordis](https://github.com/mini-yifan/dsh-orb-cordis) (MIT) and the interaction /
> visual language of OpenAI Skydive (released 2026-12-14).

Released under the [MIT License](LICENSE). Upstream code and assets, DeepSeek name/avatar ownership and their licenses are disclosed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
