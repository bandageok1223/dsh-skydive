# Grounding Lab：隔离合成 GUI 视觉定位回测

本目录只包含可重复的本地回测工具与结果，不改动仓库的 `packages/`，不安装全局包，也不下载大模型权重。所有截图由几何、Windows 自带字体和固定 seed 现场合成；RapidOCR 只安装到本目录下被 git 忽略的 `scratch/grounding-deps`。

## 1. 目录与产物

| 路径 | 说明 |
|---|---|
| `generator.py` | 合成 GUI 截图、ground truth 与 manifest 生成器 |
| `icons.py` | 8 个无外部资源的矢量图标（4 目标 + 4 相似干扰） |
| `text_backend.py` | 文本规范化、SequenceMatcher 相似度、几何/IoU 工具 |
| `ocr_worker.py` | 独立 Python 3.12 进程中的持久 RapidOCR JSON-lines worker |
| `icon_backend.py` | CPU 上的闭集多尺度 alpha 模板 NCC 图标检测器 |
| `benchmark.py` | 计时、选择、IoU/中心/干扰误选判定、聚合与 Markdown 报告生成 |
| `run_benchmark.py` / `run_benchmark.cmd` | 一键生成数据、运行回测并写出报告 |
| `tests/test_grounding_lab.py` | 13 个 unittest：生成器、缩放、失真、图标、匹配、指标与 N/A |
| `out/report.json` | 逐 case 原始结果、聚合指标、环境、安装证据、按场景拆分 |
| `out/summary.md` | 中文摘要表（总 TP/FN/FP、IoU≥0.5、中心命中、干扰误选、分场景延迟） |
| `out/manifest.json` | 数据集 manifest 的根副本 |
| `out/dataset/manifest.json` + `out/dataset/images/` | 合成数据 GT manifest 与 PNG 截图（图像目录被忽略） |
| `out/calibration.json` | 独立 dev split 的阈值扫描与选择依据 |
| `out/diagnostics/ocr_detections.json`、`icon_detections.json` | 每张图的原始检测框与分数（诊断目录被忽略） |
| `scratch/` | 隔离 OCR 依赖、安装/worker 日志、dev 数据与校准缓存；不提交 |

## 2. 环境与 RapidOCR 隔离安装

主进程环境（实测）：

- Windows 11（10.0.22631），AMD Ryzen 9 7940H，8 物理核 / 16 逻辑核，纯 CPU。
- Python 3.14.0b1：Pillow 12.3.0、numpy 2.4.2、torch 2.13.0+cpu；**无 torchvision**。生成器、图标检测与聚合都在此环境运行。
- PyTorch 在图标检测中固定 8 个 CPU 线程。

RapidOCR 安装结果：**成功**，但不在主 Python 3.14 环境中，而是用本机已有的 Python 3.12.6 安装到独立 `--target`：

```powershell
$lab = "C:\Users\OK bandage\Desktop\GitHub\repos\dsh-skydive\tools\grounding-lab"
& "C:\Users\OK bandage\AppData\Local\Programs\Python\Python312\python.exe" -m pip install `
  --disable-pip-version-check --no-warn-script-location --only-binary=:all: `
  --timeout 45 --retries 1 -i https://pypi.tuna.tsinghua.edu.cn/simple `
  --target "$lab\scratch\grounding-deps" "rapidocr-onnxruntime==1.4.4"
```

- 第一次从默认源安装因读取超时失败（`scratch/ocr-install.log`），未修改任何全局 site-packages；第二次从清华镜像下载成功（`scratch/ocr-install-mirror.log`）。
- 隔离目录中的实际版本：`rapidocr_onnxruntime 1.4.4`、`onnxruntime 1.32.0`、`numpy 2.5.5`、`Pillow 13.0.0`、`opencv-python 5.1.0.95` 等；主 Python 3.14 的 Pillow/numpy 未被改变，主环境没有 onnxruntime/rapidocr。基础 Python 3.12 站点包也保持为空（仅使用 `--target`）。
- `ocr_worker.py` 启动时只把该 `--target` 目录插入自己的 `sys.path`；主 benchmark 通过 stdin/stdout JSON 行协议驱动它。协议有 `warmup`、`detect`、`quit`，便于把引擎加载/预热排除在逐图延迟之外并复用 ONNX session。
- worker 不可用、未安装或 `--ocr off` 时，报告里文本指标明确写为 `N/A`，不会用合成数字填充。

## 3. 合成数据

全因子设计：`2 主题（light/dark）× 4 缩放（100/125/150/200%）× 2 语言（zh/en）× 4 质量（clean/low_contrast/noisy_blur/occluded）= 64 张截图`。每个 `(theme, scale, language, quality)` 组合一张；8 种窗口位置按确定性索引轮转：`top_left/top_right/bottom_left/bottom_right/center/left_mid/right_mid/top_center`，全部保留窗口外桌面。

- 逻辑画布 1000×660，逻辑窗口 800×500。先在 `SS=2` 超采样画布上以 `hs = scale × SS` 绘制，再 LANCZOS 缩回 `round(logical × scale)`，所以 100/125/150/200% 下字体 px、图标 viewbox、圆角、间距、按钮/卡片矩形同步缩放，而不是拉伸已有截图。
- 字体来自本机 Windows 字体：Microsoft YaHei / Microsoft YaHei Bold（中文）与 Segoe UI / Segoe UI Bold（英文），`textbbox` 的真实字形度量决定 GT。
- 壁纸为 seed 驱动的渐变 + 光晕 + 抽象丘陵 + 点阵 + 桌面文件夹/文档图标与中英文标签；窗口有标题栏、交通灯、圆角、阴影。
- 窗口内是密集的任务看板：品牌区、侧边栏 4 个导航项与独立绘制的小图标、周进度卡、标题/副标题、8 个工具栏图标按钮、主/次按钮、两张任务卡（标签、标题、副标题、进度条）、最近活动 3 行（头像、文案、时间、标签）、两个文本链接按钮及状态文案。
- 图标为从数学几何/折线/圆/圆弧现场生成的 8 个抗锯齿矢量 mask：目标 `heart_filled`、`smile`、`gear`、`magnifier`；相似干扰 `heart_outline`、`neutral_face`、`sun`、`magnifier_plus`。工具栏中它们按“目标、相似干扰”成对相邻摆放。
- 文字目标 8 个、文本相似对 4 组（每组两边都作为 query 评估）：`save_changes↔save_draft`、`new_task↔new_project`、`task_review↔task_audit`、`view_all↔view_detail`；中英文对应不同译文（见 `generator.TEXT_LABELS`）。图标目标 4 个 query，各带 1 个相似干扰框。
- 质量退化：
  - `low_contrast`：`ColorEnhance(0.78)` + `ContrastEnhance(0.42)`；
  - `noisy_blur`：Gaussian 模糊半径 `0.55 × scale` px，再叠加独立 RGB 高斯噪声 σ=5.2（8-bit）；
  - `occluded`：每张图随机选一个文本目标和一个图标目标，在目标右端盖一个圆角浮动 badge，覆盖约 24%–34% 的目标面积；manifest 中记录 `occluded`、`occlusion_bbox_xyxy`、`occlusion_covered_fraction`。
- 数据 seed：`eval=20261218`（默认，写入 `out/`）；`dev=20260217`（仅用于阈值选择，放 `scratch/dev-dataset`，不混入最终 eval 报告）。
- 每张截图共 12 个被问目标：8 文本 + 4 图标 → 64 张共 **768 个 case**（512 文本、256 图标）。

Manifest 每张 screenshot 记录：`id/file/width/height/theme/scale/scale_percent/language/quality/position/window_bbox_xyxy/wallpaper_variant/accent_variant/distortion/targets/icon_distractors`。每个 target 记录 `id/key/kind/query/language/bbox_xyxy/similar_distractors`，文本还含 `bbox_ink_xyxy`（紧致墨迹框）与 `container_bbox_xyxy`（所属按钮/卡片），图标含 `icon_class`。图像路径相对 manifest 所在目录。

## 4. Ground truth 与判定口径

- **文本 GT**：`bbox_xyxy` 为字体排印行框（`font.getbbox` 的并入字形框，按真实绘制位置和缩放计算）；`bbox_ink_xyxy` 为单独 mask 提取的紧致可见墨迹框，作为次要严格诊断。按钮/控件容器另存 `container_bbox_xyxy`，不混用。
- **图标 GT**：图标按钮中 20 逻辑像素的方形矢量 viewbox（随缩放为 20/25/30/40 最终像素；模板也按尺度匹配）。
- 对每个 query，后端从整图感知结果中选一个框（文本按相似度/OCR 分数，图标按目标类最高分）。
  - `TP`：有预测且 `IoU(pred, GT) ≥ 0.5`；
  - `FN`：不是 TP（包含无候选、选错、框偏差过大）；
  - `FP`：有预测但不是 TP（`TP + FN = n`，`TP + FP = selected`）；
  - 中心命中：预测框中心（闭区间）落在 GT 中；
  - **相似干扰误选**：不是 TP 且 `IoU(pred, 当前 query 的相似干扰框) ≥ 0.5`；JSON 另存“预测中心落在相似干扰内的非 TP”计数；
  - `no_selection`：阈值内无候选。
- OCR 文本选择：NFKC + 小写 + 仅保留 Unicode 字母/数字后做 `difflib.SequenceMatcher`；过滤 `similarity ≥ 0.75`，按 `(similarity, OCR confidence, -阅读顺序)` 取最高。
- 图标检测：灰度 0..1；对 16 个尺寸（17..49 px）分别做绝对亮度极性无关的局部 zero-mean NCC（float64 积分图计算精确局部方差）；每像素/类保留最高分尺寸；numpy 可分离 stride-1 峰值滤波 + IoU 0.35 NMS，每类最多 12 个候选，`score ≥ 0.72` 输出。没有从评测图抽取模板；模板直接来自共享矢量几何的 alpha mask。

阈值来自独立 dev split（`out/calibration.json`）：文本 `0.75` 保留 468/512 dev TP，并拒绝相似对最高干扰相似度（`Finish design review` vs `Finish design audit` 约 0.743）；图标 `0.72` 位于 0.50–0.82 dev 平台区（dev TP 249/256），0.84 起开始丢真阳性。**最终报告只包含 eval 数据**，`calibration` 字段带 dev 证据。

### 延迟口径（重要）

- `latency_ms`（case 级）：该截图完整的一次后端感知耗时 + 本次 query 选择耗时；同一张截图的多个 case 都计入同一份完整耗时，便于看“每次查询重新整图感知”的保守上限。
- `amortized_latency_ms`：整图感知耗时 ÷ 该截图该类目标数 + query 选择耗时，更接近单次感知后可复用的每目标成本。
- `perception_latency_ms`：每张截图只计一次整图推理耗时的均值/P95，按主题/scale/语言/质量拆分。
- P95 用 `numpy.percentile(..., 95, method="linear")`；CPU wall time；模型/worker 初始化、warmup、PNG 读盘、指标计算与写报告均排除。OCR 的耗时由 worker 在 `RapidOCR(...)` 调用前后测量（含其内部预处理/检测/识别后处理，不含 Pillow 解码）；图标耗时包含全图 torch 卷积/积分方差/峰值提取/NMS 的全部步骤。

## 5. 运行

```powershell
cd "C:\Users\OK bandage\Desktop\GitHub\repos\dsh-skydive\tools\grounding-lab"

# 默认：重新生成 64 张 eval 截图，自动探测 Python 3.12 隔离 OCR，跑回测并写 out/report.json + out/summary.md
python run_benchmark.py

# 复用已有 dataset（例如只重跑某个后端/阈值）
python run_benchmark.py --skip-generate --dataset-dir out\dataset

# 明确关闭 OCR（文本指标应为 N/A，而非伪造）
python run_benchmark.py --ocr off --out scratch\smoke-out --dataset-dir scratch\smoke-out\dataset --limit 2

# 指定隔离解释器/依赖目录
python run_benchmark.py --ocr-python "C:\Users\OK bandage\AppData\Local\Programs\Python\Python312\python.exe" --ocr-deps scratch\grounding-deps

python -m unittest discover -s tests -v
```

也可直接双击/调用 `run_benchmark.cmd`。若隔离 OCR 依赖被清理，`run_benchmark.py --ocr off` 仍可完整跑通图标部分，文本聚合保持 `status: "N/A"`（所有指标为 `null`，摘要显示 N/A）。

## 6. 结果、限制与建议

- 真实数值与分场景表格见 [`out/summary.md`](out/summary.md)；逐 case 证据、TP/FN/FP、所有聚合与安装信息见 [`out/report.json`](out/report.json)。
- 本次 eval 实测（64 张、768 case）：RapidOCR 文本 **466 TP / 46 FN / 40 FP**，IoU≥0.5 **91.0%**，中心命中 **98.6%**，相似干扰误选 0；完整感知平均 **927.9 ms/图**，分摊到文本目标平均 **116.5 ms/case**。NCC 图标 **245 TP / 11 FN / 11 FP**，IoU≥0.5 **95.7%**，中心命中 **95.7%**，相似干扰误选 **11（4.3%）**；完整感知平均 **2502.1 ms/图**，分摊到图标目标平均 **625.5 ms/case**。全部 11 个图标错误都是被 `occluded` 标记的目标选到了相邻相似干扰；未受遮挡图标 240/240 正确，而受遮挡图标仅 5/16（31.2%）正确，说明遮挡下模板相似度易被邻近形状吸走。
- 文本主要误差来源是 RapidOCR 行框相对小字号短英文行框的上下留白（中心命中 98.6% 但 IoU 91.0%）；100% 缩放 80.5%、150%/200% 约 97%–99%，英文 85.2% 低于中文 96.9%。
- 图标后端是**闭集**模板匹配；任意未见图标、旋转/透视、多样式图标字体、复杂背景无结果（报告中列为 N/A）。局部遮挡下模板可能把目标的高分位置投向相邻相似干扰（尤其是 `magnifier → magnifier_plus`、`smile → neutral_face`），需结合遮挡检测/部件特征/语义模型或 UI 控件先验，不能靠该轻量版直接声称通用图标理解。
- 文本后端是 RapidOCR + 字符串相似度；它没有语义改写能力（query 若换一种说法可能被阈值拒绝，报告为 FN），行框对小字号短英文可能偏松导致 IoU 略低，中心命中更能反映“找到了正确控件”。主报告以排印行框评判，同时保留严格墨迹框诊断。
- 合成截图覆盖真实字体渲染、主题/缩放/位置/语言/失真，但不是任何真实桌面应用的完整分布；不测 OmniParser（N/A），也不把合成上的结果外推为开放世界保证。
- **推荐主方案**：文本定位采用 RapidOCR 1.4.4 隔离 worker + 规范化文本匹配（阈值 0.75）；图标定位在模板已知的闭集内采用多尺度 NCC 模板匹配（阈值 0.72），对遮挡场景需额外保护/回退。若产品目标是开放集语义图标定位，本实验的结果仅证明轻量 fallback 的边界，不能替代专门的通用视觉模型评测。

## 7. 只读/写入边界

- 只新增了 `tools/grounding-lab/` 下的脚本、测试、README、结果与本目录 `.gitignore`；没有改 `packages/`、系统注册表、全局环境变量、pip 全局包或其它仓库文件。
- `.gitignore` 忽略 `scratch/`、`__pycache__/`、缓存、`out/dataset/images/`、`out/diagnostics/`；`out/report.json`、`out/summary.md`、`out/manifest.json`、`out/calibration.json` 保留为文本证据（根 `.gitignore` 的 `out/` 规则仍可能阻止普通 `git add`，需要时用 `git add -f` 或由 lead 统一处理）。
