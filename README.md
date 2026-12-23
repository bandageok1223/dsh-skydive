# Skydive

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的桌面悬浮输入层。可以直接打字，也可以圈选屏幕区域；指令交给 DSH 里的 Skydive 模式，由模型调用官方 Computer Use 完成点击、输入、滚动等操作。

支持 Windows x64 和 macOS，MIT 许可。

[English](README.en.md) · [更新日志](CHANGELOG.md) · [最新发布](https://github.com/bandageok1223/dsh-skydive/releases/latest)

![Skydive 悬浮输入栏](docs/assets/demo-open.gif)

演示由真实运行的 helper 逐帧截取，极光桌面背景和鼠标指针为展示效果合成。另一个动图是 [输入栏靠边吸附](docs/assets/demo-dock.gif)。

## 功能

- **悬浮输入**：点击屏幕顶部的鲸鱼标识展开输入栏，`Enter` 发送，`Esc` 收起。也可以把标识拖到左、中、右停靠，位置会被记住。
- **圈选屏幕**：在 Windows 上按住 `Alt` 拖一圈，确认后截图会附在下一条语音或文字指令里。展开输入栏里的相机按钮也可以圈选。
- **连续语音（可选，默认关闭）**：在 **设置 → Skydive → 语音** 中开启后，可以持续聆听，不需要唤醒词；任务执行中补充的指令会排队，纠正性指令可以打断当前任务。识别使用本地 SenseVoice，播报使用本地 Matcha + Vocos，模型在设置页按需下载。
- **桌面操作**：任务运行在 DSH 的 **Skydive 模式**，使用 DSH 官方 Computer Use 工具，而不是直接调用系统脚本模拟点击。目标窗口会显示蓝色边框和虚拟指针；自己在别处使用键鼠时可以接管。

悬浮窗、屏幕采集、语音转写、语音合成、OCR 和窗口枚举都在本机运行。文字、语音转写结果以及随请求附带的屏幕截图或圈选内容，会发送给在 DeepSeek Harness 中配置的模型服务，并不是完全离线运行。

## 安装

发布包面向 **Windows x64 和 macOS**，在 DeepSeek Harness `0.3.0-rc.2` 桌面环境验证，包声明兼容范围为 `>=0.1.7-rc.2 <0.4.0-0`。Linux 不在桌面支持范围内。

1. 从 [GitHub Releases](https://github.com/bandageok1223/dsh-skydive/releases/latest) 下载 `dsh-skydive-1.7.5.tgz`。
2. 打开 DeepSeek Harness 桌面版，进入 **插件 → 添加插件**，选择这个本地文件。
3. 首次启动会下载并校验 Electron helper 运行时（约 124–150 MB，支持断点续传）。完成后顶部的 Skydive 标识会出现。

macOS 首次执行屏幕操作时，需要给 **DeepSeek Harness**（桌面版）或运行 `dsh web` 的终端开启「屏幕录制」和「辅助功能」。

普通非 `desktop` profile 也可以通过 DSH CLI 安装和卸载：

```sh
dsh plugin --profile <PROFILE> add <ABSOLUTE_PATH>/dsh-skydive-1.7.5.tgz
dsh plugin --profile <PROFILE> remove dsh-skydive
```

桌面版管理的 `desktop` profile 请使用插件页操作。当前发布包的更新检查仍指向旧的同名包，暂时需要手动下载新版并按上面的步骤替换。Windows 更新前先在插件页停用正在运行的 Skydive helper，替换后重启 DeepSeek Harness。

## 操作

| 操作 | 效果 |
| --- | --- |
| 点击顶部标识 | 展开输入栏；`Enter` 发送，`Esc` 收起 |
| 点击波形／麦克风 | 连续语音生效时，暂停或恢复聆听 |
| `Ctrl` + `Space` | **Windows**：显示或最小化顶部控件，不暂停聆听和后台任务 |
| `Ctrl` + `D` | **Windows、连续语音开启时**：在语音和打字之间切换 |
| 按住 `Alt` 拖圈 | **Windows**：圈选屏幕；调整后松开 `Alt`、按 `Enter` 或点 ✓ 确认，`Esc` 取消 |
| 拖动标识 | 沿屏幕顶部移动，松手吸附最近的左／中／右泊位 |
| 悬停右上角 `X` | 隐藏悬浮窗，后台任务与聆听继续 |
| 圆形 `Stop`／自己使用键鼠 | `Stop` 结束当前回合；Windows 上，任务执行中且不在等待回答或审批时，物理键鼠输入会接管并停止自动操作，聆听继续 |

`Ctrl` + `Space` 和 `Ctrl` + `D` 是 Windows 全局快捷键。被其他程序占用时可能注册失败；`Ctrl` + `D` 只在连续语音开启时生效。macOS 可以通过输入栏的相机按钮圈选，但没有这些全局快捷键和物理输入接管。

## 可选：本地 OCR 文字定位

`sky_ui` 的窗口枚举和文字定位无需联网。发布包自带 OCR worker 脚本，但不包含约 274 MB 的 Python 推理依赖。只用输入、语音和 Computer Use 时无需安装。

在 Windows 上使用 `sky_ui locate` 时，把依赖装到独立的用户目录：

```powershell
py -3.12 -m pip install --target "$env:USERPROFILE\.dsh\dsh-skydive\ocr-runtime\site" rapidocr-onnxruntime==1.4.4
```

Skydive 会自动使用这个目录。默认解释器探测只覆盖 Windows 上常见的 Python 3.12／3.13／3.11 安装位置；如果解释器在别处或使用 macOS，请设置 `DSH_SKYDIVE_OCR_PYTHON`。还可通过 `DSH_SKYDIVE_OCR_DEPS`、`DSH_SKYDIVE_OCR_WORKER` 覆盖依赖目录和 worker 路径，用 `DSH_SKYDIVE_OCR_WORKER_MODE=one-shot` 关闭常驻 worker，或用 `DSH_SKYDIVE_SKY_UI=0` 关闭整个 `sky_ui`。

OCR 只返回识别出的文字、置信度和位置，不点击也不识别任意图标。新截图仍需实际推理，通常约 0.4–1 秒；同一张图会命中进程内缓存。依赖缺失或超时会返回明确错误，其余功能不受影响。

## 平台与限制

- Windows 上的原生能力更完整：全局 `Alt` 圈选、`Ctrl` 快捷键、物理输入接管、`sky_ui` 顶层／owned 弹窗枚举，以及默认 Python 探测都只在 Windows 生效。macOS 保留悬浮窗、输入栏、相机圈选、语音与官方 Computer Use 路径，权限由系统设置控制。
- 语音总开关默认关闭，语音识别还依赖 DSH 的 `sensevoice-local` provider；模型缺失时可继续打字或在设置页下载。常开麦克风没有声源分离，环境媒体中清晰的人声可能被识别为指令；可用波形／麦克风按钮静音，或关闭连续模式。
- 模型侧默认启用 `sky_ui`、`sky-pace` 和 `sky-speed-guard` 等辅助工具：`sky_ui` 负责窗口枚举、可选 OCR 和控件记忆；`sky-pace` 在 `cua_run_code` 中等待标题或画面稳定；`sky-speed-guard` 会拦截 `cua_run_code` 里 800ms 及以上的固定数字等待，以及 `pwsh` 中未设边界的 `yt-dlp` 调用。守卫不覆盖 `bash`，也不是模型行为的全面保证。
- 控件记忆保存的是模型提交的结构化观察和操作记录，不会替代实时核验；模型或界面变化后仍可能失效。
- 实际能完成哪些操作取决于配置的模型、目标应用和权限。不同应用的无障碍树差异很大，OCR 也可能漏认或认错字。项目不保证任意网站、登录流程或所有 Windows 应用都能自动完成。

仓库保留了可复现的合成 GUI 定位回测、受控 Edge 页面夹具、OCR 延迟测试和真实会话开销分析，测量版本、条件与失败项见 [grounding-lab](tools/grounding-lab/README.md)、[speed-lab](tools/speed-lab/README.md) 和 [执行耗时记录](docs/EXECUTION-SPEED-2026-12-18.md)。这些结果不等同于任意真实网站的端到端表现。1.7.5 的长程任务调整基于 1.7.3 的历史日志推算，尚未用新版完成 A/B 实测，详见 [CHANGELOG](CHANGELOG.md)。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| [`packages/host`](packages/host) | 会话桥接、语音排队与抢占、模型继承、工作区、更新检查 |
| [`packages/helper`](packages/helper) | 透明悬浮窗、输入栏、停靠动效、圈选与标注 UI |
| [`packages/computer-use`](packages/computer-use) | 官方 CUA 集成、`sky_ui`、OCR、控件记忆、`sky-pace`、`sky-speed-guard` |
| [`packages/voice`](packages/voice) | 麦克风采集、ASR／TTS 桥接、语音过滤与队列 |
| [`packages/client-settings`](packages/client-settings) | 设置 → Skydive 页面 |
| [`packages/bundle`](packages/bundle) | 模式定义与发布包装配 |
| [`tools`](tools) | 定位、速度与执行开销实验脚本 |

## 从源码构建与测试

需要 Node.js `^22.19.0 || >=24.0.0` 和 pnpm `11.7.0`。

```sh
git clone https://github.com/bandageok1223/dsh-skydive.git
cd dsh-skydive
pnpm install
pnpm build
pnpm --filter dsh-skydive run pack -- --version 1.7.5
dsh plugin --profile <PROFILE> add <ABSOLUTE_PATH>/dsh-skydive-1.7.5.tgz
```

常用检查：

```sh
pnpm typecheck
pnpm --filter @dsh-skydive/computer-use test -- --reporter=dot
node --test packages/bundle/tests/install.test.mjs packages/bundle/tests/cua-fast-path.test.mjs
node --test tools/perf/execution-overhead.test.mjs
```

有真实使用反馈或改进时，到 [Issues](https://github.com/bandageok1223/dsh-skydive/issues) 或 Pull Request 提交。问题里请写清操作系统、DSH 版本、预期动作、实际回执和脱敏日志，不要上传私人聊天、令牌或验证码。涉及 GUI 动作或提示词的改动，请附可重复的测试，或说明哪些场景没有实测。

## 归属与许可

这是个人维护的非官方插件，与 DeepSeek AI、OpenAI 没有隶属、认可或合作关系。项目包含衍生自 DeepSeek Harness 官方仓库的代码和样式，也参考了公开第三方项目的设计与研究；引用来源、实测与第三方许可见 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) 以及仓库文档。项目以 [MIT](LICENSE) 许可发布。
