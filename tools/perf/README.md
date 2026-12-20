# tools/perf — Skydive 会话性能分析

零依赖的 Node 24 脚本，读取 Skydive 会话日志（`session.v4.jsonl.zstd` 或解压后的 `.jsonl`），
输出每轮耗时、工具 / 官方 CUA PTC 细分、异常统计，用于性能基线与优化后复测。
不修改会话文件、不依赖 DSH 运行时。

另提供 `analyze-stream-latency.mjs`：从最终 `assistant/message.stream` 首个时间戳计算提供方
**首 token 延迟（TTFT）**与实际解码流时间，对比 root `cua_run_code`/`pwsh` 工具耗时，
并统计 `cua_run_code` 源码中字面 `setTimeout` 的声明上限、图像 offload 与失败重试。
用于判断慢在模型路由/上下文，还是桌面执行：

```powershell
node tools/perf/analyze-stream-latency.mjs <session.jsonl.zstd | session.jsonl> [--json] [--last N]
```

其中 `literalSleepMs` 是静态声明上界：条件分支可能不执行，或实际等待被页面耗时覆盖，不能直接当可节省墙钟。

## 用法

```powershell
# 仓库根目录
node tools/perf/analyze-session.mjs <session.jsonl.zstd | session.jsonl> [--json] [--last N] [--all]

# 人读汇总（默认显示最近 30 轮明细；工具/PTC/异常统计始终覆盖整场会话）
node tools/perf/analyze-session.mjs "$env:USERPROFILE\.dsh\sessions\--C-Users-OK~0020bandage-.dsh-dsh_skydive--\session-519e0c3d-fabd-4285-82d9-38edc6e4015c\session.v4.jsonl.zstd" --last 12

# 全量 JSON（复测对比用）；多个文件时输出数组。--out 以 UTF-8 落盘
node tools/perf/analyze-session.mjs <file1> <file2> --json --all --out result.json
```

- 默认 `--last 30`；`--all` 导出全部轮；`--json` 只输出 JSON（schema v1）。
- `--out FILE` 把 JSON 或人读文本按 UTF-8 写入文件（stdout 留空，stderr 提示 wrote）。Windows PowerShell 5.1 的
  `>` 重定向会把输出写成 UTF-16LE，导致 `JSON.parse` 失败；需要重定向时请用 `| Set-Content -Encoding utf8 out.json` 或 `--out`。
- 退出码：0 成功；1 读取/解压/解析失败（stderr 以 `analyze-session: ` 开头）；2 参数错误。
- 压缩支持：优先 `node:zlib.zstdDecompressSync`，并按 zstd 帧格式拆分**多帧拼接**日志
  （Node 内置解压只解第一帧，DSH 日志是多帧追加）；失败时回退外部 `zstd -dc`，或直接给解压后的 `.jsonl`。
  文件类型按内容魔数判断，不只看扩展名。

## 测试

```powershell
node --test tools/perf/analyze-session.test.mjs
```

覆盖：tool/call→tool/result 配对（并行、乱序、缺失 result、无 callId 兜底）、PTC 配对与分位数、
usage 汇总、error/aborted 计数、无工具最小轮样本、`--last/--all` 切片、空/旧日志容错、JSON 稳定字段、
多帧 zstd（合成夹具）与损坏文件报错。

## 口径

| 字段 | 定义 |
| --- | --- |
| `durationMs` | `turn/end.time − turn/start.time`（毫秒） |
| `steps` | 该轮不同 `step/start` 的 `data.step` 数；没有时回退 `assistant/message` 的不同 step；`stepsSource` 标明来源 |
| `firstAssistantMs` | turn/start → 该轮最早 `assistant/message`（首响应；无则 null） |
| `firstActionMs` | turn/start → 该轮最早 `tool/call`（首动作；无工具轮为 null） |
| `toolMs` | 该轮 `tool/call` → `tool/result` 按 callId 配对后的耗时**求和**；缺失 result 的调用不计耗时，`unpairedToolCalls` 计数 |
| `modelMsApprox` | `durationMs − toolMs`，**近似**：含请求排队、推理、流式与 harness 循环；并行工具会重复计时，可能偏小甚至为负 |
| `assistantMessages` / `usageMessages` | `assistant/message` 条数 / 其中带 `usage` 的条数（可作“模型请求数”的代理） |
| `cacheReadTokens` / `inputTokens` / `outputTokens` / `totalTokens` | 每轮 `assistant/message.usage` 逐条求和；本日志 input 是未命中缓存的新增输入，totalTokens ≈ input+output+cacheRead |
| `tools[]` | 按 tool name：count（全部调用）/ paired / unpaired / errors（配对结果 isError）/ totalMs（配对求和）/ medianMs（标准中位，偶数取平均后四舍五入）/ maxMs |
| `ptc.totalMs` | `tool/ptc-dispatch-start` → `tool/ptc-dispatch` 按 `subCallId` 配对的耗时；未配对的 start / dispatch 分别计数，不计耗时 |
| `ptc.methods[]` | 按 `arguments.method`：count（dispatch 总数）/ paired / errors（`isError === true`）/ totalMs / medianMs / p90Ms / maxMs；P90 用最近秩（nearest-rank，第 ⌈0.9n⌉ 个） |
| `ptc.slowest[]` | 有配对耗时的最慢 10 次调用：method、params 的单行截断摘要（≤140 字符）、durationMs、isError、subCallId、rootCallId、turn、step |
| `anomalies.errors` | `turn/end.reason.kind === 'error'` 的轮数、分类计数（从 error.message 内嵌 JSON 的 `type`/`code` 提取，如 `data_inspection_failed`、`Arrearage`）、样本 |
| `anomalies.aborted` | `reason.kind === 'aborted'` 的轮数及 `reason.reason.kind` 分布（如 `user`） |
| `anomalies.noToolTurns` | 零工具调用轮按耗时升序的前 5 个样本（含 steps / assistantMessages / status） |

整场汇总（`summary`）始终覆盖全部轮；`turnsRange`/`turns` 只是按 `--last`/`--all` 的展示切片。

## 容错

- 缺字段 / 旧版日志：turn 号缺失时沿用最近打开的 turn 或自增编号；callId 或 result 的 toolCallId 缺失时按同轮
  FIFO 配对；没有 `step/start` 用 `assistant/message` 的 step 计数；没有 `turn/end` 的轮 `durationMs`/`modelMsApprox`
  为 null、status `unknown`；model/selection、request/header、request/context 缺失时对应字段为 null。
- 非 JSON 行跳过并在 `source.warnings` 计数；全空文件返回零值报告而不是抛错。
- 不是 zstd 也不是 JSONL、截断帧、校验失败等抛出带路径与原因的 Error；CLI 打印到 stderr 并退出 1。
- 空会话（只有 seed / session 行）正常输出 0 轮报告。
