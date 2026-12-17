# dsh-skydive 设计与验收（MVP）

> 参考：GPT Skydive（OpenAI 2026-12-14 发布的电脑操控功能，macOS ChatGPT 桌面端）。
> 代码基线：legacy upstream（MIT）fork，重命名为 @dsh-skydive/*，bundle 名 `dsh-skydive`。
> 本轮**不做**：语音输入/语音回复/唤醒词/语音播报（代码可保留但默认关闭且不在界面暴露）。不做 Mesh 互联。

## 1. 产品目标

给 DeepSeek Harness 一个 Skydive 形态的桌面 Agent：
- 屏幕正上方的圆形 DeepSeek 交互标识（指示器），随时可对话；
- 操作前台应用时，被操作窗口有悬浮发光边框 + 状态标签；
- 可在屏幕上叠加标注（圈/框/箭头/文字）来「手把手教用户」；
- 前台轨用 DSH 官方 Computer Use（`ui-cua`，`cua_run_code` 程序 + 全局 `cua` 对象）操作 GUI；后台轨用 `code_agent` 承担长任务；
- 可用面板停止 / 接管（双击 Esc 中止当前任务）。

## 2. 视觉规范（Skydive 风格）

设计语言：深空黑玻璃（#0B0E17 半透明）、DeepSeek 蓝主色 `--sk-accent: #4D6BFE`、冷白文字 `#F2F5FF`、
细描边 `rgba(255,255,255,.14)`、圆角 16-20px、柔光（blur 24px）。浅色主题跟随官方设置。

### 2.1 顶部圆形交互标识（helper 主窗口）

- 位置：**主显示器工作区顶部水平居中**，距顶边 6px。窗口是透明、置顶、不含任务栏图标的 `floating` 透明窗。
- 收起态：直径 48px 的圆形徽标，内为 DeepSeek 头像（`deepseek-avatar-square.png` / 可换 gif），
  外圈 2px 状态光环：
  - `idle`：淡蓝细环，呼吸动画 4s；
  - `thinking`（模型流式输出中）：环绕渐变旋转（conic-gradient，DeepSeek 蓝→白→青）；
  - `acting`（工具执行中）：蓝色脉冲环 + 轻微缩放；
  - `waiting`（提问/审批等待用户）：琥珀色环 `#FFB547`，角标小圆点；
  - `error`：红色环 `#FF5A5F`。
- 悬停：标识变为横向胶囊（notch 形态），展开显示一行状态文字（"待命中 / 思考中 / 正在操作 / 等待你回答"）和快捷停止按钮。
  指针离开后 200ms 收回（除非 pinned）。
- 单击：在标识正下方展开对话面板（宽 360px，高 ≤ 560px 且 ≤ 工作区高度 70%），再次单击/按 Esc 收起。
- 拖拽：允许沿屏幕顶部水平方向拖动，松手若距水平 24px 内则吸附回正中对齐；不做左右侧边停靠。
- 视觉：不应进入 Agent 的截图（沿用 helper 的 `setContentProtection(true)` 与现有 cloak 逻辑）。
- 进入面板的动效：120ms 轻微上滑 + 淡入（尊重 `prefers-reduced-motion`）。

### 2.2 操作窗口悬浮边框（observation frame）

- 被 Agent 操作的窗口四周显示圆角 14px 边框：2px 主线
  `linear-gradient(120deg, #4D6BFE, #7FA2FF 40%, #A6F3FF 70%, #4D6BFE)` + 外发光 12px 40% 透明度；
- 边框沿周长有一条缓慢流动的高光（CSS `@keyframes` 背景位置，2.4s），活动时启用，静止时只保留静态细线；
- 左上角悬浮小标签：深色玻璃胶囊，蓝点 + 文案 `DeepSeek 正在操作`（或窗口标题存在时的 `DeepSeek · 正在操作`）；
- 右上角一个 `●` 状态点；停止时高亮红。标签不得遮挡被操作窗口的标题栏按钮（放在边框外侧或内侧上缘）；
- 保留原有的观察边框窗口几何（`observation-frame.*`，28px glow padding）。
- 0.6.x 起边框数据源改为官方 CUA 的 `cua/operation-submit` 事件（见 §7）：Windows 上由 host 的 `cua-frame` 桥读窗口矩形并驱动；macOS 保留官方 `cua-animations`。

### 2.3 引导标注层（guide overlay，二阶段）

- 全屏透明的标注层（新增 helper 窗口，`setIgnoreMouseEvents(true)` 穿透），用于 Guidance 模式：
  指令如 `annotate`，支持 `circle`、`rect`、`arrow`、`label`，以坐标比例（0–1000）描述；
- 样式：2.5px 白色描边 + 4px DeepSeek 蓝外发光、圆角；`label` 为深色胶囊 + 白字；
- 显示 `durationMs`（默认 5000）后淡出；用户点击标识停止按钮或双击 Esc 立即清除；
- 数据来自 host 的 `annotation` socket 消息（见 §4）。

## 3. 交互状态与消息协议（host ↔ helper）

现有 socket（NDJSON，127.0.0.1 随机端口 + 每次启动随机 token，环境变量传递）保持不变。
在现有消息之上新增（host → helper）：

```jsonc
{ "type": "annotation", "items": [
  { "kind": "circle", "x": 500, "y": 300, "radius": 60, "label": "点这里" },
  { "kind": "rect", "x": 100, "y": 120, "w": 300, "h": 80 },
  { "kind": "arrow", "fromX": 300, "fromY": 400, "toX": 500, "toY": 300 },
  { "kind": "label", "x": 500, "y": 300, "text": "先打开设置" }
], "durationMs": 5000 }
```

坐标统一为**虚拟桌面/主屏幕相对百分比 0–1000**（x 相对主显示器工作区宽，y 相对工作区高）。
helper → host 新增：

```jsonc
{ "type": "stop" }            // 停止按钮 / 双击 Esc / 面板停止
{ "type": "annotation-clear" }// 用户手动清掉标注
```

取消 / 停止沿用到现有 host 的停止逻辑（`{"type":"cancel"}` 之类的现有字段）。

## 4. 功能清单（本轮验收）

1. 安装 `dsh-skydive` bundle 到 desktop profile 后，顶部圆形 DeepSeek 标识出现；
2. 悬停胶囊 / 单击展开面板；面板里能发消息，流式 transcript、工具卡、提问卡沿用；
3. 触发一次 GUI 操作（如打开记事本/输入文本）时，目标窗口出现 Skydive 边框 + 标签；操作结束边框消失；
4. 停止按钮 / 双击 Esc 能中止正在执行的任务（任务状态回到 idle）；
5. 设置页出现「Skydive」节：标识大小/位置、边框开关、权限默认值；语音项不出现；
6. 不提供语音/唤醒词 UI；旧 voice 默认关闭；
7. 构建（pnpm build）、typecheck、单测通过；打包后 `plugin_manager install_bundle` 能装上并在 DSH 桌面版 0.3.0-rc.2 中运行（真实回测）。

## 5. 文件归属（并行开发时不要越界）

- **UI / helper**：`packages/helper/**`（geometry.ts、main.ts、overlays.ts、assets/*）。
- **Host / 功能**：`packages/host/**`、`packages/computer-use/**`、`packages/client-settings/**`、`packages/bundle/**`。
- **构建与测试**：各自修改所在包的 `tests/`；跨包测试由 QA 负责，写新文件 `tests/` 下。
- 协议改动以本文件 §3 为准；host 侧与 helper 侧各自实现自己的工作流。


## 6. 接管（takeover）—— 0.5.x 增补

- **目标**：任务运行期间用户按下键盘或点击鼠标（Skydive 面板之外）即视为接管：停止当前回合、清标注、交还控制；
  标识回到 idle（不显示红色 error 环），面板顶部提示「已由你接管，任务已停止」。
- **不触发**：
  - Agent 自己注入的输入（`LLKHF_INJECTED` / `LLMHF_INJECTED` 等标志）；
  - 目标是 helper 进程窗口（面板/标识/覆盖层）的点击与键盘（`WindowFromPoint` / `GetForegroundWindow` 进程过滤）；
  - 存在待回答的提问或审批时（用户正在输入答案）。
- **协议**：host → helper `{ "type": "takeover", "source": "key" | "mouse" }`（先于停止广播）。
  helper 侧对 `takeover` 的处理：`userStopSuppressed = true; indicatorError = false; showHint(messages.takeover); syncIndicator()`，
  后续 `turn { running:false, interrupted:true }` 因 suppressed 保持 idle。
- **平台**：Windows 通过 worker 线程低级钩子实现（`packages/native-selection/src/windows-takeover-worker.js`）；
  macOS/Linux 暂无（`startTakeoverMonitor` 返回 undefined）。
- **自测开关**：`~/.dsh/dsh-skydive/takeover-accept-injected` 文件存在时把注入输入也视为物理输入，
  供自动化回测整条链路；正常安装不创建该文件。

## 7. 官方 Computer Use 底座（CUA）—— 0.6.x 增补

### 7.1 架构与 bundle 改动

- **底座切换**：前台 GUI 工具不再由本仓库 vendored 的 `dsh-skydive/computer-use` 提供，改用安装版 DSH 自带的官方 CUA：
  `@deepseek-ai/dsh-cua`（`ui-cua`，提供 `cua_run_code`/`cua` 工具与设置）、`@deepseek-ai/dsh-computer-use`（provider registry）、
  `@deepseek-ai/dsh-cua-windows` / `dsh-cua-macos`（原生 provider，自带 helper 二进制）、`dsh-frame-forwarding`、`dsh-app-cast`、`dsh-cua-animations`。
  这些行由 `dsh-web-app` 的 `cua.patch.yml` 插入（`ui-cua` 与 `cua-runtime` 组）；`ui-cua` 的 `enabled` 默认 `false`。
- **`packages/bundle/cordis.patch.yml`**：
  - `preset-computer-use`（Skydive 模式）移除 `tool-computer-use: dsh-skydive/computer-use` 行；
  - 新增 `tool-guide-annotate: dsh-skydive/computer-use/guide`（仅 `guide_annotate`），保留 `tool-code-agent: dsh-skydive/computer-use/code-agent` 与其余行；
  - persona 重写为：用 `cua_run_code`（全局 `cua`：`listApps` / `getApp` / `getWindows` / `getWindow` / `getAccessibilityTree` / `getScreenshot` / `click` / `typeText` / `pressKey` / `invoke` 等）操作界面，操作后先重新观察验证；教学用 `guide_annotate`（0–1000 相对坐标）；长任务派 `code_agent`；不再出现旧 `desktop_*` / `computer_use` 工具名；
  - 末尾按 id 覆盖：`ui-cua` 的 `config` 为 `{ enabled: true, blockPreview: true }`（`config` 整体替换，`blockSystemInput`/`blockAnimations` 回到 schema 默认），`cua-animations` 行 `disabled: !!js process.platform === 'win32'`。
- **工具来源**：官方 CUA 对非 PTC preset（包括 id 为 `computer-use` 的 Skydive 模式）自动提供 `cua_run_code`（独立持久 Node 运行时中的 TypeScript 程序，自动注入全局 `cua` 与 `inspect(...)`），不需要 preset 行；PTC preset 才拿到原始 `cua`。应用授权、无障碍树、截图、输入派发全部由官方 CUA 负责。
- **层序**：desktop profile 的 `dsh.profile.bundles` 中 `dsh-skydive` 排在 `@deepseek-ai/dsh-web-app` 之后；patch 按 id 定位已有行（含 group 内嵌套行），`config` 整体替换。若 profile 的层序改变，这些覆盖会失效。

### 7.2 观察边框数据流（Windows）

```
官方 CUA 操作（cua_run_code 程序内的 win.click 等）
  → dsh-cua emit 'cua/operation-submit' { sessionId, method, target, finished: Promise<{windowId}> }
  → host cua-frame（packages/host/src/cua-frame.ts，挂在 skydive-host ctx 上，同一根事件总线）
      取 target.windowId；没有则等 finished 解析出的 windowId
      校验 ^[1-9][0-9]{0,9}$（十进制 HWND 字符串），解析失败只 log 并跳过
      koffi user32.GetWindowRect(hwnd)（每监视器 v2 DPI 感知，物理像素；跳过隐藏/最小化/非法/离屏窗口）
  → broadcast { type: 'observation-frame', id, bounds: { x, y, width, height } }（既有 NDJSON socket）
  → helper overlays.ts showFrame → screenToDipRect 转 DIP → 放置 observation-frame 窗口
```

- **时序**：每次操作立即显示/刷新（相同 hwnd+矩形不重复发）；操作后约 1.2s 内每 200ms 重读一次矩形跟随窗口移动/缩放；隐藏计时器每次操作重置为 4s；到点发 `{ type: 'observation-frame', id, bounds: null }` 隐藏并清状态。`id` 为 host 内递增数字。
- **保护**：helper 只在 `id` 为字符串时回 `overlay-ack`，数字 id 不产生 ack；host 的 `overlay-ack` 处理也只认字符串 id，互不影响，helper 的消息分发对未知/不匹配类型安全忽略。所有矩形读取、定时器回调、broadcast、事件回调均 try/catch，异常只写日志，不影响 CUA 操作；`finished` 的 rejection 也只记日志。
- **生命周期**：helper 未连接（`sockets.size === 0`）或 Skydive 设置关闭「操作窗口边框」时不显示；helper 断开（最后一个 socket 关闭）与 `halt()`/dispose 时调用 `cuaFrame.stop()` 清定时器并隐藏；listener 随 skydive-host context 销毁自动移除。koffi 经 `requireKoffi` 延迟加载（优先 `DSH_SKYDIVE_KOFFI_DIR` 暂存副本，避免包内 addon 被文件锁）。
- **协议不兼容点**：helper 要求 `bounds` 为物理像素屏幕坐标，宽度/高度 ≥ 1 且全部有限；非法/空 `bounds` 隐藏。

### 7.3 平台差异与关闭的官方动画

- **Windows**：禁用官方 `cua-animations`（`disabled: !!js process.platform === 'win32'`），由 Skydive 自己的观察边框（§2.2）替代；`ui-cua.blockPreview: true` 关闭官方 app-cast 预览，避免额外浮窗。`cua-frame` 仅在 `win32` 注册。
- **macOS**：`cua-frame` 直接返回空实现（不订阅事件、不加载 koffi）；保留官方 `cua-animations` 的窗口边框与指针动画，`blockPreview: true` 仍关闭官方预览。
- **其他平台**：`ui-cua` 与 `cua-windows`/`cua-macos` 均不启用（沿用 dsh-web-app 的 `disabled` 表达式）。
- **未验证/风险**：未在安装后的 desktop profile 实测 `ui-cua` 是否加载成功、`cua_run_code` 私有运行时是否可用、首次应用授权卡片与系统输入审批的实际表现；`GetWindowRect` 含不可见窗口边框，与官方动画的 DWM 外框可能相差数像素；高 DPI 多显示器依赖 host 进程的线程 DPI 上下文切换（已显式设为每监视器 v2）；`ui-cua` 为 volatile 配置，用户在官方设置里改动 `enabled` 后以用户覆盖层为准。

## 8. 连续语音对话（0.6.x 增补，task-6）

### 8.1 设置与生效规则

- `VoiceSettings.continuous: boolean`，默认 `true`；`parseVoiceSettings` 只把显式布尔值当真，缺失或非布尔回落默认 `true`。`ProfileStore.voice()/setVoice()` 整体透传与解析，无需改 `preferences.ts`，`GET /.dsh-skydive/settings` 的 `voice.continuous` 自动可见。
- `voiceEnabled`（总开关）默认仍为 `false`。只有 `voiceEnabled === true && continuous === true` 时连续链路生效；此时对子进程/监听计算使用「有效设置」：`wakeEnabled=false`、`commandEnabled=true`、`interjectKeyword=''`（不加载/不要求唤醒词或插话关键词），`ttsEnabled` 与音色/语速/音量/退下短语/questionPrompt 仍取存储值。有效设置只用于运行时，不写回存储；`continuous=false` 回退到旧的唤醒 / 固定面板列 / 关键词插话规则。
- 生命周期（`skydive.ts`）：`begin()` 启动 helper 后置 `voiceLifecycle=true`，`voiceEnabled` 为真才 `voice.start({agentBusy,questionOpen})`；设置保存走 `applyVoiceSettings()`：关闭 → `voice.close()`，开启且未运行 → `voice.start()`，运行中 → `voice.applySettings()`；`halt()` → `voice.close()`。子进程打不开/崩溃仍按 3 次快重试 + 30s 慢重试，不刷屏（日志/提示去重）。
- `applySettings()` 仅在连续语音「从未生效变为生效」（`voiceEnabled` 或 `continuous` 刚打开）时解除暂停；只改语速/音量等保持暂停。

### 8.2 监听状态机（`voice-mode`）

| 条件（连续生效且麦克风已开） | `voice-mode` | 行为 |
|---|---|---|
| 空闲（无回合、无队列正文、无提问卡、未暂停） | `command` | 常开转写，不需要唤醒词，面板收起也保持；VAD 静音出句后 ASR 原话直接作为用户消息提交（不剥唤醒前缀，不再发 `voice-prompt`） |
| `agentBusy` 或 `bodyBusy`（执行中/回复播报中/收尾待播） | `interject` | 任意清晰整句即打断：`interject()` 立刻 `stop-speak`、清队列、mute 旧回合，skydive `onInterject → preempt` 写 user block、取消旧回合，旧 `turn/end` 后自动以新语句开新回合；无关键词要求 |
| 问题卡打开 / 本地短句（唤醒、退下、问题提示）正在播 / `stopping`（停止或插话取消进行中）/ 翻译流式中 / 麦克风未开 | `off` | 问题卡仍按 `questionPrompt` 走 TTS 队列朗读；提问卡关闭且回合仍 busy → 回 `interject` |
| Stop（面板/胶囊停止、双击 Esc）、接管、退下短语 | 不置暂停；停止瞬间因 `stopping`/`localBusy` 为 `off`，收尾后自动回 `command` / `interject` | 只停当前任务/TTS/队列（`haltSpeech`、`stopTurn`、静默旧回合）；不再暂停连续监听，迟到的旧句仍按 `stopping`/`muted` 丢弃；退下仍 `unpin` 并按 `dismissReply` 告别；接管仍 `broadcast takeover` |
| 显式静音：悬浮控件麦克风/波形（`voice-toggle`） | `off` | 翻转 `paused`，释放麦克风设备，迟到的 ASR 句子被丢弃；再次切换恢复（空闲 `command` / 执行播报中 `interject`），不需要唤醒词；不 pin、不停当前回合或正在播的 TTS |
| 播报结束（`bodyBusy` 落下） | 自动回 `command`（回合仍 busy 则 `interject`） | 无需用户再唤醒 |

- 回声：Windows 原生采集走 WebRTC AEC3（`mic.aec=true`）时播报中保持 `interject` 可打断；无 AEC（如 cpal 回退）时 `bodyBusy` 期间转 `off` 并释放设备（执行中未出声仍 `interject`）。子进程已有 `isEcho` 按播放时间窗丢弃疑似自声转写。
- 文本与语音同一 skydive 会话：语音句走现有 `onInterject` 路径写入正常 user block；文字提交/语音回合交替不受影响。显式静音态下文字回合照常执行，TTS 仍播报，只有麦克风保持关闭。
- 退下短语（`dismissPhrases`）：停止/静音旧回合与 TTS、`stopTurn`，按 `dismissReply` 本地播报（TTS 就绪时），unpin；不置 `paused`，告别语播完且回合收尾后自动回到 `command` / `interject`。
- 恢复入口：① 悬浮控件麦克风/波形（`voice-toggle`），或 `Ctrl+D` → helper `typing-toggle` 页面逻辑调 `toggleVoice()`；② 设置保存使 `voiceEnabled && continuous` 从 false→true（关闭总开关再打开、或打开 continuous）；③ 新生命周期（`start()`/子进程彻底重建）。单纯改音量/语速不恢复。
- 子进程 `child.ts` 本身未改协议：连续模式仍发 `command`/`interject`，`speech`（VAD 开合）、`level`、`utterance{text,mode,keyword?}`、`playback{id,phase}`；因 `interjectKeyword` 为空且 `wakeEnabled=false`，不会构建 KWS。

### 8.3 消息协议增量（host → helper → preload → 页面）

- 新增 host broadcast `{ type: 'voice-speaking', speaking: boolean }`：子进程报告当前队列项 `playback start` 时 `true`；该句 `end`、`stop-speak`、队列清空/重置、子进程退出、`close()` 时 `false`。覆盖 agent 逐句回复（句间合成空隙短暂 false 再 true）、`questionPrompt`、唤醒/退下本地短句；只认队列当前 playing id，晚到的旧 start/end 不影响新句。页面（重）连时 host 在 `accept()` 种子 `voice-speaking`（连同 `voice-mode/voice-level/voice-speech/voice-hold`）。
- helper `src/main.ts` `deliver()`：`voice-speaking` → `win.webContents.send('skydive:voice-speaking', speaking === true)`；`preload.cjs` 暴露 `dshSkydive.onVoiceSpeaking(callback)`（严格 boolean）。`voice-hold`、`voice-mode`、`voice-level`、`voice-speech`、`voice-prompt` 转发不变。
- `voice-mode` 四值：`off`（关闭/暂停/问题卡/本地短句/停止收尾/翻译流式）、`wake`（仅旧模式唤醒）、`command`（连续空闲转写；旧模式固定面板命令）、`interject`（执行或播报中的可打断监听；旧模式关键词插话）。暂停不另设消息，统一 `voice-mode='off'`。
- `voice-level` 仅在转写模式转发 0..1，否则发 0；`voice-speech` 仅在转写模式随 VAD 开合；`voice-hold` 继续表示收尾句/问题卡是否保持停止按钮。
- 旧版 host→helper 展开面板复用 `{type:'pin'}`（helper 转发 `skydive:pin`）仅保留给非连续模式的唤醒路径（`onWake`）；`Ctrl+Space` 与连续语音不再发 `pin`。降级提示复用现有 `status` broadcast（`skydive:status`），按变化去重，恢复时发空串清除。
- 交互改版（task-9）新增：
  - host → helper `{type:'widget-visibility', action:'toggle'}`：main 收到后若 `win.isVisible()` → `win.hide()`，否则 `win.showInactive()`；只隐藏窗口，不退出、不销毁、不发 `stop`，不改 `paused`/`voice-mode`。
  - helper 渲染 → main IPC `skydive:minimize-widget`（`preload.dshSkydive.minimizeWidget()`）：main `hideWidget()`（可见才 `hide()`）；同样只隐藏。
  - helper 渲染 → main IPC `skydive:toggle-voice`（`preload.dshSkydive.toggleVoice()`）→ main socket `write({type:'voice-toggle'})`；host `skydive.ts` `onControl` 调 `voice.toggleVoice()`。
  - host → helper `{type:'typing-toggle'}`：main 若窗口隐藏先 `showInactive()`（不抢焦点），同步转发 `win.webContents.send('skydive:typing-toggle')`；preload 暴露 `dshSkydive.onTypingToggle(callback)`（无参数）。页面收到后按当前是否在聆听决定：聆听中 → `toggleVoice()` 暂停 + 展开并聚焦输入；未聆听 → `toggleVoice()` 恢复 + 收起输入。

### 8.4 全局快捷键：Ctrl+Space 显示⇄最小化、Ctrl+D Voice⇄Typing（task-9 改版）

- `packages/host/src/voice-hotkey.ts`：Windows 语音生命周期存活期间在同一个 worker 线程用 koffi 调 `user32.RegisterHotKey`。两个 chord 各自持有独立 id：Ctrl+Space = `VOICE_HOTKEY_ID 0x534b` / VK `0x20`（MOD_CONTROL|MOD_NOREPEAT），Ctrl+D = `VOICE_TYPING_HOTKEY_ID 0x534c` / VK `0x44`（同修饰键）。`voiceHotkeyChords(typing)` 只在 `typing:true` 时加入 Ctrl+D。worker 每 20ms `PeekMessageW(WM_HOTKEY)`，按 `wParam` 分派 `hotkey`（Ctrl+Space）或 `hotkey-typing`（Ctrl+D）；各自回报 `status{chord,registered,detail}`。`stop` 消息触发对所有已注册 id 的 `UnregisterHotKey` 并退出（主线程 500ms 兜底 terminate）；部分注册失败时其余 chord 仍工作。koffi 优先 `DSH_SKYDIVE_KOFFI_DIR`，否则 host 包内 koffi；worker 用内联源码，无需额外打包文件。测试进程（`NODE_TEST_CONTEXT`）与非 win32 不注册。
- 生命周期与注册条件：`VoiceController.ensureHotkey()` 在子进程启动后调用；Ctrl+Space 随语音生命周期注册；Ctrl+D 只在连续语音生效（`voiceEnabled && continuous`）时请求。`applySettings()` 发现连续生效状态变化时停止旧 worker 并在新 worker 中重新注册（关闭 continuous 即释放 Ctrl+D，把普通编辑器的 Ctrl+D 还回去；仅切换 `voice-toggle` 暂停/恢复不重建 worker）。两个 chord 的注册结果分别走 `onStatus` / `onTypingStatus`：失败只记一次日志（相同 detail 不重复打印）并通过 `status` 提示一次「全局快捷键 Ctrl+Space/Ctrl+D 不可用（可能被其他程序占用）」，恢复后清除；其余语音仍可用。
- Ctrl+Space 语义：仅 host broadcast `{type:'widget-visibility', action:'toggle'}`，不再切 `paused`、不再置 `pinned`、不再发 `pin`、不再调用 `pushListen`。helper 可见则 `hide()`，隐藏则 `showInactive()`。最小化不是停止：宿主语音子进程、helper 进程/socket/页面、监听状态、当前回合与 TTS 都照常；隐藏期间 `voice-mode` 不变。
- Ctrl+D 语义：仅 host broadcast `{type:'typing-toggle'}` → helper main（隐藏先 `showInactive()`）→ `skydive:typing-toggle` → 页面按 `voice-mode` 决定方向：聆听中（`command`/`interject`）→ `toggleVoice()` 暂停并展开聚焦输入；未聆听（`paused`、`voice-mode=off`）→ `toggleVoice()` 恢复并收起输入。方向与暂停状态由页面触发 `voice-toggle` 经 host 统一翻转，host 不在 Ctrl+D 时自行改 `paused`。
- `toggleVoice()`（`voice-toggle`）：仅连续生效时翻转 `paused`，随后 `pushListen(false)` + `poll()`，由现有状态机广播新的 `voice-mode`（空闲 `command`↔`off`；执行/播报中 `interject`↔`off`）；恢复无需唤醒词，不 pin，不打断当前回合或正在播的 TTS；暂停释放麦克风（`device:false`、`voice-level:0`、`voice-speech:false`，如正在转写则该句作废）。暂停不受回合结束、退下或接管影响，只由再次 `voice-toggle`、设置总开关/continuous 从 false→true 重新生效、或新生命周期解除。
- 与接管监视器的关系：回合中在别的窗口按 Ctrl+Space/Ctrl+D 是物理键，仍会被接管监视器当作「用户输入优先」→ 停当前回合并停播报（`haltSpeech`）。因 Stop 已不置 `paused`，Ctrl+Space 在回合中的结果为「窗口最小化 + 回合停止 + 仍在聆听（回合收尾后 `voice-mode` 回 `command`）」；按键与接管两个线程谁先到都不影响 `paused`，原 500ms 归并守卫已删除。若快捷键在 helper 自身（前台且 pid 被接管排除）触发，则只做最小化/typing 切换，回合继续。Ctrl+D 同时触发接管时，页面的 `toggleVoice()` 仍按用户显式动作落地暂停/恢复，接管只停回合与播报。

### 8.5 降级与注意事项

- ASR 模型缺失/不完整：`commandEnabled()=false` → 监听 `off`、设备释放、发 `status` 提示，文本可用。
- TTS 模型缺失（且非可用的 qwen key 后端）：`ttsReady=false` → 队列禁用不播报、不产生 `voice-speaking=true`，ASR 自动发送/监听不受影响；发提示。qwen 后端沿用 key 就绪即可播报。
- 麦克风打不开（拒绝/无设备）：子进程 `mic:false` → 模式 `off`、设备请求降为 false、提示一次；host 不会在每次模式变化时重新请求采集（修复「mic:false → off → 再 listen → 再失败」紧循环），仅在 `poll()` 每 `MIC_RETRY_MS=5000ms` 探一次或启动/保存设置/模型就绪时重试；成功后自动恢复 `command` 并清除提示。
- `linkProcess` 监听子进程 stdin 的异步 `error`（EPIPE）：停止/杀子进程与队列写入竞态时视为子进程已退出，避免未捕获异常。测试夹具不会因此改变语义。
- TTS/ASR 模型实测（2026-12-16，本机）：`~/.dsh/dsh-skydive/voice/tts` 用 `VoiceDownloads.begin('tts')` 实际下载成功（hf-mirror 先、vocoder 慢时回退 huggingface），27 个文件共 206,100,276 字节，`verifyTts` 哈希通过，`voicePresence = {wake:false, asr:true, tts:true}`。用真实 `tts-worker.ts` + `decode-worker.mjs`（无麦克风/无扬声器输出）合成「你好，今天天气怎么样？」与英文句并回灌 16k PCM 给 SenseVoice：中文 1.75s 合成出 33516 样本@22050Hz（peak≈0.65），识别回「你好，今天天气怎么样？」；英文 1.5s 合成，识别回「Hello, how is the weather today?」。TTS 中文词典对「谁」的 `shei2` 有非致命 `Unknown token` 警告到 stderr。KWS 唤醒模型仍缺席（连续模式不用它；切回 `continuous=false` 仅唤醒词不可用并提示）。

### 8.6 无麦克风验证

- `pnpm typecheck`；`packages/voice/tests`（settings/listen 新增 continuous 断言）、`packages/host/tests/voice-continuous.test.ts`（fakeChild 注入 mic/speech/utterance/playback，覆盖常开 command、自动发送不剥前缀、打断停播报+新回合成队列、播完回 command、暂停/恢复、接管竞态、退下、问题卡、applySettings 恢复条件、缺模型/缺麦克风降级与 5s 探针、热键状态提示、旧模式回归、skydive/helper 接线源码断言）、`packages/helper/tests/voice-speaking.test.ts`（真实 preload 加载 + 通道布尔归一）、`voice.test.ts`（旧规则回归，`settingsWith` 显式 `continuous:false`）。
- 真实子进程无麦克风：`DSH_SKYDIVE_CAPTURE_BIN=packages/voice/tests/fixtures/fake-capture.mjs`、`FAKE_CAPTURE=denied`，加载真实 SenseVoice/TTS 配置启动 `VoiceController`：收到真实子进程 `mic:false` 后状态稳定为 `voice-mode=off`、`microphone()=false`，仅一次 `status` 提示、无紧循环；文本路径不受影响由单测覆盖。
- 热键：独立脚本真实注册 `Ctrl+Space`（`registered:true`），用 `keybd_event` 注入 Ctrl+Space 收到一次 `hotkey` 并按 `stop` 干净退出。

### 8.7 task-9 交互改版：协议、语义与验证

#### 8.7.1 新增消息 / IPC / preload API（与 ui-bar 页面实现对齐）

| 方向 | 名称 | 载荷 | 说明 |
|---|---|---|---|
| host → helper(main) | `widget-visibility` | `{type:'widget-visibility', action:'toggle'}` | Ctrl+Space 触发；main 可见→`win.hide()`，隐藏→`win.showInactive()`。只作用于主窗口可见性，不转发给页面。 |
| 渲染进程 → helper(main) | ipc `skydive:minimize-widget` / `dshSkydive.minimizeWidget()` | 无 | hover X 触发；main `hideWidget()`（仅可见时 `hide()`），不 `stop`、不 `app.quit`、不改聆听。 |
| 渲染进程 → helper(main) | ipc `skydive:toggle-voice` / `dshSkydive.toggleVoice()` | 无 | 麦克风/波形点击；main socket 写 `{type:'voice-toggle'}`。 |
| helper → host | `voice-toggle` | `{type:'voice-toggle'}` | host `skydive.ts onControl` → `VoiceController.toggleVoice()`；仅在连续生效时翻转 `paused` 并广播新的 `voice-mode`（及必要的 level/speech 边沿）。 |
| host → helper(main) | `typing-toggle` | `{type:'typing-toggle'}` | Ctrl+D 触发；main 若隐藏先 `showInactive()`，同步 `win.webContents.send('skydive:typing-toggle')`。 |
| helper(main) → 渲染进程 | 页面事件 `skydive:typing-toggle` / `dshSkydive.onTypingToggle(callback)` | 无参数 | 页面逻辑：聆听中→`toggleVoice()` 暂停+展开聚焦输入；否则→`toggleVoice()` 恢复+收起输入。 |

- 上述渲染进程 API 都是 optional chaining 可调用的方法名，已固定在 `packages/helper/preload.cjs` 的 `dshSkydive`；`skydive:stop`、`skydive:pinned`、`onPin/onUnpin`、`onVoice*` 全部保持原样兼容。
- `voice-mode` 继续作为聆听状态的唯一来源：显式暂停期间为 `off`；恢复后空闲 `command`、回合/播报中 `interject`（无 AEC 的播报中仍 `off`）。不新增 `voice-paused` 消息。

#### 8.7.2 Stop / 接管 / 退下 与监听解耦

- `VoiceController.haltSpeech()` 不再调用任何暂停逻辑：有运行中回合时只置 `muted=true`、`stopping=true`、清 TTS 队列并向子进程发 `stop-speak`；之后由 `skydive.ts` 的 `stopTurn`/取消路径收尾。空闲时点 Stop 只清播报，`voice-mode` 保持 `command`。运行中在取消完成前 `voice-mode=off` 是既有 `stopping` 安全态，`endTurn()` 清除后自动回 `command`，不需要任何快捷键或设置保存。
- `skydive.ts` 的 `stop`（面板/胶囊 Stop、双击 Esc）、`onUserTakeover`（接管）、`voice.dismiss()`（退下短语）都只停当前回合/播报/队列；`paused` 保持原值（正常为 `false`）。退下仍 `unpin` 并播 `dismissReply`，告别语（`localBusy`）与 `stopping` 期间 `voice-mode=off`，播完且回合收尾后自动回 `command` / `interject`。接管仍先 `haltSpeech`、广播 `takeover` 与 `annotation-clear`、停翻译并 `stopTurn`。
- 显式静音来源收敛为：① 悬浮控件麦克风/波形 `toggleVoice()`（或 Ctrl+D 经页面触发的 `toggleVoice()`）；② 设置保存使 `voiceEnabled && continuous` 从 false→true 时清除暂停；关闭总开关/关闭 continuous 直接使连续链路失效；③ 麦克风不可用（`mic:false`）与问题卡/本地短句/翻译流式/`stopping` 等仍按状态机把模式压到 `off`，但不改 `paused`，条件解除即恢复。
- 已删除 `pauseContinuous()`、`pausedAt`、`HOTKEY_TAKEOVER_GUARD_MS`；`voice-hotkey.ts` 不再有 `pin`/暂停语义。

#### 8.7.3 测试与验证（本次 workstation：Windows，node 24 / pnpm 11）

- `pnpm typecheck`：exit 0。
- host 合并（`voice.test.ts`、`voice-continuous.test.ts`、`routes.test.ts`、`cua-frame.test.ts`、`preferences.test.ts`）：**96 / 96 通过**（原 91 条 + `voice-continuous.test.ts` 新增/重写后的 5 条净增；含 Ctrl+Space→`widget-visibility`、Ctrl+D 独立 chord/注册状态与失败提示、仅连续生效注册 Ctrl+D 并在设置切换时重建 worker、`toggleVoice` 暂停/恢复/回合中回 `interject`、Stop/接管/退下不置 `paused`、失效守卫删除与 skydive/helper/preload 接线源码断言）。
- helper 全量（ui-bar 最终合入 `main.ts`/`preload.cjs`/`shell.js` 后的集成树）：**214 / 214 通过**（原 191 条 + 本任务新增 `interaction-relay.test.ts` 7 条 + ui-bar 新视觉/交互断言 16 条）。本任务 7 条真实加载 `preload.cjs` 验证 `minimizeWidget()/toggleVoice()/onTypingToggle` 的 IPC/事件名与无参回调、helper main 的 `hideWidget`/`toggleWidgetVisibility`/`skydive:minimize-widget`/`skydive:toggle-voice`/`typing-toggle` 先 `showInactive()` 再转发、且最小化路径不 `quit`/不 `stop`。ui-bar 合入 `setExpanded(expanded,height)` 可选高度、`widget-dock.json` 持久化与 `skydive:context-menu` 旧路径移除后，协议 relay 与 `voice-speaking`/`voice-ui` 复跑 15/15 通过；host 合并 96/96、`pnpm typecheck` exit 0 复跑通过。
- voice 包：**110 pass / 2 skip / 1 fail**，唯一失败为既有的 macOS `say` 缺失（`child-capture.test.ts` → `spawnSync say ENOENT`），其余全过。
- 既有相关用例重写说明：原先「Stop → paused=true，Ctrl+Space 恢复」「同一物理 Ctrl+Space 与接管 500ms 归并后保持暂停」「退下后保持暂停」已按新语义改写为正向断言；`voice.test.ts`（旧 `continuous:false` 规则）、routes/preferences/cua-frame 无需改动全部通过。

#### 8.7.4 风险 / 未覆盖

- 无真机桌面自动化本轮：未在真实安装实例上按物理 Ctrl+Space/Ctrl+D 验证两个 RegisterHotKey 及隐藏/恢复；worker 内两个 chord 的代码路径只在类型/源码断言层覆盖（真实 Ctrl+Space worker 在 0.6.x 验证过，第二个 chord 与 `PeekMessageW` 分派为新增代码）。Windows 上若另一个程序占用 Ctrl+D，只提示一次且不影响 Ctrl+Space/语音。
- 热键注册仍挂在 `VoiceController` 生命周期上（沿用旧实现）：`voiceEnabled` 总开关为 false 时不启动语音生命周期，也就没有全局 Ctrl+Space/Ctrl+D；本轮未把显示/最小化快捷键抽到语音之外。
- helper `hide()` 后 Chromium 渲染进程仍存活但窗口不可见；IPC/socket 继续工作由 Electron 语义保证，未在本轮真机验证隐藏状态下 `skydive:typing-toggle` 的可见恢复。`did-finish-load` 原有「加载完若不可见则 showInactive()」逻辑未改：若隐藏期间渲染页因崩溃/刷新重载，窗口会重新显示一次（非本轮引入，列为残余风险）。
- Ctrl+D 窗口隐藏时 helper 先 `showInactive()` 再转发（与 ui-bar 对齐），不抢前台焦点；页面随后展开输入并 `focus()`。若页面在隐藏前已处于展开输入态，方向仍由页面按当前 `voice-mode` 决定。
- `voice-mode=off` 仍同时表示显式静音、问题卡、本地短句、stopping、翻译流式、麦克风不可用与无 AEC 的播报期；仅凭 `voice-mode` 不能区分「用户静音」与其他临时 `off`，UI 的麦克风/波形图标需按任务约定以「是否 command/interject」判断聆听与否（例如问题卡期间同样显示未在聆听）。
- 控制聊天文本「Stop」只影响活跃回合与播报；若停止时子进程语音段已经在 ASR 中，靠 `stopping` 丢弃旧句，不额外杀麦克风；显式 mute 后迟到的 ASR 句子由 `canFinish` 的 `paused` 检查丢弃。
