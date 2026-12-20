# 语音接续与滚屏实测（1.3.0 → 1.3.3）

对象：修复注入后的第一轮真实会话 `session-17c028b7…`，12:10:09–12:16:11，共9个 turn、20个root工具调用、35个PTC dispatch。

## 1. “已记下，当前任务完成后接着做”从哪来

不是模型即兴说的，是 Skydive host 的 `queueVoiceUtterance()` 固定 status。旧路由只判断：

```ts
const busy = turnRunning || promptStarting || pendingPrompt !== undefined
```

只要官方 turn 还没发 `turn/end`，任何不是明确纠正/停止的语音命令都进软队列；旧提示承诺“当前任务完成后接着做”。但用户判断完成看的是桌面实际变化，模型仍有 trailing 收尾：等待下一次模型输出、解释结果、TTS 播完，最后才 turn/end。这个窗口里说话就被排到后面，且之前固定 `setTimeout`、模型首token延迟会进一步拉长窗口。

### 1.3.3 的状态化行为

- 工具**正在执行**（root tool call→result 之间）或已有排队语音：维持原软队列，避免打断有副作用的操作或重排/丢失用户已说的补充。
- 最近一个 root tool 已返回、模型尚未发出下一个工具调用：进入 `awaitingNextStep`。此时新的普通命令直接 `interject`，走已有 `preempt`：停旧尾流/TTS，旧 turn 结束后立即提交新指令，不再写“完成后接着做”。
- 模型发出无工具调用的收尾回答（`closingTurn`）：同样可直接被新命令取代。
- 一旦检测到下一工具调用delta/`tool/call`，或新一轮开始/结束/换会话，状态清零。
- 真正在工具执行中排队时提示改为“前一步还在执行，这条已排为下一步”，不再暗示任务已结束只是不执行。

证据：Host runtime新增用例真实走 `tool/call → tool/result → routeVoiceUtterance → onInterject → cancel → turn/end → 新prompt`；runtime文件 **70/70通过**。这是行为状态机与单测验证，仍应用户重启后由下一轮语音实测确认手感。

## 2. 最新实测的“冷却”不是左键冷却

同一轮实际时序：

| 时间 | 发生的事 | 结果 |
|---|---|---|
| 12:12:32 | `g.win.scroll({x:700,y:700,deltaLinesY:-6})` | `FOREGROUND_REQUIRED`（窗口不在前） |
| 12:12:34 | `g.chrome.activate()` | `FOREGROUND_DENIED`（Windows拒绝激活） |
| 12:12:54 | getScreenshot后读AX | native管道失败 `NATIVE_IO/NATIVE_EOF` |
| 12:13:15 | 重取句柄后读AX | `NATIVE_EXITED` |
| 12:13:21起 | 后续重取/截图 | `CUA_CIRCUIT_OPEN: 4 hard CUA failures…paused for54155ms`；用户说“翻看评论”实际一直未成功滚动 |

这里的20、36、40秒等待完全来自本仓库新增 `cua-progress-guard`，不是官方滚轮或左键节流。更糟的是分类器对拒绝消息里的 `latest NATIVE_EXITED` 再次匹配，每次被拒重试都把失败数从4增到5/6/7并重置60秒，模型越等越久。

已在1.3.2/1.3.3修复：

- `classifyHardFailures` 首先跳过自己生成的 `error.info.code === CUA_CIRCUIT_OPEN`；回归测试连续observe八次拒绝，失败总数、lastCode、openUntil都不变，时间到点后正常关闭。
- `tool-cua-progress-guard` **默认关闭**。混合统计前景/原生故障无法可靠判断真实停滞，初期把它默认打开是错误取舍。仍可显式 `DSH_SKYDIVE_PROGRESS_GUARD=1`/配置启用。

官方Windows CUA文档/实现另有两种相关等待，但量级不同：

- `scroll` 固定走系统指针滚轮输入，没有窗口消息路线；需要目标在前台。系统输入有 quiet gap默认500ms、最多等约1000ms；最近用户输入会报 `USER_ACTIVE`，不是长冷却。最新记录里未出现 `USER_ACTIVE`，不能把这次几十秒停顿归因于它。
- 官方 `drag`/click用左键，受hold/pacing和前台影响，不适合作为纯翻页首选。

## 3. 后续滚屏策略

1. **首选官方 `win.scroll` 滚轮**：`deltaLinesY:-6`向下、正数向上，每次-10..10；在页面内容空白边缘滚，不要在视频画面上滚（可能调音量），不要在输入框/弹幕/评论输入区域滚（会造成内层滚动）。滚后读新截图确认变化，少用固定多秒等待。
2. 若 `FOREGROUND_REQUIRED`：按官方要求一次 `activate()` 并重新观察；若 `FOREGROUND_DENIED`，不要循环激活。可试window-directed `pressKey('PageDown')`/`End`（该页面之前后台pressKey可用，但此轮尚未实际验证PageDown），不行就明确只差“把Chrome点到前台”。不能再让我们的守卫把这种情况升级成一分钟停顿。
3. **侧边滚动条拖拽只作后备**：`drag`要左键按住，受系统指针/前台/hit-test影响；视频站滚动条常很细或自动隐藏，还有覆盖元素，坐标脆弱。滚轮比拖滚动条快且语义清晰。
4. **结构化浏览器路线**：若用户希望后台、完全不抢前台并稳定翻页，最稳是专用loopback CDP Chrome + typed滚动（CDP `Input.dispatchMouseEvent` wheel或页面滚动），可跨过语音窗口抢占焦点的问题；它需要单独浏览器会话/登录，当前先不替换用户已登录的日常Chrome。本仓库 `sky_browser` 当前只提供inspect/fill/click/upload且默认关闭，并未宣称已有scroll。

1.3.3已把上述“wheel-first、不拖滚动条、不把CUA_CIRCUIT_OPEN当左键冷却、前台失败不循环activate”的规则写入persona。代码/规则可复测，用户需要正常重启以从磁盘加载1.3.3（主进程不会因文件覆盖自动替换已加载ESM）。
