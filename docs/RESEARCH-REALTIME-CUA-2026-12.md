# 全链路优化资料册（2026-12-18）

本文把公开资料、行业方案和 DSH Skydive 的真实运行证据放在同一张图上，作为后续实现的依据。**公开产品数字来自厂商自报，未视为独立复现结果；本文档只引用，不将其当作本仓库的实测收益。**

## 1. 结论先行

一次真实 B 站上传暴露的瓶颈不是网络，而是：

1. **原生对话框不在结构化感知范围内**：Chrome 主窗口截图看不到独立的 Windows `#32770` 对话框，UIA 控制视图只稳定暴露搜索框，真正接收路径的是原生子窗口 `Edit`。
2. **每失败一次就多一轮慢模型生成**：上传测试中 92 次模型生成、约 4.46 万 output tokens、约 16 分 26 秒生成时间；CUA/PowerShell 工具活跃约 3 分 35 秒，B 站传输不到约 8 秒。
3. **工具“已派发”不等于状态改变**：`typeText/paste` 多次返回 `dispatched:true`，文件名回读仍为空；随后模型继续尝试不同输入路线。
4. **规划、低层控制和验证全部压在同一个语言模型上**：OpenAI Skydive 的突破主要来自模型+推理栈+桌面桥的实时化；行业可靠的网页/桌面自动化则更强调 DOM/可访问性树/API/录制重放+视觉兜底。

DSH 的路线应是：**结构化优先的 Action Runtime + 有界原生对话框适配器 + 进度守卫 + 可复用 Skill；实时多模态执行器作为长期能力单独建设。**

## 2. OpenAI Skydive：公开事实与边界

### 2.1 官方资料

- 发布：[Meet Skydive — Use your computer at the speed of thought](https://openai.com/index/meet-skydive)，2026-12-14。
- 模型/安全：[Addendum to GPT‑6 Astra System Card: GPT‑6.1 Terra — Appendix: Skydive](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)。

### 2.2 官方披露的关键机制

- 产品形态：ChatGPT macOS 桌面应用中的实时 computer-use 界面；用语音或键盘描述任务，Skydive 看屏幕并点击、打字、跨应用导航，可边看边被用户打断纠正。
- **连续视觉反馈**：旧 computer use 是请求截图→模型看图→动作→再请求新截图；Skydive 持续把整个桌面实时视频送入模型，执行动作时也继续看，因此模型能感知时间流逝、加载/动画/动作结果。
- **原始音频流**：语音以 audio tokens 连续入模，不等整句转写结束即可开始第一步。公开资料没有说它在本机做语义动作规划；重点是低延迟端到端流。
- **全栈重建**：官方明确说优化推理栈以尽可能快地把实时音频/图像流送入模型，并重建模型到电脑之间的连接软件，强调速度与实时控制。
- **交互输出**：可在屏幕上叠加图形、画标注，教用户点哪里；鼠标速度可调，用户移动鼠标优先接管；高风险动作如发送消息或永久删除前会暂停请求确认。
- **能力边界**：官方承认仍要等应用/网页响应；慢页面、重预览、应用自身限速都会拖慢。准确率在 OSWorld 2.1 上与此前同模型 computer use 相近，显著提升的是速度而非保证成功率 100%。

### 2.3 官方自报数字

| 指标 | 数值 | 解释 |
|---|---:|---|
| 整体速度 | >10× | 相对 ChatGPT 已有 computer-use，不是相对所有 GUI agent |
| “看到新信息→点击”响应 | Default **17×**；Fastest **26×** | 同一 GPT‑6.1 Terra 模型，旧 harness 为 Fast tier |
| OSWorld 2.1 端到端任务 | 旧约 **11 min/题** → Skydive 约 **2 min/题**，>5× | 任务成功率相近；平均人类约 1.6 h |
| 可用性 | macOS；Pro（部分区域）/Business Premium | Default/Fastest 与每周使用小时受套餐限制 |

**对 DSH 的启示：** Skydive 解决的是实时性/回合粒度，不等于所有控件都可靠。公开资料没有披露其 DOM `setInputFiles` 或文件对话框专用接口。Windows 原生文件框、Chromium 可访问性缺口仍需专门适配；反过来，只做这类适配也得不到 Skydive 的连续实时体验。

## 3. 行业结构化/混合路线

| 方案 | 核心原语 | 可取之处 | 对本仓库的用法 |
|---|---|---|---|
| [Playwright](https://playwright.dev) / Playwright MCP | accessibility snapshots、roles/names/refs、语义 locator；对浏览器 file input 可直接设文件 | 不靠猜像素，稳定且无需每步视觉模型；官方定位同时面向测试和 AI agents | 标准网页表单/上传/标签的长远主干；需要连接用户已登录浏览器或受控会话 |
| [Stagehand](https://docs.stagehand.dev/v3/first-steps/introduction) | 在 Playwright 之上提供 `act / observe / extract`，可选择多少 AI；观察结果可重放 | 探索时用模型、成功路径沉淀为可重放动作 | 重复上传/投稿任务从一次性推理变参数化 Skill |
| [Skyvern](https://www.skyvern.com) | 视觉+LLM 理解动态站点，并把工作流化 | 适合无 API、布局多变站点；承认纯 selector 易碎 | 仅作为视觉兜底与工作流沉淀的参考，不把营销文案当独立 benchmark |
| Windows UI Automation / Win32 | 控件树、AutomationId、类名、句柄、消息/模式 | 原生对话框、传统桌面程序；不依赖屏幕分辨率 | 原生 Open 对话框必须下沉到真实 HWND；本仓库新增 `sky_file_dialog` 的第一块 |
| 已有 `sky_batch` v0 | 单个官方 CUA 程序内已知精确标签表单：setValue→读回→一次 Invoke→独立 receipt | 一次模型调用替代多轮；写后读回；不猜 | 继续作为普通 WinForms 表单快路；浏览器和文件框仍在边界外 |

## 4. DSH 仓库已有基础与不足

已有文档：[FAST-CUA-DESIGN.md](FAST-CUA-DESIGN.md)、[PERF-BASELINE.md](PERF-BASELINE.md)、[PERF-RESULTS.md](PERF-RESULTS.md)。

- `cua_run_code` 是官方 CUA 程序入口；`sky_batch` 已默认在 Skydive preset 注册，v0 通过官方 `getState/setValue/invoke` 对已知标签表单做有界批处理。
- 真机正证据目前主要是 WinForms 标准 Edit/Button；Chromium/Edge 负采样出现原生 provider 断开，正式记录明确把浏览器列未验证边界。
- 2026-12-18 实际上传走的是浏览器上传，所以可用的是通用 `cua_run_code`，不是 `sky_batch`：文件选择框反复失败，模型把大量时间花在写新脚本绕路。
- 既有 persona 已有“失败后别烧多轮”的文字规则，但真实运行表明**仅靠提示不足**：需要 typed tool 把正确路径做成最短动作，并用状态回执约束。

## 5. 目标参考架构

```text
用户意图 / 语音
   │
   ▼
慢规划器 Planner（一次理解、版本预检、授权边界、产出 Skill 参数）
   │
   ▼
Action Runtime（本仓库可落地层）
   ├─ 浏览器结构化适配器：DOM/AX refs、fill/select/tags/setInputFiles（后续）
   ├─ 桌面结构化适配器：sky_batch / UIA / Win32（已有 + 本日新增原生文件框）
   ├─ 视觉兜底：官方 cua_run_code；只在无结构化路径/未知 Canvas 场景
   ├─ Progress Guard：进度信号、失败分类、重试预算、熔断、重新观察
   └─ Receipt：动作后置状态、证据、不确定副作用，而非仅 dispatched
   │
   ▼
经验记忆：成功轨迹 → 参数化 Skill / 重放；UI 改版→定位器自愈→重新探索
```

**实时视觉执行器**（Skydive 式）属于另一个需要模型/推理栈/客户端协同的长期工作流：连续桌面帧、原始音频 tokens、低延迟动作策略、随时打断。它不会替代上述结构化主干；两者分别优化“动态未知界面”和“稳定高频任务”。

## 6. 分阶段路线与验收

| 阶段 | 内容 | 验收指标 |
|---|---|---|
| **P0a 本次已启动** | `sky_file_dialog`：标准 Windows Open 对话框的 typed 适配器，canary 默认关 | 单测；真实标准对话框 smoke；0 重复/错误选择；事件位移/读回/对话框关闭证据 |
| **P0b 本次已落地 canary** | [sky_browser](SKY-BROWSER.md)：显式 loopback CDP，闭合 schema 的 targets/inspect/fill/click/upload；原生 setter/事件/读回，DOM.setFileInputFiles 直接上传 | 真实隔离 Chromium：中文标题/多行简介读回；4096字节文件附加及页面 handler 验证 input/change 各恰好一次；自测 inspect49–67ms/fill12ms/click9ms/upload9–12ms/verify4–8ms；真实B站登录页/复合控件待校准 |
| **P0c 本次已落地 canary** | [Progress Guard](CUA-PROGRESS-GUARD.md)：真实 DSH `tools/result` + 单调 `tools.guard`，每 agent 滑动窗口，4次 HARD failure/2分钟→暂停受保护 CUA 操作60秒；typed receipt 清零 | 9个单测/集成测试；历史轨迹回放2次打开、预测拦5个 root `cua_run_code`；线上 tokens/时延收益待配对实测 |
| **P1a 本次已落地引擎 canary** | [sky_playbook](SKY-PLAYBOOK.md)：操作者审阅的版本化 JSON recipe、字面量参数、语义 target、typed fill/click/upload/expect、默认 preview、失败不重试；真实 Chromium 同配方两组不同参数/文件均完成 | 5纯逻辑/集成测试 + 真实重复执行；默认关闭无内置站点 selector |
| P1b 下一步真实站点 | 用已登录测试 profile 校准 B 站语义 recipe，先草稿/不发布验证上传状态，再参数化标题/摘要/标签/声明/封面并单次提交 | 同题重复≥3次成功率；步骤/模型调用/总时延；封面重置率=0；重复提交=0；版本预检阻止旧片误发 |
| P1 | 统一 receipt/日志指标：modelMs、toolMs、modelCalls、officialCalls、字段读回、人工接管 | 用实测而非体感判定每项改动；配对同题 A/B |
| P2 | 视觉兜底增强：标注截图/可访问性增量/缓存句柄；再评估实时流式模型 | 新页面任务成功率、p95 响应、成本/小时；先小流量 canary |

## 7. 风险与原则

- **权限/安全**：新原生适配器只写一个已存在、非空、规范路径的本地普通文件到明确的 Open 对话框；不做任意按钮/键盘注入，不处理密码/支付/删除。真正上传、发布仍需业务层确认。
- **不确定副作用**：一旦已写文件名或点击 Open，返回 `mayHaveSideEffects` 并禁止盲目重放；先重新观察浏览器。
- **版本正确性**：上传前输出文件时长/哈希/用途，识别“主推新60秒但指令传旧30秒”的冲突；模型写的文案以实际媒体为准。
- **隐私**：日志分析只抽取任务相关工具/时间/截图，不把无关会话或个人内容带入文档或指标。
- **性能测量**：区分模型生成、工具执行、网络传输、页面自身等待；单例只作诊断，正式收益用同题配对多轮。

## 8. 来源（2026-12-18 访问）

1. OpenAI, *Meet Skydive*, https://openai.com/index/meet-skydive
2. OpenAI Deployment Safety Hub, *GPT‑6.1 Terra Addendum — Skydive*, https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
3. Playwright 官方，https://playwright.dev
4. Browserbase, *Introducing Stagehand*, https://docs.stagehand.dev/v3/first-steps/introduction
5. Skyvern 官方，https://www.skyvern.com
6. 本仓库 `docs/FAST-CUA-DESIGN.md`、`docs/PERF-BASELINE.md`、`docs/PERF-RESULTS.md`
7. 本机 2026-12-18 实际 Skydive 上传会话的脱敏工具时间线（不复制无关会话内容）
