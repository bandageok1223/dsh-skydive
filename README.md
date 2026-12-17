<div align="center">

<p><img src="packages/helper/assets/deepseek-whale.svg" width="116" alt="Skydive glass whale mark"></p>

# Skydive

### 说一句，或在屏幕上随手一圈。
**Skydive 会听、会看，也会替你动手。**

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 打造的语音、文字与 Computer Use 桌面交互层。

[![Release](https://img.shields.io/badge/release-v1.2.0-5B8CFF?style=for-the-badge)](CHANGELOG.md)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-101828?style=for-the-badge)](#快速开始)
[![For DSH](https://img.shields.io/badge/for-DeepSeek%20Harness-3B82F6?style=for-the-badge)](https://github.com/deepseek-ai/deepseek-harness)
[![License](https://img.shields.io/badge/license-MIT-22C55E?style=for-the-badge)](LICENSE)

<a href="docs/assets/demo-open.mp4"><img src="docs/assets/demo-open.gif" alt="点击 Skydive 标识，玻璃水珠拉伸成丝滑键入栏" width="920"></a>

**轻触标识 → 灵动弹起 → 水珠成形 → 键入栏铺开**

[▶ 水滴展开 · MP4](docs/assets/demo-open.mp4) · [▶ 丝滑靠边 · MP4](docs/assets/demo-dock.mp4) · [English](README.en.md)

</div>

---

一枚常驻屏幕顶部的冰蓝玻璃鲸标识。点击它，键入栏会像水珠一样从标识下方铺开；直接开口说话，或按住 `Alt` 在屏幕上圈一块区域，Skydive 就带着你的文字、语音和截图去理解并操作电脑。

> 不是又一个聊天框。它是住在屏幕边缘、随时准备上手的桌面搭子。

## 看点

| | |
| --- | --- |
| 🎙 **连续语音，开口就能打断** | 无需唤醒词：常听、听懂、边说边做。本地 SenseVoice 识别、Matcha 朗读回复；自动忽略“嗯、好的、谢谢观看”这类背词与噪声，忙时补充的话会排队，旧任务结束后合并成一条接着做。 |
| 🖱 **真的能操作电脑** | 基于官方 Computer Use，看窗口、点按、拖拽、输入、处理表单。目标窗口会亮起钴蓝边框并显示虚拟指针，每一步都可见；你一动键鼠，任务立即停下并交还控制权。 |
| ⭕ **圈哪里，就懂哪里** | 按住 `Alt` 拖一圈，自动闭合、松手确认，截图缩略图进入键入栏。接着直接开口说或打字发送，这条指令会带着圈选画面一起理解。 |
| 🫧 **会呼吸的桌面标识** | 冰块感玻璃鲸标识，点击时挤压上弹、荡开两圈水纹；玻璃键入栏由一枚水珠拉伸成形；拖动靠边时，标识、输入栏与窗口沿同一条曲线滑入泊位，不跳位、不拖影。 |
| 🧠 **为长任务准备** | 默认快速推理档，尊重你在 Skydive 设置里显式选择的模型；长会话在下次提问前自动续到新对话，旧历史保留；单轮长任务提前压缩上下文，把时间留给执行。 |
| 🪶 **常驻屏幕，但不打扰** | 只让看得见的标识、胶囊、键入栏接收点击，其余透明区域全部穿透桌面；支持最小化、停止与随时接管。没有右键菜单，所有设置统一收在 **DSH 设置 → Skydive**。 |

## 演示

**靠边，也要丝滑。** 拖动展开中的控件靠向屏幕边缘：键入栏随窗口整体滑向泊位，标识始终稳在指尖的轨迹上。

<div align="center">

<a href="docs/assets/demo-dock.mp4"><img src="docs/assets/demo-dock.gif" alt="展开的 Skydive 键入栏与标识一起丝滑吸附到屏幕左侧" width="920"></a>

</div>

> 演示画面由真实运行的 helper 逐帧截取；桌面极光背景和鼠标指针为展示效果合成，产品本体保持透明玻璃与系统桌面。

## 快速开始

**环境**：Windows x64 或 macOS；按 DeepSeek Harness `0.3.0-rc.2` 构建与验证，兼容范围 `>=0.1.7-rc.2 <0.4.0-0`。Linux 可加载插件，后台代码会话照常工作，顶部标识为 Windows/macOS 桌面提供。

从 [GitHub Releases](https://github.com/bandageok1223/dsh-skydive/releases/latest) 下载最新的 `dsh-skydive-1.2.0.tgz`，然后：

```sh
dsh plugin add ./dsh-skydive-1.2.0.tgz
```

<details>
<summary><b>从源码构建安装</b></summary>

需要 Node.js `^22.19.0 || >=24.0.0` 与 pnpm `11.7.0`。

```sh
git clone https://github.com/bandageok1223/dsh-skydive.git
cd dsh-skydive
pnpm install
pnpm build
pnpm --filter dsh-skydive run pack -- --version 1.2.0
dsh plugin add ./dsh-skydive-1.2.0.tgz
```

也可以在桌面版的插件页直接添加生成的 tarball。首次启动会自动下载并校验 Electron helper 运行时（约 124–150 MB，支持断点续传）。Windows 上替换已安装版本前，先在插件页停用正在运行的 Skydive helper。

</details>

macOS 首次操作屏幕时，需要为 **DeepSeek Harness**（桌面版）或当前终端（`dsh web`）开启「屏幕录制」与「辅助功能」；面板内会显示权限门。Windows 无需额外权限引导。

## 操作速查

| 操作 | 会发生什么 |
| --- | --- |
| 点击标识 | 标识轻弹一下，键入栏像水滴展开，可直接打字；`Enter` 发送，`Esc` 收起 |
| 点击胶囊波形 / 麦克风圆钮 | 暂停或恢复连续聆听；文字输入始终可用 |
| `Ctrl` + `Space` | 显示 / 最小化顶部控件，不暂停聆听、不打断任务 |
| `Ctrl` + `D` | 连续语音生效时，在「语音」与「打字」之间切换 |
| 按住 `Alt` 拖一圈（Windows） | 圈选屏幕区域；闭合后的截图随下一条语音或文字指令一起发送 |
| 拖动标识 | 沿顶部自由移动；松手吸附到最近的左 / 中 / 右泊位，位置自动记住 |
| 悬停标识右上角 `X` | 只隐藏悬浮窗，后台任务与语音继续 |
| 圆形 `Stop` / 任务进行中动键鼠 | `Stop` 只停止当前任务；在别处按键或点击则接管并停止，聆听继续 |

## 项目结构

```text
DeepSeek Harness ── Cordis Host ── local socket ── Electron Helper
                       │                            ├─ 玻璃标识 / 键入栏 / 对话面板
                       ├─ 会话、模型、长任务         └─ 圈选、引导标注、语音 UI
                       ├─ 连续语音与本地模型
                       └─ Computer Use / 后台 Agent
```

| 目录 | 职责 |
| --- | --- |
| [`packages/host`](packages/host) | 会话桥接、语音控制与路由、模型继承、工作区、历史与更新 |
| [`packages/helper`](packages/helper) | 透明悬浮窗、流体动效、靠边吸附、胶囊与对话面板、屏幕标注 |
| [`packages/computer-use`](packages/computer-use) | 官方 CUA 集成、圈选首帧注入、引导、批量表单、工具边界 |
| [`packages/voice`](packages/voice) | 麦克风采集、ASR/TTS 子进程桥接、语音指令过滤与队列 |
| [`packages/client-settings`](packages/client-settings) | **设置 → Skydive** 页面 |
| [`packages/bundle`](packages/bundle) | `cordis.patch.yml` 与装配后的完整插件 |
| [`packages/desktop`](packages/desktop) · [`native-selection`](packages/native-selection) | 原生窗口辅助与划词能力 |
| [`docs`](docs) · [`tools`](tools) | 设计、验证记录、演示素材与调试 / 性能工具 |

## 开发与验证

```sh
pnpm typecheck   # TypeScript 全包检查
pnpm build       # 构建并装配插件 bundle
pnpm test        # 各包单元与回归测试
```

**1.2.0 发布验证**：TypeScript、构建通过；helper 全套 **302/302**，host runtime **69/69**。流体展开、历史快照、靠边吸附、语音排队与 CUA 首帧注入均有回归用例。完整记录见 [质量验证](docs/QA.md)，版本变化见 [CHANGELOG](CHANGELOG.md)，设计细节见 [DESIGN.skydive.md](DESIGN.skydive.md)。

## 归属与许可

本项目是个人开发者维护的非官方插件，与 DeepSeek AI、OpenAI 均无隶属、认可或合作关系。

> 参考了 [dsh-orb-cordis](https://github.com/mini-yifan/dsh-orb-cordis)（MIT）的 DSH 插件架构，以及 OpenAI Skydive
> （2026-12-14 发布）的交互与视觉语言。

项目以 [MIT](LICENSE) 许可发布。上游代码与素材、DeepSeek 名称与头像素材的来源和许可声明，详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
