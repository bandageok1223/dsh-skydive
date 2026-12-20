# CUA Progress Guard — 外层循环的有界熔断

状态：**实验性，默认关闭（自1.3.2）**。1.3.0首次真实启用时，四次混合前台/原生故障后冻结了可恢复的滚动；而且拒绝结果里的 `latest NATIVE_EXITED` 被当成新故障，每次拒绝重置60秒。1.3.2已修复自计数，并回退为显式opt-in；只有想测试外层熔断时再通过配置或 `DSH_SKYDIVE_PROGRESS_GUARD=1` 开启。与 `sky_batch` / `sky_file_dialog` 的快路互补。

## 1. 要解决的行为

真实上传运行里，模型在原生 picker 上反复换路线：

```text
cua getState / screenshot → NATIVE_OPERATION
cua accessibility      → NATIVE_IO / NATIVE_EOF
cua getApp              → APP_ACCESS_REQUIRED
cua pressKey/type       → FOREGROUND_REQUIRED / FOREGROUND_DENIED
cua invoke/activate     → FOREGROUND_DENIED
改另一个脚本再试 ………
```

单次 `sky_batch` 已经有调用预算，但模型可以跨多次工具调用无限重试。persona 的“失败两次就停”只是文字规则，无法强制。需要外层运行时在**最终工具结果**上计数，并在下一次派发前单调拒绝。

## 2. 实现概览

模块：`packages/computer-use/src/cua-progress-guard.ts`；Cordis 导出 `dsh-skydive/computer-use/cua-progress-guard`。

- `tools/result`（只读观察最终 normalized result）→ `CuaProgressCircuitBreaker.observe()`
- `ctx.tools.guard()`（已有单调 guard API）→ `CuaProgressCircuitBreaker.guard`
- 不包装/不替换工具结果，不改 signal，不伪造 nested 调用，不绕过官方 CUA tools pipeline。
- 默认 guard 仅包含 `cua_run_code`、`sky_batch`、`sky_file_dialog`；通用 `pwsh`、读取工具、其他 agent 仍可用，以允许独立只读验证和人工协作。`tools` 可配置。

### 2.1 什么算 HARD failure

只统计通常无法靠盲重试修复的传输/前台故障：

`NATIVE_EXITED`, `NATIVE_EOF`, `NATIVE_IO`, `NATIVE_OPERATION`, `NATIVE_CLEANUP`, `NATIVE_CANCELLED`, `FOREGROUND_DENIED`, `FOREGROUND_REQUIRED`, `WINDOW_OBSCURED`, `APP_ACCESS_REQUIRED`。

- `OBSERVATION_REQUIRED`、`SCREENSHOT_REQUIRED`、`STALE_SNAPSHOT`、`WINDOW_CHANGED` 是正常可恢复的观察前置条件，不计数。
- 一次结果含多个代码只算该调用一次，取最具体首个代码作为 `lastCode`；**不同 HARD code 也累计**，因为历史失败正是不断更换错误类型。
- `isError:true` 的错误结果扫描错误 message/info 与内容。
- 本守卫自己生成的 `isError:true`、`error.info.code==='CUA_CIRCUIT_OPEN'` 拒绝不属于新故障；分类入口立即返回空列表，不增长计数/不改lastCode/不延长openUntil。
- `cua_run_code` 外层成功但 `inspect('ERR …')` 捕获了 nested 工具错误时，只在成功输出里出现明确错误形证据（`ERR/ERROR/FAILED/EXCEPTION/REJECTED/UNCAUGHT/THREW` 加 HARD code，或日志行直接以 code 开头）才计数，避免普通文档/源码提到 code 就误熔断。

### 2.2 什么算 progress

只有明确的 typed success receipt：`ok===true` 且 `status` ∈ `matched | selected | noop | dispatched` 才清空该 agent 的失败窗口/打开状态。

普通 `cua_run_code` 截图、未抛错的 shell、返回一个页面的无损观察结果**不等于动作进度**，不会抹掉失败计数。真实回归就是“成功截图/读取”和“失败输入”交替，若任何成功都清零就抓不住它。

### 2.3 窗口与状态机

默认：`failureThreshold=4`、`windowMs=120000`、`cooldownMs=60000`。配置做了整数范围校验（阈值2..12、窗口5s..10min、冷却1s..5min）。

```text
CLOSED: 滚动窗口内保留 HARD failure 时间戳（按 agent key 隔离）
  └─ 第 threshold 次 → OPEN(openUntil = now + cooldown)
OPEN:
  ├─ 受保护工具调用 → Guard 在 tool body 前拒绝
  │    {info:{name:'skydive-progress-guard',code:'CUA_CIRCUIT_OPEN',reason:lastCode}}
  │    reason 告知次数、最后错误、剩余毫秒；禁止重放和换脚本重试；
  │    允许最多一次独立只读核对，然后报告 blocker/已验证状态/单一下一步。
  └─ now >= openUntil → 清空，重新给一个完整窗口（不保留上次计数）
typed progress → 清空该 agent 全部失败/打开状态
```

状态按 `agent.id` 隔离；没有 agent 的调用归 `<unscoped>`。`snapshot()` 提供只读计数用于测试/诊断。观察器异常被 Cordis contained，不会破坏业务工具结果。

## 3. 验证

### 3.1 自动测试

新增 `packages/computer-use/tests/cua-progress-guard.spec.ts`，**10 例全部通过**：

1. 默认关/env 开覆盖；数值边界、非法名称、去重。
2. 从 thrown error、成功 log、content 提取 HARD code。
3. 忽略普通 observation 错误、代码样本文本、非 typed success。
4. 不同 HARD code 累计，阈值时打开，记录 `lastCode/openUntil`。
5. 中性成功不清零；typed success 清零后重新计数。
6. 滚动窗口过期、按 agent 隔离、未保护工具不受影响、cooldown 后新窗口。
7–9. **真实 DSH 0.3 `ToolRuntime` + `tools.execute` pipeline**：默认不挂载；启用后真实拒绝第四次且 tool body 不再执行；只阻止 tripped agent 的受保护工具，其他工具/agent 继续；typed success 通过真实 `tools/result` 清零计数。

10. `sky_browser` 的 completed fill/click/upload 视为真实 progress 并清零；inspect/targets 中性观察不清零；`sky_playbook` 的 run completed 且 dispatched>0 同样清零；两者本身不在默认 guard 集合，故 CUA 熔断时仍可走健康的结构化路径。

### 3.2 回归/构建

- `tsc --noEmit` 通过。
- 新增守卫/文件框/浏览器/playbook/既有 sky_batch 合并 `vitest` → **60/60**。
- 全 `computer-use`：**407 passed / 3 failed**（改动前基线374 pass/3 fail；本日新增33 tests全通过，3条 `lasso.spec.ts` 失败为原环境基线未改）。
- `pnpm --filter @dsh-skydive/computer-use build` → `lib/cua-progress-guard.js`、`.d.ts` 生成。
- `pnpm --filter dsh-skydive build` + bundle `node --test` → **11/11**，安装布局检查包含新导出与 dist 文件。

### 3.3 历史真实会话的离线 counterfactual replay

输入仅为 2026-12-18 上传相关的脱敏根工具调用/最终结果（turn20+21，93 root calls）。用**编译后的** `CuaProgressCircuitBreaker` + `classifyHardFailures`，按真实时间戳推进虚拟时钟、默认配置回放；不修改任何会话、不重放真实输入。

结果：

- 识别到 **10 次**带 HARD code 的 `cua_run_code` 最终结果。
- 第一次：第19个 root call 后（首工具结果起 **+191.8s**）4次失败 → OPEN 至 **+251.8s**。原始后续轨迹里，第20、22、24 个 root `cua_run_code` 会在此窗口被拒绝。
- cooldown 后第26–35个 root call 之间又累计到4次 → 第二次在 **+447.9s** 打开至 **+507.9s**，原始轨迹第36、37个 `cua_run_code` 会被拒绝。
- 合计预测阻止 **5 次**受保护 `cua_run_code`；同时原轨迹第21、23、38个 `pwsh` 只读核对不被阻止（默认工具集合不含 `pwsh`）。

**证据限度：**这是对真实结果序列的确定性回放，证明会触发、何时触发、会拦哪些调用；不是线上 A/B。被拒后模型会改走不同轨迹，故不能把5次调用直接换算成已实现多少秒加速，更不能声称原任务一定成功。它提供的是可测试的“停止烧回合”护栏，主收益仍需真机配对测量。

## 4. 运营/回滚

### 4.1 Cordis 启动注入修复（1.3.1）

1.3.0 第一次真实重启时，桌面 preset 中默认开启的 `tool-cua-progress-guard` 报：

```text
cannot get property "tools" without inject
```

Cordis 在调用 `apply(ctx)` 前按导出的 `inject` 做服务可见性检查；直接单测 `apply(ctx)` 时测试已手动提供 tools 服务，所以未触发这一加载层检查。修复：`cua-progress-guard.ts` 导出 `name='tool-cua-progress-guard'` 与 `inject=['tools']`；同样为默认关闭但将来会启用 `ctx.tools` 的 `sky_file_dialog` / `sky_browser` / `sky_playbook` 补 `inject=['tools']`，避免下一个 canary 再踩。回归断言验证导出；编译产物确认含 `const inject = ["tools"]`，并在运行实例中通过 plugin_manager 热重载，应用成功且 `warnings:[]`。全 computer-use 408通过/3原有lasso失败。

- bundle 的 Skydive `computer-use` preset 中注册 `tool-cua-progress-guard`，默认 `enabled:true, failureThreshold:4, windowMs:120000, cooldownMs:60000`。仅此 preset，不影响 desktop/其他 preset。
- 立即关闭：启动环境 `DSH_SKYDIVE_PROGRESS_GUARD=0`，或 config `enabled:false`。
- 如需连通用 shell 也熔断，把 `tools` 显式配置为包含 `pwsh`；默认不这么做，以保留独立验证途径。
- 回滚不改任何持久化格式；重新构建/部署 bundle 时才影响安装实例，本轮未部署到运行中的应用。

## 5. 后续

1. 在真正运行的 canary 会话里记录 Guard 打开次数/拒绝数，并与同题基线比较成功率、tokens、总时延。
2. 对没有硬错误但重复同一截图/相同参数的循环增加感知（当前只处理显式 HARD 失败）。
3. 浏览器结构化桥完成前，Guard 是通用安全网；完成后大部分动作不再依赖视觉重试，护栏主要保护剩余 fallback。
