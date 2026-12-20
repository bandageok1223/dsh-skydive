# 为什么“动作做完了还在复查”会挡住下一句：公开 GPT Skydive 资料与 DSH 1.3.4 的处置

## 1. 可以核实的 GPT Skydive 信息

OpenAI 没有公开 Skydive 的客户端/服务端源码、队列数据结构的内部实现。“GPT 的 Skydive 怎么排队”无法从公开资料逐行核对，不能把猜测当源码结论。可核实的官方公开描述来自 [Meet Skydive](https://openai.com/index/meet-skydive) 与 [GPT‑6.1 Terra Skydive addendum](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)（本仓库此前调研见 [研究资料册](RESEARCH-REALTIME-CUA-2026-12.md)）：

- 实时连续输入：桌面画面持续送入模型，语音以原始音频流连续入模；不是只能等一整句转写成文本、跑完一个回合再听下一句。
- 可边做边纠偏：用户能在模型观察、操作过程中打断并改变意图；新语音与看到的新画面成为下一步决策上下文，不必等旧答案全部说完。
- 全栈实时化：推理栈及模型到电脑的连接软件都为实时音视频/控制优化；官方的数倍速度来自模型+输入流+执行桥共同提升，不是某个“点击函数”单独提速。
- 官方同样承认仍受应用/网页自身响应速度限制，速度提升不等于每个动作一次成功。

第三方 [howtomakeaname/dsh-skydive](https://github.com/howtomakeaname/dsh-skydive) 受过 ChatGPT Skydive/Freefall 启发，但它是独立实现，不能当作 OpenAI 内部源码。它更保守：语音先出草案、用户确认才提交，一次跑一条，不接受第二条自动排队/覆盖，停止靠显式操作。这适合手动确认面板，不适合我们的免手连续对话。

对 DSH 的可迁移结论是：**用户输入是持续可到达的控制流，不是只能在旧 turn 完结后插队的邮件。已完成且可观察的动作，应马上让位给最新指令。**

## 2. DSH 官方已有能力与边界

安装版源码：`@deepseek-ai/dsh-agent-loop/src/agent.ts`、`@deepseek-ai/dsh-api-session-controller/src/commands.ts`。

- 普通 prompt `mode:'queue'` → `agent.followup()` → inbox `next-turn`；old turn 结束后才领用。
- `mode:'steer'` → `agent.steer()` → inbox `next-step`，通知运行中的 driver；它把新用户消息并入下一次模型请求，不等待旧 turn 结束。**但它不会直接中止已经在生成的模型流/已开始的工具调用**，仍要等当前 step 返回，所以不是所有场景都等于即时打断。
- 官方文档还说明，工具结果可携带 `concludesTurn` 让成功的最后动作直接结束回合，不再多请求一次收尾；`agent/turn-stopping` 监听器可阻止旧回合关闭并 steer 新步骤。
- DSH Skydive 原来所有提交都用 `mode:'queue'`；语音层在 busy 时直接写入自己的 `voiceQueue`，等到 `turn/end` 才调用 `startQueuedVoice()`。也就是说，比官方 steer 更晚一层。

## 3. 最新真实测试暴露的第二种排队：排在一个“主动复查”后面

1.3.3 已能对“最后一个工具返回后模型还在想/写总结”直接抢占。1.3.3 运行下的新轮 turns17–21（12:46–12:48）显示它确实开始起作用：turns19、20、21均因下一句语音提前结束旧轮（`aborted:user`），而不是等旧回复全部结束。

但还有一类窗口：前一个真正动作已经成功，模型却**再发起一个新工具调用做复查**。例如：

- turn17：打开B站首页，第一步查Chrome，第二步导航后 sleep 5s/截图，第三步才答复；墙钟26.0s，三轮模型等待合计15.9s、工具7.4s。
- turn18：播放预告片。第一步 click+5s+截图；工具返回已播放后，第二步又单独 sleep 3.5s+screenshot “确认进度条往前走”；最后才说明。墙钟34.0s，TTFT合计19.7s、decode4.7s、工具9.5s。第二步复查本身已是一个在跑的 root tool；旧规则为了保护有副作用工具，把它一律当成“正在执行”，新语音只能排队。
- turn19：点击官方主页后结果已返回，模型等待后续生成约16s而没有输出；新语音到来时被1.3.3抢占，所以用户不用等整轮，但仍能感觉停顿。

所以只按 `tool running` 保护太粗。需要区分 **改变桌面的动作** 与 **只观察的复核**；并且排队语音不能等旧模型自行结束，应该在动作成功返回那一刻立刻提升。

## 4. 1.3.4 的三层拆解

### A. 输入到达即记下，执行中有边界保护

仍在真正的 mutating tool 调用期间保留软队列，绝不因一句新话打断写操作/点击中途；但队列不再是“等旧轮自然结束”。

### B. 动作一返回，马上提升已排队的新指令

`onToolResult` 在无其他 root tool 运行后调用 `promoteQueuedVoiceAfterAction()`。若 `voiceQueue` 有用户已说的话，取走并合并，走现有硬抢占路径 cancel 旧收尾，旧 turn/end 后立即提交新指令。模型还没开始的复查、解释、TTS都被取消；输入没有丢。

### C. 只读复查在运行中也可被新指令抢占

新增保守分类 `isObservationOnlyCuaArguments()`：只有程序没有任何已知桌面变更方法/动态派发且包含 CUA 观察方法，才把该 `cua_run_code` 标为 observation-only。例如真实日志里的 `sleep+screenshot/check title` 属于此列；`click+wait+screenshot` 混合程序仍按 mutating 保护。用官方 `tool/call`/`tool/result` 配对记录 active calls，不依赖 UI block.running。在只有 observation-only 调用运行时，新语音直接 interject/cancel，不必等3–5s复查完成。

这是优先级启发式，不是安全授权或 JS 沙箱；不认识/混合/含变更词的程序一律返回 false，保持旧队列。纯观察程序被取消时已没有需要保护的桌面副作用。

### D. 少请求一次“自我安心”

同步修改 persona：同一程序或返回结果已经有足够截图/标题证明完成就回答，不再单开一轮 playback-progress/double-check；简单动作最终确认用一两句短话。少量有风险或结果不确定的操作仍允许独立验证。这减少一次 TTFT+decode+TTS，不牺牲安全确认。

## 5. 同时压低仍在恶化的上下文延迟

最新完整日志共21轮/56响应：总TTFT 203.73s，平均3.64s、中位3.34s；工具224.84s。较最初旧长会话的15.34s已大幅下降，但后半段在约60–78k上下文时 TTFT常为5–8s，末尾两次12s左右，用户仍会觉得不够快。1.3.4把跨轮空闲续新默认值从100k再降到 **64k tokens**；官方单轮压缩仍保留80k触发/4%尾部。目标是通常在TTFT升到5s+之前换到干净上下文，旧会话仍可从历史打开；用户显式保存的策略优先。

### 验证与部署状态

- 新增纯策略测试3条；Host runtime现在72条全过，覆盖：mutating运行中绝不取消→结果返回自动提升已排队语音、仅读截图运行中直接抢占、下一工具开始重新保护、既有软队列/typed preempt行为。
- Host context/preferences/routes/runtime+新分类共111通过；client settings31通过；`pnpm typecheck`通过；computer-use上一轮完整410通过/3原有lasso环境失败（1.3.4未改其运行时逻辑）。
- 已打包并写入desktop安装目录 **1.3.4**。主进程不热更新已加载ESM，需正常退出重开才生效；下一轮真实验证重点看：动作返回后是否在同秒级取消旧尾流、新指令是否不再出现“已记下…完成后接着做”、64k续新后TTFT是否稳定回到个位数低位。
