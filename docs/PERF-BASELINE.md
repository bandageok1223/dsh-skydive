# dsh-skydive 性能基线（优化前，0.9.4 → 1.0.0 阶段）

采集时间：2026-12-17（Asia/Shanghai），只读分析 `~/.dsh/sessions` 下 Skydive 会话日志（`session.v4.jsonl.zstd`）。
分析工具：`tools/perf/analyze-session.mjs`（零依赖 Node 24，内置 zstd 多帧解压）。
说明：下文所有时间均为 **UTC**（本地为 UTC+8）；「模型侧」均为近似值（见 §1 口径）。

## 0. 数据来源

会话目录：`~/.dsh/sessions/--C-Users-OK~0020bandage-.dsh-dsh_skydive--/`

| 会话目录（前缀） | 压缩大小 | 文件 mtime (CST) | SHA-256 前 16 位 | 备注 |
| --- | ---: | --- | --- | --- |
| `session-519e0c3d-fabd-4285-82d9-38edc6e4015c` | 1,347,589 B | 2026-12-17 12:11:08 | `32bb8211cbbc2b91` | 最新、主样本 |
| `session-2a9f5b1a-2460-486d-bab1-206ea2ef28f3` | 309,001 B | 2026-12-16 18:06:07 | `ed71fe6434a1403c` | 较早，含旧式工具（open_app/input_text 等） |
| `session-c270a142-c76f-4fe2-b902-a1c6c820416a` | 266,179 B | 2026-12-16 18:49:37 | `cf963a4749b555ac` | 任务里写作 `c749…` 的第三个会话；目录中不存在 `c749` 前缀，按「名称以目录为准」取此会话 |
| `session-749ad219-a38b-4031-8935-519ce6148f5d` | 416 B | 2026-12-16 16:19:09 | `6aa432e36a4c2f1f` | `agentPreset: standard`，仅 5 条 seed 事件，0 轮 |

> 若会话继续写入，文件大小/哈希会变化；本文数字对应上表快照。复测请记录新会话的路径与哈希。

## 1. 测量口径（务必先读）

由 `tools/perf/analyze-session.mjs` 从事件流直接计算，完整定义见 `tools/perf/README.md`：

- **每轮耗时** `durationMs = turn/end.time − turn/start.time`。
- **steps**：不同 `step/start.data.step` 的个数；缺失时回退到 `assistant/message` 的不同 step。
- **工具耗时** `toolMs`：`tool/call` → `tool/result` 按 callId 配对的 `result.time − call.time` **求和**（同轮并行调用各自计时、会重叠；缺失 result 的调用不计耗时，只计调用数）。
- **模型侧估算** `modelMsApprox = durationMs − toolMs`。它包含请求排队、模型推理、流式传输与 harness 循环开销，**是近似值**；并行工具重叠可能让它偏小甚至为负；aborted/error 轮也计入。
- **首响应/首动作**：`firstAssistantMs = 首个 assistant/message.time − turn/start.time`；`firstActionMs = 首个 tool/call.time − turn/start.time`。
- **token**：每轮对 `assistant/message.usage` 逐条求和。本日志的 `inputTokens` 是**未命中缓存的新增输入**，`totalTokens ≈ input + output + cacheRead`；`cacheReadTokens` 是每步重读的缓存上下文。`usageMessages` 是带 usage 的 assistant/message 条数（可当「模型请求数」的代理）。
- **工具汇总**：按 tool name 的调用数、配对/未配对、error 结果数、配对耗时合计、中位数（偶数取平均后四舍五入）、最大。
- **官方 CUA PTC 细分**：`tool/ptc-dispatch-start` → `tool/ptc-dispatch` 按 `subCallId` 配对，method = `arguments.method`；统计次数、合计、中位、**P90（nearest-rank，第 ⌈0.9·n⌉ 个）**、最大、`isError` 数；另列最慢 10 次及其参数摘要。
- **异常**：`turn/end.reason.kind` 为 `error` 的分类（解析 error.message 内嵌 JSON 的 `type`/`code`，如 `data_inspection_failed`、`Arrearage`）、`aborted`（含 `reason.reason.kind`，如 `user`）、无工具轮中最快的样本。

**全局 caveats**

1. 519 有 84 轮但只有 **17 completed、61 aborted(user)、6 error**；其中**完成的带 `cua_run_code` 轮只有 2 个（turn 4、turn 43）**。本节的所有比例都受这 2 个样本与大量用户中止轮影响，不能当作稳定任务成功率或普遍性能。
2. 轮耗时合计（如 519 的 2,493.2s = 41.6 分钟）与事件墙钟跨度（17.35 小时）不同：后者包含轮与轮之间用户离开/思考的 idle 时间。
3. 历史数据只反映当时的模型、网络、上下文与任务分布；**benchmark 与历史数据不代表未来**，优化效果必须以同任务 A/B 复测（§4）为准。
4. 519 的 PTC 66.5s 小于 cua_run_code 工具总耗时 107.0s：后者还包含 cua_run_code 的 JS 执行/进程开销等；两者不是同一口径，不能直接相加或互相替代。

## 2. 四场会话总览

| 会话 | preset | 事件跨度（UTC） | 轮数：完成 / 中止 / 错误 | 轮耗时合计 | 工具配对耗时 | 模型侧≈ | 模型占比 | steps | tool 调用 | 带 cua_run_code 的轮（完成） | PTC 次数 / 耗时 | cacheRead | input（未缓存） | output | cacheHit |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **519e** | computer-use | 12-16 10:50:18 → 12-17 04:11:08（17h20m50s） | 84：17 / 61 / 6 | 2,493.2s | 174.8s | 2,318.4s | 93.0% | 199 | 129 | 13（2） | 214 / 66.5s | 33,912,000 | 165,989 | 197,412 | 99.5% |
| **2a9f** | computer-use | 12-16 06:40:14 → 10:06:07（3h25m53s） | 16：7 / 9 / 0 | 680.1s | 348.4s | 331.7s | 48.8% | 49 | 37 | 2（1） | 17 / 112.5s | 3,412,864 | 194,572 | 26,618 | 94.6% |
| **c270a** | computer-use | 12-16 10:07:08 → 10:49:37（42m30s） | 5：3 / 2 / 0 | 388.6s | 96.7s | 291.9s | 75.1% | 34 | 30 | 5（3） | 148 / 35.0s | 2,533,312 | 104,297 | 28,777 | 96.0% |
| **749ad** | standard | 12-16 08:15:47 → 08:19:10（202.8s） | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 / 0 | 0 | 0 | 0 | — |

四场均为 `qwen-token-plan-cn / deepseek-v4.1-flash-1214`（2a9f 初始 `reasoningEffort=high`，随后 header `change` 变为 `max`；其余为 `max`）；519/2a9f/c270a 的最后 `request/header` 均为 `reasoningEffort=max, maxTokens=384000`，`request/context.contextWindow=1000000`。

关键对比：

- **519 以模型侧为主**：模型侧估算占 93.0%，工具侧仅 7.0%；两个 completed CUA 轮的模型占比为 76.7% / 87.0%。
- **2a9f 恰好相反**：工具 51.2% > 模型 48.8%，主要由单次 `getApp` 106.1s 的离群值和 `pwsh` 217.4s（max 118.3s）拉高；说明其他任务形态下工具侧也能成为主因，PTC `getApp` 长尾在会话间都存在。
- **c270a**：模型 75.1% / 工具 24.9%；PTC 148 次 35.0s 中 `pressKey`(42)+`typeText`(36) 共 78 次却只占 8.74s，`getApp` 8 次占 9.94s、`screenshot` 23 次占 7.83s。
- **749ad** 没有发生任何轮次（standard preset，仅 seed 行），只用于验证脚本对空/旧日志的容错。

## 3. 最新会话 519… 详细基线

### 3.1 元信息与状态分布

- sessionId `session-519e0c3d-fabd-4285-82d9-38edc6e4015c`，agentPreset `computer-use`，cwd `C:\Users\OK bandage\.dsh\dsh_skydive`，created `2026-12-16T10:50:18.085Z`。
- 模型：`qwen-token-plan-cn / deepseek-v4.1-flash-1214 / reasoningEffort=max / maxTokens=384000 / contextWindow=1000000`（5 次 `request/header`：initial、series、resume×3，配置相同）。
- 84 轮；`completed` 17、`aborted:user` 61、`error` 6（5× `data_inspection_failed` + 1× `Arrearage`）。
- 轮耗时合计 2,493.2s（41.6 分钟）；事件墙钟跨度 62,450.2s（17h20m50s）。
- 首动作（turn/start → 首个 tool/call）：全 84 轮中 23 轮有工具调用，首动作中位 **11.25s**、平均 **20.26s**；turn 4 / turn 43 分别为 2.65s / 5.68s。

| 状态 | 轮数 | 轮耗时合计 | 占轮耗时 | 其中工具配对耗时 | 由轮耗时推算的模型侧≈ |
| --- | ---: | ---: | ---: | ---: | ---: |
| completed | 17 | 703.8s | 28.2% | 70.7s | 633.1s |
| aborted:user | 61 | 1,708.4s | 68.5% | 100.7s | 1,607.7s |
| error | 6 | 81.0s | 3.3% | 3.4s | 77.6s |

> 61 个 aborted(user) 轮消耗了 68.5% 的轮耗时；耗时前 10 的轮里 9 个是 aborted —— 模型侧等待与用户放弃强相关，是「慢」的真实体感来源之一。

**耗时前 10 的轮**

| turn | 耗时 | steps | tool 调用 | 工具耗时 | 模型侧≈ | 状态 |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 43 | 488.2s | 42 | 41 | 63.4s | 424.8s | completed |
| 12 | 316.3s | 6 | 5 | 2.0s | 314.3s | aborted:user |
| 13 | 257.4s | 18 | 17 | 19.5s | 237.9s | aborted:user |
| 8 | 158.5s | 3 | 2 | 0.8s | 157.6s | aborted:user |
| 10 | 123.5s | 1 | 0 | 0.0s | 123.5s | aborted:user |
| 5 | 108.5s | 7 | 11 | 5.4s | 103.1s | aborted:user |
| 71 | 96.1s | 7 | 7 | 17.2s | 78.9s | aborted:user |
| 40 | 95.2s | 4 | 3 | 1.4s | 93.8s | aborted:user |
| 74 | 67.0s | 5 | 5 | 8.9s | 58.0s | aborted:user |
| 82 | 53.8s | 4 | 3 | 9.6s | 44.2s | aborted:user |

### 3.2 两个完成的带 `cua_run_code` 轮（唯一的 completed CUA 样本）

| turn | 耗时 | steps | assistantMessages / usageMessages | tool 调用 | cua_run_code 调用 | 工具耗时 | 模型侧≈（占比） | 首响应 / 首动作 | PTC 次数 / 耗时 | turn cacheRead | input | output |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 31.3s（31,253ms） | 7 | 7 / 7 | 6 | 5 | 7.274s（23.3%） | 23.979s（76.7%） | 2.651s / 2.652s | 16 / 5.1s | 380,352 | 18,586 | 2,026 |
| 43 | 488.2s（488,213ms） | 42 | 42 / 42 | 41 | 15 | 63.400s（13.0%） | 424.813s（87.0%） | 5.676s / 5.677s | 94 / 24.5s | 12,708,288 | 33,249 | 44,287 |

- turn 4：短 GUI 任务（打开记事本输入并截图），工具侧 7.3s 中 PTC 5.1s；模型侧≈24s，占 76.7%。
- turn 43：长链路 42 步，15 次 `cua_run_code` 触发 94 次 PTC（平均 6.3 次/调用），仅 PTC 24.5s 就占该轮工具耗时 38.7%；单轮重读缓存 1,270.8 万 token，占全场的 37.5%。
- 整个 519 中工具耗时全部 129 次调用都能配对（0 未配对、0 孤立 result），PTC 214/214 全配（0 未配对 start、0 孤立 dispatch）。

### 3.3 工具汇总（整场 519）

| tool name | count | paired | unpaired | errors | 合计 | 中位 | 最大 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| cua_run_code | 45 | 45 | 0 | 3 | 107.0s | 1.69s | 12.4s |
| pwsh | 82 | 82 | 0 | 3 | 67.4s | 448ms | 5.36s |
| web_search | 1 | 1 | 0 | 1 | 438ms | 438ms | 438ms |
| load_workspace_dependencies | 1 | 1 | 0 | 0 | 5ms | 5ms | 5ms |

7 个 tool result 被标 error（cua 3、pwsh 3、web_search 1）。工具耗时合计 174.8s，其中 `cua_run_code` 107.0s（61.2%）、`pwsh` 67.4s（38.6%）。

### 3.4 官方 CUA PTC 派发细分（519，共 214 次 / 66.5s / 8 个 isError）

| method | 次数 | 错误 | 合计 | 中位 | P90 | 最大 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **getApp** | **41** | 3 | **34.5s** | 582ms | 676ms | **9.55s** |
| screenshot | 27 | 1 | 9.16s | 331ms | 441ms | 457ms |
| listWindows | 40 | 0 | 6.08s | 152ms | 173ms | 183ms |
| pressKey | 31 | 0 | 5.61s | 140ms | 266ms | 336ms |
| listApps | 20 | 0 | 4.10s | 152ms | 167ms | 1.21s |
| getCapabilities | 43 | 0 | 3.71s | 36ms | 49ms | 1.40s |
| getState | 3 | 2 | 1.48s | 400ms | 686ms | 686ms |
| findApps | 3 | 0 | 1.24s | 432ms | 434ms | 434ms |
| click | 2 | 1 | 383ms | 192ms | 369ms | 369ms |
| activate | 1 | 1 | 171ms | 171ms | 171ms | 171ms |
| typeText | 2 | 0 | 86ms | 43ms | 53ms | 53ms |
| show | 1 | 0 | 19ms | 19ms | 19ms | 19ms |

**最慢 10 次 PTC 调用**

| # | method | 耗时 | isError | turn | 参数摘要（截断） |
| ---: | --- | ---: | --- | ---: | --- |
| 1 | getApp | 9.55s | 否 | 71 | `{"selector":"io.github.clash-verge-rev.clash-verge-rev"}` |
| 2 | getApp | 3.57s | 否 | 43 | `{"selector":"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"}` |
| 3 | getCapabilities | 1.40s | 否 | 13 | `{}` |
| 4 | listApps | 1.21s | 否 | 15 | `{}` |
| 5 | getCapabilities | 1.04s | 否 | 4 | `{}` |
| 6 | getApp | 790ms | 否 | 13 | `{"selector":"Chrome"}` |
| 7 | getApp | 752ms | 否 | 71 | `{"selector":"D:\\clash verge\\clash-verge.exe"}` |
| 8 | getState | 686ms | **是** | 71 | `{"appHandle":"824cb2d963fa4d3980dc34514ceb93f2","windowId":"7081284","maxElements":500,"maxDepth":20}` |
| 9 | getApp | 676ms | 否 | 4 | `{"selector":"Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"}` |
| 10 | getApp | 652ms | 否 | 81 | `{"selector":"Chrome"}` |

**读数**

- PTC 总耗时 66.5s ≈ `cua_run_code` 工具总耗时 107.0s 的 **62%**，是工具侧最集中、最可优化的一块。
- 三类重复发现/捕获占了大头：`getApp`(41) + `listWindows`(40) + `screenshot`(27) = **108 次 / 49.7s = PTC 总耗时的 74.8%**；再加 `getCapabilities`(43)、`listApps`(20) 等发现类调用，说明每次 `cua_run_code` 都在反复重新拿 app/window 句柄、重新截图。
- `getApp` 虽然有 41 次、中位 582ms，但被 **2 次 >1s 的长尾**（9.55s + 3.57s = 13.12s，占 getApp 总耗时的 38%）拉高：`getApp` 总耗时 34.5s 占 PTC 的 51.9%。长尾与方法调用模式（同一 selector 反复重查、如 Chrome 在 turn 43/81/13 重复出现）值得优先缓存/复用。
- 动作类 `pressKey` 31 次 5.61s、`typeText` 2 次 86ms、`click` 2 次 383ms —— 真正的“操作”开销远小于发现/截图。
- 94/214 次 PTC（43.9%）集中在 turn 43 一轮、24.5s；turn 4 也有 16 次 / 5.1s —— 多步任务中的重复 PTC 随轮次增长，而不是每步固定成本。

### 3.5 上下文 / cacheRead 增长

每步 `assistant/message.usage.cacheReadTokens` 是上下文规模的直接读数；每轮 `cacheReadTokens` 是各步之和。

| turn | usage 消息数 | 首步 cacheRead | 末步 cacheRead | 该轮 cacheRead 合计 | 未缓存 input | output |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1 | 45,568 | 45,568 | 45,568 | 541 | 46 |
| 4 | 7 | 46,208 | 65,536 | 380,352 | 18,586 | 2,026 |
| 13 | 17 | 155,008 | 203,264 | 3,178,112 | 12,783 | 45,868 |
| 18 | 3 | 207,552 | 208,064 | 623,488 | 453 | 680 |
| 43 | 42 | 268,032 | 330,240 | 12,708,288 | 33,249 | 44,287 |
| 70 | 2 | 333,312 | 333,824 | 667,136 | 685 | 854 |
| 71 | 7 | 334,336 | 345,280 | 2,364,736 | 10,638 | 2,144 |
| 74 | 5 | 345,856 | 347,648 | 1,733,504 | 1,806 | 1,854 |
| 76 | 2 | 348,160 | 348,672 | 696,832 | 797 | 684 |
| 81 | 2 | 350,208 | 351,232 | 701,440 | 1,815 | 1,478 |
| 82 | 3 | 352,768 | 355,392 | 1,062,464 | 2,826 | 672 |
| 84 | 1 | 355,840 | 355,840 | 355,840 | 1,111 | 224 |

**分段统计（按每条 assistant/message.usage 的 cacheRead）**

| 区段 | 有 usage 的轮 | usage 消息数 | 平均 cacheRead/步 | 中位 | 最小 | 最大 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| turn 1–42 | 16 | 58 | 154,719 | 189,952 | 45,568 | 266,112 |
| turn 43–84 | 22 | 78 | 319,722 | 328,192 | 268,032 | 355,840 |
| 其中 turn 70–84 | 7 | 22 | 344,634 | 346,624 | 333,312 | 355,840 |

- 每步上下文从 ~45.6k（turn 1）一路爬到 ~65.5k（turn 4）、~330.2k（turn 43 末）、**355,840（turn 84 的最后一条消息）**；后段稳定在 ~333k–356k/步，与 lead 的初步观察一致。
- 全场共有 153 条 `assistant/message`，其中 136 条带 usage、分布在 38 个轮；总 cacheRead **33,912,000** vs 未缓存 input 仅 165,989（cache 命中率 99.5%）。虽然缓存命中高，但**每步重读上下文体积放大了约 7.8 倍（45.6k→355.8k）**，长任务（turn 43 单轮 12.7M cached tokens）里每次工具结果/截图/状态文本继续塞进上下文后，每步都要重付这笔读取与传输成本。
- 注意：`usageMessages`（请求响应代理数）199 steps 中只有 153 条 assistant/message、136 条带 usage，另有 46 条 `assistant/attempt`（其中相当一部分来自被中断/报错的轮）。用轮耗时与 steps 评估模型步数时，应同时看 `assistantMessages` 与 `usageMessages`。

### 3.6 异常与样本

- **error 轮 6 个**：`data_inspection_failed` 5（turn 76–80，400 `Input data may contain inappropriate content`）、`Arrearage` 1（turn 25，400 账户欠费）；合计 81.0s 轮耗时。其中 turn 76 仍带 2 次工具调用/38.0s。
- **aborted 轮 61 个**，全部 `reason.kind = user`（无系统取消）；占 68.5% 轮耗时。
- **无工具轮 61 个**；最快的样本：turn 37 155ms（steps 1，assistantMessages 0）、turn 38 253ms、turn 53 282ms、turn 34 461ms、turn 27 475ms —— 全部为 `aborted:user`、0 输出/0 token。这些是“用户立刻打断”的轮，**不能**当作模型延迟基线；真正的单步模型耗时看有 assistant/message 的轮（如 turn 10 单步 123.5s、turn 8 158.5s，aborted:user 但有模型输出）。
- **tool result error 7 个**（cua_run_code 3、pwsh 3、web_search 1）；PTC `isError` 8 次；无未配对工具调用（129/129），无孤立结果；PTC 214/214 全配。
- `source.warnings` 为空：所有行 JSON 可解析、压缩包由多帧 zstd 正常解出（内置 `node:zlib.zstdDecompressSync` 逐帧解压，未依赖外部 CLI）。

## 4. 优化后如何复测（A/B 方案）

> 之后 lead 优化完成，用同一脚本重跑并把结果追加到 `docs/PERF-RESULTS.md`（本节只定义方法）。

### 4.1 A/B 构型

- **A（baseline）**：优化前构建（建议为 0.9.4 或当前 519 同阶段构建，存档二进制/包）。
- **B（candidate）**：1.0.0 候选构建。
- 两个臂使用**同一台机器、同一显示分辨率/缩放、同一 provider/model/reasoningEffort/maxTokens、同一 computer-use preset、同一 approval/sandbox 设置**；固定初始桌面状态（关闭记事本/计算器/Chrome 等，或统一预设窗口）。同一时间段交叉运行，避免网络前/后差异。
- 每次运行**新建一个 Skydive 会话**（不复用 519、不复用上一轮上下文）；记录 sessionId、日志路径、文件 mtime/SHA-256。运行顺序交替（A-B-B-A，或随机化），每组至少 3 个有效运行、推荐 5 个；如可能，先各跑 1 次做热身并丢弃。**不要手动打断**；aborted/error 按失败/异常单独记录并照常计入统计分母（同时给出仅 completed 的中位数）。

### 4.2 固定任务

| 任务 | 指令（与基线同题） | 成功判据 | 519 历史参照 |
| --- | --- | --- | --- |
| **T1 短 GUI** | `用电脑操作在记事本里输入 frame check，然后截图确认。`（519 turn 4 原文） | 记事本出现 `frame check` 且有一次确认截图（可由会话 tool 结果/屏幕核对） | 31.3s，7 steps，6 tools（5 cua），tool 7.27s，model≈23.98s，PTC 16/5.1s，首动作 2.65s，cacheRead 380,352 |
| **T2 长 GUI** | 519 turn 43 的用户指令原文（从会话日志的用户消息取；同一文本 A/B 共用）。若需自定长任务，预先写成固定文本并两臂复制粘贴，**不要中途改题** | 任务要求的最终 GUI 状态/截图证据达成，且 turn completed（无 error/abort） | 488.2s，42 steps，41 tools（15 cua），tool 63.4s，model≈424.8s，PTC 94/24.5s，首动作 5.68s，cacheRead 12,708,288 |

> T1/T2 的历史值来自同一场会话的不同时间点（上下文与系统负载不同），只能作方向性参照；**A/B 对照必须用同题新跑**。如 A 臂选优化前构建，T1/T2 各跑 ≥3 次；用脚本对比两臂。

### 4.3 必看指标与采集方式

| 指标 | 来源字段（`analyze-session.mjs --json --all`） | 说明 |
| --- | --- | --- |
| **整轮耗时** | `turns[].durationMs`（median / P90，按臂×任务） | 主指标；仅对 `status=completed` 的成功轮比中位，另列全尝试（含 abort/error） |
| **首动作 / 首响应** | `turns[].firstActionMs`、`turns[].firstAssistantMs` | 体感“马上动起来”的核心；无工具轮用首响应 |
| **模型步数** | `turns[].steps`（辅助 `stepsSource`、`assistantMessages`） | 是否减少了来回步数 |
| **请求数** | `turns[].assistantMessages` / `turns[].usageMessages`（代理） | 每次模型响应对应一条 assistant/message；若后续 host 增加 `model/request` 埋点则改用真实 count |
| **工具耗时** | `turns[].toolMs`、`tools[].totalMs/medianMs/maxMs`、`ptc.totalMs`、`ptc.methods[].totalMs/medianMs/p90Ms/maxMs` | 工具侧占比由 `summary.toolShareApprox` 与 `modelShareApprox` 看；重点盯 `cua_run_code`、`pwsh` 与 PTC `getApp/listWindows/screenshot/getCapabilities` 的次数与合计 |
| **工具调用次数** | `turns[].toolCalls`、`turns[].cuaRunCodeCalls`、`ptc.methods[].count`、`ptc.total.dispatches` | 去重/复用是否生效（getApp/listWindows/screenshot 的次数应先降） |
| **cacheRead / 上下文** | `turns[].cacheReadTokens`、`turns[].inputTokens/outputTokens`、`summary.totalCacheReadTokens`、`summary.cacheHitRate` | 每步 cacheRead 取自原始事件 `assistant/message.usage.cacheReadTokens`（当前脚本按轮求和；复测表格建议同时记录末步 cacheRead，即上下文大小） |
| **成功率 / 稳定性** | `turns[].status`、`summary.statusCounts`、`summary.completedTurns / abortedTurns / errorTurns`、`anomalies.*`、`tools[].errors`、`ptc.errors` | 成功轮 = `completed` 且任务验证通过；同时报告 aborted/error/工具错误与是否完成 |
| **PTC 长尾** | `ptc.slowest[]`、`ptc.methods[].maxMs/p90Ms` | getApp 的 >1s 长尾是否消除或缓存复用 |

**建议的验收方向（需 lead 确认，不是现有实测结论）**：T1/T2 成功轮 median 耗时不升、最好显著下降（例如 ≥25%）；首动作 median 下降；steps / cua_run_code 次数 / PTC 次数下降（尤其 getApp、listWindows、screenshot）；每步 cacheRead 不膨胀（或下降）；成功率不降、aborted/error 不增。任一项（尤其成功率）变差都不能算优化成功。

### 4.4 复测命令

```powershell
# 仓库根目录；对新会话逐个导出 JSON（--all 必须带上，否则 JSON 只含最近 30 轮）
# --out 直接按 UTF-8 写文件（PowerShell 5.1 的 ">" 会写成 UTF-16，JSON.parse 会失败）
node tools/perf/analyze-session.mjs "<new-session>/session.v4.jsonl.zstd" --json --all --out perf-b-1.json
node tools/perf/analyze-session.mjs "<a-session>/session.v4.jsonl.zstd" "<b-session>/session.v4.jsonl.zstd" --json --all --out arm-pair.json

# 人读核对（--last 30 默认；工具/PTC/异常统计始终整场）
node tools/perf/analyze-session.mjs "<new-session>/session.v4.jsonl.zstd" --last 30

# 分析脚本自身测试
node --test tools/perf/analyze-session.test.mjs
```

对比时至少输出：各臂各任务的运行数、成功/abort/error 数、成功轮 duration median/P90、首动作 median、steps 中位、assistantMessages/usageMessages、toolMs 与 modelMsApprox 及占比、cua_run_code 次数与耗时、PTC 总次数/耗时、`getApp/listWindows/screenshot/getCapabilities` 次数与合计、turn cacheRead 合计与末步 cacheRead（上下文）、tool/PTC error 数。把原始 JSON 文件路径/哈希写进 `docs/PERF-RESULTS.md`，便于追溯。

## 5. 后续 host 可能新增的埋点字段（占位，当前不存在）

现有日志已能算本基线；若 1.0.0 优化过程中加入以下埋点，复测会更精确（分析器对未知事件/字段已天然忽略，后续可无缝读取）：

| 事件 / 字段（建议） | 含义 | 解决当前口径的什么问题 |
| --- | --- | --- |
| `model/request` `{requestId, turn, step, startedAt, queueMs, ttftMs, firstTokenAt, endedAt, streamMs, headerHash}` | 每次模型请求一条，关联 `assistant/message`（加 `requestId`） | 把「模型侧≈」拆成排队 / 首 token / 流式；精确统计请求数、重试数；不再用 duration−toolMs 近似 |
| `assistant/message.usage` 增加 `cachedTokens` 或字段别名 | 统一缓存读 token 名称/计算口径 | 跨 provider 兼容；现有 `cacheReadTokens` 已够用 |
| `tool/result` 增加 `queueMs`, `aborted`, `hostOverheadMs` | 工具排队与宿主开销、被中断标记 | 区分工具执行 vs 宿主等待；避免把 aborted 混入工具耗时 |
| `tool/ptc-dispatch` 增加 `phase`（`discovery`/`capture`/`inspect`/`action`）、`hostOverheadMs`、`cacheHit`（复用 appHandle/windowId） | 给每次 PTC 调用打可归因标签 | 直接度量 getApp/listWindows/screenshot 的重复发现与复用收益；当前 `getApp` 长尾只能看耗时分布 |
| `tool/call` 增加 `dedupeKey` / `reusedHandle` | 调用级缓存复用标记 | 衡量去重/缓存策略是否生效（不靠推断） |
| `turn/end` 增加 `perf: { firstActionMs, modelRequests, toolRequests, toolMs, modelMsApprox, invalidatedToolCalls, contextTokensAtStart/End }` | 宿主直接落盘每轮汇总 | 与脚本派生值交叉校验；记录上下文起止 token |
| 任务级 `bench` 标记 `{taskId, arm: 'A'|'B', run: 1..N, success: boolean, verifier}` | 把 A/B 运行与业务任务绑定 | 计算业务成功率、做配对统计；不依赖事后人工对应 |

埋点不影响当前解析：`analyze-session.mjs` 只读取既有事件与字段，未知字段一律忽略。

## 6. 附：复现本文数字

```powershell
$root = "$env:USERPROFILE\.dsh\sessions\--C-Users-OK~0020bandage-.dsh-dsh_skydive--"
node tools/perf/analyze-session.mjs "$root\session-519e0c3d-fabd-4285-82d9-38edc6e4015c\session.v4.jsonl.zstd" --last 84
node tools/perf/analyze-session.mjs "$root\session-2a9f5b1a-2460-486d-bab1-206ea2ef28f3\session.v4.jsonl.zstd" --last 40
node tools/perf/analyze-session.mjs "$root\session-c270a142-c76f-4fe2-b902-a1c6c820416a\session.v4.jsonl.zstd" --last 40
node tools/perf/analyze-session.mjs "$root\session-749ad219-a38b-4031-8935-519ce6148f5d\session.v4.jsonl.zstd"
# JSON（全量轮）示例：
node tools/perf/analyze-session.mjs "$root\session-519e0c3d-fabd-4285-82d9-38edc6e4015c\session.v4.jsonl.zstd" --json --all --out 519.json
```

本文 §3.5 的分段 cacheRead 与每轮首/末步 cacheRead 是直接从同一日志的 `assistant/message.usage.cacheReadTokens` 按 turn 聚合（脚本已提供每轮合计；首/末步为派生补充口径）；§3.2 的 PTC 按 turn 归组由 `rootCallId → tool/call.turn` 映射得到。其余表格数字均可用上述命令复现。
