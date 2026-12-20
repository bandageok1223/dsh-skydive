# 最新真实语音操作为何仍不流畅（2026-12-18 11:36–11:47）

复跑取证：`node tools/perf/analyze-stream-latency.mjs <session.v4.jsonl.zstd> --last 8`。新工具从真实流时间戳计算TTFT，并可在重启后对新会话用同样命令做前后对照。

## 1. 先核对：上一轮交付没有进入这次运行实例

最新真实测试写在既有 Skydive 会话 `session-b7d515e4…` 的 turn 22–29，不是新开的干净会话。检查运行中的 desktop profile：

- 已安装 `dsh-skydive` 仍是 **1.2.0**，`dist/computer-use` 只有旧模块和 `sky-batch`；没有新构建的 `sky_file_dialog`、`cua-progress-guard`、`sky_browser`、`sky_playbook`。
- 最新请求头实际声明的工具只有：`ask_user_question`, `code_agent`, `code_agent_status`, `code_agent_stop`, `cua_run_code`, `guide_annotate`, `pwsh`, `sky_batch`, `web_fetch`, `web_search`。全部 root 工具调用只有 `cua_run_code` 和 `pwsh`，没有调用 `sky_batch`。
- 本轮完成源码/包/bundle 构建并生成 `dsh-skydive-1.3.0.tgz`；第一次尝试用插件管理器事务安装到运行中的 desktop profile 被 Windows 文件锁拒绝（`ERR_PNPM_EPERM`，running app 占用 `node_modules/dsh-skydive`），安装器报告 `changed:false`。随后检查发现失败事务已经把原安装目录的 `dist/lib/cordis.patch.yml` 移走，只剩 `package.json/README/node_modules`；运行中的进程仍用已加载缓存工作。已从验证过的1.3.0 tgz解包，仅把新 `dist/lib/client.js/cordis.patch.yml/README/package.json` 复制回该目录完成修复，避开被锁的依赖目录。复核磁盘安装现在是 **1.3.0**，编译默认值1e5、压缩0.08/0.04及四个新模块都存在，失败 staging 已清理。主桌面 host 进程启动时间仍是12月17日，是否已被 HMR 完整重载尚未由下一请求头/新会话日志确认；**这轮已经发生的真测仍属旧1.2.0，不能当作新代码效果。**
- 即使新包安装，`sky_file_dialog`、`sky_browser`、`sky_playbook` 仍是默认关闭 canary；`sky_browser` 还需要专用 loopback CDP 端点。它们不会自动加速任意语音浏览。

## 2. 这轮到底慢在哪里：等模型首 token，不是等点击/截图

分析对象仅限该会话 turn22–28 的 7 个有模型响应的真实用户轮，以及 turn29 的纯打断。脚本从最终 `assistant/message.stream` 的首个时间戳到 `step/start` 计算 TTFT；工具时间用 root `tool/call`→`tool/result`；模型流式生成时间用 assistant 最终时间减首个 chunk 时间。

| 指标 | 实测 |
|---|---:|
| 7轮总墙钟 | **592.43 s（9分52秒）** |
| 成功模型响应数 | **27 次**（另有本轮2次 image-budget 失败尝试和打断） |
| 等待首 token（TTFT）合计 | **414.23 s，平均 15.34 s/次，占墙钟约 70%** |
| 模型实际流式生成合计 | 58.13 s，平均 2.15 s/次（约9.8%） |
| 解码速度样本 | 123–244 output tokens/s，通常约150–200，并不慢 |
| root CUA+pwsh 工具合计 | 约 **98.1 s（16.6%）** |
| 其余调度/图像等开销 | 约22 s |

各轮：

| turn | 墙钟 | 模型响应次数 | 各响应 TTFT | 工具合计 |
|---:|---:|---:|---|---:|
| 22 | 76.22 s | 4 | 10.52 / 8.87 / 9.68 / **25.06** s | 14.17 s |
| 23 | 58.47 s | 4 | 10.89 / 13.01 / 9.61 / 12.26 s | 6.25 s |
| 24 | 78.18 s | 4 | 10.62 / 11.31 / 12.49 / 13.17 s | 17.30 s |
| 25 | 166.83 s | 8 | 13.6–17.6 s（含一次 image offload 后重试） | 21.89 s |
| 26 | 52.09 s | 2 | 24.19 / 17.98 s | 3.51 s |
| 27 | 45.39 s | 2 | 17.41 / 18.87 s | 7.63 s |
| 28 | 115.25 s | 3（之后用户打断） | 18.31 / 23.03 / 23.89 s；随后步骤又遇图像预算重试，用户停止 | 26.98 s |

典型例子：turn22 最后一句只有 **70 output tokens** 的简短完成回复，也等了 **25.06 s** 才出首 token；生成本身只用0.67s。所以“说得长/思考多”不是主因，请求在提供方开始输出前就卡了很久。

## 3. 为什么 TTFT 这么高：上下文增长与图像预算

同一个 `qwen-token-plan-cn / deepseek-v4.1-flash-1214 / low` 会话从12月17日一直用到本轮，累计包括大上传任务。同一日志的 TTFT 随 prompt 上下文增大而显著上升：

| 会话历史阶段 | cacheRead 量级 | 平均 TTFT / 响应 |
|---|---:|---:|
| turn1–3 | 8k–31k | **0.9–1.9 s** |
| turn4–11 | 33k–91k | 约3.5–4.8 s |
| turn13–19 | 92k–102k | 约4.6–5.9 s |
| 本轮 turn22–24 | 111k–124k | **约11.4–13.5 s** |
| 本轮 turn26–28 | 126k–133k | **约18.1–21.7 s** |

不是模型 decode 慢，而是长 prompt 下首 token 延迟大幅增加；本机没有上游队列遥测，不能进一步断言是路由排队还是 prefill，但真实调用时长与上下文规模的相关性很强，且早期同会话小上下文确实约1s。

另外有两个可避免的 provider 往返：

- turn25 step6 请求立即返回 `IMAGE_OFFLOAD_REQUIRED`（要求再 offload 10 张旧图），官方 image-offload 处理后才重试；重试的 TTFT约14.8s，且 cacheRead 从约129k掉到25k，98k input重新计入。
- turn28 step4 又触发同类 offload，用户等约13s后中断。本轮共24次 screenshot，单纯 screenshot PTC耗时7.12s，但每张图还扩大后续请求/触发清理，影响 TTFT与稳定性。

## 4. 工具侧：确实有卡顿，但占总时长较小

模型在 `cua_run_code` 里大量写了固定 `setTimeout`：

- root 工具墙钟合计97.73s；源码里字面 sleep 总计81.65s，扣除 call2 条件分支未执行部分也约78s。
- 例如导航后固定等7s；搜索输入后等3.5s；打开UP空间等5s；打开视频等5s；返回主页等6–8s。实际 CUA screenshot 24次共7.12s，click13次共4.82s，typeText6次仅0.14s。
- 多数固定等待后来截图确实显示页面已加载，但用统一长 sleep 而不是条件轮询，让小上下文时也显得“顿”。即使全部去掉，最多省约78s，不能解释414s的 TTFT。

## 5. 本轮代码修复：把上下文预算从“防溢出”调到“保低延迟”

### 5.1 跨轮自动续新默认 200k → 100k

修改 `packages/host/src/preferences.ts` 的 `DEFAULT_CONTEXT_TOKEN_THRESHOLD = 100_000`。Skydive host 已有经过测试的行为：新 prompt 到来且会话空闲、无附件/审批时，若持久化 context 压力≥阈值，就在同 workspace 新建会话，把用户当前气泡原样重放；旧会话保留在历史。运行中/带图/待审批不轮换。显式保存过策略的用户仍以保存值为准。

对这次会话：最后请求压力约133k，若新版运行，下一条新语音指令应触发续新，而不是继续把整段旧上传/代码审查历史带给模型。

### 5.2 单轮内压缩提前：20%（200k）→8%（80k）

修改 Skydive preset 的官方 `compaction-basic`：

```yaml
thresholdRatio: 0.08
retainRatio: 0.04
```

原设置等约200k才总结，不适合已经观察到100k以上TTFT跃升的语音路线。现在从80k文本/tool pressure起总结最旧历史，只逐字保留约4%尾部（该1M/384k路由约24.6k），避免等到一次长任务内TTFT继续爬升。压缩是官方已有能力；会多一次摘要请求，阈值/保留都采用其经过校验的配置，未改 provider、模型或会话日志格式。

设置界面默认值与中英文提示同步为100000；旧版运行快照缺字段时前端 fallback 也改为100000。

### 5.3 验证

- `pnpm typecheck` 通过。
- Host context-budget/preferences/routes/runtime 测试：**105 passed**；包括默认100k、下一空闲 prompt在高压时创建新会话并重放用户气泡、保留旧历史、运行中/带附件不轮换等。
- Client settings：**31 passed**；新提示、输入默认值与状态显示一致。
- 全仓 node tests：**1025 passed / 1 failed**；唯一失败 `voice/tests/child-capture.test.ts` 的 macOS `spawnSync say ENOENT`，与本改动无关的 Windows环境基线。
- 新构建 `dsh-skydive-1.3.0.tgz` 已生成并解包修复到 desktop profile；磁盘版本与编译阈值已复核为1.3.0/1e5/0.08。profile 的 `package.json` 与 `pnpm-lock.yaml` 也同步指向1.3.0 tarball并更新其sha512 integrity，原文件备份在 `scratch/profile-before-skydive-1.3-repair`。`plugin_manager set_plugin include:skydive-host enabled:true` 返回 `restart-required`（unmanaged-plugin），因此主 host 进程未重载；下一次正常退出重开 DSH 后才会从磁盘加载新代码，下一真实语音请求用新 session id/首token延迟验收。

## 6. 接下来如何得到真正可感知的改善

### 5.4 重启后首个版本启动事故与修复

用户在12月18日12:06左右重启桌面应用，新的1.3.0首次真正加载。Skydive voice工具未执行，界面报 `tool-cua-progress-guard ... cannot get property "tools" without inject`。原因是新增插件 `apply(ctx)` 使用 `ctx.tools` 却未导出 Cordis `inject=['tools']`；静态直接调用测试和插件热重载测试没有经过与生产相同的注入门。已为守卫与另外三个默认关闭的 typed tool 补全 `name`/`inject`，重新构建并打包为 **1.3.1**。热更新桌面 profile 的四个编译模块后，用 plugin_manager 将 `dsh-skydive` bundle 关闭再启用，两次均 `application:applied` 且无 warnings；磁盘manifest/lock现为1.3.1。后端权限修复后仍需真实命令回归确认，但加载期故障已消除。

1. **先重新开始一次真实测试**：新建一个干净会话发出语音指令，观察是否产生新 session id、旧会话仍保留在历史；磁盘上的新包已修复为1.3.0，若热重载未生效则正常退出重开 DSH。不要继续在旧 `session-b7d…` 追加测试。旧会话在 turn21 结束时最后 usage 为 input1493+cacheRead110080=**111573 tokens**，已经超过新100k阈值；新版 host 的下一次空闲新 prompt 应自动续新，而旧200k阈值不会。
2. **A/B验收看 TTFT，而非总感觉**：同一套语音指令在新会话记录每响应TTFT、上下文 tokens、总墙钟、工具活跃、用户打断。旧会话早期8–31k上下文实测TTFT0.9–1.9s，可作为新会话下界参考，但新模型路由/时段不同，不能保证复现。目标先看首token从10–25s降到个位数秒；若新会话仍≥10s，则主要是当前 qwen 路由/时段，应换更快的模型/路由而不是继续加桌面工具。
3. **减少每轮 trailing 模型调用**：本轮5个正常完成轮的最后回复共额外等约87.3s；对有明确 typed receipt 的确定性动作，可以由工具标记 concludesTurn，但通用任意语音浏览仍需保留一次总结，现阶段优先靠上下文降TTFT。
4. **工具层替代固定sleep**：将 persona/模板进一步改为短条件轮询或结构化 `sky_browser`（需已登录专用浏览器+loopback CDP），预计只解决约十几%的工具停顿，不能替代第1步的TTFT治理。
