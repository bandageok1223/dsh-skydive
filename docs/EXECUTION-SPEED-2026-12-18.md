# 非模型执行耗时优化（1.5.0，2026-12-18）

目标：模型首字等待与token解码不计入本次优化目标；只压缩工具执行、固定盲等、无效探测/重试以及等待期间的浪费。优化前数据来自 `session-0a59ae3b…` 的18:26–18:32真实B站/YouTube回合；该日志已解码到工作区scratch，不把私人会话正文写入本仓库证据。

## 1. 优化前实际开销

使用 `node tools/perf/analyze-execution-overhead.mjs <session.jsonl> --last-turns 2`。分析器按真实调用起止计时。源码中写在未执行分支的timer不计；仅当数字字面量timer总和≤实测工具时长时视为可归因盲等，其余为其他工作。因此这是诊断分区，不是原生profiler。

| 回合 | 工具总墙钟 | CUA其它工作 | 可归因固定数字timer | 其他阻塞/开销 |
|---|---:|---:|---:|---|
| B站（19次CUA调用） | 53.705s | 18.005s | **35.700s（66.5%）** | 0 |
| YouTube（4次CUA＋3次pwsh） | 49.148s | 2.555s（CUA） | **19.800s（40.3%）** | pwsh共26.793s，其中含实际yt-dlp调用的调用25.279s；其中一次网络重置等待24.384s |
| 合计 | 102.853s |  | **55.500s** |  |

旧分析器报“literal setTimeout declarations 60.5s”，其中包含未执行分支的3s/其余声明；新分析器修正口径，能按实测时长识别未执行timer。模型首字等待与解码不在上表，也不作为本次收益。

其它冗余：B站开始时 `getCapabilities`657ms＋`findApps`1704ms才`getApp`启动Chrome；已知应用可直接`getApp('Chrome')`，省去两次模型调用及2.361s工具工作。恢复句柄时也可跳过重新清点应用。

## 2. 已落地机制

### 强制延迟契约 `sky-speed-guard`（默认启用）

- 在工具真正执行前，用`ctx.tools.guard`检查`cua_run_code`代码。词法扫描忽略注释/字符串/正则，拦截固定数字`setTimeout(fn, >=800)`及常见`await sleep(>=800)`；允许真正状态/画面轮询所需的短间隔（≤799ms）。它不改写、不隐藏、不吞工具参数/异常；拒绝是模型可见的纠正回执。
- 拒绝反馈`SKY_BLIND_WAIT_BLOCKED`明确要求改成自适应等待，优先`__skyPace.act/goto/title`，并说明注释绕过无效。
- `pwsh`调用yt-dlp须有`0<--socket-timeout<=5`及`--retries 0`；否则返回`SKY_BOUNDED_NETWORK_REQUIRED`，推荐追加`--socket-timeout 3 --retries 0 --extractor-retries 0`。普通shell及非yt-dlp命令不拦；工具发现文本里提到名字不算调用。
- 关闭开关：配置`enabled:false`或环境变量`DSH_SKYDIVE_SPEED_GUARD=0/false/off`。

### 自适应助手 `sky-pace`（随包普通ESM，可由官方REPL直接导入）

模型在持久`cua_run_code` REPL第一次需要等待时导入已安装模块并缓存`globalThis.__skyPace`。不需要把11KB源码反复写入上下文，不需安装。

- `goto(app,win,url,opts)`：读旧标题→缓存/拍baseline→官方Ctrl+L/输入/Enter各派发一次→每30ms查`getWindows`标题变化→短间隔截图直到相对导航前hash发生变化并稳定80ms；返回就绪图像和分阶段耗时。超时返回最后图像及typed receipt，不自动重放已派发动作。
- `act(win,action,opts)`：默认复用上一动作的最终截图hash作baseline（首次或`freshBaseline:true`才重拍）→执行官方真实click/pressKey一次→短间隔截图，直到画面hash偏离baseline并连续稳定80ms即早返回。`ok:true,changed:true,stable:true`才是画面改变回执；显式`dispatched:false`不轮询且报告未派发；已派发但无变化到时返回`ok:false,timeout:true,dispatched:true`，要求看当前图而不得重发点击。抛出的native错误先失效该窗缓存再原样上抛。缓存按windowId隔离，handle换id会清旧键，goto部分派发后失败会失效以防假变化。
- `title`：每30ms只读窗口标题直到变化/包含指定文本或超时，比截图轮询便宜。
- 主要耗时不再是猜测的固定秒数，而是页面实际开始/完成变化所需时间；动作失败上限从盲等2.5秒降到默认1.8秒，且无变化会收到typed timeout而非假成功。
- 单次截图轮询需要读取官方返回的本地PNG并计算SHA-1；这是真实工作，真机收益取决于每张截图成本、页面绘制延迟、动画是否持续变化。持续动画可能直到timeout，此时仍只返回当前图，不重发动作。

### 模型流程契约

Persona新增强制1.5契约并修掉旧的慢示例：已知Chrome直接getApp，不先listApps/findApps/搜安装位置；导航用`pace.goto`，需视觉响应的像素点击/键用`pace.act`；无数字盲等；yt-dlp不预检工具、带齐短超时/零重试只调用一次，失败立刻转可见浏览器或报告。

## 3. 自动回测

- `sky-speed-guard.spec.ts`16通过：阈值799/800、数字/小数/指数/分隔符、注释/字符串/正则不误报、sleep包装、普通动作放行、yt-dlp无界/有界/链式/引号/普通pwsh、默认/关闭开关、真实注册。
- `sky-pace.spec.ts`21通过：真实临时PNG的SHA-1、变化并稳定即返回、持续flicker/无变化超时、dispatched false零轮询、错误传播、标题立即/延迟/contains/缺失、goto按键顺序/typed失败、缓存复用与freshBaseline、handle换id、`new Function`安装能执行。该套件不直接操作真实桌面。
- `tools/perf/execution-overhead.test.mjs`4通过；并在最新真实会话上产出上表。
- 虚拟时钟合成回测`benchmarkSkyPace()`：假设官方动作8ms、每次截图24ms、读/hash1ms、旧路径固定2500ms+最后一张截图。它是模型推演，不是真机实测：

| 场景 | 页面变化延迟 | 旧路径 | 自适应路径 | 节省 | 结果 |
|---|---:|---:|---:|---:|---|
| 快速绘制 | 40ms | 2532ms | 223ms | 2309ms（11.35×） | changed+stable，4次截图poll |
| 较慢绘制 | 600ms | 2532ms | 773ms | 1759ms（3.28×） | changed+stable，14次poll |
| 无变化 | 永不 | 2532ms | 1858ms | 674ms（1.36×） | 1.8s预算到点，typed timeout |

上表仅验证等待策略没有固定2500ms且能够早返回；真实截图可能远慢于假设的24ms。不能用它宣称B站真机已提速11倍。根据旧调用真实时长，完全去掉可归因盲等的机械下界：B站工具时间53.705→18.005s（若其他工作不变，少35.7s/66.5%）；YouTube仅去19.8s计时器则49.148→29.348s，再叠加有界网络/去掉冗余预检才有望进一步下降。实际等待仍含网页真实响应和截图轮询成本，最终数值必须用重启后的真实会话语料复测。

## 4. 交付、回归与未验证边界

- 版本1.5.0已构建打包并写入桌面profile；`sky-pace.js`/`sky-speed-guard.js`、package exports、bundle配置/安装契约同步。运行中的旧进程需正常重启才会装载guard与persona；文件存在不等于当前进程已生效。
- 已在官方`cua_run_code` REPL中真实导入安装路径的`sky-pace.js`成功，返回act/goto/title函数。
- 全computer-use回归501通过、3个原有lasso环境失败；bundle安装/人格契约11通过；执行开销分析器4通过；全仓typecheck通过。
- 未完成真实重启后的B站/YouTube复测，所以不宣称实测终值；合成回测和旧日志下界都不能替代。yt-dlp的socket/retry上限仍不是OS级整进程硬kill，网络阶段多或DNS异常可能超过目标；guard拒绝会多一轮模型响应，模型响应不计入本次预算但会计入用户整体墙钟；截图hash对持续动画可能等满1.8s而不是立刻；偏好系统鼠标/网站CDP层的更多优化仍需后续真实数据。

## 5. 1.5.1真实夹具复测发现的过早成功并修复（2026-12-19）

### 发现：原始SHA-1早于真实状态更新返回

安装1.5.0后，用本机真实官方`cua_run_code`对一个隔离WinForms性能夹具做受控实验：点击后先出现焦点/标题栏瞬态，350ms后才切换真正内容状态。第一次`pace.act`默认旧参数返回：

- `ok:true,dispatched:true,changed:true,stable:true`，总813.546ms，actionMs384.211，waitMs316.405，polls2。
- **回执内图片却仍是STATE_A**；随后单独snap约259ms后才看到STATE_B，raw SHA-1不同。
- 因而1.5.0的“原始文件hash + stable80 + 最早一个重采样”不能保证返回的图就是目标状态；不能把该813ms当成功提速，它是过早成功缺陷。

对三张官方原始归一化PNG逐像素调查：

- 基线→标题栏焦点瞬态：RGB仅610像素变化（0.332%），bbox为x31..502、y10..22，全部位于顶部chrome；另外alpha通道在y>=35还有1190像素变化，是DWM透明度/归一化噪音，人眼可见RGB没有变化。
- 基线→真实STATE_B：y>=35的RGB有149588像素变化，alpha与瞬态相同。
- 最初的zlib解码版把alpha一起哈希，仍把焦点瞬态误判为内容变化；真实附件上initial与transient的contentHash不相等，证实必须修掉。

### 修复

- `sky-pace`默认值提高为`stableMs:450`、`timeoutMs:2400`（goto的settle同样450/2400），interval仍30ms。
- 新内容必须连续 **3次采样相同**（首次+2次重采样），且从第一次采样开始到最后一次采样开始至少经过450ms；截屏耗时不再虚增稳定窗。任何hash切换/回baseline都会重置确认。
- Node标准库zlib解码官方非交错8-bit RGB/RGBA PNG，只对顶部chrome带以下的 **RGB** 计算内容哈希，完全排除alpha；顶部排除行数`min(height-1,max(32,round(height*0.1)))`。真实522x352图排除顶部35行。支持filter0-4和多IDAT；不支持/坏PNG回退raw hash，所以非PNG或异常格式仍有较高的瞬态敏感度边界。
- raw SHA-1继续作为receipt的`hash`诊断；等待和缓存只使用稳定的`contentHash`。缓存仅在成功稳定或超时后写最终真实截图，titlebar瞬态不污染baseline。

### 1.5.1验证

- `sky-pace.spec.ts` **27通过/27**，新增：alpha-only/焦点标题栏不影响contentHash、内容区单像素RGB改变能检出、filter0-4解码、focus40ms→final350ms的act与goto都只返回最终图、慢截屏不虚增稳定时间、快速变化仍早返回、typed超时/缓存/错误传播。
- 在本机真实官方截图上用最新构建实测30次解码均值约 **3.6–3.8ms/张**（仅PNG解码+RGB哈希，不含截图/读盘）：initial与transient新contentHash均为`fd5498b110d2…`，finalB为`c015ba7e85f7…`，即焦点瞬态现在被正确忽略、真实状态变化被识别。
- 另一真实官方CUA周期夹具（每1800ms切换A/B，官方背景click＋截图轮询）修复版返回：`ok:true,changed:true,stable:true,dispatched:true`，总 **1968.88ms**，polls11，wait1690.97ms，action136.18ms，返回最终稳定STATE_A截图。该等待较长是因为本次动作后实际周期状态直到约1.2秒后才变化，不是固定盲等。
- 同一真实CUA夹具上量旧路径“click→固定2500ms→snap”：**2763ms**。单次样本自适应总时长少 **794ms（约28.7%）**，且只有修复版提供内容稳定成功回执；旧路径截图不保证落在目标状态。此夹具用于验证等待/回执逻辑，周期和截图成本与B站/YouTube不同，不能外推为网页实测平均提速。
- 最终虚拟时钟回测四行：fast-paint40ms→608ms（旧2532ms）；slow-paint600ms→1158ms；focus40ms→final350ms→883ms；无变化→2458ms才typed timeout（旧2532ms）。无变化场景节省很小，持续动画页面可能等满2400ms并增加截图工作，这是必须保留的正确性成本。
- 全computer-use回归 **507通过/3个原有lasso环境失败**；bundle安装/人格契约11通过；执行开销分析器4通过；typecheck、build、pack通过。1.5.1已写入桌面profile，当前运行旧模块的进程仍需正常重启。

### 今晨真实语音复测边界

2026-12-19 09:31与09:32两次尝试在09:29启动的新进程中进入模型服务后返回HTTP400 `data_inspection_failed`，**模型没有产生任何回复或工具调用**；第二次是自动压缩之后仍如此。这发生在模型提供方层，早于Skydive的guard、cua_run_code或pace，故不能归咎于性能修改，也不能拿这两次验证1.5.0/1.5.1真机B站/YouTube速度。日志不能确定具体触发原因；可确认的是该旧会话上下文暂不可用于复测，下一次真实测量应使用干净的新语音会话（或待模型服务恢复）观察。不要为了绕过模型服务而删除/篡改审计记录或假装工具已执行。

## 6. 1.6.0自主循环实测：真实Edge动态夹具与OCR复用（2026-12-19晚）

语音日志在20:24仅写入`session/end-seed`，没有新的用户回合/工具记录；运行进程20:24启动，磁盘1.6.0需再次正常重启。为不等待模型提供方，使用宿主真实官方CUA在隔离Edge配置上驱动仅回环的`tools/speed-lab`页面，不碰已有Chrome资料。页面为真实DOM/CSS，125%渲染、1240×860截图：Like点击立即出现进度文字与动画，900ms后才最终绿色确认；Coin按钮打开真实overlay，Confirm只在弹窗内生效；重载URL保留同标题以测试标题无法区分时需靠内容。

| 真实Edge步骤 | 结果 | 总耗时 | 动作 / 等待等 | 语义准确性 |
|---|---|---:|---|---|
| `pace.goto`同标题重载新URL | ok done | **1535.1ms** | title读136.5、三按键动作445.8、title检查131.4、settle821.4；baseline缓存0 | 返回新URL的IDLE图；旧固定等一次约5秒且未必知何时稳定 |
| Like（延迟900ms＋动画） | ok changed stable | **2356.1ms** | action331.0、wait1845.8、polls8 | 返回最终`LIKE CONFIRMED`，不是中间进度/标题栏瞬态 |
| Coin打开overlay | ok changed stable | **1195.6ms** | action497.2、wait698.4、polls3 | 返回`COIN DIALOG OPEN`与真正确认按钮 |
| 故意点击弹窗内空白[556,392] | **ok:false timeout changed:false** | **2989.5ms** | action410.0、wait2579.4、polls12 | 画面仍`COIN DIALOG OPEN`；没有假成功/自动重点击 |
| 修正为观察到的Confirm中心[556,539] | ok changed stable | **1266.2ms** | action421.6、wait844.5、polls4 | 返回`COIN CONFIRMED`、弹窗关闭 |

正确路径四步共约6.353s，均逐步返回对应真实状态；错坐标时牺牲一次默认等待预算换可靠性。动作本身（官方背景输入）约0.3–0.5s、稳定确认最低约0.45s、每次截图warm约0.13s；这些是剩余本地耗时主体，页面真实延迟不可压缩。超时2.989s略高于2400ms预算，因为预算在截图完成后检查的过冲，回执仍是明确timeout而非成功。

又用运行中`sky-ocr.ts`在这三张**真实Edge截图**做定位识别：查询Like、Coin、Favorite、Confirm、COIN DIALOG OPEN、COIN CONFIRMED及两个应不存在的状态，共8题全对。OCR给Like中心(181,327.5)、Coin(473,328)、Confirm(555,538)与真实可点击区域一致（相对实点中心误差约1–1.5px）。新增进程内同图检测LRU后，8题仍8/8；总耗时从12.067s降到**4.073s（少7.994s/66.2%）**：3次新截图冷OCR4.068s，5次同图问题总计5ms；未命中仍返回`not_found,best:null`。首个新图仍约1.3s，缓存不跨进程/不持久化。记录在`tools/speed-lab/results/real-edge-2026-12-19.json`。

1.6.0验证：sky-ocr测试15通过（新增真实worker冷/热/阴性缓存回归）；全computer-use **508通过/3个原有lasso环境失败**；bundle11、perf4、typecheck/build/pack通过。已部署1.6.0到profile，重启前仍不能声称语音端到端走了这条路径。下一循环候选：常驻/池化OCR worker压缩新截图~0.5s进程启动开销、真实多窗口干扰与遮挡复杂夹具、以官方非像素方式降低点击/验证往返；不改变正确性门控来换虚假的快。

## 7. 1.7.0第二循环：常驻OCR压缩“每张新截图都要重新加载引擎”

1.6.0实测表明：同图多问已被缓存压到1ms量级，但每个新页面状态首问仍1.3–1.4s，其中重复启动Python、导入ONNX/RapidOCR并加载模型占约0.16s载入加进程开销；OCR推理是真正剩余工作。为不靠降低模型精度换速度，新增**单常驻worker串行复用**：

- 真实default runtime启动`python -I -X utf8 -u sky_ocr_worker.py --deps DIR --server`；ready握手含protocol/pid/loadMs；每张图请求有单调id，严格校验响应id/JSON/字段，错id/迟到输出/坏格式/崩溃/输出超限都淘汰进程，下一请求重启；每个请求从提交起独立timeout，排队超时有独立budget。
- server在导入依赖前复制原stdout描述符专门输出协议，把Python/C库的stdout重定向stderr，图片中文字只作为JSON字符串字段，不能冒充worker协议。
- 空闲TTL30s退出；`exit`/`uncaughtExceptionMonitor`清理；导出`shutdownSkyOcrWorker`有界返回（实测约54ms，顶层await进程exit0）；`clearSkyOcrImageCache`同时清理热worker，不误杀随后新请求。注入runWorker/mock仍走one-shot；`persistentWorker:false`或`DSH_SKYDIVE_OCR_WORKER_MODE=one-shot`可回退。

真实隔离Python3.12+deps结果（均不同图片且非缓存命中；答案similarity1）：

| 请求 | 图尺寸 | 耗时 | 关键字段 |
|---|---|---:|---|
| 首图冷启动 | 1500×990 | 2033ms | ocr1442ms、load161ms |
| 第二张新图 | 1500×990 | 1032ms | ocr1015ms、load0、非cacheHit |
| 第三张新图（噪声模糊） | 1500×990 | 1033ms | ocr1007ms、load0 |
| 新图 | 1000×660 | 814ms | ocr807ms、load0 |
| 另一张新图 | 1000×660 | 584ms | ocr576ms、load0 |
| 同图换query | 1500×990 | 1ms | cacheHit:true、ocr0 |
| 强制回退one-shot | 1500×990 | 2072ms | ocr1432ms、load155ms |

1500×990的新图由冷2033ms降到热常驻约1032ms，省约1秒；较小Edge截图同一worker在冷首图之后两个不同状态分别397ms、528ms，正确得到Confirm与COIN CONFIRMED。收益是去掉重复加载/启动成本，保留真实新图RapidOCR计算约0.4–1.0s；同图缓存仍≈1ms且与常驻复用分开报告。测试：sky-ocr **25通过**、sky-ui **8通过**，新增真实多新图性能、文件原地变更失效、真实timeout杀进程恢复、one-shot fallback及fake协议错id/坏JSON/崩溃/超限/queued独立超时/clear不误杀/TTL/无孤儿进程覆盖。全computer-use **518通过/3个原有lasso环境失败**；bundle11、perf4、typecheck/build/pack通过。

1.7.0已打包并写入桌面profile，运行中的语音进程仍需正常重启加载；没有新的端到端语音工具记录，以上是真实本地OCR/浏览器夹具实测，不外推成B站/YouTube实网End-to-End成绩。仍可继续的方向：真实多窗口遮挡/低对比复杂场景精度、用应用语义控件代替像素点击以压动作本身0.3–0.5s，以及在模型服务恢复后用干净会话验证persona是否稳定按新流程调用。
