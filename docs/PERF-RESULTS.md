# 性能优化结果（1.0.0 部署后首轮实测）

返回：[基线](PERF-BASELINE.md) · [设计：借鉴 cua_flow](FAST-CUA-DESIGN.md) · 工具：[tools/perf/analyze-session.mjs](../tools/perf/analyze-session.mjs)

## 1. 部署事实（2026-12-17 约 12:58–13:00，本机）

- 0.9.4 → **1.0.0** 安装进 desktop profile；安装目录校验：`package.json` 1.0.0、`dist/computer-use/sky-batch.js` 存在、bundle patch 含 `thresholdRatio: 0.2`、`tool-sky-batch.config.enabled: true`、`client.js` 含 `/.dsh-skydive/context-policy`、`dist/host/index.js` 含 context-budget/context-policy 代码。
- `set_plugin include:skydive-host false→true` 热重载后 warnings=[]（此前每次都有 ctxopt-compaction failed 警告）；lead 已用 `plugin_manager set_plugin include:ctxopt-compaction enabled:false` 停用不兼容第三方插件，profile 的 `cordis.patch.yml` 中该行已写入 disabled；`ctxopt-tool-result-pruner` 保留。
- 部署后用户已通过语音发起新任务；出现一个新会话 `session-4f81d77c-3fe5-4fb9-9e37-381da9a74ad9`（旧 `session-519e…` 保留未删）。新会话首条事件时间 12:59:34.919；第一条 `model/selection` 即 `qwen-token-plan-cn / deepseek-v4.1-flash-1214 / reasoningEffort: low`；首个 `request/header.config` 同样 `low`，`tools#130` 且工具列表含 **`cua_run_code`, `sky_batch`**。说明新默认思考强度、tool-sky-batch 注册与设置在运行中的 Host 已生效。（新会话由 host 上下文续新守卫或用户新建触发，日志本身无法区分；旧会话完整保留。）

## 2. 新会话首轮数据（同一任务尚未做配对 A/B；初步观测）

采样：新会话截至 13:00:38（3 turns 已现，第 3 轮刚开）；`node tools/perf/analyze-session.mjs <4f81…zstd>`：

| 指标 | 新会话 4f81…（1.0.0） |
|---|---:|
| model/selection & request/header | qwen-token-plan-cn / deepseek-v4.1-flash-1214 / **reasoningEffort = low** |
| tools | 130 个，含 `sky_batch` 与 `cua_run_code` |
| 轮数 | 3（completed 0、aborted:user 2、第 3 轮 open）——用户因播放进度主动打断换指令 |
| turn 1（B 站搜索并播放剧场版） | 38.4s，9 steps，首动作 1.66s，8 calls，工具 13.1s，模型侧≈25.3s（约 66%） |
| turn 2（用户打断改指令“从头播放”） | 24.7s，3 steps，首动作 5.41s，3 calls，工具 6.22s，模型侧≈18.4s |
| 合计（3 轮内有数据的前 2 轮） | duration 63.1s，toolMs 19.3s，modelMs≈43.8s（69.4%） |
| PTC 派发 | 24 次 / 7.26s；getApp 2 次 1.35s（旧 519e：41 次 34.5s）；screenshot 5 次 1.68s；getCapabilities 4 次 1.30s；mouseMove 2 次 0.78s；listWindows 3 次 0.50s；getState 1 次 0.19s（1 error） |
| cua_run_code | 11 次，19.3s，中位 1.37s，max 4.27s（旧 519e：45 次 107.0s，中位 1.69s，max 12.4s） |
| cacheRead | 628,032 总计 / 前三步每步约 48–70k（旧 519e：后段每步 330–356k） |

**解读（谨慎）**：
- 同一 provider/model 下，1.0.0 新会话首步仅用 ~48–70k 上下文而不是 33 万+；各步到达时间（assistant/message 相对 turn 开始）约 2.0、6.0、9.5、11.0、14.0、19.0、21.0、28.0s，单步多数约 2–5s，较旧会话后期 10–30s/步明显缩短；但这只是新会话首个真实任务，任务不同、用户中途打断两次，**不能当作严格 A/B 提升倍数**。
- 新任务（在 Chrome 打开 B 站并播放视频）不属于“已知精确标签表单”，模型没有调用 `sky_batch`，符合工具适用边界；本次也无从验证真实 Windows `setValue/invoke` 写入路径。
- 模型侧仍占约 69%（工具侧因播放视频的截图/移动/点击占 31%）；下一步收益需减少回合数（新 persona 的批量/句柄缓存、sky_batch 在表单任务中的真实使用）及继续配对 benchmark。


## 2b. 同一新会话继续运行到 13:02:28 的补充样本（仍非配对 A/B）

- `analyze-session.mjs`：4 轮（completed 2、aborted:user 2、error 0），合计 166.0s；工具 32.5s，模型侧≈133.5s（80.4%）；18 tool calls，全为 cua_run_code（3 turns 使用，completed CUA turns 1）；steps 21；PTC 32 次 / 9.46s；cacheRead 1,325,696；无错误轮。
- turn 3（完成，继续 B 站播放任务）：73.5s，6 steps，首动作 4.29s，5 calls，工具 12.2s，模型侧≈61.2s；turn 4（完成，纯回复/非 CUA）：29.5s，3 steps，工具 0.997s，模型侧≈28.5s。低思考下复杂检索任务单步仍需约 9–10s，说明 provider/model 本身的首 token/生成延迟与回合数仍是主因；1.0.0 的上下文、句柄缓存与批量路径有初步改善，但想进一步显著降时需在 Skydive 设置中显式改用更快的模型/路由（如官方 deepseek-flash），并让模型在表单类任务中实际命中 sky_batch。
- 该样本中用户通过语音持续交互，2 轮由用户主动打断；不把它们计为失败。正式收益结论待同题配对复测。


## 2c. 真机 `sky_batch` 验收（WinForms 夹具，2026-12-17 13:06–13:10）

- 夹具：`scratch/SkyBatchFixture` 标准 WinForms 两个 TextBox（Owner/Notes）+ Save Button + 独立状态 Label（Status: Idle → Saved），保存事件写 `saved.json`；无真实用户数据。
- **preview→run（turn5）**：用户授权后 preview 13:06:51 派发（mode preview）→ 13:07:00 返回 `status:"preview", changed:0, dispatched:0, reads:1, officialCalls:4, durationMs:9028`（冷启动）；run 13:07:07 → 13:07:09 返回 `status:"matched", changed:2, reads:4, setValues:2, invokes:1, officialCalls:10, durationMs:2564`；证据含 `Edit ... "Owner" = "Sam"`、`"Notes" = "Ready"`、`Text "Saved"`；`saved.json={"owner":"Sam","notes":"Ready"}`；最终回复 Saved.；turn5 33.4s / 3 steps / sky_batch 2 calls 11.6s / model≈21.8s。
- **direct run（turn7，优化后的授权直跑）**：prompt 明示精确编辑已授权；模型只调用一次 `sky_batch {op:'apply', mode:'run', fields:[["Owner","Alex"],["Notes","Final"]], submit:"Save", until:"Saved"}` → 2.705s 返回 `status:"matched", changed:2, reads:4, setValues:2, invokes:1, officialCalls:10`；证据 Owner="Alex"/Notes="Final"/Text "Saved"；`saved.json={"owner":"Alex","notes":"Final"}`；最终回复 Saved.；turn7 约 23.0s（含首次模型请求）→ 相比 preview+run turn5 的 33.4s **少 10.4s（约 31%）**、工具调用 2→1 次、工具耗时 11.6s→2.7s。
- 说明：turn6（13:09:39–41）被语音链路立即 abort、未发工具，不计入；session 4f81 的 7 turns（4 completed、3 aborted:user、0 error）；sky_batch 累计 3 calls/14.4s 全成功（中位 2.72s）。这次验证覆盖 WinForms 标准 Edit/Button 的 ValuePattern/InvokePattern；Chromium、WPF、WinUI、自绘控件尚未实测，`sky_batch` 仍为严格 fail-closed 的实验性快速路径，所有不确定场景回官方 `cua_run_code`。
- 未做的严格配对 A/B（同题、新会话、交替多轮）仍按 §3 执行；本节属于真实端到端验收 + 同任务两策略的直跑/预览对比。


## 2d. 负向采样：隔离 Edge/Chromium 表单（2026-12-17 13:11–13:15）

- 本地独立 Edge app 窗口（SkyBatch Web Fixture，标准 HTML 输入框/按钮）：用 exe 路径直接调用 sky_batch → `needs_window`（选择器绑定到离屏 `MSEdge` 后台条目，dispatched 0）；经只读 cua_run_code 找到实际条目 `MSEdge.127.0.0.1_/` + windowId `3081546` 后重试 → sky_batch 返回 `stopped`、`NATIVE_EXITED`/`NATIVE_IO: NATIVE_EOF`、changed 0、dispatched 0、mayHaveSideEffects false；同一窗口官方 `getAccessibilityTree({maxElements:500,maxDepth:12})` 也原生断开。说明此 Edge 窗口上官方 CUA provider 读取失败，sky_batch 正确停止且无写入；不纳入收益数据。测试窗口/服务已关闭，未产生网页 saved.json。
- 结论更新：sky_batch 真机正向证据限于标准 WinForms Edit/Button；Chromium/WebView/Edge、WPF、WinUI、自绘控件仍属未验证或受官方 provider 稳定性影响的边界；工具继续 fail-closed 并回退官方 `cua_run_code`。

## 3. 复测方案（待做，严格配对）

1. 用 `docs/PERF-BASELINE.md §4` 的 T1（取 519 turn4 原文）与 T2（519 turn43 原文），以及一个**已知标签表单**（用于验证 `sky_batch`）各做 ≥3 次，在**新会话**中交替跑 0.9.4 与 1.0.0（或旧配置 vs 新配置）；固定 provider/model；记录成功率、首动作、整轮、steps、模型侧≈、工具/PTC 方法次数与耗时、cacheRead。
2. `sky_batch` 专项：先用 `mode:"preview"` 观察匹配与证据（零写入），确认官方 `getState` 树能覆盖目标应用后再测 `run`；核对读回值、独立回执、无重复提交；若目标控件不支持 ValuePattern/Invoke 立即计失败并回退 cua_run_code，不作为收益样本。
3. 结果追加到本文件并更新 QA §22。
