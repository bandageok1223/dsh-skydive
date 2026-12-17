# Windows 官方 CUA 快速执行层设计（FAST-CUA-DESIGN）

> 角色：flow-architect · 2026-12-17
>
> 范围：仅架构侦察、可执行设计与纯逻辑 PoC。**本文件与 `scratch/flow-poc/**` 之外的仓库文件未改动**；未安装、未打包、未改 profile、未发送桌面输入、未 commit。
>
> 依据：外部 [`howtomakeaname/dsh-skydive`](https://github.com/howtomakeaname/dsh-skydive) main `1788bc95076e26d1310ba52003e9cdcbcddc8fcd`（2026-12-16；关键源码快照放在 [`scratch/flow-poc/upstream/dsh-skydive/`](../scratch/flow-poc/upstream/dsh-skydive/)）；本机已安装 **DSH 0.3.0-rc.2** 官方包（`C:\Users\OK bandage\AppData\Local\Programs\DeepSeek Harness\resources\app\dsh\node_modules\@deepseek-ai\`）；本仓 `packages/bundle/cordis.patch.yml` 的当前内容（host 同事正在并发编辑，最终以集成时为准）。

## 0. 结论先行

**推荐路线：`P0 = 官方 cua_run_code 句柄复用规范 + 可观测性`，`P1 = 在官方 CUA 之上实现 Skydive 自有声明式快速工具 sky_batch v0`，`P2 = 视数据再加 enable/disable/items/缓存；完整流式规划（方案 C）暂缓。**

1. **不要把外部 `cua_flow` 或其 macOS AX/Swift 运行时直接搬过来。** 它注册同名 `cua_flow`，依赖 `AXButton`/`AXCheckBox` 等 macOS 树语法、`cmd` 快捷键和 macOS AX 行为；Windows 官方 `dsh-cua-windows` 是 UIA、仅窗口级辅助功能、角色/树行格式不同。直接搬会误解析、误定位，且可能造成真实误操作。
2. **推荐工具名 `sky_batch`，不叫 `cua_flow` / `cua_fast`。** `cua_flow` 与外部 npm 插件天然冲突；`cua_fast` 容易让人误以为绕开官方 CUA。`sky_batch` 明确是 Skydive 的批量工具，v0 只做“已知精确标签表单的安全 `apply`”，其余一律回退官方 `cua_run_code`。
3. **官方 CUA 没有可直接注入的 `ctx.cua` 操作服务。** `cuaAccess` 仅权限/设置 UI 服务；`cuaPrograms` 只有 `release/releaseInputs/screenshotRequestTarget`。`cua` 对象只在 `cua_run_code` 的持久 PTC 环境里（`globalThis.cua`），而 Skydive 预设是**非 PTC preset**，只挂载官方 `cua_run_code`，不挂原始 `cua`。Host 工具必须通过公开的 `ctx.tools.execute({ agent, toolStep, signal, calls: [{name:'cua_run_code',...}] })` 调官方工具，由程序内的 `tools.cua` 调官方 `getCapabilities/getApp/listWindows/getState/setValue/invoke`；这样应用授权、工具策略/审批、日志、取消与清理全部沿用官方路径。
4. **v0 不绕过任何权限/审批**：不接受 `useSystemInput`，不调用 `activate`，不直接使用旧 vendor backend 或 native helper；不实现 `type/key/click`（Windows 后台键盘/mouse-in-pointer/输入焦点风险高）。`mode` 缺省 `preview`；只有显式 `"run"` 才派发官方 `setValue`/`invoke`。
5. **默认启用策略**：P1 金丝雀阶段 `sky_batch` **默认关闭**（preset 插件配置 `enabled:false`，只在 benchmark profile / 显式补丁打开）；通过验收门（无 false matched、无重复提交、端到端轮次/时延改善、额外 `getState` 成本可接受）后，只在 **Skydive 的 `computer-use` 预设**默认打开；绝不全局注册，绝不进 `desktop` / `desktop-raw` 预设。
6. **量化预期要克制**：已知实测里模型占 77–87%，是主项；工具侧 `getApp` 41 次共 34.5s（中位 0.58s）、`screenshot` 27 次 9.2s、`listWindows` 40 次 6.1s、`listApps` 20 次 4.1s、`getCapabilities` 43 次 3.7s、`getState` 只 3 次，`click/type/activate` 合计 <1s。快速层主要省掉**重复发现/重复选应用/重复截图/多余模型回合**；每省一次 `getApp` 约省中位 0.58s，每省一次 `listWindows` 约省均值 0.15s，每省一次截图约省均值 0.34s。不能把 57.6s 全算成可回收收益（含必要的首次选择、读回，且 `getApp` 内部还会触发 `getCapabilities`）。批量工具每个字段的额外 `getState` 成本未知，必须用 Windows 实测扣除。
7. **外部 benchmark 不是普遍提速证明**：`dsh-skydive@0.3.0` 新四类任务内置与插件都只过 3/8；首次输入中位 4.35s→2.55s，但含失败整轮中位 22.86s→30.35s（更慢）；共同通过的两份 TodoMVC 清单 16.10s→6.07s；自然语言组共同严格通过的 3 对逐对耗时中位数反而慢 2.22s；长任务仍有错改相似名称/漏保存报告却答 DONE、调用预算耗尽、审批次数更多等失败。详见下文与 [`BENCHMARK.md`](https://github.com/howtomakeaname/dsh-skydive/blob/main/BENCHMARK.md)。

---

## 1. 工作负载与目标约束

### 1.1 当前挂载事实（只读核对）

- [`packages/bundle/cordis.patch.yml:5-68`](../packages/bundle/cordis.patch.yml)：`preset-computer-use` 的 `id: computer-use`（名字“Skydive 模式”），`plugins` 目前含 `persona`、`tool-pwsh`、`tool-web`、`tool-ask-user`、`tool-guide-annotate`（`dsh-skydive/computer-use/guide`）、`tool-code-agent`（`dsh-skydive/computer-use/code-agent`）等；**没有自有的 GUI 执行工具**，GUI 执行由官方 `ui-cua → cua_run_code` 提供（文件注释与第 63–68 行、第 310–329 行）。
- [`packages/bundle/cordis.patch.yml:317-323`](../packages/bundle/cordis.patch.yml)：打开 `ui-cua`（`enabled:true`、`blockPreview:true`、`blockAnimations:false`），系统输入默认仍由官方 schema 默认 `blockSystemInput:true` 关闭；[`packages/host/tests/official-cua-policy.test.ts:22-39`](../packages/host/tests/official-cua-policy.test.ts) 明确锁定官方 `ui-cua` 与动画行启用、旧 `attachCuaFrame` 不能再接入。
- 官方 `$DSH_NM\dsh-web-app\cua.patch.yml:18-23` 将 `cua-windows` 配为 `agentPreset: ptc`。`dsh-cua/src/tool-registration.ts:123-125`：只有当 `agentPresets.composedPreset(agent.ctx) === config.agentPreset`（即 `ptc`）才挂原始 `cua`；其他预设（含 Skydive 的 `computer-use`）走 `program` 模式，只暴露 `cua_run_code` 并从私有 `PtcToolRegistry` 提供程序内 `tools.cua`。

> 本机 `@deepseek-ai` 根路径记作 `$DSH_NM`：
> `C:\Users\OK bandage\AppData\Local\Programs\DeepSeek Harness\resources\app\dsh\node_modules\@deepseek-ai`

### 1.2 已知慢点如何解释

| 官方调用 | 次数 | 总时长 | 均值/次 | 中位/次 | 含义 |
| --- | ---: | ---: | ---: | ---: | --- |
| `getApp` | 41 | 34.5s | 0.84s | 0.58s | 每次选应用先读能力再选应用（`api.ts:64-70`），并触发应用授权检查；重复最大头 |
| `screenshot` | 27 | 9.2s | 0.34s | 未提供 | 截图贵于一次普通 AX 读且带图像附件；模型可能每步截图而不只读树 |
| `listWindows` | 40 | 6.1s | 0.15s | 未提供 | 每次重新枚举；已有 `win` 对象时多数可省 |
| `listApps` | 20 | 4.1s | 0.20s | 未提供 | 反复发现应用；目标已知或用精确 selector 时不必每次重列 |
| `getCapabilities` | 43 | 3.7s | 0.09s | 未提供 | 除显式查询外，`cua.getApp()` 内部每次都会调用它；与 `getApp` 计数相关 |
| `getState` | 3 | 未提供 | 未知 | 未知 | 树读取次数极少，说明多数“验证”靠截图而非树；也是 MVP 额外回读成本的最大未知量 |
| `click/type/activate` | — | <1s 合计 | 很低 | — | 真正的输入派发不是主要慢点；价值在减少回合与观测，不是加速单个点击 |

**推论**：模型侧 77–87% 是主矛盾（其他同事处理）。工具侧可做的是减少“每个小段代码都重新 `getApp`/`listWindows`、每步截图、每步一个新工具回合”。一个长驻 `app/win` 句柄 + 一次程序内多步执行 + 读回，能同时降低工具调用次数与后续模型回合数；但**额外的 `getState` 回读与树解析成本**会吃掉一部分收益，必须实测。

---

## 2. 外部 dsh-skydive 的 `cua_flow` 架构提炼

以下行号来自 main 快照；链接指向仓库 main 对应文件。

### 2.1 工具注册与 schema

- [`src/plugin.js:10-37, 127-156`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/plugin.js#L10-L37)：Cordis 插件 `name='dsh-skydive'`，`inject=['tools','agents']`；通过 `ctx.tools.register` 注册 **`cua_flow`**，schema 的 `op` 枚举：
  `apply | task | act | observe | watch | windows | apps | status | history | stop`；
  公共字段 `app`、`windowId`、`query`、`includeMenus`、`frame`、`mode: preview|guide|background|drive`、`plan`、`goal`、`until`、`timeoutMs`、`rounds`、`reuseMs`、`screenOnly`、`vision`、`table`，再展开 [`src/workflow.js:5-20`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/workflow.js#L5-L20) 的 `items`（1..6）、`read`、`menu`、`path`、`fields`、`enable`、`disable`、`submit`、`replacements`。`additionalProperties:false`，缺 `mode` 只预览。
- `ctx.inject(['skills'], ...)` 可选注册运行时 skill `cua-flow`（读 `SKILL.md`）；工具 guidance 使用 `order:'TOOL_COMPUTER_USE'`，把操作规则并入 Computer Use 指南（plugin.js:148-156）。[`SKILL.md`](https://github.com/howtomakeaname/dsh-skydive/blob/main/SKILL.md) 教模型先 `status/windows/observe`、已知变化优先一次 `apply`、未知/跨屏一次 `task`、用独立 `until` 核验、失败不要重放整批。
- Agent 作用域状态：`WeakMap` 保存 handles、snapshots、guards、dialogs、renames、history；`active Map` 保证同 Agent 同时只有一个操作；监听 `agent/disposed` 取消、`agent/turn-stopping` 清 guard；`shutdown` 等待在途 promise；每操作 `AbortSignal.any([exec.signal, controller.signal, shutdown.signal, timeout(120000)])`（plugin.js:129-147, 187-204, 232-236）。`history` 保留最近 20 次摘要，不落盘。

### 2.2 声明式 apply → 封闭指令计划

- [`src/workflow.js:76-107`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/workflow.js#L76-L107)：`apply` 不直接执行任意代码；在 Host 编译成与 `act` 相同的封闭动作语言：`menu → find* → fill* → check*/uncheck* → submit`；`items` 编译为多段 dialog 读取/更新计划，要求共享 `path`、`submit`、唯一字段/唯一回执；`replacements` 必须独占且转 `key cmd+a → replace-lines/replace-document → key cmd+s`（macOS 专用）。所有字符串先 `clean()` 拒绝控制字符/空行/成对长度错误，值不能带出换行成为新指令；`items` 上限 6、字段对/列表上限 32、总长 16384 字节级别（workflow.js:22-36, 51-73, 76-106）。
- [`src/commands.js:1-17, 23-173`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/commands.js#L1-L17)：统一语法 `fill LABEL = VALUE / check / uncheck / find / menu / invoke ID / click [ID|x y] / move / hold / drag / scroll / type / paste / paste-json / set / select / key / replace-lines / replace-document / wait / expect / show / activate / done / refresh`。`limits={lines:32,line:4096,total:16384}`；`parsePlan` 全量先校验，tail 只允许 `refresh/done`；dialog `read-field/end-dialog` 仅允许完整静态计划、流式规划器不可用（commands.js:134-170）。指令是有限状态机，不接受任意 JS/脚本注入（`commands.js:23-132`）。
- `formGoal` 仅整句匹配“把 X 改为 Y，然后保存”，`shortcut` 仅整句匹配非常有限的本地短语（滚动/输入/按键/点击/切标签页），不是子串订阅（commands.js:175-194；workflow.js:109-117）。这体现原则：**本地快捷解析只接受无歧义整句，否则走规划。**

### 2.3 执行、回读与停止语义（最值得借鉴的部分）

- [`src/connection.js:3-45`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/connection.js#L3-L45)：`getCapabilities` 检查锁屏/键盘能力；按需 `getApp(selector)`；无 `windowId` 时 `listWindows` 并只选唯一 `isOnScreen` 窗口，否则要求选择；可带 retained `appHandle`；read 合并首读，AX 瞬态错误最多重试 3 次（80/160ms）。`handle` 在 `STALE_APP/APP_ACCESS/UNKNOWN_TOOL/NATIVE_/CONNECTION/SESSION_LOCKED` 等错误后清空（plugin.js:227-230），不盲目复用。
- [`src/surface.js:34-47, 71-92, 120-213`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/surface.js#L34-L47)：对每次观察汇总 `{tree, bounds, snapshotId, focused, secureFocus, incomplete, at, frame}`；frame 由 appHandle/windowId/focusedWindowId/bounds/truncated/unreadable/tree/imageId 的 SHA-256 摘要生成；含安全输入/密码焦点时标记 `secureFocus` 并过滤相应树行；树过大时先去通用容器/元数据再截断到 12000 字；执行始终用完整树，返回摘要才裁剪。
- **每次写后重新读回验证**：[`src/run.js:227-378`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/run.js#L227-L378) 在派发前解析唯一标签/ID（`resolve`），`setValue`/`fill`/check 等在 `postcondition` 下校验实际值/状态；`value-mismatch` 停止后续步骤；点击操作后若 `acted` 则要求 `reobserve`，避免用旧快照继续；`until` 独立回执要求出现在**非 AXTextField/TextArea/ComboBox** 的树上（run.js:19-33, 189-196）。“字段刚填进去的字”不能当保存成功证据。
- **失败即停、不隐式重试输入**：[`src/run.js:350-376`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/run.js#L350-L376) 只有 `response.dispatched===true` 才计入 `stats.dispatched`，写错误直接抛出并带 `(N acknowledged inputs. Inspect before retrying.)`；只读 AX 错误按 `retryRead` 退避重试，timed-out/不确定的输入绝不重放（surface.js:12-23）。错误状态 `stale/reobserve/selection-mismatch/value-mismatch/expectation-failed/repeat-blocked/unverified/no-progress/timeout` 都有恢复指引（docs/reference.md）。`repeat-blocked` 针对同轮同一按钮/同一保存键，防止“为确认再按一次”；不覆盖坐标点击/跨轮。
- **预算与指标**：每操作总上限 120s；`metrics` 含 `calls/reads/reused/unchanged/dispatched/rounds/firstInputMs/observeMs/modelWaitMs/approvalMs/inputMs/totalMs`（run.js:78-85）；`history` 留最近 20 条。`watch` 等待默认 3s、其他默认 800ms，`timeoutMs` 最大 15s，采样 35ms→300ms 退避（run.js:166-171；surface.js:259-270）。
- **显式缓存例外**：`reuseMs` 最大 500ms，仅用于已经选好窗口后单个后台 `find/invoke`；高风险/动态界面应关闭（docs/configuration.md:24-25）。这是非常克制的优化，默认不全局缓存。

### 2.4 流式规划 `task`（模型流 + 逐行 decode）

- [`src/dsh.js:32-43`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/dsh.js#L32-L43)：`planner()` 读取 `ctx.get('llm')`，选 `route ?? agent.model?.current()`；调用 `llm.stream({ provider, model, maxTokens:1024, ...(selected.reasoningEffort && { reasoningEffort:selected.reasoningEffort }), messages:[{role:'user',content:[goal,until,previous,state(+image可选)]}], system, sessionId:agent.session.id, signal })`。注意：**默认复用当前 Agent 的 `reasoningEffort`**；若用户是 max，流式规划器也按当前 effort 生成，且这是主对话之外的额外模型调用。`route` 可指定单独规划模型（docs/configuration.md:27-37），但需要明确配置 provider/model；图像只在 `vision:true` 时加入。
- [`src/stream.js:1-54`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/stream.js#L1-L54)：只消费 `text-delta`、`block-end`、`finish`；遇到 `tool-call-delta` 直接报错（规划器只准出命令）；按 index 记录已流式文本，`block-end.block.text` 必须与累计一致（模型流中改稿则拒绝）；`finish.reason.kind` 必须是 `stop`，否则报错；只有正常结束才把无换行 tail 补提交；空计划报错；总长/单行/数量硬上限；`pending.length > line+1` 拒绝无界缓存。
- [`src/run.js:87-102, 220-270, 380-400`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/run.js#L87-L102)：`planSteps` 用 async generator **一行一行 yield**，每 yield 前累计 `modelWaitMs`，执行完再继续拉下一行，从而慢桌面不会堆积无限输入队列。`task` 先整轮目标授权（`live` 时），每轮 `seen` 检测 frame 重复→`no-progress`；`refresh` 要求下一轮 frame 改变，否则 `no-progress`；命令后 `expect` 不符即 `expectation-failed`；`done` 后做 `until` 核验，不自动确认成功。
- 本地快捷与整句表单不调用模型；`task` 有上限 rounds（默认 3，最多 12），每次操作总上限 120s。

### 2.5 程序环境桥（PTC）与单步优化

- [`src/plugin.js:174-179`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/plugin.js#L174-L179)：在 `run_code` 内调用 `cua_flow`（`exec.parent` 为真且有 `run_code`）时，不执行，而是返回一段初始化代码：`var { connectFlow } = await import(...ptc.js); var flow = connectFlow(() => tools)`。
- [`src/ptc.js:7-87`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/ptc.js#L7-L87)：`connectFlow(getTools, plan)` 每次调用都从当前 `getTools()` 取 `tools.cua`（不缓存旧工具绑定）；`handles`、`snapshot`、`history` 保留在闭包中；`ask_user_question` 不存在时拒绝需确认的动作（`return false`），不绕过审批；内部 120s 超时；`flow.frames()` 是异步生成器，默认 5s/12 帧、上限 15s/60 帧，按需 observe→watch，不保留图像。
- [`src/dsh.js:65-108`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/dsh.js#L65-L108)：`createDriver` 先 `available('cua')`（`ctx.tools.get(name, agent)` 且 `toolStep.declares(entry)`），否则用 `cua_run_code`；通过 `ctx.tools.execute({agent,toolStep,signal,calls:[{type:'tool-call',name:transport,id,arguments:JSON.stringify(args)}]})` 派发，转发 `batch.additionalContexts` 给 `exec.deferContext`，转发 `concluded` 给 `exec.concludeTurn`；`program()` 读取 `value.logs.join('')` 解析 JSON 并检查 `value.outputTruncated`。有 raw `cua` 时直接 `dispatch({method,params})`，否则在 `cua_run_code` 程序内 `await tools.cua(request)` 并 `inspect(JSON.stringify(...))`。它用 `JSON.parse(JSON.stringify(value))` 的 `literal()` 把参数安全嵌入程序（dsh.js:60-63, 98-108）。
- [`src/single.js:8-65`](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/single.js#L8-L65)：单步后台 `find/invoke` 才会把同一引擎搬进 `cua_run_code` 程序执行，减少 Host↔程序往返；需要审批时以 `Host review required` 回到 Host 重新观察/审批（dsh.js:112-143）。`reuseMs` 的快照也必须同 `frame/windowId`、≤500ms，且 `single` 只接受非 incomplete/非 secureFocus/≤12000 字的树。
- **默认截图关闭**：`vision` 缺省 false，`screenOnly` 只用于画布；`surface.js:221-250` 只有 `vision||screenOnly` 才截图；返回树本身同样进入模型历史，隐私风险不能靠关截图消除（docs/reference.md「模式与隐私」）。

### 2.6 Benchmark 的真实收益与 caveats

来源：[`BENCHMARK.md:5-23, 37-42, 44-77`](https://github.com/howtomakeaname/dsh-skydive/blob/main/BENCHMARK.md#L5-L77)、[`bench/scenarios/README.md:7-22`](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/scenarios/README.md#L7-L22)、[`bench/office/fresh.md:5-11, 26-28, 41-58, 66-72`](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/fresh.md#L5-L11)。

- 环境：macOS arm64、Node 22、**DSH 0.3.0-rc.2**、`deepseek-flash`、**关闭推理**、静态虚拟指针、合成数据/隔离应用；不同批次是不同开发版与不同数据，不能混算显著性。
- `dsh-skydive@0.3.0` 新四类任务（TodoMVC/标签页/表格/幻灯片等）：内置 3/8，插件 3/8；首次输入中位 **4.35s→2.55s**；含失败整轮中位 **22.86s→30.35s（更慢）**；共同通过的两份 TodoMVC 清单 `17次/20次 → 4次/5次` 工具调用、中位 **16.10s→6.07s**（两边各做 10 次原生输入）。失败/超限保留在通过率中，快速误报也可能让数字好看（scenarios README:9）。
- 开发版 20 会话办公实测：内置 5/10，SkyDive 9/10，各一次误报完成；共同通过 5 对：首次输入提前 1.73s、整轮节省中位 4.63s（−28.9%）；但两边对账/迁移/审计的 6 个补充会话中，SkyDive 迁移书签超 36 次调用上限而未严格通过（内置 3/3），说明**批量更快不代表更稳或更少调用**。
- 自然语言组 12 会话：整轮中位 24.15→16.07s，外层请求中位 34→17，严格通过 3/6→6/6；但双方严格通过的 3 对整轮中位仅降 2.5%，逐对差中位数是**慢 2.22s（+9.5%）**，样本不足；作者明确“不要用 2.5% 代表典型提速”。提供合并用法提示后（guided）：两组各 3/3，内置 24.92s、SkyDive 9.64s（提示和工具都变了，不能归因单项）。
- 流式固定回放：首动作中位 126.9ms vs 等待整段生成的 407.9ms（仅省约 281ms；使用预设到达时间，不是在线自然语言结果）。在线四个独立贡献拆不开，样本小。
- 长任务：三窗口对照 12/32 vs 25/32；后续复测 1/4、3/4；第 3、4 套 27/32；出现“改完书签没保存报告却答 DONE”“相似名称改错”等；插件相邻输入最长间隔中位更短（16.47s→2.46s），但授权请求中位更多（2→4），人工审批会增加真实等待，测试程序自动授权未计人工。
- 结论：**批量/流式能显著减少工具调用数和部分场景整轮时间，但收益依任务、模型、数据与失败率，必须用本机 Windows + 目标 effort 做配对评测，且把误报/回读失败/超时算失败。**

### 2.7 为什么不能直接移植到 Windows

- 外部 `surface.js` / `run.js` / `controls.js` 的定位、`postcondition`、`dialogClosed` 等大量逻辑直接依赖 macOS AX：`AXCheckBox`、`AXTextField`、`AXRow`、`AXTabButton`、`AXMenuItem`、`cmd` 等（例如 surface.js:5-10, 51-66, 125-141；plugin.js:50-58, 81-87；commands.js:76-86）。
- 外部命令通过 `caps.keyboard.includes('window')` 决定窗口/应用键盘作用域（surface.js:189-200），`drive` 依赖 macOS 前台/系统输入规则；Windows `dsh-cua-windows/src/index.ts:15-27` 是 `appLevelAccessibility:false`、`keyboard:['window']`、`browser:false`，且无应用级 AX。
- 外部 `replace-lines`/`replace-document` 只面向 macOS 纯文本 `AXTextArea` 段落；Windows UIA 的文档模型/控件角色、值属性与可写性不同；`cmd+s` 在 Windows 应 `ctrl`，但后台组合键投递不可靠（dsh-cua-windows README.zh.md:143-145）。
- 外部单步执行把 `single.js` 动态 import 到通用 `run_code` 环境；Skydive 的 `cua_run_code` 是 CUA 私有持久运行时，`import()` 相对解析/策略与跨进程快照时间起点都需要重新处理（single.js:15-22 已为此显式处理 `performance.timeOrigin`）。不能假设同一套程序桥行为。
- 外部 `status/apps/windows` 依赖 macOS `pid`/bundle id 语义（dsh.js 里把数字 PID 作为 app selector）；Windows README 明确：应用 ID 是 provider 返回的不透明 ID、`identity:null`、无 PID 选择；不能用“文档标题”或 PID 猜目标（dsh-cua-windows README.zh.md:37-43）。

---

## 3. 本机官方 DSH 0.3.0-rc.2 API 可复用点（带文件/行号）

### 3.1 官方 CUA 对象 API（真实签名）

来源：`$DSH_NM\dsh-cua\src\types.ts:122-133, 150-195, 200-295, 302-354, 356-411`，`src\api.ts:44-72, 77-266`；中文文档 `dsh-cua\README.zh.md:34-64`。

```ts
// CuaApi（全局 cua）
cua.getCapabilities(): Promise<CuaCapabilities>
cua.listApps(): Promise<CuaAppInfo[]>
cua.findApps(query: string | null): Promise<CuaAppInfo[]>
cua.getState(): Promise<{ apps: CuaAppInfo[]; browsers: [] }>
cua.getApp(selector: string): Promise<CuaApp>

// CuaApp / CuaSurface
app.launch(): Promise<CuaActionResult>
app.activate(): Promise<CuaActionResult>
app.getWindows(): Promise<CuaWindowInfo[]>
app.getWindow(windowId: string): Promise<CuaWindow>
app.getAccessibilityTree(options?: { includeMenus?: boolean; details?: boolean; showDiff?: boolean; maxElements?: number; maxDepth?: number }): Promise<string>
app.show(): Promise<CuaShowResult>
app.listActions(elementId); app.getActionSchema(action); app.performAction(elementId, action, argument?)
app.invoke(elementId); app.setValue(elementId, value); app.selectText(elementId, text, options?)
app.typeText(text); app.paste(text, options?); app.pressKey(key, modifiers?, options?); app.sendKeyEvent(key, 'down'|'up', options?)

// CuaWindow extends CuaSurface，另有
win.windowId: string
win.getScreenshot(): Promise<{ attachmentId; path; width; height }>
win.mouseMove(target, options?); win.click(target, options?); win.toggleMouse(button, direction, options?)
win.drag(from, to, options?); win.scroll({ x, y, deltaLinesX, deltaLinesY, relative? })
```

- **每次 `cua.getApp()` 内部先 `getCapabilities()` 再 `getApp()`**（`api.ts:64-70`），因此频繁调用本身就是双倍固定开销；`getApp` 获取应用授权，必要时按平台启动未运行应用，不读 AX 树也不激活（README.zh.md:42）。`getWindow()` 纯校验/返回对象，不发原生请求（types.ts:373-379；api.ts:258-262）。
- **快照生命周期**：`createCuaApi` 内部 `observed` Map（`api.ts:80-84`）按 `appHandle` 保存最近一次成功读的 `{snapshotId, windowId}`；每次 `getAccessibilityTree()` 会先删除旧快照（`api.ts:111-125`），所以旧元素 ID 不能跨新读使用；读同一应用的任意窗口会替换该 appHandle 当前快照（README.zh.md:225）。**因此批量执行必须每次写后重新读并按语义重新定位，不能缓存旧 elementId 连续写。**
- **Windows 平台能力**（`$DSH_NM\dsh-cua-windows\src\index.ts:15-27`）：
  `platform:'windows'`, `appLevelAccessibility:false`, `keyboard:['window']`, `systemInput:true`, `browser:false`, `coordinateSpace:'screenshot-pixels'`；支持的方法列表含 `getCapabilities/listApps/findApps/getApp/launchApp/activate/show/listWindows/getState/listActions/getActionSchema/performAction/invoke/mouseMove/toggleMouse/click/setValue/selectText/typeText/paste/pressKey/sendKeyEvent/scroll/drag/screenshot`，**没有 `app.getAccessibilityTree`/`app.typeText` 等 app 级路径**（`api.ts:241-250` 在 `appLevelAccessibility:false` 时抛错，`keyboard` 仅 window 时 `app.typeText` 抛错）。
- 驱动配置：`requireSystemInputApproval` 默认 true（`dsh-cua/src/config.ts:42-72`）；`maxElements` 默认 2000、`maxDepth` 默认 25；Windows provider 覆盖 `timeoutMs` 默认 60s、`screenshotTimeoutMs` 60s、`axTimeoutMs` 60s（`dsh-cua-windows/src/index.ts:49-67`）；PTC 私有运行时默认 `timeoutMs:120000`（`dsh-ptc-runtime-node/README.zh.md:40,56`）。`getCapabilities` 的 `methods/keyboard/systemInput/sessionLocked` 是运行时值，不要只看静态配置（`dsh-cua/README.zh.md:156,158`）。

### 3.2 `cua_run_code` 持久环境与方案 B 可行性

- `dsh-cua/README.zh.md:34,40`：`cua_run_code` 为每个 agent 在**独立持久 Node 环境**中按 scoped REPL 运行 TypeScript；程序开始前已有全局 `cua`；`tools` 中只有 `cua`；顶层 `await`、`inspect`；运行时重启自动重建 `cua`，但其他变量与已选应用对象需重建；不要覆盖 `cua`。
- 官方 `tool-registration.ts:148-201`：运行时固定 `executionMode:'persistent-in-memory', scriptPersistence:false`；`registerEnvironmentInitializer` 在每个新环境初始化 `globalThis.cua = (await import('../bridge.js')).connectCua(() => tools.cua)`；`PtcToolRegistry` 绑定私有 `tool`（名字 `cua`，即程序里的 `tools.cua`）。因此 `connectCua(() => tools.cua)` 的桥只对官方 init 生效；**没有公开给第三方插件额外追加 environment initializer 的接口**。`ctx.cuaPrograms` 接口仅 `release(agent)`、`releaseInputs(agent)`、`screenshotRequestTarget(image)`（`tool-registration.ts:22-51`），不能注册自己的 prelude/句柄。
- `dsh-ptc-runtime-node/README.zh.md:116,122,124,126,250`：REPL 模式每个存活 Agent 保留独立进程，跨 `run_code` 调用/轮次保留顶层变量、函数、导入模块；保留的函数和工具方法引用当前执行绑定；`replScoped` 默认 true，每次调用拿到之前顶层绑定拷贝，可用 `var`/函数声明重声明，`let/const/class` 重声明受限；缺失变量普通 ReferenceError；**内存不落盘，重启/Agent销毁/提供方卸载/协议失败/进程退出即清空**，恢复 Session/派生 Agent 从空内存开始。
- **结论（方案 B 可行性）**：用官方 `cua` 直接在 `cua_run_code` 里 `var app/win` 保留句柄，或粘贴一次自包含 `var sky = ...` helper，在技术上可行（前提是该 Agent 的 `cua_run_code` 运行时未重启、没换 preset/工作区触发回收）。没有官方“全局注入 prelude”的扩展点；只能靠模型顶层代码、skill 文本或工具初始化。若 helper 从旧的 `tools`/`cua` 拷贝闭包引用，要注意使用当前绑定（官方保留函数会取当前执行绑定，但外部 `ptc.js` 仍坚持每次 `getTools()` 现取；最稳妥是 helper 只通过 `globalThis.cua` 或每次传入的当前 dispatcher 调用）。

### 3.3 Host 侧如何拿到当前会话的 CUA？

- **不是 `inject:['cua']`，也不是 `ctx.get('cua')`。** 官方 Cordis 声明里只有：
  - `cuaAccess: CuaAccess`（`dsh-cua/src/access.ts:56-64`），方法/职责是权限、设置与配置（`systemInputConfiguration/setSystemInputBlocked`、`previewAvailable/animationsAvailable`、`ptcConfiguration/enablePersistentPtc`、应用审批状态/图标等）；`CuaAccess` 构造器只接收 `policy/control/permissionParameters` 用于权限管理，不是可调用的 `invoke/setValue` 对象。
  - `cuaPrograms`（`tool-registration.ts:53-58`）：作用域内 `release/releaseInputs/screenshotRequestTarget`。
  - `cuaInputPreference/cuaPreviewPreference/cuaAnimationPreference/cuaCompanionLauncher`（`dsh-cua/src/index.ts:567-599`）：偏好/辅助启动，不是桌面操作。
  - 原始 `cua` 工具 `ToolDefinition` 是闭包局部变量（`dsh-cua/src/index.ts:497-563`），经 `installCuaTools` 仅注册到满足 `config.agentPreset` 的 Agent scope（`tool-registration.ts:123-141`）。**host 不能从 `ctx` 取到某个会话的 `CuaApp/CuaWindow` 对象，除非该 Agent 当前被声明提供原始 `cua` 工具并经公开 `tools.execute/get` 使用。**
- **外部插件 precedent**：`dsh.js:65-75` 用 `ctx.tools.get('cua', agent)`（并有 `exec.toolStep.declares(entry)` 检查）判断原始工具是否对当前模型步骤可见，否则用 `cua_run_code`；`dsh.js:77-89` 用 `ctx.tools.execute` 派发官方工具调用；`plugin.js:174-179` 识别 `exec.parent` 的嵌套 `run_code` 调用。这说明在 Third-party 插件里通过官方工具门面委派是官方允许的路径。
- **公开 Tools 机制**（`$DSH_NM\dsh-tools\src\contracts.ts:56-70, 249-280, 311-330, 342-367`；`src\index.ts:536-575`；`src\registry.ts:51-95`）：
  - `ToolDefinition.execute(args, exec)`，`exec.agent`、`exec.toolStep`、`exec.signal` 可用；`exec.deferContext(message)` 把嵌套上下文附到外层结果后；`exec.concludeTurn()` 转发嵌套终态标记。
  - `ctx.tools.get(name, agent)` 返回对当前 Agent root 可见/声明的工具；`ctx.tools.execute({ agent, toolStep, signal, calls })` 返回 `{results, additionalContexts, concluded}`，每项 `results[i].result` 为 `{isError:false,value,content,...}` 或 `{isError:true,error:{message,info?},content,...}`。
  - `ctx.tools.execute` **不传 `parent` 时是“模型直接调用”语义**，会走工具策略/pre-execute（若在 model step 中 `toolStep.declares` 判定；不在声明内会 `UNKNOWN_TOOL`）；传 `parent` 是程序内嵌套调用语义。`cua_run_code` 是普通可见工具，因此 Host 工具里调用它必须提供 `agent/toolStep/signal`，并最好用 `toolStep.declares(entry)` 确认当前步骤确实声明了它。外部 `dsh.js:77-89` 的写法可照用。**不要为了省事直接 import 官方内部模块/创建 native client，更不要回退到旧 `packages/computer-use` vendor backend。**
- **Skydive 当前预设路径**：官方 `ui-cua → cua_run_code`；`cua` 原始工具不在 Skydive `computer-use`（因为 provider `agentPreset:'ptc'`），因此 `sky_batch` 的 Host 只实现 `cua_run_code` transport；若未来某个 preset 也提供 raw `cua`，应为该分支单测并保持 `toolStep.declares` 约束，而不是默认假设有 raw。

### 3.4 权限、审批、日志与清理必须沿用官方

- **应用授权**：`dsh-cua/src/index.ts:457-471` 在 `getApp` 成功回包里 `access.select(...)`（内部请求 User Questions 授权）；所有带 `appHandle` 的调用都经 `access.run(...)`（index.ts:545-547）；授权在 launch、观察、截图、输入前；拒绝/撤销会关闭相应连接（README.zh.md:54）。`sky_batch` 只调用官方 `getCapabilities/getApp/getWindows/getState/setValue/invoke`，因此无需也不可自建授权。
- **系统输入**：`dsh-cua/src/index.ts:259-266, 493-541` + `dsh-cua/README.zh.md:81,115`：`ui-cua.blockSystemInput` 默认隐藏/拒绝 `useSystemInput:true`，启用后由 `SystemInputControl` 单独会话授权（`requireSystemInputApproval` 默认 true）；`sky_batch` v0 **永远不发送 `useSystemInput:true`**，也不提供该参数。Windows 的 `typeText/paste/scroll` 本身走系统输入策略与 quiet gap（见 3.5），v0 连这些也不调用。
- **工具策略/审批**：外层 `sky_batch` 与嵌套的 `cua_run_code` 都走官方 tools pipeline；`cua_run_code` 程序里的每次 `tools.cua` 是官方私有绑定并保留嵌套策略检查、guard、日志、取消和截图交付（README.zh.md:150）。所以不要设置 `exec.parent`、不要伪造 `toolStep`、不要绕过 `ctx.tools.execute`。
- **取消与清理**：把 `exec.signal` 传给内层 `ctx.tools.execute`；PTC 运行时超时默认 120s，`cua` provider 持有每个 Agent 原生连接，取消/异常时清理 held inputs（README.zh.md:122-124, 146-150）。工具自身不要吞取消后继续派发。
- **旧 vendor**：当前 `packages/computer-use/src/index.ts` 仍导出旧 GUI 插件与 backend 源码，但 bundle 当前只挂 `guide`/`code-agent`（`packages/bundle/cordis.patch.yml:63-68`），`ui-cua` 提供官方路径；`sky_batch` 绝不能调用 `packages/computer-use/src/backend.ts` / `windows.ts` / 旧 desktop helper 做真实输入。

### 3.5 Windows UIA 输出格式与输入限制

**输出/读取：**
- `window.getAccessibilityTree(options)` 是**窗口级**（Windows `appLevelAccessibility:false`）；返回**字符串树**而非结构化对象（`api.ts:111-125`）；原始 `tools.cua` 的 `getState` 返回 `{appHandle, windowId, focusedWindowId?, snapshotId, tree, windows, truncated, hasUnreadableElements?}`（`dsh-cua/src/protocol.ts:158-164`），对象 façade 只暴露 `tree` 字符串。若批量引擎需要 snapshotId/完整元数据，走程序内官方 `tools.cua({method:'getState',params:{appHandle,windowId,maxElements,maxDepth}})`。
- 读取限制：Windows 默认 `maxElements=2000,maxDepth=25`，单次可设 `maxElements 1..10000,maxDepth 1..100`（README.zh.md:30；guidance.ts:14）。根消失才 `STALE_SNAPSHOT`；读取中消失的子项显示无 ID 的 `[One child could not be read.]`，不能继续枚举的子项列表以 `[Child list incomplete.]` 结尾并置 `hasUnreadableElements:true`（README.zh.md:57）。`truncated`/`hasUnreadableElements` 时不可假定树完整，执行器必须 `TREE_INCOMPLETE` 并回退。
- 元素 ID 是 **UIA RuntimeId 的斜杠数字串**（如 `"12/345/6"`），不透明，只在当前 snapshot 内有效；不要跨新读复用；`invoke` 等元素操作带 `snapshotId` + `elementId`（`protocol.ts:27,70-88`；guidance.ts:14-15）。Windows 节点可能有 `disabled`、`focused`、`selected=...`、`expanded=...`、`valueWritable=...`、`selectionWritable=...`、`= "value"`、`placeholder=...`、`helpText=...`、`automationId=...`、`patterns=[...]`、`bounds=[...]` 等标记。公开文档并未把整行语法作为稳定 ABI；只读检查 `...\dsh-cua-windows\native\bin\win-x64\CuaProtocol.dll` 的字符串表可见上述格式 token 与 `- `/`] `，但**实际行顺序/引号/ControlType 名称必须以 Windows 采样校准**。外部 `surface.js` 的 `AXButton` 等正则不能直接复用。
- `showDiff:true` 可在连续读时返回 UIA 变化通知（首读/取消后/换窗口/换选项/截断/有不可读元素时回完整树）；差异可能漏报或只报容器，且文本不是完整树，**执行器定位必须用完整树**（README.zh.md:58）。`details:true` 会附带 identifier、全局原生 bounds、完整 action 名；`includeMenus:true` 才展开菜单栏命令内容（默认折叠，可能含最近文档名，注意隐私）。`getActionSchema(action)` 可查 `performAction` 参数 schema；`listActions` 返回 `Pattern.Action` 名如 `Invoke.Invoke`/`Toggle.Toggle`（guidance.ts:15,19）。

**输入限制（直接影响是否把动作放进快速层）：**

来源：`dsh-cua-windows/README.zh.md:85-101, 143-154`；`src/guidance.ts:7-28, 48-67`；`src/index.ts:15-27`。

- 后台键盘/鼠标用 `PostMessage`：**键盘不支持 UWP**（无法 `AttachThreadInput`）；修饰键/多键组合可能不可靠；**鼠标不支持启用 mouse-in-pointer 的 UWP/WPF/WinUI**（Chromium 系已知可用）。因此“通用后台 `click`/`type`/`key` 批量”在 Windows 覆盖面不够，MVP 不做；调用方需要时回退官方 `cua_run_code`，由官方指引决定是否 `activate`/`useSystemInput`。
- `typeText`、`paste`、`scroll` 在 Windows **始终发送系统输入**，使用 `useSystemInput` 输入空隙策略；`scroll` 没有窗口消息路径且不单独申请系统输入授权（README.zh.md:85,144）。`typeText` 逐 UTF-16 code unit，可能不支持代理对/组合字符；`paste` 会覆盖系统剪贴板且不恢复（guidance.ts:17-18）。`useSystemInput:true` 要求目标窗口位于前台，系统输入授权受 provider/会话控制；`drag` 只检查起点最上层窗口，遮挡时可能把内容拖到别处（README.zh.md:146）。`activate` 可能被 Windows 拒绝前台，需用户手动聚焦。
- 输入空隙：`activate` 默认 `quietForMs:1000,maxWaitMs:4000,events:keyboard`；`useSystemInput` 默认 `quietForMs:500,maxWaitMs:1000,events:all`；`show` 默认 off；失败码 `USER_ACTIVE`、`DESKTOP_QUEUE_TIMEOUT`、`INPUT_GAP_TIMEOUT` 都在动作有副作用前返回（README.zh.md:85-87）。这些等待可能解释部分 `activate` 耗时；`sky_batch` v0 不调用 activate，但官方 `getApp`/应用启动仍可能受其影响。
- 应用发现：`listApps()` 聚合当前 Windows 会话中可见顶层窗口的应用；`findApps(query)` 搜 StartApps 安装目录并补全运行状态，目录可能不完整；Windows 记录 `identity:null`、无 PID；`getApp` 只接受精确返回 ID 或绝对 `.exe` 路径，不按显示名猜测；应用 ID 仅在完全相等时合并（README.zh.md:37-43）。`listWindows()` 可能包含已接纳隐藏窗口，筛选 `isOnScreen`；窗口关闭/连接丢后旧句柄不能复用；`app.activate()` 可能被拒绝。

### 3.6 当前模型流 API（方案 C 的可用地基）

- `ctx.get('llm')` 是 `LlmRuntime`（`dsh-llm/src/index.ts:333-...`；外部 dsh.js:34 也这样取）；`LlmRuntime.stream(options: GenerateOptions): AsyncIterable<StreamChunk>`（`dsh-llm/src/index.ts:1154-1167`）。
- `GenerateOptions`（`dsh-llm/src/types.ts:564-605`）：`provider, model, reasoningEffort?, messages, system?, tools?, maxTokens?, temperature?, stop?, signal?, sessionId?, purpose?`。`StreamChunk`（types.ts:496-508）包括 `block-start`, `text-delta`, `reasoning-delta`, `tool-call-delta`, `block-end`, `usage`, `finish`；`finish.reason.kind` 为 `stop|tool-calls|max-tokens|aborted|error`（types.ts:159-172）。`LlmRuntime.stream` 只做 adapter 分发/归一化终止 chunk，不替调用方做工具/审批/会话日志（外部 `dsh.js:40-42` 直接用 `llm.stream` 做一次 one-shot 辅助请求）。
- 当前 Agent 模型：`exec.agent.model.current()`（`AgentModel.current()`，`dsh-agent/src/model-selection.ts:99-111`）返回 `{provider, model, reasoningEffort?}`；可配置单独 planner route（外部 `docs/configuration.md:27-37`）。Context route 的模型当前可能没记录/未配置时 `current()` 可为 undefined，需要显式 route 或报错（外部 dsh.js:36）。`reasoning-delta` 不进入文本命令流；若 effort=max，规划调用也会先产生推理 token，可能吃掉 `maxTokens:1024` 预算并增加时延，需实测。

---

## 4. 三个方案评估

### 方案 A（推荐详评）：Host 侧声明式 `sky_batch` + 官方 `cua_run_code` 程序内执行

**可行性结论：可行，且是唯一不依赖模型自守纪律、又能保留官方权限的持久快速层。** 需要新增 Skydive 自有工具与 Windows 树解析适配器，工程量中等；v0 控制范围到“已知标签表单 `apply`”后可控。

#### 4.1 架构与调用链

```text
模型调用 sky_batch({op:"apply", app, windowId?, mode:"run", fields, submit, until, read?})
        │  (preset-computer-use 的 Cordis 插件注册的工具)
        ▼
sky_batch.execute(args, exec)                         [Host 进程]
  ├─ compileApply(args) 纯校验/白名单（PoC core.mjs 同构）
  ├─ ctx.tools.get('cua_run_code', exec.agent) + toolStep.declares 可见性检查
  └─ ctx.tools.execute({agent:exec.agent, toolStep:exec.toolStep, signal:exec.signal,
                        calls:[{type:'tool-call', name:'cua_run_code', id, arguments:{code, description}}]})
        ▼  (官方 tools pipeline；不传 parent；继承策略/审批/日志/取消)
  cua_run_code 持久 PTC 环境（该 Agent 私有，默认 persistent-in-memory）
    └─ 程序：runSkyBatch(JSON.parse(字面量参数), op => tools.cua(op), inspect)
         ├─ tools.cua getCapabilities  → sessionLocked === false 才继续
         ├─ tools.cua getApp(app)     → 官方应用授权/可能启动；得到 appHandle
         ├─ 无 windowId：tools.cua listWindows → 唯一 isOnScreen 窗口；否则 needs_window
         ├─ tools.cua getState(窗口级，完整树) → 解析 Windows UIA 行 → 规范化 elements
         ├─ 纯状态机：setValue → 新 getState 回读 → invoke → 新 getState → 独立回执轮询
         └─ inspect(JSON.stringify(receipt)) → Host 解析 value.logs.join('') → 返回给模型
```

关键点：

1. **每次原生调用仍是官方 `tools.cua`**：走官方 CUA `tool` 的 `parseRequest`/`execute`，含 `getApp` 应用授权、`access.run`、输入空隙、工具策略与嵌套保护。Host 不新建原生连接，不调用旧 backend。
2. **不在 Host 持有一个长期 `CuaApp` 对象**：`cua` 对象只存在于 `cua_run_code` 程序环境。`sky_batch` 的单个 `cua_run_code` 程序会创建一次 `appHandle` 并在一批步骤中复用；跨多个 `sky_batch` 调用想省 `getApp` 可后续在程序环境放短期缓存，但 v0 不做（降低越权/撤销后旧句柄风险，且外部 benchmark 显示复杂层更易出错）。
3. **一次程序内完成“读→写→读回→提交→回执”**：把重复的 `getCapabilities/getApp/listWindows` 降到每次批处理一次；不依赖中间模型回合；`until` 轮询在程序内完成（50ms→300ms 退避，最多 3s）。
4. **为什么一个 `cua_run_code` 程序而不是 Host 多次 `tools.execute(cua...)`**：Skydive preset 无 raw `cua`，若 Host 每步调一次 `cua_run_code` 又会重复进程序并失去同一 `appHandle/snapshot` 连续性；一个程序内顺序等待、读取、校验最简单，也自然使用 `cua_run_code` 的 120s 持久环境与官方嵌套 tools.cua。
5. **失败返回结构化 receipt，不自动重试任何写操作**：读 `getState` 也不重试（v0 先严格；后续可仅对明确的瞬态只读错误重试）。任何不确定均要求模型回到官方 `cua_run_code` 重新观察或走人工。
6. **树解析必须独立校准**：`sky_batch` 先调用 `getState` 取 `truncated/hasUnreadableElements`；任一为真 → `TREE_INCOMPLETE`，不执行。解析器只识别经真实 Windows 样本锁定的行格式；**含方括号 ID 但不符合语法的行必须整体拒绝 `TREE_PARSE_UNSUPPORTED`**（不能跳过未知行后按残缺名字误判唯一）。不要复用外部 macOS `AX*` 正则。可先拿记事本/Chrome/WPF 三类样例做 fixture，确认 UIA 角色、名称引号转义、`value`、`disabled`、焦点等。
7. **v0 的 `setValue`/`invoke` 选择理由**：Windows UIA 原生支持 ValuePattern/InvokePattern，经官方 `tools.cua` 的 `setValue`/`invoke` 走元素语义动作，不需前台/不移动指针，最小化后台输入限制；但 `setValue` 对某些自定义控件可能不支持或只改显示值不触发应用状态，故**写后新读回读值必须相等**，否则停；`submit` 的 `invoke` 也不假设成功，需发送后新读回执。不支持这些语义的窗口统一走官方 `cua_run_code`。

#### 4.2 建议的 Host 文件与挂钩（只设计，不在本轮修改）

| 位置 | 变更建议 | 作用 |
| --- | --- | --- |
| `packages/computer-use/src/sky-batch.ts` | 新工具入口：Cordis `name='tool-sky-batch'`, `inject=['tools']`，`defineTool` 注册 `sky_batch`；参数校验、可见性检查、`ctx.tools.execute(cua_run_code)`、结果 JSON 解析、错误码归一 | Host 薄层；参考 [`packages/computer-use/src/guide.ts:210-247`](../packages/computer-use/src/guide.ts) / [`guide-plugin.ts:12-22`](../packages/computer-use/src/guide-plugin.ts) 的 `ctx.tools.register(defineTool(...))` 方式 |
| `packages/computer-use/src/sky-batch-core.ts`（建议） | 将 `scratch/flow-poc/core.mjs` 纯逻辑移植为 TS，无 Cordis/Node/桌面依赖；供 Host 与程序内共用/分别打包 | 单测覆盖；避免 Host/程序逻辑漂移 |
| `packages/computer-use/src/sky-batch-program.ts`（或 `.js` 文本资产） | 自包含 `cua_run_code` 程序源码：官方 `tools.cua` 适配 + 校准后的 `parseWindowsTree` + 纯 core + `inspect(JSON.stringify(receipt))`；由 Host 用 JSON 字面量注入参数，绝不拼接原始字符串成代码 | 真实在 PTC 环境内运行；由 CUA 官方运行时管理生命周期 |
| `packages/computer-use/package.json`、`packages/computer-use/tsdown.config.ts` | 增加 `./sky-batch` 导出与构建 entry（例：`'sky-batch': 'src/sky-batch.ts'`） | 让 bundle 能解析子路径；`assemble.mjs` 会自动复制整个 `packages/computer-use/lib` |
| `packages/bundle/package.json` | 增加 `"./computer-use/sky-batch"` 导出（指向 `./dist/computer-use/sky-batch.js`） | 安装后 profile 根需能解析 `dsh-skydive/computer-use/sky-batch` |
| `packages/bundle/cordis.patch.yml`（仅设计） | 在 `preset-computer-use.plugins` 列表中加一行（放在 `tool-guide-annotate` 附近）：<br>`- id: tool-sky-batch`<br>&nbsp;&nbsp;`name: 'dsh-skydive/computer-use/sky-batch'`<br>&nbsp;&nbsp;`config:`<br>&nbsp;&nbsp;&nbsp;&nbsp;`enabled: false  # 金丝雀默认关；通过门后改 true` | 只在 Skydive 模式可见；绝不挂 app 级或 desktop 预设。**host 同事正在编辑该文件，本轮未动。** |
| `packages/bundle/tests/install.test.mjs` | 更新 `ownNames()` 断言列表（当前 38–47 行是精确数组）并加 `dist/computer-use/sky-batch.js` 存在性检查 | 否则新增 bundle 导出会使安装测试失败 |
| `packages/computer-use/tests/sky-batch.test.ts`（新增） | 纯编译/计划/回执单测（移植 PoC 22 例）+ 假 `ctx.tools` 验证仅调用 `cua_run_code`、`toolStep.declares`、错误映射、超时/取消 | 不依赖真实桌面；真实桌面验证另走手动/集成门 |

> 也可把入口放到 `packages/host/src` 的新导出；但该包在 bundle 中 app-level 挂载（`skydive-host`），工具应只在 preset 内注册，放 `packages/computer-use` 与现有 `guide`/`code-agent` 一致、改动面更小。

#### 4.3 关键 Host 伪代码（可直接按此实现）

```ts
// packages/computer-use/src/sky-batch.ts（设计稿，不是本轮已改代码）
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { compileApply } from './sky-batch-core.ts'
import { PROGRAM_RUNNER } from './sky-batch-program.ts' // 自包含 function/字符串；见下

export const name = 'tool-sky-batch'
export const inject = ['tools']
export function apply(ctx: Context, config: { enabled?: boolean } = {}): void {
  if (config.enabled !== true) return // 金丝雀默认关；只注册在 preset scope
  ctx.tools.register(defineTool({
    name: 'sky_batch',
    description: 'Skydive fast path for a known-label form in ONE window using official CUA. Preview by default; set mode="run" only for an already authorized edit. Writes fields with setValue, reads each back, optionally invokes one exact submit label, then polls until outside editable controls. No system input, no coordinates, no screenshots. On any failure stop; never replay; fall back to cua_run_code.',
    parameters: {
      op: { type: 'string', const: 'apply', required: true, description: 'Only apply in v0.' },
      app: { type: 'string', required: true, description: 'Exact app selector from the user or official CUA discovery.' },
      windowId: { type: 'string', description: 'Exact windowId from official CUA when multiple windows; omit for sole on-screen window.' },
      mode: { type: 'string', enum: ['preview', 'run'], description: 'Omit for preview. run needed for any input.' },
      fields: { type: 'array', required: true, description: '1..8 exact [label, one-line value] pairs.' },
      submit: { type: 'string', description: 'Optional exact button label invoked once after changed fields verify.' },
      until: { type: 'string', description: 'Optional independent short receipt, absent at start and outside editable controls.' },
      read: { type: 'array', description: '0..8 exact field labels to return after completion.' },
      query: { type: 'string', description: 'Optional 1..8 literal terms separated by | to filter final tree evidence.' },
      maxElements: { type: 'integer', description: '100..4000; default 2000.' },
      maxDepth: { type: 'integer', description: '1..48; default 25.' },
    },
    output: { schema: { /* receipt schema，见 5.3 */ }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(rawArgs, exec) {
      if (!exec.agent) throw new Error('sky_batch requires a local DSH agent')
      const plan = compileApply(rawArgs) // 抛错先用 defineTool 校验的通用错误；或返回 error receipt
      const entry = ctx.tools.get('cua_run_code', exec.agent)
      if (!entry || (exec.toolStep && !exec.toolStep.declares(entry))) {
        return failReceipt('CUA_UNAVAILABLE', 'Official cua_run_code is not available in this model step')
      }
      // cua_run_code 的 scoped REPL 支持顶层 await；不要把 async IIFE 当最后表达式（Promise 不会被等待）。
      // 参考外部 dsh.js:122-124 的 `{ const ...; inspect(JSON.stringify(await ...)); }` 写法。
      const code =
        '{ const run = (' + PROGRAM_RUNNER + '); ' +
        'const out = await run(JSON.parse(' + JSON.stringify(JSON.stringify(plan)) + '), req => tools.cua(req), inspect); ' +
        'inspect(JSON.stringify(out)); }'
      const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(35_000)])
      let batch
      try {
        batch = await ctx.tools.execute({
          agent: exec.agent, toolStep: exec.toolStep, signal,
          calls: [{ type: 'tool-call', name: 'cua_run_code', id: 'sky-' + randomUUID(),
            arguments: JSON.stringify({ code, description: 'Skydive sky_batch (official CUA)' }) }],
        })
      } catch (error) {
        // ToolRegistryUnavailable / UNKNOWN_TOOL / runtime start failure 等
        return failReceipt(classifyHostError(error), String(error))
      }
      for (const context of batch.additionalContexts) exec.deferContext(context)
      if (batch.concluded) exec.concludeTurn()
      const item = batch.results[0]?.result
      if (!item || item.isError) return failReceipt(classifyOfficialError(item?.error), item?.error?.message ?? 'cua_run_code failed')
      const value = item.value as { logs?: unknown; outputTruncated?: unknown }
      if (value?.outputTruncated === true) return failReceipt('OUTPUT_TRUNCATED', 'cua_run_code output was truncated')
      try {
        return JSON.parse(Array.isArray(value?.logs) ? value.logs.join('') : '')
      } catch {
        return failReceipt('PROGRAM_PROTOCOL_ERROR', 'sky_batch program did not return a JSON receipt')
      }
    },
  }))
}
```

注意：`defineTool` 的 `parameters` 形态当前仓库已有先例（`packages/computer-use/src/guide.ts:210-247`），但能否表达 tuple/const 等 JSON Schema 细节需以本机 `dsh-tools` 的 `defineTool` 校验为准；**PoC 的 `compileApply()` 是规范校验器**，工具 schema 只需描述给模型，不能替代运行时校验。`failReceipt` 应返回与成功 receipt 同形的失败对象（`ok:false,status:'unavailable'|'stopped',...`），不要用裸字符串丢失 `dispatched`/`metrics`。

#### 4.4 程序内官方适配器伪代码（真实执行边界）

```js
// 在 cua_run_code 的持久 PTC 环境里运行；只通过官方 tools.cua 调用，不 import 内部模块。
async function runSkyBatch(args, call, emit) {
  const receipt = { ok: false, planVersion: 1, mode: args.mode, target: null, completed: [],
    metrics: { reads: 0, dispatched: 0, setValues: 0, invokes: 0, polls: 0, waits: 0, durationMs: 0 } }
  const caps = await call({ method: 'getCapabilities', params: {} })
  if (caps.sessionLocked !== false) return stop(receipt, 'SESSION_LOCKED', 'Desktop is locked or cannot be verified')
  let app
  try { app = await call({ method: 'getApp', params: { selector: args.app } }) }
  catch (e) { return stop(receipt, classifyCuaError(e), String(e?.message ?? e)) }
  const appHandle = app.appHandle
  let windowId = args.windowId
  if (windowId === undefined) {
    const wins = await call({ method: 'listWindows', params: { appHandle } })
    const visible = wins.filter(w => w.isOnScreen)
    if (visible.length !== 1) return needsWindow(receipt, wins) // 0 个或多个都返回安全列表；绝不猜
    windowId = visible[0].windowId
  }
  let currentSnapshotId
  let lastView
  async function snapshot() {
    const state = await call({ method: 'getState', params: {
      appHandle, windowId, maxElements: args.limits.maxElements, maxDepth: args.limits.maxDepth,
    }})
    if (state.truncated || state.hasUnreadableElements) throw new FlowError('TREE_INCOMPLETE', 'Tree is truncated or unreadable')
    currentSnapshotId = state.snapshotId
    const elements = parseWindowsTree(state.tree) // 必须按真实 Windows 样本校准；未知带 ID 行整体拒绝
    lastView = { target: { app: app.name ?? args.app, windowId }, elements, lines: state.tree.split('\n') }
    return lastView
  }
  const adapter = {
    snapshot,
    async setValue(element, value) {
      const r = await call({ method: 'setValue', params: {
        appHandle, windowId, snapshotId: currentSnapshotId, elementId: element.id, value,
      }})
      return { dispatched: r?.dispatched === true }
    },
    async invoke(element) {
      const r = await call({ method: 'invoke', params: {
        appHandle, windowId, snapshotId: currentSnapshotId, elementId: element.id,
      }})
      return { dispatched: r?.dispatched === true }
    },
  }
  // runCompiled 为 PoC core.mjs 的真实移植；emit 由外层捕获 inspect 输出。
  const out = await runCompiled(args, adapter, { receiptTimeoutMs: 3000, budgetMs: 28000 })
  return { ...out, target: out.target ?? { app: app.name ?? args.app, windowId } }
}
```

- `runCompiled` 应内嵌或由同一自包含程序资产提供，不能依赖 `cua_run_code` 环境能 import 仓库内 TS 文件（动态 import 路径按该环境 cwd/策略解析也是额外不稳定点）。把纯逻辑源码作为字符串/函数 序列化注入，并给 `tools.cua` 调用传 JSON 字面量（参考外部 `dsh.js:60-63` 的 `literal()`），参数绝不做源码字符串拼接。
- `setValue`/`invoke` 的 `snapshotId` 必须来自**最近一次成功的 `snapshot()`**；每次 `setValue` 后 core 必调 `snapshot()` 再定位下一目标（PoC 测试已覆盖：适配器每次改变不透明 ID，engine 仍按唯一标签重新定位）。不得缓存在 step 里重复用同一 `snapshotId` 写多控件（除非未来校准证明控件不失效且逐项读回？v0 不做）。
- 原始 `tools.cua` 的 `getApp` 返回值经官方 Host 规范化后含 `appHandle`（见 `protocol.ts:131-134` `AppResult`；外部 `dsh.js:79-88` 同样使用）。`getApp` 已在官方内部请求应用授权，并可能按需启动应用；**调用 `getApp` 本身就是读/授权动作，即使 `mode:preview` 也会触发官方授权 UI**，工具说明要写清。
- 程序内错误码需要映射带 `APP_ACCESS_DENIED`/`APP_UNAVAILABLE`/`AMBIGUOUS_APP`/`WINDOW_CHANGED`/`STALE_SNAPSHOT`/`NATIVE_*` 等；`FlowError` 的 POSIX 风格 code 应转成 receipt 的 `error.code`，未识别错误用 `OFFICIAL_ERROR`，不要暴露堆栈或原始树内容。
- `runCompiled` 的墙钟预算设在 Host 的 35s（`cua_run_code` 默认 120s 内）与程序内 `budgetMs:28000`；若预算到期，Host 的 `AbortSignal.timeout` 会终止程序；程序内最好返回 `TIMEOUT` receipt，Host 再兜底把 `ABORTED` 映射 `TIMEOUT`。额外 `getState` 读次数最多约 `fields + submit + polls + 1`（8+1+约 8 次轮询+初始 = 可预算），每步成本必须测量。

### 方案 B：不改官方 runtime 的“句柄复用 / PTC prelude 缓存库 + 提示规范 / Skill”

**可行性结论：官方对象 API 与持久 REPL 明确支持保留 `app/window` 句柄与顶层 helper；做 P0 立刻可做，零 runtime 改动；但不能强制模型必须使用，且 prelude 在运行时重启/上下文压缩/恢复 Session 后丢失，需重新粘贴/重建。**

- **B0（推荐 P0 先做）：官方对象原语 + 明确规范**。`cua_run_code` 里：
  ```js
  // 本会话首次定位目标时，把对象留在顶层（var/函数跨 cua_run_code 调用保留，见 dsh-ptc-runtime-node README:116,122）
  var app = await cua.getApp("App selector")           // 只在未知/失效/换目标时重新调用
  var wins = await app.getWindows()
  var win = await app.getWindow("<exact windowId>")   // 仅校验、返回对象，无原生请求
  // 后续调用直接复用 app/win；同一个程序内批量 action + 每次写后 win.getAccessibilityTree() 读回
  ```
  规范句子（给 persona/Skill，改 `packages/bundle/cordis.patch.yml` 的 persona 需 host 同事做，本轮不动）：
  “`cua_run_code` top-level `var app/win` persist across calls in this Agent; reuse them; call getApp/listWindows/getCapabilities only when target unknown or handle invalidated; do not redo discovery at the start of every snippet; batch known sequential operations inside one snippet and read back via fresh `getAccessibilityTree()`; call `getScreenshot()` only when pixels/canvas are genuinely needed; `inspect` only final evidence/receipts, not full trees every step.”  
  目前 persona（bundle 文件第 25–28 行）已写 “App and window objects you keep survive across calls… After each action verify…” 但实测仍有 41 次 `getApp`，说明**只加强提示不保证遵从**，需要配可观测的规范/评测，不能把它当作必然收益。
- **B1（可选原型）：自包含 `sky` prelude 粘贴一次**。示例形态：
  ```js
  var sky = globalThis.sky ??= (() => {
    const cache = new Map() // selector -> {app, windows}
    async function target(selector, windowId) { /* 用 globalThis.cua.getApp/getWindows */ }
    async function batch({app: selector, windowId, mode='preview', fields, submit, until, read, query}) { /* 同 PoC 逻辑，用 globalThis.cua */ }
    return { target, batch, forget(selector) { cache.delete(selector) } }
  })()
  // 后续：await sky.batch({app, windowId, mode:'run', fields:[['Owner','Mira']], submit:'Save', until:'Changes saved'})
  ```
  优点：不改 bundle runtime/不加工具；缺点：首次粘贴预置代码有 token 成本，运行时重启/恢复 Session 后 `sky` 不在（要重新粘贴或 `ReferenceError`）；helper 代码本身需要树解析/错误映射；模型可能仍然用普通 `cua_run_code` 绕开；不能获得 Host 侧结构化拦截、统一 receipt/指标。**适合原型/评测或作为长会话可选 Skill，不作为主架构。**
- **不存在的“更官方 prelude 扩展点”**：`registerEnvironmentInitializer` 在 CUA 私有 `runtimeCtx` 内用于安装 `cua`，第三方无公开入口把 helper 注入 `cua_run_code` 私有运行时；`ctx.cuaPrograms` 仅释放/查询。要官方注入只能改 DSH 本体，不在本仓与任务边界内。
- `cua` 对象与顶层变量在 `cua_run_code` 持久环境内不会自动写入磁盘；工具结果仍进入 Session 历史，应只 `inspect` 必要摘要，避免把完整 UIA 树/截图灌入 330k 上下文（模型侧同事正在处理上下文成本）。

### 方案 C：完整流式规划（类 `cua_flow.task`）

**可行性结论：技术上可在 Host 工具里用 `ctx.get('llm').stream` 实现；工程成本、额外模型费用、延迟/可靠性风险最高，当前不作为 P0/P1。** 外部 benchmark 自身显示流式固定回放只省约 281ms 首动作，在线混合收益不显著且失败样本不少；且当前主模型 effort max，规划调用也可能以 max 推理，`maxTokens:1024` 甚至可能被 reasoning 占满/截断。

实现轮廓（供后续立项）：
1. Host 注册 `sky_plan`（不与 `cua_flow` 重名），参数 `goal/app/windowId/mode/until/rounds/query` 等；`mode` 默认 preview，执行需显式授权。
2. `selected = ctx.get('llm')`；`sel = route ?? exec.agent.model.current()`；先 `userQuestions.ask` 整轮授权（记得外部审批更频繁的 caveat）；通过 `llm.stream({provider:sel.provider, model:sel.model, maxTokens:1024, ...(sel.reasoningEffort && {reasoningEffort:sel.reasoningEffort}), system, messages:[{role:'user',content:[{type:'text',text:JSON.stringify({goal,until,previous,state})}]}], sessionId:exec.agent.session.id, signal})` 获取 chunk 流（见 3.6）。
3. 自建 `decode`：只接受 `text-delta` 的文本，按 `\n` 产出一行；拒绝 `tool-call-delta`；`block-end` 文本与累计不一致→`MODEL_REVISED`；`finish.kind` 必须 `stop`；非正常断流/`max-tokens`/`aborted`/`error` 丢弃残行；空计划报错；上限（例如 24 行/单行 1024/总长 8192）自定，不能把任意文本当代码；每行做静态语法校验后才可执行。
4. 用官方 `cua_run_code`（或 raw 可见时官方 raw）执行每行已校验动作；每条写动作后 fresh `getAccessibilityTree()` 验证；需要新界面时停下、重新读树、下一轮 `llm.stream`（`rounds` 上限 2–3 起步）；`seen frame` 不变则 `NO_PROGRESS`；任何不确定/失败/取消立即停，绝不重放。
5. 退出标准：只有 P1 `sky_batch` 后模型回合仍是主要瓶颈，且有独立预算/隐私审批与评测方案才进入 P2；否则不做。

---

## 5. `sky_batch` v0 MVP 规格（host 同事可直接实现）

### 5.1 名称、注册与默认开关

- **工具名**：`sky_batch`；Cordis 模块 `dsh-skydive/computer-use/sky-batch`（`name='tool-sky-batch'`），只插到 `preset-computer-use.plugins`（Skydive 模式）。
- **默认开关**：金丝雀阶段 `config.enabled` 默认 `false`（不注册工具、不改模型 schema）；通过验收门后才在 Skydive preset 把默认值改为 `true`。其他 preset 永不注册。对照：`guide`/`code-agent` 也是 preset-local 注册（packages/computer-use/src/guide-plugin.ts:12-22）。
- **唯一操作**：v0 `op:"apply"`；没有 `op:"task"/"act"/"stop"/"history"`。停止用 DSH 自带 Stop（取消 `exec.signal`）；继续/重试重新观察再调用。不要宣传为通用 CUA 替代品。

### 5.2 输入 JSON Schema（draft 2020-12；运行时以 `compileApply()` 为准）

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "sky_batch v0 input",
  "type": "object",
  "additionalProperties": false,
  "required": ["op", "app", "fields"],
  "properties": {
    "op": { "const": "apply" },
    "app": { "type": "string", "minLength": 1, "maxLength": 512,
      "description": "Exact selector from the user or official CUA discovery (Windows: opaque id/exact .exe path; never a guessed title/PID)." },
    "windowId": { "type": "string", "minLength": 1, "maxLength": 128,
      "description": "Omit for a sole on-screen window; otherwise exact windowId returned by official CUA." },
    "mode": { "enum": ["preview", "run"], "default": "preview" },
    "fields": {
      "type": "array", "minItems": 1, "maxItems": 8,
      "description": "Ordered exact [label, one-line value] pairs; labels unique case-insensitively; values literal strings.",
      "items": {
        "type": "array", "minItems": 2, "maxItems": 2,
        "prefixItems": [
          { "type": "string", "minLength": 1, "maxLength": 256 },
          { "type": "string", "minLength": 0, "maxLength": 1024 }
        ]
      }
    },
    "submit": { "type": "string", "minLength": 1, "maxLength": 256,
      "description": "Optional exact button/control label invoked once after at least one field changed and verified." },
    "until": { "type": "string", "minLength": 1, "maxLength": 256,
      "description": "Optional short success receipt; must be absent at start, matched only outside editable rows; not a field echo or sentence." },
    "read": { "type": "array", "maxItems": 8, "uniqueItems": true,
      "items": { "type": "string", "minLength": 1, "maxLength": 256 },
      "description": "Optional exact labels returned as readback values after success." },
    "query": { "type": "string", "minLength": 1, "maxLength": 256,
      "description": "Optional 1..8 literal terms separated by |, filtering the fresh final tree evidence." },
    "maxElements": { "type": "integer", "minimum": 100, "maximum": 4000, "default": 2000 },
    "maxDepth": { "type": "integer", "minimum": 1, "maximum": 48, "default": 25 }
  }
}
```

**校验规则（与 PoC `core.mjs` 一致）**：

- 顶层仅允许上述 11 个键；`op` 必须 `"apply"`；`app` 非空、≤512 字符、无控制字符；`windowId` 可选非空 ≤128、无控制字符。
- `fields` 1..8 对；标签 trim + Unicode NFC 后非空 ≤256、无控制字符、小写不重复；值必须是字符串，≤1024、**不允许任何控制字符（含换行/制表）**，允许空字符串；字段/read 标签匹配 `password|passwd|密码|口令|secret|token|验证码|one[- ]?time|otp\b`（大小写不敏感）→ `SENSITIVE_FIELD`。
- `submit/until` 单行 trim 非空 ≤256；`read` ≤8、唯一、同标签规则且敏感标签拒绝；`query` 按 `|` 拆 1..8 项、整串 ≤256；`maxElements 100..4000`，`maxDepth 1..48`。
- 整棵编译计划 JSON ≤16384 字符；最多 10 个规范 step（8 field + 1 submit + 1 receipt）；未知键/类型错误/超限均在派发前拒绝。
- 注意：`fields` 用 tuple/prefixItems 作为规范 schema；`defineTool` 若只接受简化数组 schema，可声明 `type:'array'` + description，仍由 `compileApply()` 做严格校验。

### 5.3 输出 Receipt 契约与 JSON Schema

成功示例：

```json
{
  "ok": true,
  "status": "matched",
  "planVersion": 1,
  "mode": "run",
  "target": { "app": "项目表单", "windowId": "123456" },
  "completed": [
    { "id": "field-0", "op": "setValue", "name": "Owner", "outcome": "set" },
    { "id": "field-1", "op": "setValue", "name": "Notes", "outcome": "already_equal" },
    { "id": "submit", "op": "invoke", "name": "Save", "outcome": "invoked" },
    { "id": "receipt", "op": "expect", "name": "Changes saved", "outcome": "matched" }
  ],
  "readback": [
    { "name": "Owner", "value": "Mira" },
    { "name": "Notes", "value": "Ready" }
  ],
  "evidence": { "lines": ["- [12/345/9] StaticText \"Changes saved\""], "truncated": false },
  "metrics": { "reads": 4, "dispatched": 3, "setValues": 2, "invokes": 1, "polls": 0, "waits": 0, "durationMs": 742 }
}
```

失败示例（已经写入一个字段后回读不符，绝不继续）：

```json
{
  "ok": false,
  "status": "stopped",
  "planVersion": 1,
  "mode": "run",
  "target": { "app": "项目表单", "windowId": "123456" },
  "completed": [{ "id": "field-0", "op": "setValue", "name": "Owner", "outcome": "set" }],
  "error": {
    "code": "VALUE_MISMATCH",
    "message": "Readback for \"Notes\" did not equal the requested value",
    "step": { "id": "field-1", "op": "setValue", "name": "Notes" },
    "dispatched": 2,
    "mayHaveSideEffects": true,
    "retry": "reobserve"
  },
  "metrics": { "reads": 3, "dispatched": 2, "setValues": 2, "invokes": 0, "polls": 0, "waits": 0, "durationMs": 510 }
}
```

输出 schema（draft 2020-12）：

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "sky_batch v0 receipt",
  "type": "object",
  "additionalProperties": false,
  "required": ["ok", "status", "planVersion", "mode", "target", "completed", "metrics"],
  "properties": {
    "ok": { "type": "boolean" },
    "status": { "enum": ["preview", "matched", "dispatched", "noop", "stopped", "aborted", "needs_window", "unavailable"] },
    "planVersion": { "const": 1 },
    "mode": { "enum": ["preview", "run"] },
    "target": {
      "type": ["object", "null"],
      "additionalProperties": false,
      "required": ["app", "windowId"],
      "properties": { "app": { "type": "string" }, "windowId": { "type": "string" } }
    },
    "completed": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["id", "op", "outcome"],
        "properties": {
          "id": { "type": "string" },
          "op": { "enum": ["setValue", "invoke", "expect", "observe", "type", "key", "click"] },
          "name": { "type": "string" },
          "outcome": { "enum": ["preview", "already_equal", "would_set", "would_invoke", "would_expect", "set", "invoked", "matched", "not_needed"] }
        }
      }
    },
    "readback": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["name"],
        "properties": { "name": { "type": "string" }, "value": { "type": "string" }, "found": { "type": "boolean" } }
      }
    },
    "evidence": {
      "type": "object",
      "additionalProperties": false,
      "required": ["lines", "truncated"],
      "properties": { "lines": { "type": "array", "items": { "type": "string" }, "maxItems": 24 }, "truncated": { "type": "boolean" } }
    },
    "windows": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["windowId"],
        "properties": { "windowId": { "type": "string" }, "title": { "type": "string" }, "isOnScreen": { "type": "boolean" } }
      },
      "maxItems": 20
    },
    "error": {
      "type": "object",
      "additionalProperties": false,
      "required": ["code", "message", "dispatched", "mayHaveSideEffects", "retry"],
      "properties": {
        "code": { "type": "string" },
        "message": { "type": "string", "maxLength": 500 },
        "step": {
          "type": "object", "additionalProperties": false,
          "properties": { "id": { "type": "string" }, "op": { "type": "string" }, "name": { "type": "string" } }
        },
        "dispatched": { "type": "integer", "minimum": 0 },
        "mayHaveSideEffects": { "type": "boolean" },
        "retry": { "const": "reobserve" }
      }
    },
    "metrics": {
      "type": "object",
      "additionalProperties": false,
      "required": ["reads", "dispatched", "setValues", "invokes", "polls", "waits", "durationMs"],
      "properties": {
        "reads": { "type": "integer", "minimum": 0 },
        "dispatched": { "type": "integer", "minimum": 0 },
        "setValues": { "type": "integer", "minimum": 0 },
        "invokes": { "type": "integer", "minimum": 0 },
        "polls": { "type": "integer", "minimum": 0 },
        "waits": { "type": "integer", "minimum": 0 },
        "durationMs": { "type": "number", "minimum": 0 }
      }
    }
  }
}
```

> 说明：PoC `core.mjs` 的 receipt 基本按此形状返回（`completed/readback/evidence/metrics/error`；实际代码里 `completed` 字段名同此，`op`/`outcome` 一致）。Host 实现可把 `status:'needs_window'|'unavailable'` 也统一进同一 schema；`target:null` 时不要伪造窗口 ID。`evidence.lines` 是过滤后的原始树行样例，最多 24 行/6000 字符；不是完整树，模型需要更多上下文时应回官方 `cua_run_code`/`observe` 读，不把大树灌入回复。

### 5.4 语义（v0 必须完全一致）

1. **解析目标**：`getCapabilities` → 若 `sessionLocked !== false` 返回 `SESSION_LOCKED`，不碰桌面；`getApp(app)`（官方授权；可能后台启动）；`windowId` 缺省时 `listWindows` 仅取 `isOnScreen===true`，恰好 1 个才选定，否则 `needs_window` 返回（最多前 20 条 `windowId/title/isOnScreen`，不含树/截图）；指定 `windowId` 时无需额外 `listWindows`，直接 `getState`，如官方报窗口错误则映射为 `needs_window`/`STALE_WINDOW`。不按标题猜、不自动切换窗口。
2. **初始读取**：`getState` 完整树（`maxElements/maxDepth`）；若 `truncated` 或 `hasUnreadableElements` → `TREE_INCOMPLETE`（不派发）；解析结果必须唯一可用；**若请求带 `until` 且该文本初始已在非可编辑行出现 → `RECEIPT_ALREADY_VISIBLE`（不派发）**。MVP 不自动扩大 limits 重试。
3. **`preview` 模式**：只做步骤 1–2 + 解析目标；返回 `status:'preview'`, `completed` 列出每字段 `would_set` 或 `already_equal`、提交按钮 `would_invoke`（若有）、回执 `would_expect`；`metrics.dispatched=0`；不调 `setValue/invoke`。所有目标必须可解析；任一缺失/歧义/禁用 → `stopped`，`dispatched:0`。预览仍会触发官方 `getApp` 应用授权/读取，需在工具描述中写明。
4. **run 字段写入（按输入顺序）**：对每个 `[label,value]`：
   - 在当前最新 parsed view 按**精确 label**（trim/NFC 后全等）找唯一控制；0 个 `TARGET_NOT_FOUND`、>1 个 `TARGET_AMBIGUOUS`、`disabled/enabled:false` 为 `TARGET_DISABLED`，停止且不再派发。
   - 当前值 === 目标值：记录 `already_equal`，**不写入**。
   - 否则用当前 `snapshotId+elementId` 调官方 `setValue`；`dispatched!==true` → `NOT_DISPATCHED`，立即停止（不做读回/提交）。
   - 成功派发计数 +1；**重新 `getState`**，重新按标签唯一定位；找不到 → `VALUE_UNVERIFIED`；值 !== 目标 → `VALUE_MISMATCH`；通过则记录 `set`。任何异常/取消立即停，不再提交。
5. **run 提交**：`submit` 存在时，只有在**至少一个字段实际从不同值改成新值**时才解析并 `invoke` 一次；所有字段已相等 → `status:'noop'`，**不点击 submit**（防止重复提交）。`invoke` 前在最新的写后视图重新解析提交按钮；缺失/歧义/禁用 → `TARGET_*` 停止（前面已写入的保留在 `completed/metrics`，报 `mayHaveSideEffects:true`）。`invoke` 返回 `dispatched!==true` → `NOT_DISPATCHED` 停止；成功派发后 fresh `getState` 一次。
6. **回执**：`until` 存在且至少发生一次写入/提交（`changed>0`）：只在非可编辑角色行（`EDITABLE_ROLES` 可先按 Windows 实测校准为 `Edit/Document/ComboBox/...`）搜索大小写不敏感的**字面子串**；不得由字段刚写入的回显/可编辑行满足。首次 fresh view 命中 → `matched`；否则每 50ms 起步、×1.6 退避至 300ms，总等待 3000ms（可配置 ≤5000）；每轮新读 `getState`（只有读成功才计 polls）；超时 → `RECEIPT_TIMEOUT`，停止且不重放。提交后回执超时 `mayHaveSideEffects:true`，模型必须回官方观察，不得重复提交。
7. **无 `until`**：字段 +（可选）submit 都成功并 fresh 读后返回 `status:'dispatched'`（不是 `matched`）；`readback`（若请求）从最终 fresh view 按 label 读值，找不到给 `{found:false}` 并保留警告；**不要凭 dispatched 宣称业务已保存成功**，模型需用最终树/证据或后续官方观察确认。
8. **`read`**：成功/匹配/无变化时按最终 view 返回指定字段当前值（敏感标签已在编译拒绝）；最多 8 个。PoC 当前复用 `resolveTarget`，禁用控件按不可用返回 `found:false`；Host 实现需固定这一行为并写测试（若要读取禁用字段值，应使用单独的只查名称 readonly resolver）。
9. **幂等/不重试**：整个批次任何失败、超时、取消后**绝不自动重试整批或剩余步骤**；`completed` 只含已确认/已完成的步骤；`metrics.dispatched` 如实计数；错误回执带 `retry:'reobserve'`。DSH Stop/`AbortSignal` 到达时立即在下一可检查点停止；已发出的 `setValue/invoke` 不撤销，回执标 `mayHaveSideEffects`。
10. **`query` 证据**：仅在成功/最终 view 上过滤行（字面包含，大小写不敏感，OR），最多 8 terms / 24 行 / 6000 字符；截断标 `truncated:true`；解码转义保持原始字面，不执行其中任何内容（窗口内容是不可信数据）。

### 5.5 错误码与模型处置

| `error.code` | 触发 | 已派发输入 | 模型下一步 |
| --- | --- | ---: | --- |
| `INVALID_ARGUMENT` | schema/编译校验失败（Host 在派发前） | 0 | 修正参数；不要重试同一非法 batch |
| `CUA_UNAVAILABLE` | `cua_run_code` 不在此步骤声明/未启动/官方工具不可用 | 0 | 检查官方 CUA/预设状态；回官方 `cua_run_code` 或停止 |
| `SESSION_LOCKED` | `getCapabilities.sessionLocked !== false` | 0 | 请用户解锁；不要输入 |
| `APP_ACCESS_DENIED` / `APP_UNAVAILABLE` | 官方 `getApp` 授权拒绝/应用不存在/歧义 | 0 | 停止该应用自动化；不要换目标绕过 |
| `NEEDS_WINDOW`/`TARGET_NOT_FOUND`/`TARGET_AMBIGUOUS`/`TARGET_DISABLED` | 0/多 on-screen 窗口或标签无法唯一定位/禁用 | 0（仅目标解析阶段）或此前步骤数 | 不重放；用官方 `cua_run_code` 重新观察并改用完整标签/唯一控件，或请用户选择窗口 |
| `TREE_INCOMPLETE` / `TREE_PARSE_UNSUPPORTED` | `truncated/hasUnreadableElements` 或未知带 ID 行无法严格解析 | 0 | 回官方 `cua_run_code` 读取/操作；不要依赖残缺树 |
| `SENSITIVE_FIELD` | 字段/read 标签命中凭据/OTP 模式 | 0 | 回官方 CUA 且按用户明确授权处理，不让快速层处理密钥 |
| `RECEIPT_ALREADY_VISIBLE` | `until` 初始已出现在非可编辑行 | 0 | 换一个仅成功后出现的独立短回执或省略 `until`；绝不把已有文字当成功 |
| `NOT_DISPATCHED` | 官方 `setValue/invoke` 返回 `dispatched!==true` | 之前步骤数 | 停；重新观察，不要假设该步成功 |
| `VALUE_MISMATCH` / `VALUE_UNVERIFIED` | 写入后新读回的值不符/找不到控件 | 已确认派发的数量（含可疑步骤） | 停；查看回执与当前界面；不要重放整批，可能部分已生效 |
| `RECEIPT_TIMEOUT` / `UNVERIFIED` | 提交后回执在 3s 内未在非可编辑行出现 | 已派发数量 | 停；用官方 CUA 重新观察是否保存成功/弹窗遮挡；绝不重复提交 |
| `TIMEOUT` / `ABORTED` | 批次 30s 预算/DSH Stop | 实际派发数 | 停；检查界面与 held-input 清理；不自动重放 |
| `OUTPUT_TRUNCATED` / `PROGRAM_PROTOCOL_ERROR` / `OFFICIAL_ERROR` | 程序输出超限/无法解析 JSON/未映射的官方错误 | 0 或实际 | 回官方 `cua_run_code` 检查；把原始错误消息（截断≤500字）带给模型，不带堆栈/整树 |

所有失败都返回与 5.3 同形的 `{ok:false,status,error,completed,metrics}`；`error.dispatched` 与 `metrics.dispatched` 一致；`error.mayHaveSideEffects = dispatched>0`；`retry:'reobserve'`。领域失败不抛出裸字符串；Host 内部/参数错误可按 `defineTool` 规则抛出或同样归一。

### 5.6 限制、预算与默认值

| 项 | v0 值 | 理由/说明 |
| --- | --- | --- |
| 步骤/字段 | 字段 1..8 + 可选 submit + 可选 receipt；总规范步骤 ≤10（PoC 上限 12 留余量） | 够覆盖普通表单；不使单次超时/输出膨胀 |
| 文本长度 | label≤256、value≤1024 单行、until/submit≤256、query≤256、整计划 JSON≤16384 | PoC 校验；控制字符拒绝；值可空串 |
| 树读取 | 默认 `maxElements=2000,maxDepth=25`，可设 100..4000 / 1..48 | 匹配官方默认；超限/不可读直接回退，不自动二次大读 |
| 批次预算 | 工具外层 35s；程序内 28s；`cua_run_code` 默认 120s | 单次快路径不应长期占桌面；超时必须有回执/取消清理 |
| 回执等待 | 默认 3000ms（可配置到 5000ms），间隔 50→300ms ×1.6；每轮新 `getState` | 比模型轮询省等待；不把超时当成功 |
| 输出 | 仅 JSON receipt；无截图/图像附件；evidence≤24 行且≤6000 字；`windows`≤20 条 | 控 330k 上下文与隐私；需要截图/整树时回官方 `cua_run_code` |
| 输入模式 | 仅 `mode:'preview'|'run'`；`run` 需显式；禁止 `useSystemInput`/`activate`/`type/key/click` | 后台 setValue/invoke 语义操作；其余官方能力兜底 |
| 默认启用 | 金丝雀 `enabled:false`（不注册）；门通过后仅 Skydive 预设 `enabled:true` | 不影响其他预设、不增加无关模型 schema/token；出问题可即关插件 |

### 5.7 验收/测试计划

**单元测试（不碰真实桌面）**

1. 移植 `scratch/flow-poc/test/core.test.mjs` 的 22 例（Node 24 实测 22/22 通过，见 `scratch/flow-poc/README.md`），再加 TS 类型级测试；`node --test` 或本仓 vitest 均可。
2. `parseWindowsTree` fixture 测试：真实采样（记事本、Chrome/Chromium 表单、一个 WinUI/WPF 或 UWP 只读样本）→ 人工核对每个元素 `role/name/value/disabled`；转义引号/中文/同名控件/disabled/focused/valueWritable；`[One child could not be read.]`/`[Child list incomplete.]`/`truncated` 拒绝；遇到未识别带 ID 行整体 `TREE_PARSE_UNSUPPORTED`。
3. Host 单测（假 `ctx.tools`）：只访问 `cua_run_code` 且在 `toolStep.declares` 为 false 时返回 `CUA_UNAVAILABLE`；不访问任何其他工具/服务；参数用 `JSON.parse(JSON.stringify(...))` 嵌入，不拼接用户字符串；内层结果 `isError`/`outputTruncated`/非 JSON/超时/abort 映射正确；`additionalContexts/concluded` 转发。
4. 真实桌面烟测（由 lead/有 GUI 的同事执行，非本轮）：隔离测试应用/合成表单；先 `preview` 核对无输入；再 `run` 成功；再构造回读失败（自定义控件/忽略 setValue）确认不提交；确认官方应用授权弹窗出现且拒绝时 `dispatched:0`、没有旧 backend 调用。**不要在本轮发送输入。**

**退出/金丝雀门（建议）**

- 技术门：22+ 单测全绿；parser fixture 全绿；10 次真实 Windows 成功路径中 `matched` 全部有独立回执且文件/应用状态验收正确；0 次 false `matched`，0 次重复提交，0 次越权/绕过官方审批；失败路径均停且 `dispatched/mayHaveSideEffects` 准确。
- 性能门：同一任务数据、同一模型/effort、交换执行顺序的配对评测（至少 6–10 对，包含失败）；记录外层工具调用数、`getApp/listWindows/getScreenshot/getState` 次数/时长、端到端时间、模型回合数、严格通过率；相比基线要么严格通过率不降且回合/耗时改善，要么失败样本更少。若 `getState` 额外耗时抵消收益，先优化回读策略或停用默认启用。
- 通过后才把默认 `enabled:true` 写入 Skydive preset；保持配置可快速关回 `false`。

---

## 6. 路线图（按 ROI/工程量排序）

| 阶段 | 工作项 | 模块/文件（只列设计） | 预期收益依据 | 验证/退出 |
| --- | --- | --- | --- | --- |
| **P0 立刻**（小时级，无新工具） | 强化 `cua_run_code` 句柄复用/批量/少截图的规则与示例；先记录基线计数器（每任务 `getApp/listWindows/listApps/getCapabilities/getScreenshot/getState/模型回合`）；把 `sky_batch` 设计评审定稿 | 仅 host 同事改 `packages/bundle/cordis.patch.yml` persona/说明或 Skill 文本；本设计文档 | 若每次重复 `getApp` 少 1 次约省中位 0.58s + 内部能力读取；每少一次 `listWindows` 省均值 0.15s；少一次截图省均值 0.34s；同时少模型回合（主收益，可能远超工具秒数）。当前 persona:25-28 已写对象存活但实测仍 41 次 getApp → 需先量 adherence，不能假定提示足够 | 对比 5–10 个现有任务：`getApp/listWindows/getScreenshot` 次数、回合数、整轮中位；若提示后仍重复，直接进 P1 工具约束 |
| **P1 本周（金丝雀）** | 1) Windows 树解析校准（真实样本 fixture，锁定保守语法）<br>2) 实现 `sky_batch` v0（core 移植、Host 薄层、自包含 program、错误映射、无截图/无系统输入）<br>3) 单元/假 Host 测试 + 手工真实桌面烟测<br>4) 默认关闭，仅在 benchmark profile 显式打开做配对评测 | `packages/computer-use/src/sky-batch*.ts`、`tests/sky-batch.test.ts`；`computer-use/package.json`、`tsdown.config.ts`；`bundle/package.json`、`cordis.patch.yml`（host 同事合入）、`bundle/tests/install.test.mjs`；PoC 参考 `scratch/flow-poc/` | 已知标签表单从多次重复选应用/截图/模型回合合并为 1 次调用：理想每个被合并回合省 0.6–1.0s 工具侧 + 一次模型轮询/生成（模型侧为主，其他同事测）；批量本身不加速单次 click/type (<1s)，不要夸大。额外 k+1 次 `getState` 成本需实测；证据充分才默认开 | 技术门/性能门见 5.7；未过门保持默认关闭或仅保留 B0；不过度调参数硬凑 |
| **P1 并行（小）** | 可选 `sky_batch` 观测：在现有 Session log 用 tool result `metrics` 统计；不做常驻监控/新 UI | 无新服务；读取 `metrics`/receipt | 让 P2 决策基于真实调用次数/时延/失败率，而非猜测 | 1 周/若干任务数据 |
| **P2 后续** | 1) 只有校准证明安全才加 `enable/disable`（UIA TogglePattern/ToggleState 读取→必要时 `performAction('Toggle.Toggle')`→新读校验状态）与 `items`（1..6 个同对话框，共享 path/submit，逐项独立 until，每项完成记录，部分完成禁止重放）<br>2) 评估跨 `sky_batch` 调用短期 `appHandle/win` 缓存（在 `cua_run_code` 程序全局，TTL≤30s，权限/连接错误即清）<br>3) `click/key/type` 仅在拿到真实 Windows 后台/焦点/输入空隙证据后小范围做，默认仍优先官方 `cua_run_code`<br>4) 再评估方案 C 流式规划 | `sky-batch-core.ts`、parser、fixtures；可能需要 `cua_run_code` 程序内状态缓存 key；**不**改官方 `ui-cua`/CUA 包 | `enable/disable` 对设置/偏好表单可省额外回合；items 对重复对话框如书签/记录有外部 guided 24.92s→9.64s 的参考但需本机复现；缓存每次省中位 ~0.58s。外部长任务多次因错行/误报失败，说明扩展必须先增强唯一性/preview/逐项回执，不能先追数量 | 每项独立 gate；错改/漏改/超时计失败；收益不足或失败率上升就停在 v0 |
| **P2 观察项** | 方案 C 完整流式规划（仅当 P1 后模型回合仍显著、并且有额外模型预算/隐私批准时） | Host 新工具/`ctx.get('llm').stream`/自建 decoder | 外部固定回放首动作省约 281ms；当前目标模型 effort max 与 330k 上下文会放大额外调用成本；不确定性高 | 需独立 pilot；不作为 P0/P1 依赖 |

**如果只能做一件事**：先做 P0 的提示/基线，加上 P1 的 `sky_batch` v0（默认关）与树解析校准；不要先做流式规划。模型侧 77–87% 的优化（其他同事）与 P1 的“减少回合/重复调用”可以叠加，不应把全部希望压在工具层。

---

## 7. 风险、未确认点与 led 决策项

| 风险/未确认 | 证据 | 缓解/验证 |
| --- | --- | --- |
| Windows UIA 树行语法不是公开稳定 ABI；解析错误会误定位 | README 仅说明行/ID/RuntimeId 语义与错误标记；helper DLL 常量暗示 flags/字段，但实际格式未在官方文档正式定义 | P1 前采集真实样本，写 fixture；严格 fail-closed；未知带 ID 行整体拒绝；绝不套 macOS `AX*` 正则；解析器不支持就回退官方 `cua_run_code` |
| `setValue` 对 Chromium/WPF/UWP/自定义控件不一定生效或触发应用事件 | 官方 API 仅声明“Set an observed control value…supported values defined by provider”；Windows 指南没有保证所有控件 | v0 只支持能 readback 相等的控件；值不符立即 `VALUE_MISMATCH`，不提交；真实应用烟测列矩阵，失败即停用/回退 |
| 额外回读 `getState` 可能比省下的调用更贵 | 已知实测 `getState` 仅 3 次、无耗时；树可能 2000 节点/大窗口 | 配对实测每次 `getState` 中位/最大；必要时调整 maxElements/只读必要节点（需保证唯一性）、限制字段数、评估显式回读策略；若成本高不默认开启 |
| `RECEIPT_TIMEOUT` 误判/弹窗遮挡/自动保存慢 | 外部 reference 明确 `until` 只是短文字匹配，保存后可见文本不能证明落盘；外部长任务出现过未保存却报 DONE | 默认 3s 只是提示；超时标 `mayHaveSideEffects`、不重放；模型/验收应回官方重新观察并做业务级证据；不把 `matched` 当磁盘持久化证明 |
| 同名控件/错行/相似名称 | 外部错行检查专门为此存在；benchmark 有错改相似名称、同名页误丢；`find` 会歧义停止 | v0 精确标签唯一匹配，重复即 `TARGET_AMBIGUOUS`；无“包含”模糊匹配；`items` 暂不做；先预览确认 |
| 提示/Skill 方案依从性差，模型仍逐句重复 getApp | 当前 persona:25-28 已告诉保留对象，但已知统计 41 次 getApp | P0 仅作为低成本尝试和基线；不把 B0 当做最终解；P1 工具强制合并 |
| 新工具 schema/描述增加固定 token 与模型误用（把该给官方 CUA 的复杂任务塞给 sky_batch） | 模型侧占 77–87%，330k 上下文；新增工具会改变 prompt 前缀/缓存一次；v0 能力有限 | 工具 description 明确“仅已知精确标签单窗口表单；其他用 cua_run_code”；只挂 Skydive preset；金丝雀默认关；量 schema token/命中率/回退率；能力不足直接停 |
| Plan B helper 丢失/污染顶层状态 | 持久 REPL 内存不落盘，重启/销毁/恢复即清空；顶层变量名可能与模型代码冲突；paste 大段代码耗 token | 用唯一 `sky` 命名、idempotent 初始化；失效时重新初始化；只作 P0/原型；不依赖不可逆状态；不覆盖 `cua` |
| Plan C 额外模型调用/费用/隐私/时延 | `llm.stream` 默认复用 `reasoningEffort`（可能 max）；`maxTokens:1024` 与 reasoning；窗口内容（含截图若显式）发送给规划模型；外部在线收益不一致/失败 | 暂缓；若启动须独立 provider/route、预算/轮次上限、审批、明细 cost/latency 记录与严格失败评测；不把 xhigh/max effort 的 planner 当“快路径” |
| DSH 版本耦合（0.3.0-rc.2 为 RC） | 本机包均为 0.3.0-rc.2；`dsh-tools`/CUA/PTC 接口可能后续变动；本仓部分 devDependencies 仍 0.3.0-rc.1 | 用官方公开工具注册/`ctx.tools.execute`/`tools.cua` 最小耦合；不 import CUA 私有 `src`；单元测试锁协议；升级时重新跑真实 Windows 烟测；`engines`/peer 版本约束评估（后续） |
| 审批耗时与真实用户等待 | 外部 benchmark 由测试程序自动答复授权，人工可能有额外等待；外部长任务授权请求中位 2→4；本工具 preview 也可能触发 `getApp` 授权 | 工具说明写清 preview 会请求/检查应用访问；不把自动授权 benchmark 当人工交互端到端；观察 `approvalMs`/用户取消率 |
| 并发/共享桌面 | 官方 `computerUse` 是每部署单 provider，但多个 Session 可共享桌面；外部 `active Map` 仅 per-agent；本工具不应宣称跨会话锁 | Host 可按 agent 拒绝并发/使用内置工具串行语义；不自动切窗口；用户操作命中时官方 `USER_ACTIVE`/recent activity 提醒会处理；MVP 不做跨会话协调器 |

### 给 lead/ host 同事的明确决策请求

1. **批准命名/范围**：新增 `sky_batch`（不是 `cua_flow`），仅 Skydive `computer-use` 预设，v0 只做 `op:'apply'` + `fields/submit/until/read/query` + preview/run；不做 `useSystemInput`、不做 `enable/disable/items`、不做流式。
2. **批准默认策略**：金丝雀 `enabled:false`，仅 benchmark profile 开启；通过 5.7 门后再默认开 Skydive 预设。
3. **批准 P0**：host 同事在 persona/说明中加强句柄复用/批量/少截图规范并采基线；同时安排一个有 GUI 的 Windows 同事采集 2–3 个应用的 `getState` 真实树样本做 parser fixture（这是 P1 能否落地的先决条件）。
4. **方案 C 暂缓**：除非 P1 后模型回合仍是主要瓶颈且有额外 planner 预算/评测，不启动流式规划；不要将外部 macOS benchmark 数值移植为 Windows KPI。

---

## 8. 证据索引与本轮 PoC

### 8.1 外部仓库关键链接

- [README.md](https://github.com/howtomakeaname/dsh-skydive/blob/main/README.md)（定位与权限/privacy）
- [BENCHMARK.md](https://github.com/howtomakeaname/dsh-skydive/blob/main/BENCHMARK.md)（全部收益数字与 caveats）
- [SKILL.md](https://github.com/howtomakeaname/dsh-skydive/blob/main/SKILL.md)（模型操作规范）
- [docs/reference.md](https://github.com/howtomakeaname/dsh-skydive/blob/main/docs/reference.md) / [docs/usage.md](https://github.com/howtomakeaname/dsh-skydive/blob/main/docs/usage.md) / [docs/configuration.md](https://github.com/howtomakeaname/dsh-skydive/blob/main/docs/configuration.md)
- [src/plugin.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/plugin.js)、[src/workflow.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/workflow.js)、[src/commands.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/commands.js)、[src/run.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/run.js)、[src/stream.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/stream.js)、[src/ptc.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/ptc.js)、[src/dsh.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/dsh.js)、[src/connection.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/connection.js)、[src/surface.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/surface.js)、[src/single.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/single.js)、[src/snapshot.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/snapshot.js)、[src/table.js](https://github.com/howtomakeaname/dsh-skydive/blob/main/src/table.js)
- 本地缓存快照（含行号可直接读）：[`scratch/flow-poc/upstream/dsh-skydive/`](../scratch/flow-poc/upstream/dsh-skydive/)（25 个文件；commit `1788bc95076e26d1310ba52003e9cdcbcddc8fcd`）

### 8.2 本机 DSH 官方源码关键引用

根：`C:\Users\OK bandage\AppData\Local\Programs\DeepSeek Harness\resources\app\dsh\node_modules\@deepseek-ai\`（以下为相对根路径）

- `dsh-cua\README.zh.md:34,40,42,50,52,54,56-64,81,115,122-124,146-150,156-158,184-192,214-225`
- `dsh-cua\src\api.ts:44-72,77-266`（尤其 48-70、80-84、111-125、187-263）
- `dsh-cua\src\types.ts:122-133,150-195,200-295,302-354,356-411`
- `dsh-cua\src\protocol.ts:61-104,131-134,158-164,185-202`
- `dsh-cua\src\tool-registration.ts:22-51,84-161,148-201`
- `dsh-cua\src\index.ts:249-288,290-565,567-599`（尤其 457-471,497-563）
- `dsh-cua\src\access.ts:56-64,64-83,178-234`
- `dsh-cua\src\config.ts:42-72`
- `dsh-cua-windows\README.zh.md:30,37-43,47-61,76-101,119-137,143-154`
- `dsh-cua-windows\src\index.ts:15-27,34-67,75-111`
- `dsh-cua-windows\src\guidance.ts:7-28,48-67`
- `dsh-cua-windows\native\bin\win-x64\CuaProtocol.dll`（仅只读字符串取证：`- `、`] `、flags/value/helpText/patterns/bounds` tokens；非公开 ABI）
- `dsh-web-app\cua.patch.yml:1-32`
- `dsh-tools\src\contracts.ts:56-107,249-280,311-330,342-367`；`dsh-tools\src\index.ts:536-575`；`dsh-tools\src\registry.ts:51-95`
- `dsh-ptc-runtime-node\README.zh.md:40,52-58,116-126,250`；`dsh-cua\src\config.ts:6-25`
- `dsh-llm\src\types.ts:159-172,496-508,564-605`；`dsh-llm\src\index.ts:1154-1167`；`dsh-agent\src\model-selection.ts:99-111`
- 本仓库：`packages\bundle\cordis.patch.yml:5-68,310-329`；`packages\computer-use\src\guide.ts:210-247`、`guide-plugin.ts:12-22`、`tsdown.config.ts:22-30`、`package.json:8-25`；`packages\bundle\package.json:25-64`、`scripts\assemble.mjs:66-69`、`tests\install.test.mjs:36-51`；`packages\host\tests\official-cua-policy.test.ts:22-39`

### 8.3 本轮 PoC 文件与验证

- [`scratch/flow-poc/README.md`](../scratch/flow-poc/README.md)：运行方式与不变量摘要
- [`scratch/flow-poc/core.mjs`](../scratch/flow-poc/core.mjs)：纯逻辑编译/执行核心
- [`scratch/flow-poc/fake-ui.mjs`](../scratch/flow-poc/fake-ui.mjs)：内存假适配器（不改 id 保证重新按标签定位）
- [`scratch/flow-poc/test/core.test.mjs`](../scratch/flow-poc/test/core.test.mjs)：22 个测试
- 实测（Node `v24.13.0`）：`node --test scratch/flow-poc/test/core.test.mjs` → **22 pass / 0 fail**（约 0.15s）。未连接真实 CUA、未发送任何桌面输入；尚无真实 Windows parser 集成测试。
