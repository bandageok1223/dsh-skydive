# Skydive

A floating desktop input layer for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Type a request or circle part of the screen; the Skydive mode in DSH hands it to a model, which uses the official Computer Use tools to click, type, scroll, and work through the desktop.

Windows x64 and macOS, MIT licensed.

[中文](README.md) · [Changelog](CHANGELOG.md) · [Latest release](https://github.com/bandageok1223/dsh-skydive/releases/latest)

![Skydive floating input bar](docs/assets/demo-open.gif)

The recording was captured from the running helper. The aurora background and pointer were added for the demo. A second clip shows [edge docking](docs/assets/demo-dock.gif).

## What it does

- **Floating input.** Click the whale mark at the top of the screen to open the input bar. `Enter` sends and `Esc` collapses it. Drag the mark to dock left, center, or right; its position is remembered.
- **Circle to ask.** On Windows, hold `Alt` and draw a loop. After confirmation, the screenshot is attached to your next spoken or typed message. The camera button in the open input bar also starts a capture.
- **Continuous voice (optional, off by default).** Enable it in **Settings → Skydive → Voice** to listen without a wake word. Instructions added while a task is running are queued, and corrective instructions can interrupt the current task. Recognition uses local SenseVoice; spoken replies use local Matcha + Vocos. Models are downloaded on demand from the settings page.
- **Desktop actions.** Tasks run in DSH's **Skydive mode** with the official Computer Use runtime, not through ad-hoc system scripts that impersonate mouse and keyboard input. The target window gets a blue outline and a virtual pointer. Physical mouse or keyboard input elsewhere can take control back.

The overlay, screen capture, speech recognition and synthesis, OCR, and window enumeration run locally. Text, transcriptions, and any screenshots or selections attached to a request are sent to the model service configured in DeepSeek Harness. This is not a fully offline assistant.

## Install

The release targets **Windows x64 and macOS**. It was verified on DeepSeek Harness `0.3.0-rc.2` Desktop and declares compatibility with `>=0.1.7-rc.2 <0.4.0-0`. Linux is not a supported desktop target.

1. Download `dsh-skydive-1.7.5.tgz` from [GitHub Releases](https://github.com/bandageok1223/dsh-skydive/releases/latest).
2. In DeepSeek Harness Desktop, open **Plugins → Add plugin** and choose the downloaded file.
3. On first launch Skydive downloads and verifies the Electron helper runtime (about 124–150 MB, resumable). The whale mark appears when it finishes.

On macOS, grant Screen Recording and Accessibility to **DeepSeek Harness** or to the terminal running `dsh web` the first time you operate another window.

For a regular, non-desktop profile, the DSH CLI can install and remove the bundle:

```sh
dsh plugin --profile <PROFILE> add <ABSOLUTE_PATH>/dsh-skydive-1.7.5.tgz
dsh plugin --profile <PROFILE> remove dsh-skydive
```

Use the Plugins page for the desktop-managed `desktop` profile. The in-app update check in this release still points to an older package with the same name, so update manually for now by downloading a new tarball and replacing the bundle as above. On Windows, disable the running helper on the Plugins page before replacing it, then restart DeepSeek Harness.

## Controls

| Input | Result |
| --- | --- |
| Click the mark | Open the input bar; `Enter` sends and `Esc` collapses |
| Click the waveform / microphone | Pause or resume listening while continuous voice is active |
| `Ctrl` + `Space` | **Windows:** show or minimize the top controls; listening and background tasks continue |
| `Ctrl` + `D` | **Windows, with continuous voice enabled:** switch between voice and typing |
| Hold `Alt` and drag | **Windows:** circle a screen region; release `Alt`, press `Enter`, or click ✓ to confirm; `Esc` cancels |
| Drag the mark | Move along the top edge; release to dock left, center, or right |
| Hover over `X` | Hide the overlay; background tasks and listening continue |
| `Stop` / use your own mouse or keyboard | `Stop` ends the current turn. On Windows, physical input takes over during an active task unless Skydive is waiting for an answer or approval. Listening continues. |

`Ctrl` + `Space` and `Ctrl` + `D` are Windows global shortcuts. Another application may already own the combination, in which case registration fails. `Ctrl` + `D` is active only when continuous voice is on. On macOS, use the camera button to capture a region; the global shortcuts and physical-input takeover are Windows-only.

## Optional local OCR

`sky_ui` window listing and text lookup do not require network access. The release includes the OCR worker script but not the roughly 274 MB Python inference dependencies. Install nothing extra if you only use the input bar, voice, and Computer Use.

To use `sky_ui locate` on Windows, install the dependencies into an isolated user directory:

```powershell
py -3.12 -m pip install --target "$env:USERPROFILE\.dsh\dsh-skydive\ocr-runtime\site" rapidocr-onnxruntime==1.4.4
```

Skydive uses that directory automatically. Default interpreter discovery only checks common Python 3.12, 3.13, and 3.11 locations on Windows. If Python is installed elsewhere, or on macOS, set `DSH_SKYDIVE_OCR_PYTHON`. `DSH_SKYDIVE_OCR_DEPS` and `DSH_SKYDIVE_OCR_WORKER` override the dependency directory and worker path. Set `DSH_SKYDIVE_OCR_WORKER_MODE=one-shot` to disable the persistent worker, or `DSH_SKYDIVE_SKY_UI=0` to disable `sky_ui`.

OCR returns recognized text, confidence, and coordinates. It does not click or identify arbitrary icons. Each new image still runs inference, usually taking about 0.4–1 second; repeated queries on the same image use an in-process cache. Missing dependencies and timeouts return typed errors, and the rest of Skydive keeps working.

## Platforms and limitations

- Windows has the deeper native feature set. Global `Alt` capture, `Ctrl` shortcuts, physical-input takeover, `sky_ui` top-level and owned-popup enumeration, and default Python discovery are Windows-only. macOS retains the overlay, input bar, camera-button capture, voice, and the official Computer Use path, with permissions handled in System Settings.
- Voice is off by default, and speech recognition depends on DSH's `sensevoice-local` provider. Without the model you can keep typing or download it in settings. An always-on microphone has no source separation: clear speech from media playing nearby can be recognized as a command. Mute with the waveform/microphone control or turn continuous mode off.
- The model-side helpers enabled by default include `sky_ui`, `sky-pace`, and `sky-speed-guard`. `sky_ui` handles window enumeration, optional OCR, and control memory. `sky-pace` waits for a title or content change inside `cua_run_code`. `sky-speed-guard` rejects fixed numeric waits of 800 ms or more in `cua_run_code` and unbounded `yt-dlp` calls in `pwsh`. It does not cover `bash` and is not a guarantee of model behavior.
- Control memory stores structured observations submitted by the model. It does not replace a fresh check, and remembered coordinates can become stale when the app or its layout changes.
- What a task can accomplish depends on the configured model, the app, and the available permissions. Accessibility trees vary widely between applications, and OCR can miss or misread text. There is no guarantee that every site, sign-in flow, or Windows application can be automated end to end.

The repository keeps reproducible synthetic GUI grounding benchmarks, a controlled Microsoft Edge fixture, OCR latency tests, and session-overhead analysis. Versions, test conditions, and known failures are documented in [grounding-lab](tools/grounding-lab/README.md), [speed-lab](tools/speed-lab/README.md), and [execution timing notes](docs/EXECUTION-SPEED-2026-12-18.md). These results are not an end-to-end claim for arbitrary live websites. The long-horizon changes in 1.7.5 are based on measurements from 1.7.3 and have not yet been A/B tested on the new build; see the [changelog](CHANGELOG.md).

## Layout

| Path | Contents |
| --- | --- |
| [`packages/host`](packages/host) | Session bridge, voice queue and interruption, model inheritance, workspace, update checks |
| [`packages/helper`](packages/helper) | Transparent overlay, input bar, docking motion, capture and annotation UI |
| [`packages/computer-use`](packages/computer-use) | Official CUA integration, `sky_ui`, OCR, control memory, `sky-pace`, `sky-speed-guard` |
| [`packages/voice`](packages/voice) | Microphone capture, ASR/TTS bridge, filtering, and queues |
| [`packages/client-settings`](packages/client-settings) | Settings → Skydive page |
| [`packages/bundle`](packages/bundle) | Mode definitions and release bundle assembly |
| [`tools`](tools) | Grounding, timing, and execution-overhead experiments |

## Build and test from source

Requires Node.js `^22.19.0 || >=24.0.0` and pnpm `11.7.0`.

```sh
git clone https://github.com/bandageok1223/dsh-skydive.git
cd dsh-skydive
pnpm install
pnpm build
pnpm --filter dsh-skydive run pack -- --version 1.7.5
dsh plugin --profile <PROFILE> add <ABSOLUTE_PATH>/dsh-skydive-1.7.5.tgz
```

Useful checks:

```sh
pnpm typecheck
pnpm --filter @dsh-skydive/computer-use test -- --reporter=dot
node --test packages/bundle/tests/install.test.mjs packages/bundle/tests/cua-fast-path.test.mjs
node --test tools/perf/execution-overhead.test.mjs
```

Please use [Issues](https://github.com/bandageok1223/dsh-skydive/issues) or a pull request for bug reports and changes. Include the operating system, DSH version, intended action, actual receipt, and sanitized logs. Do not upload private conversations, tokens, or verification codes. Changes to GUI actions or prompts should include a reproducible test or state which cases were not exercised.

## Attribution and license

This is an independently maintained, unofficial plugin with no affiliation with or endorsement from DeepSeek AI or OpenAI. It includes code and styles derived from the official DeepSeek Harness repository, and draws on public third-party designs and research. Sources, measurements, and third-party licenses are listed in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) and the repository documentation. Released under the [MIT license](LICENSE).
