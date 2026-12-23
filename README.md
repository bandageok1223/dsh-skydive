<div align="center">

<p><img src="packages/helper/assets/deepseek-whale.svg" width="116" alt="Skydive glass whale mark"></p>

# Skydive

### 说一句，或在屏幕上随手一圈。
**Skydive 会听、会看，也会替你动手。**

开源、可本地部署的 **Voice + Computer Use 桌面搭子**，为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 而造。

[![Release](https://img.shields.io/github/v/release/bandageok1223/dsh-skydive?style=for-the-badge&label=release&color=5B8CFF)](https://github.com/bandageok1223/dsh-skydive/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-101828?style=for-the-badge)](#快速开始)
[![For DSH](https://img.shields.io/badge/for-DeepSeek%20Harness-3B82F6?style=for-the-badge)](https://github.com/deepseek-ai/deepseek-harness)
[![License](https://img.shields.io/badge/license-MIT-22C55E?style=for-the-badge)](LICENSE)

<a href="docs/assets/demo-open.mp4"><img src="docs/assets/demo-open.gif" alt="点击 Skydive 标识，玻璃水珠拉伸成丝滑键入栏" width="920"></a>

**轻触标识 → 灵动弹起 → 水珠成形 → 键入栏铺开**

[▶ 水滴展开](docs/assets/demo-open.mp4) · [▶ 丝滑靠边](docs/assets/demo-dock.mp4) · [English](README.en.md) · [更新日志](CHANGELOG.md) · [下载最新版](https://github.com/bandageok1223/dsh-skydive/releases/latest) · [DSH社区展示与讨论](https://github.com/deepseek-ai/deepseek-harness/discussions/16297)

</div>

---

## 不只是聊天框

大多数 AI 助手停在“告诉你怎么做”。Skydive 住在屏幕边缘：**开口说、圈一下，它就把理解变成真实的桌面动作，并把结果带回来。**

- **语音优先**：不用记唤醒词，连续说话，想到哪说到哪；任务执行中补充要求，也能接着刚才的进度继续。
- **看得到屏幕上的一切**：全屏、窗口、原生弹窗、OCR 文字、控件记忆，不只会截一张图然后让你自己点。
- **真的动手**：点击、输入、滚动、处理表单、圈选标注；高风险或不确定状态先观察再行动，不把“已发送”冒充“已完成”。
- **开源可扩展**：核心代码、测试夹具、性能测量脚本和踩坑记录都在这里。Windows 上经过最深入的实测；macOS 保留桌面界面与原生捕获路径。

> 不是又一个 API 套壳。它是一层开源的桌面感知与执行系统，为 DeepSeek Harness 补上“听见你、看见屏幕、可靠地动手”。

## 为什么值得关注

| | |
| --- | --- |
| 🎙 **连续语音，说到做到** | 本地 SenseVoice 识别、Matcha 朗读；忽略“嗯、好的、谢谢观看”等噪声，忙时新指令有明确的排队／抢占语义。一边做事一边改主意，不用反复点麦克风。 |
| ⭕ **圈哪里，就懂哪里** | 按住 `Alt` 在屏幕上圈一块区域，松手后截图自动进入键入栏。接着开口或打字，指令就带着圈选画面一起理解。 |
| 🖱 **真实 GUI 操作，而不是假装点击** | 基于 DeepSeek Harness 官方 Computer Use 驱动桌面。目标窗口亮起钴蓝边框与虚拟指针；本地键鼠一动立即交还控制权。 |
| 👁 **原生窗口与弹窗感知 `sky_ui`** | Windows `EnumWindows` 找出官方窗口列表漏掉的 owned popup、菜单、工具窗，返回真实屏幕／客户区矩形、owner、类名、PID、DPI。对 Qt/WeChat 这类无障碍树稀疏的应用尤其重要。 |
| 🔎 **本地文字定位与 OCR** | 可选 RapidOCR：对按钮、标签和状态文字返回实际框、中心点、置信度与匹配度；找不到就明确说没找到，不编造坐标。同图复用 + 常驻 worker，避免每次都重新加载引擎。 |
| 🧠 **有证据才记住 `sky_ui` App Memory** | 按应用版本、窗口类、DPI、语言、主题保存通用控件几何与动作配方；窗口移动可重定位，版本或 DPI 变了就拒绝盲用旧坐标。只存控件语义，不存聊天正文。 |
| ⚡ **自适应执行与盲等熔断** | `sky-pace` 根据真实画面变化和稳定窗口决定下一步，而不是机械等 2.5 秒；`sky-speed-guard` 在主机层拒绝长数字盲等和不设边界的 yt-dlp。失败回执明确区分“没派发”“已派发但没看到变化”“已稳定变化”。 |
| 🫧 **会呼吸的桌面标识** | 冰块感玻璃鲸标识、点击水珠拉伸成键入栏、沿曲线靠边泊入。常驻却不挡住桌面：透明区域穿透，只让真正可见的控件接收点击。 |

## 1.7 新进展：从“能点”到“更稳、更快、更可验证”

这轮升级的重点是**把慢在哪、错在哪说清楚**，再用可重复的真实桌面夹具验证。

### 操作时不再盲等

- `sky-pace` 给官方 `cua_run_code` 提供 `goto / act / title / snap`：导航后等标题和内容稳定，点击后等**内容区 RGB 像素真实变化**并稳定 450ms。
- 标题栏焦点变化、DWM 透明通道抖动不算成功；真正的内容图标小改动仍能检出。
- 显式 `dispatched:false` 立即返回；已派发但没变化则返回 `timeout,changed:false`，调用者不会因为重试而重复点击。
- `sky-speed-guard` 默认在 Skydive 预设启用：固定数字等待 ≥800ms 会被主机拒绝并给出改写反馈，而不是继续拖时间。

**真实隔离 Edge 动态页面（官方 CUA，非纯模拟）：**

| 动作 | 实测执行耗时 | 返回证据 |
| --- | ---: | --- |
| 同标题重载新 URL | **1.535s** | 新 URL 的 IDLE 画面 |
| 点击 Like（立即动画，900ms 后才确认） | **2.356s** | 等到最终 `LIKE CONFIRMED` |
| 点击 Coin 打开 overlay | **1.196s** | 真实弹窗与 Confirm 按钮 |
| 故意点空白坐标 | 2.990s | `timeout, changed:false`，不假成功 |
| 点击正确的 Confirm | **1.266s** | `COIN CONFIRMED`，弹窗关闭 |

### 识别更快，也敢说“不知道”

- 在 64 张合成 GUI、768 个目标的独立回测中，RapidOCR 文本中心命中 **98.6%**、IoU≥0.5 **91.0%**；150%～200% 缩放下严格 IoU 达 **96.9%～99.2%**。
- 在真实 Edge 三张不同状态截图的 8 个查询（含两个不存在标签）中 **8/8 正确**，识别中心与真实可点击位置相差约 1～1.5px。
- 同一张截图重复问不同标签：8 题总耗时由 **12.067s → 4.073s（约 -66%）**，结果仍全对。
- 常驻 OCR worker 让新的 1500×990 图片在首图冷启动后约 **1.03s** 返回，较小窗口新图约 **0.4～0.8s**；同图复用约 1ms。**新图仍需真实 OCR 计算，缓存命中与常驻复用分开报告。**
- 闭集模板图标无遮挡时 240/240 正确，但真正遮挡的 16 例仅 31.2%，因此没有把它包装成通用图标识别；开放集图标、OmniParser 等未集成。详见[完整回测与限制](tools/grounding-lab/README.md)。

> 想复现？`tools/speed-lab` 提供真实浏览器可重复夹具，`tools/grounding-lab` 提供合成 GUI 准确率基准，`tools/perf` 提供真实会话 TTFT／盲等／工具耗时分析。**合成、真实夹具和实网成绩在文档里分别标注，不混成一个漂亮数字。**

## 演示：靠边，也要丝滑

拖动展开中的控件靠向屏幕边缘：键入栏随窗口整体滑向泊位，标识始终稳在指尖轨迹上。

<div align="center">

<a href="docs/assets/demo-dock.mp4"><img src="docs/assets/demo-dock.gif" alt="展开的 Skydive 键入栏与标识一起丝滑吸附到屏幕左侧" width="920"></a>

</div>

> 演示画面由真实运行的 helper 逐帧截取；桌面极光背景和鼠标指针为展示效果合成，产品本体保持透明玻璃与系统桌面。

## 适合谁

- **DeepSeek Harness 用户**：想要一个不需要切窗口、能边听边做的桌面入口。
- **GUI Agent／Computer Use 开发者**：想研究感知、动作回执、OCR、记忆和延迟优化的可运行参考实现。
- **经常处理重复桌面流程的人**：查资料、整理文件、表单录入、页面核对、把口头意图变成实际动作。
- **希望本地优先的人**：界面助手和语音管线以本地进程为主；OCR 推理可选本地部署，不要求把截图上传到第三方视觉 API。

如果你正在做相关研究或产品，欢迎用真实场景来挑战它。**遇到不准确的识别、点错位置或没有完成的任务，请开 Issue 附脱敏后的复现步骤；这类反馈比一句“好用”更能推动它进步。**

## 快速开始

**环境**：Windows x64 或 macOS；按 DeepSeek Harness `0.3.0-rc.2` 构建与验证，兼容范围 `>=0.1.7-rc.2 <0.4.0-0`。Linux 可加载后台插件，顶部桌面标识由 Windows/macOS helper 提供。

直接安装当前 [v1.7.5 预构建包](https://github.com/bandageok1223/dsh-skydive/releases/download/v1.7.5/dsh-skydive-1.7.5.tgz)：

```sh
dsh plugin add https://github.com/bandageok1223/dsh-skydive/releases/download/v1.7.5/dsh-skydive-1.7.5.tgz
```

也可以先从 [GitHub Releases](https://github.com/bandageok1223/dsh-skydive/releases/latest) 下载该 `.tgz`，再执行 `dsh plugin add ./dsh-skydive-1.7.5.tgz`，或在桌面版 **插件 → 添加插件** 中选择文件。安装包包含预构建插件与各平台运行时，不需要在用户机器上重新编译；首次启动仍会下载并校验 Electron helper 运行时（约 124–150 MB，支持断点续传）。

### 可选：启用本地 OCR 文字定位

安装包自带 OCR worker 脚本，但**不捆绑约 274MB 的 Python 推理依赖**。只使用语音、官方 CUA、原生窗口枚举和记忆时无需安装；要使用 `sky_ui locate` / OCR，可在 Windows 上用隔离目录安装（不要装进全局 Python）：

```powershell
py -3.12 -m pip install --target "$env:USERPROFILE\.dsh\dsh-skydive\ocr-runtime\site" rapidocr-onnxruntime==1.4.4
```

Skydive 默认会寻找该目录；也可用 `DSH_SKYDIVE_OCR_PYTHON`、`DSH_SKYDIVE_OCR_DEPS`、`DSH_SKYDIVE_OCR_WORKER` 自定义。缺少运行库时，文字定位返回明确的 `unavailable`，其余功能不受影响。

<details>
<summary><b>从源码构建安装</b></summary>

需要 Node.js `^22.19.0 || >=24.0.0` 与 pnpm `11.7.0`。

```sh
git clone https://github.com/bandageok1223/dsh-skydive.git
cd dsh-skydive
pnpm install
pnpm build
pnpm --filter dsh-skydive run pack -- --version 1.7.5
dsh plugin add ./dsh-skydive-1.7.5.tgz
```

也可以在桌面版插件页直接添加生成的 tarball。首次启动会自动下载并校验 Electron helper 运行时（约 124–150 MB，支持断点续传）。Windows 上替换已安装版本前，先在插件页停用正在运行的 Skydive helper；更新后正常重启 DeepSeek Harness，确保载入新 bundle 与提示词。

</details>

macOS 首次操作屏幕时，需要为 **DeepSeek Harness**（桌面版）或当前终端（`dsh web`）开启「屏幕录制」与「辅助功能」。Windows 新版原生窗口／自适应节奏工具经过实机夹具验证；其他平台使用前请先跑对应场景并报告差异。

## 操作速查

| 操作 | 会发生什么 |
| --- | --- |
| 点击顶部标识 | 标识轻弹，键入栏像水滴展开；可直接打字，`Enter` 发送，`Esc` 收起 |
| 点击胶囊波形／麦克风圆钮 | 暂停或恢复连续聆听；文字输入始终可用 |
| `Ctrl` + `Space` | 显示／最小化顶部控件，不暂停聆听、不打断任务 |
| `Ctrl` + `D` | 连续语音生效时，在「语音」与「打字」之间切换 |
| 按住 `Alt` 拖一圈（Windows） | 圈选屏幕区域；自动闭合，截图随下一条语音或文字指令一起发送 |
| 拖动标识 | 沿顶部自由移动；松手吸附最近左／中／右泊位，位置自动记住 |
| 悬停标识右上角 `X` | 隐藏悬浮窗，后台任务与语音继续 |
| 圆形 `Stop`／任务中动键鼠 | `Stop` 只停止当前任务；在别处操作会接管并停止，聆听继续 |

## 实测、稳定性与已知边界

| 项目 | 当前证据 |
| --- | --- |
| Computer Use／感知／策略回归 | **518 通过**；另有 3 个长期存在的 lasso 截屏环境相关失败，未计入通过。 |
| Bundle 安装契约 | **11/11**，验证可移植提示词、所有插件入口与发布包布局。 |
| 执行开销分析器 | **4/4**，可从真实会话区分模型 TTFT、工具耗时、盲等与网络阻塞。 |
| 合成文字/图标识别 | 768 目标；OCR 中心命中 98.6%，严格 IoU 91.0%；闭集图标遮挡仍是明显短板。 |
| 真实 Edge 动态夹具 | 导航、延迟确认、overlay、错坐标拒绝、正确确认均返回预期画面；不等同于 B 站／YouTube 实网成绩。 |
| 尚未承诺 | 任意网站免登录自动化、开放集图标语义、所有应用的 UIA 都可靠、模型服务端永不拒绝请求、跨平台同等实测覆盖。 |

我们更愿意把失败留在回执和回归测试里，而不是藏在上线文案里。完整证据：[执行速度与 OCR 实测](docs/EXECUTION-SPEED-2026-12-18.md)、[Sky UI／OCR 说明](docs/SKY-UI.md)、[真实浏览器夹具](tools/speed-lab/README.md)、[质量验证](docs/QA.md)、[CHANGELOG](CHANGELOG.md)。

## 项目结构

```text
DeepSeek Harness ── Cordis Host ── local socket ── Electron Helper
                       │                            ├─ 玻璃标识 / 键入栏 / 对话面板
                       ├─ 会话、模型、长任务         └─ 圈选、引导标注、语音 UI
                       ├─ 连续语音与本地模型
                       ├─ sky_ui / OCR / 记忆 / sky-pace
                       └─ 官方 Computer Use + 可选结构化浏览器工具
```

| 目录 | 职责 |
| --- | --- |
| [`packages/host`](packages/host) | 会话桥接、语音抢占与排队、模型继承、工作区与更新 |
| [`packages/helper`](packages/helper) | 透明悬浮窗、流体动效、靠边吸附、圈选与标注 UI |
| [`packages/computer-use`](packages/computer-use) | 官方 CUA 集成、`sky_ui` 原生窗口/OCR/记忆、`sky-pace`、`sky-speed-guard`、可选浏览器／文件对话框工具 |
| [`packages/voice`](packages/voice) | 麦克风采集、ASR/TTS 桥接、语音过滤与队列 |
| [`packages/client-settings`](packages/client-settings) | **设置 → Skydive** 页面 |
| [`packages/bundle`](packages/bundle) | `cordis.patch.yml` 与装配后的完整插件 |
| [`tools/speed-lab`](tools/speed-lab) | 真实浏览器动态夹具与执行回执实测 |
| [`tools/grounding-lab`](tools/grounding-lab) | 可重复合成 GUI 视觉定位准确率／延迟基准 |
| [`tools/perf`](tools/perf) | 真实会话模型／工具／盲等延迟分析器 |

## 开发与参与

```sh
pnpm typecheck                              # TypeScript 全包检查
pnpm build                                  # 构建并装配 bundle
pnpm --filter @dsh-skydive/computer-use test -- --reporter=dot
node --test packages/bundle/tests/install.test.mjs packages/bundle/tests/cua-fast-path.test.mjs
node --test tools/perf/execution-overhead.test.mjs
```

- 有真实使用反馈：开 [Issue](https://github.com/bandageok1223/dsh-skydive/issues)，说明操作系统、DeepSeek Harness 版本、期望动作、实际回执与脱敏日志；**请勿上传私人聊天、令牌或验证码。**
- 有改进：欢迎 Pull Request；涉及 GUI 动作／提示词的改动请附可重复测试或说明未实测边界。
- 如果它让你少点了几次鼠标，欢迎点个 **Star**、**Watch Releases**，或转给也在折腾桌面 Agent 的朋友。这是目前对独立开源项目最直接的帮助。

## 归属与许可

本项目是个人开发者维护的非官方插件，与 DeepSeek AI、OpenAI 均无隶属、认可或合作关系。

Skydive 的插件实现、交互设计与界面代码由本项目独立开发，没有参考或使用其他同名、类似项目的插件架构或实现。对公开研究与自身实测的引用和区分，均以文末所列的原始来源为准。

项目以 [MIT](LICENSE) 许可发布。上游代码与素材、DeepSeek 名称与头像素材的来源和许可声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

<div align="center">

**Skydive · 说一句，或在屏幕上随手一圈。**

[⬆ 回到顶部](#skydive) · [下载](https://github.com/bandageok1223/dsh-skydive/releases/latest) · [参与贡献](https://github.com/bandageok1223/dsh-skydive/issues)

</div>
