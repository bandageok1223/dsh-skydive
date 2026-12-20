# Sky UI — 原生弹窗感知与已验证控件记忆（1.4 第一阶段）

## 1. 新增工具 `sky_ui`

默认启用（`DSH_SKYDIVE_SKY_UI=0` 或配置 `enabled:false` 可关闭）。只读窗口枚举无副作用；记忆写入需模型显式证据，工具本身**不会点击或输入**。

### `op:"windows"`

调用隔离 PowerShell + Win32 `EnumWindows`/`GetWindowRect`/`ClientToScreen`/`GetClientRect`/DWM cloak，返回所有可见非零尺寸顶层与 owned 窗口：opaque padded HWND、class、title、pid、processName（可用时）、screen/client 物理像素 bounds、owner/rootOwner、foreground、tool-window、minimized、DPI/scale、zOrder。Qt menu/popup 常为 WS_POPUP/tool window且不在官方 CUA getWindows；此工具单列，不回避tool window。

注意：

- `isTopLevel` = 无直接 owner；WinForms owned Form 可 `isTopLevel:false` 而 `isPopup:false`。判断弹窗归属优先看 `ownerHwnd/rootOwnerHwnd/isToolWindow/isPopup`，不要只看isPopup（它表示WS_POPUP样式位）。
- 只枚举顶层/owned窗，不枚举按钮等 WS_CHILD 控件；控件级定位仍需 UIA或视觉grounding。
- 不含遮挡裁剪、提权窗口可能缺processName、混合DPI多屏未本机实测。当前会话 GetForegroundWindow 可为 null，工具不会猜。
- 每次启动PowerShell+Add-Type，本机约0.5s；不是每帧实时流。仅在UIA稀疏/怀疑popup时调用一次，不要轮询。

### `op:"locate"`（1.4.1 新增，本地文字定位）

当UIA没有bounds、但目标按钮/标签有可见文字时，调用 `sky_ui({op:"locate", query:"保存更改", bounds:{x,y,width,height}})`（bounds用`windows`返回的screen矩形）或传已有截图`imagePath`。返回本地RapidOCR实际识别的`best.text/score/bbox/screenCenter/similarity`与少量近邻；低于0.75或只有其它文字时返回typed `not_found/OCR_NO_MATCH,best:null`，不编坐标。只做文字，不做任意图标语义识别，也不点击。

- 隔离RapidOCR1.4.4/onnxruntime1.32运行时部署在`~/.dsh/dsh-skydive/ocr-runtime/site`（约274MB，独立于npm/tgz，不污染全局Python3.14）；worker随包在`dist/computer-use/python/sky_ocr_worker.py`，脚本校验固定依赖路径，使用Python3.12 `-I -X utf8 -u`并清掉PYTHONPATH等。可用环境变量`DSH_SKYDIVE_OCR_PYTHON/DEPS/WORKER`或配置覆写。依赖缺失/超时/坏协议均返回typed错误；没有OCR运行时仍可用windows/recall。
- 每次调用隔离启动一次（约1.5–2.1s，含进程/OCR初始化0.15s和整图OCR0.9–1.4s）；是一秒级辅助定位，不是实时逐帧。当前接口每次重新OCR，没有常驻服务缓存。
- 真实隔离worker集成：100%中文`保存更改` best完全相同、OCR score0.999681、预测屏幕中心(379,236.5)与truth(378,236)偏差约(1,0.5)px，总1532ms；150%英文`Save changes`总分1、中心偏差(-0.25,-0.5)px，总2069ms。另实际屏幕抓取分支工作（capture约35ms），抓取区域当时无文字返回0检测。
- 运行时文字定位冒烟：同图查询`保存更改/保存草稿/查看详情`均正确唯一命中，单次总耗时约1.56–1.72s，OCR约0.90–1.09s；这些是合成图实机结果，真实微信字体缩放/透明层未直接回归。
- 1.6.0同图检测缓存：`imagePath`模式的成功OCR原始检测按“解析路径＋文件size/mtime/ctime＋worker/runtime身份”缓存于进程内LRU（8张），查询、阈值、screen bounds映射仍在TypeScript中分别计算；屏幕抓取和注入测试runner不缓存。缓存命中返回`metrics.cacheHit:true,ocrMs:0,loadMs:0`，未命中文字仍严格`not_found,best:null`。真实Edge 1240×860三态截图8个查询（含不存在的标签作阴性）准确率保持8/8；优化前8次冷查询共12.067s；优化后3次冷OCR共4.068s、5次热查询共5ms，总计4.073s，少7.994s/66.2%。这是同一临时会话重复查询同图的结果；每个新页面状态的首个问题仍需约1.3s冷OCR。
- 1.7.0常驻OCR worker：默认真实runtime只保留**一个串行常驻Python进程**，worker加载RapidOCR后通过严格带id的JSON-lines接收多张不同新图/屏幕区域，协议stdout与库日志/图片内容隔离；空闲30秒退出，超时/崩溃/坏JSON/错id/超限会回收并在下一请求重启，排队请求有独立deadline，`clearSkyOcrImageCache()`/进程exit清理。`shutdownSkyOcrWorker({graceMs?})`约50ms有界返回；`persistentWorker:false`或`DSH_SKYDIVE_OCR_WORKER_MODE=one-shot`可回退。Python312隔离deps实际：1500×990首图冷OCR约2033ms（载入161ms），后续**不同新图**约1032/1033ms（loadMs=0、非cacheHit），1000×660新图约814/584ms；同图查询仍约1ms。真实Edge三状态同一worker冷首图2025ms后，两张新截图分别397ms、528ms，均识别正确。持续worker减少重复Python/ONNX初始化，但每次新图RapidOCR计算仍约0.4–1.0秒；新图不冒充缓存命中。25个OCR测试含真实连续新图、图片原地替换失效、超时杀进程恢复、错id/崩溃/坏输出、TTL和one-shot回退；无孤儿Python。

### `op:"recall" | "remember" | "list" | "forget"`

持久化JSON store位于 `~/.dsh/dsh-skydive/app-memory/sky-app-memory.json`（`DSH_SKYDIVE_APP_MEMORY_DIR`或`memoryDir`可改）。只保存通用控件语义和相对几何/recipe，不保存聊天正文或键入内容。

- 指纹：exe、version、windowClass、DPI、locale、theme、主窗宽高。
- 区域：main或popup(windowClass)，两套坐标严格隔离。`rect`是所属area局部像素，`bounds`是实际屏幕像素；`resolvedRect`已加当前bounds原点。
- query状态：exact/translated/scaled（尺寸容忍默认15%）；版本/DPI/主题/EXE/窗口CLASS任一变更或超容忍为mismatch，`resolvedRect:null,reusable:false`，不盲复用旧坐标。
- 只有记录时verified:true+至少一条matched结构证据（window-observed/control-observed/text-readback/action-effect-observed）可保存；type recipe仅存type/paste策略不含文本。
- 原子写入、损坏备份恢复、LRU256、TTL默认30天、最大365天、撤销。置信度随成功次数提高上限0.99。
- 证据目前是调用者/模型提交的结构声明，不是host自动证明；persona禁止在真实效果出现前remember。第一步是持久化地图，不是自动学习模型。

## 2. 自动化验证（阶段一）

- `sky-native-windows.spec.ts`:20通过；包括不可见/cloaked/零尺寸/坏PID/重复过滤、owner直接/嵌套/缺失fallback/循环、负多屏矩形、DPI字段、排序、截断、超时/溢出/坏JSON/非Windows闭合。真实隔离WinForms主窗+owned popup smoke：两者皆检出且owner关系正确，约0.5s；本机无真实Qt popup开启，Qt实景未直接smoke。
- `sky-app-memory.spec.ts`:12通过；精确/平移/缩放/硬不匹配、main-popup隔离、重载恢复、损坏恢复、原子写保旧、LRU/TTL/撤销/置信增长/拒绝用户内容。
- `sky-ui.spec.ts`:8通过；typed windows透传/失败闭合、记忆remember-recall新实例持久化、异版本拒绝、list/forget、缺证据/非法操作、locate坐标映射与not_found不回退猜测。
- `sky-ocr.spec.ts`:14通过；规范化/相似度/排名/坐标映射、坏输入/超时/缺依赖/坏协议、边界、真实隔离worker集成。
- 视觉合成回测见 `tools/grounding-lab/out/summary.md`（独立报告；快速OCR可用性/延迟和限制以该报告为准）。

## 3. 尚未实现

1.4.1注册了**原生窗口感知+本地文字定位+地图存取**；模型需按persona流程主动调用`sky_ui`，工具本身仍不自动点击，也未自动从每次成功点击学习。OCR候选可映射为screenCenter供official CUA点击；图标不是文字，不能拿OCR结果替代，当前闭集NCC不纳入默认自动路径，OmniParser未下载/未测。后续应接图标候选/occlusion拒识、真实应用ground truth集评测与自动学习回执；仅在私有微信会话上凭感觉宣称100%是不允许的。
