# visual-harness

Skydive helper 的视觉 / 交互回归工具（不参与打包）。它用现成的 Electron 运行时以 **offscreen** 窗口加载真实 helper 资源
（`packages/helper/assets/*`、真实 `preload.cjs` / `guide-preload.cjs`），不抢占焦点、不覆盖前台全屏应用，
通过 `webContents.capturePage()` 输出 PNG，并用真实 IPC 通道驱动一组布局与交互断言。

## 运行

仓库根目录：

```powershell
# 推荐：自动找 %USERPROFILE%\.dsh\dsh-skydive\electron-runtime\electron.exe
node tools/visual-harness/run.mjs

# 输出到指定目录（推荐给每次验收单独指定一个）
node tools/visual-harness/run.mjs tools/visual-harness/out/skydive-bar

# 或直接指定 Electron（先把 ELECTRON_RUN_AS_NODE 去掉）
& "C:\Users\OK bandage\.dsh\dsh-skydive\electron-runtime\electron.exe" tools/visual-harness/main.cjs
```

结果（写在输出目录）：

- `report.json`：`checks[]`（name/pass/detail）、`shots[]`、helper ↔ host 的 `messages[]`、页面 `console[]`、`errors[]`。
- `*.png`：原始透明窗口截图（`force-device-scale-factor=2`，即 2x DPR）。
- `preview-*.png`：叠在蓝色天空、极光夜色或冰川浅色背景上的预览图，方便肉眼检查玻璃/发光效果。
- `run.log`：逐条断言、IPC 轨迹、截图日志。
- 退出码：全部断言通过 `0`，有失败或异常 `1`。

环境变量：

| 变量 | 作用 |
| --- | --- |
| `VISUAL_OUT_DIR` | 输出目录（`run.mjs` 的位置参数也会设置它） |
| `VISUAL_SCALE` | `force-device-scale-factor`，默认 `2` |
| `VISUAL_SKIP` | 跳过阶段，逗号分隔：`floating`、`frame`、`guide`、`circle` |

## 覆盖内容

### floating.html —— Skydive 顶栏（真实 `preload.cjs`，harness 充当 main 进程的 IPC 对端）

harness 侧用与 `packages/helper/src/geometry.ts` 相同的公式计算布局（真模块由 `geometry.test.ts` 单测），
并在真实窗口上收发 `skydive:expand` / `skydive:expand-state` / `skydive:drag-*` / `skydive:minimize-widget` /
`skydive:toggle-voice` / `skydive:typing-toggle` / `skydive:voice-*` / 卡片与历史等既有 IPC。

- **Skydive 云标**：`#ball-gif` 仍读取兼容文件名 `deepseek-whale.svg`，内容是重新绘制的 128×128 冰蓝云朵 + 白亮边 +
  深海军蓝圆角鳍（8 瓣云朵轮廓、白→冰青→天蓝渐变、内部 glint/shimmer），旧的鲸鱼尾/眼/喷水、`#ball-orbit`、
  `#voice-wave`、`#ball-badge` 均不存在。内置 `avatars/whale-{deep,sky,line}.svg` 同步为新云标变体。
- **静止态**：`400×210` 收起窗口，仅显示 128px 云标（top 10px，中心 x=200）；无大面板、无悬停自动展开。
  呼吸 4.8s + 轻摆 7.2s、`#ball-holo` 旋转冰蓝珠光、`#ball-shine` 8.2s 斜向扫光；`#ball-holo/#ball-shine`
  使用 `cloud-mask.svg`（evenodd，挖掉鳍）保持鳍为深海军蓝。hover `scale(1.04)`、按压 `scale(0.975)`、
  dragging `scale(1.045)` 弹性反馈。
- **hover X**：云标右上 24px 磨砂圆形 ×，hover/focus 时显现；点击只发 `skydive:minimize-widget`（隐藏窗口，
  不停止任务、不切语音、不展开）。
- **玻璃胶囊**：固定 252×52、全圆角、毛玻璃，锚定在云标正下方（`--anchor-x`），左侧 dock 时距左 16px、
  右侧 dock 时距右 16px，中心始终在云标下方。
  - `listening`：四点波形 + `正在聆听…`，青色 `#voice-ring` 2.4s 呼吸，`--voice-level`（0..1）驱动
    `scale(1 + level*0.06)` 与光晕增强（零点仍为 scale 1）；点击胶囊主体调 `toggleVoice()`。
  - `thinking` / `acting`：工作胶囊显示 host 状态文案（无则 `思考中…` / `正在操作…`）+ 黑色 34px 圆形
    Stop（白色 11px 圆角方块）。thinking：亮核 1.25s 旋转、更亮 sheen 1.75s、呼吸 2.9s；acting：亮核 0.82s、
    三重 1.5s 扩散波纹、sheen 1.05s。期间**不会自动展开大面板**，Stop 始终在胶囊内。
  - `speaking`：胶囊显示波形 + `正在播报…`；`--voice-ring` 0.78s 脉冲、云标 0.78s 呼吸 + 0.46s 轻颤、
    三重 0.96s 波纹、sheen 0.95s。播报叠加在 thinking/acting 上时保留工作亮核旋转与 Stop，同时显示波形。
  - `waiting`：琥珀玻璃胶囊 `等待你的回答…` + 琥珀光环呼吸 2.4s；问题/审批卡自动展开时胶囊仍显示在卡片上方
    （输入条让位）；卡片关闭/回答后回到输入态。
  - `error`：红玻璃胶囊 `出了点问题` + 红环（无旋转、无波纹）；用户点击 Stop 或物理接管则回到 idle，不误报红环。
- **输入态**：点击云标（或按键盘 Enter/Space）展开为 `620×196` 窗口中的 580×52 全圆角玻璃输入条；
  占位 `告诉 Skydive 你要做什么…`（英文 `Ask Skydive anything…`），左为对话/历史下拉按钮，右为麦克风按钮。
  输入态默认不展开对话下拉。Enter 走既有 `composer` 提交路径（TCC 检查 → `skydive:prompt` → 清空输入），
  Esc 收起回 400×210 的云标；右侧麦克风按钮切 `toggleVoice()`：关闭时显示划线麦克风，
  监听时呈冰蓝渐变 + 四柱波形、`aria-pressed=true`、占位变 `正在聆听…`。
- **Ctrl+D（`skydive:typing-toggle`）**：监听中 → `toggleVoice()` 暂停并展开/聚焦输入条；输入中 → `toggleVoice()`
  恢复监听并收起输入条为监听胶囊。语音字幕 `#voice-caption` 改为 sr-only 的 `role=status aria-live=polite`
  屏幕阅读器区域，可见反馈由胶囊与输入占位承担；`VOICE_CAPTION_MS=2400` 的最终话语字幕生命周期保留。
- **紧凑对话下拉 `#panel`**（580 宽、圆角 26px、毛玻璃）：点击输入条左侧对话按钮开关；toolbar 包含
  标题“对话”、Access 权限胶囊菜单（3 档，选择发 `skydive:permission`）、历史按钮（发 `skydive:history` 并显示行）、
  新建（发 `skydive:new`）、工作中 Stop；transcript 气泡与复制按钮、agent strip、jump pill 保持原逻辑。
  窗口高度 = `192 + panelHeight + 14`（默认 mark tier），`panelHeight` 按实际子元素测量并夹在
  `min(560, floor(workArea.height*0.42), 可用底部空间)`（1440×900 时为 378px）；短对话自适应、不出现无谓滚动条，
  长对话在 378px 停止增长、内部滚动。亮/暗主题各自有完整玻璃 token（深蓝/冰字/青色描边）。
- **问题卡 / 审批卡 / TCC gate 自动展开**：`skydive:question`、`skydive:approval`、需要权限的提交都会自动展开窗口并显示卡片；
  问题/审批的琥珀胶囊在卡片上方可见；TCC gate 从 toolbar 下方开始、不透明、保留 toolbar 可读并支持内部滚动。
  卡片/门清除后回到空闲输入或云标。
- **拖拽与 dock 吸附**：云标或胶囊主体按下 → 4px 阈值 → `api.dragPress()/dragBegin()/dragMove()` 仅发信号，
  OS 光标由 main 读取；松开发 `dragEnd()`。释放时按云标中心落在工作区左 25% / 中间 50% / 右 25% 吸附为
  `left` / `center` / `right`，写 `app.getPath('userData')/widget-dock.json`，启动时 `restoreDock` 恢复。
  抽屉左/右 dock 的收起窗口仍在 `x=workArea.x` / `workArea.right-400`，mark 相对窗口 78 / 194px，
  胶囊居中于同一 anchor（16px 边距）；输入态保持 dock 不变。拖拽中不弹面板；纯点击才激活。
- **右键/菜单**：页面 `contextmenu` 与 main 的 `context-menu` 均 `preventDefault()`，移除旧原生编辑菜单路径；无 `skydive:menu` 弹出。
- **Circle-to-Ask 输入条入口与附件 chip**：`#circle-toggle` 取景框圆钮只随展开的输入条出现（折叠时
  继承 `visibility:hidden`），36px 圆形、位于 `#prompt` 与麦克风之间，`aria-label`/`title` 为
  「圈选屏幕区域 · 按住 Alt 拖一圈」，点击只发 `skydive:circle-open`，不暂停/重启语音、不展开对话。
  host 回 `skydive:lasso-attach` 时只展开输入条（不打开 `#panel`），出现缩略图 + 「圈选截图」+
  `W × H` + `×`（`aria-label=移除`）的 chip，带 `sk-chip-pop` 弹簧入场；占位变为轻量 hint
  「已圈住 · 直接说或输入指令发送」；`prompt` 保持焦点，语音按钮仍为 listening。typed Enter 发
  `skydive:prompt [text, lassoId]` 并清除 chip/hint；`×` 发 `skydive:lasso-dismiss [selectionId]`，
  全程无 `skydive:toggle-voice` / 旧 lasso trail 消息。预览：`input-circle-chip-listening`、
  `preview-input-circle-chip-listening-on-{light,dark}.png`。
- **既有元素保留并回归**：旧的 lasso 小圆点已退役隐藏（保留节点与事件接线）；
  work-locked 两控件、提示条、approval/question 桥梁、语音回调、历史/权限等均由 harness 一并断言。

截图重点（`tools/visual-harness/out/skydive-bar/preview-*.png`）：
`floating-idle`、`floating-hover-x`、`floating-listening`、`floating-thinking`、`floating-acting`、
`floating-acting-speaking`、`floating-speaking`、`floating-waiting`、`floating-approval`、`floating-error`、
`input-typing`、`input-listening`、`conversation`、`conversation-long`、`conversation-access-menu`、
`floating-listening-dark`、`conversation-dark`、`floating-waiting-dark`、`tcc-gate`、`dock-{left,center,right}`、
`dock-left-input` 及它们各自的 `-on-dark` / `-on-light` 背景变体。

### observation-frame.html

- 以真实 `observationFramePlacement` 的 **32px outset = 28px halo + 4px band（3px line + 1px gap）** 注入 CSS 变量，
  透明 `#glow` 从 frame 内 `28px` 开始，mock 被操作窗口从 `32px` 开始。
- 断言：可见主线为 3px 渐变（`108deg`，DeepSeek 蓝 → 冰蓝/白高光），位于距窗口 **1–4px**（内缘 gap=1，外缘=4）；
  `#ring-core` 1px 内亮芯 2.6s 反向流光；四层 drop-shadow 的 2.9s 克制呼吸不改变环位置；
  四枚 2.9s 错峰角部微光；左上 22px 轻磨砂标签（blur18px、11px/500、距窗口左缘内缩 8px、在环上方不挡标题栏）；
  右上 8px 状态点呼吸；`html[data-stopped="true"]` 全部停动画、整环/芯点变红、透明度降光。
- 截图：原始透明图 `observation-frame-light.png`、`observation-frame-stopped.png`；预览为
  `preview-observation-frame-light.png`、`preview-observation-frame-on-light.png`、
  `preview-observation-frame-stopped.png`、`preview-observation-frame-stopped-on-light.png`。

### guide.html（真实 `guide-preload.cjs`）

- `guide:annotation`：circle / rect / arrow / label 四类；2.5px 白描边 + DeepSeek 蓝外发光（`drop-shadow`）、
  深色胶囊白字 label；清除（`guide:clear`）；`durationMs` 到点自动淡出。截图 `guide-annotations.png`。

### circle.html —— Circle-to-Ask 全屏圈选层（真实 `circle-preload.cjs` + `assets/circle.js`）

- 真实 offscreen 透明窗口 1280×720（内容视口 1280×696），`display.scale=2`：canvas backing 按
  `viewport × max(devicePixelRatio, display.scale)` 设为 2560×1392；`circle.js` 直接 import 构建后的
  `lib/circle-geometry.js`（与 helper main 共用阈值）。
- harness 扮演 helper main：发 `skydive:circle-arm {display,cursor,locale,alt}` / `skydive:circle-disarm` /
  `skydive:circle-commit`，监听 `skydive:circle-phase` / `skydive:circle-complete` / `skydive:circle-cancel`。合成的
  `PointerEvent` 驱动页面真实的 pointerdown/move/up、dwell 定时器与 rAF 绘制；像素断言直接读 canvas
  `getImageData`（不使用截图反推）。
- 断言覆盖 31 条（18 条既有流程 + 13 条 0.9.2 自动吸附/微调）：空态准星在传入光标处（4 臂 + 圆环 + 冰蓝点）、35% 暗幕 alpha=89/255、DPR 2x、
  实时 `W × H` 徽标与笔尖同步、沿笔迹 destination-out 融出透明洞（远/圈内仍 35%）、2.5px 冰蓝渐变
  笔迹 + 彗尾 + 1px 冰芯、pointerup 确认进入 `confirming`（松手当帧尚未发 complete）、≤190ms 收束后
  `skydive:circle-complete` 带整数 DIP `rect`、本地 `polygon` 顶点与 `shape`、圈内全透明/圈外仍暗、太小则
  `再画大一点` toast 并留在 idle 层可立即重画、Esc/右键取消发 `skydive:circle-cancel`、靠近起点
  ≤24px / 停顿 ~400ms 自动闭合（0.9.2：先显示已吸附的闭合预览且不发送，松手后相机流程仍直接收束确认）、
  main 下发 disarm 重置进行中的笔迹、CDP 模拟 `prefers-reduced-motion: reduce` 时立即完成且过渡 1ms、无未捕获异常。
- 0.9.2 新增 13 条：Alt 手势（arm 带 `alt:true`）下 ——
  1. 五瓣星形手绘 → 吸附 `free`：进入 `adjust` 不发 complete、内部全融化/轮廓像素/包围盒、重复 arm 不重置；
  2. adjust UI 几何与样式：4 个 36px 命中圆点的玻璃角手柄（14px 冰蓝点、grab/grabbing）、三枚形状胶囊
     「手绘/椭圆/矩形」当前项渐变高亮、`✓ 确认` 渐变胶囊、玻璃工具栏离底 84px、W×H 徽标、adjust hint、默认光标且无准星；
  3. 形状切换：按 3/2/1 → 矩形/椭圆/手绘，Tab 循环 手绘→椭圆→矩形→手绘，点击胶囊更新 `aria-pressed` 与高亮，
     同一包围盒内重算轮廓（free 顶点数恢复）；
  4. Alt 抬起（harness 发 `skydive:circle-commit`）→ 直接 `sent`（无 `confirming` 阶段、<190ms），一次 complete
     带 `shape:'free'` + 手绘采样多边形（>100 点、夹在 rect 内、最大间距 ≤8 DIP），重复 commit 不重复发送；
  5. 手绘抖椭圆 → 吸附 `ellipse`：进入 adjust、轮廓点数为 4 的倍数且 ≥72、椭圆胶囊高亮、内部融化/蓝像素、未发送；
  6. adjust 中重复 arm：形状/包围盒/轮廓/层保持，相位不变；
  7. Enter 确认：同步 `confirming`、adjust UI 隐藏、≤190ms 后 complete 带椭圆多边形（radial error <1e-6、
     最大间距 ≤5.05 DIP、顺时针、≥72 点、整数 rect）与 `shape:'ellipse'`；
  8. 略抖圆角矩形 → 吸附 `rect`：进入 adjust、矩形胶囊高亮、4 手柄对齐包围盒、内部融化/蓝像素/未发送；
  9/10. 拖动 SE 手柄 +44/+32：抓取态 grabbing、对侧 NW 固定、包围盒变大、轮廓重算、四手柄/徽标同步；
       释放后拖 NW −24/−18：SE 固定，宽高向另一侧增长，不离开 adjust、无 phase/complete；
  11. 点击 `✓ 确认`：同步 confirming、adjust UI 隐藏、settle 后 complete 带拖动后的整数 rect + 圆角矩形轮廓
      （半径 min(24, short×0.18)、四角弧真实采样、顺时针、≤5.05 DIP、rect 内）+ `shape:'rect'`，内部全融/轮廓清晰；
  12. 双击窗口背景确认 adjust 内椭圆（dblclick prevented → confirming → complete 带同点数椭圆轮廓）；
  13. adjust 内 Esc 与右键（contextmenu）取消：回到 hidden、canvas 清空、两次 `skydive:circle-cancel`、无 complete。
- 预览合成：真实透明窗口截图叠在 mock 桌面（浅色数据看板 / 深色代码编辑器，仅预览）上，位于
  `out/skydive-bar/preview-circle-*-desktop.png`：`circle-idle-on-{light,dark}-desktop`、
  `circle-drawing-on-{light,dark}-desktop`、`circle-confirming-on-{light,dark}-desktop`、
  `circle-confirmed-on-{light,dark}-desktop`、`circle-toast-on-light-desktop`；
  0.9.2 新增 `circle-adjust-free-on-{light,dark}-desktop`（手绘原形）、
  `circle-adjust-ellipse-on-{light,dark}-desktop`（吸附椭圆）、
  `circle-adjust-rect-on-{light,dark}-desktop`（吸附圆角矩形）、
  `circle-adjust-rect-dragging-on-light-desktop`（拖拽 SE 中）、`circle-adjust-rect-resized-on-light-desktop`（SE+NW 调整后）、
  `circle-confirmed-rect-on-light-desktop`（✓ 后融化）、`circle-confirmed-free-on-dark-desktop`（Alt 快路径后的手绘确认帧）；
  原始透明图新增 `circle-adjust-{free,ellipse,rect}.png`、`circle-adjust-rect-dragging.png`、
  `circle-adjust-rect-resized.png`、`circle-confirmed-{free,rect}.png`。

### 断言之外的说明

- 透明窗口在 offscreen 模式下使用真实 Chromium 渲染与 `backdrop-filter`；字体/云标 SVG 等本地资源直接读取
  `packages/helper/assets/`。截图里的背景只是预览合成，不写入页面源码。
- `geometry.test.ts`（25 项）与 `dock-store.test.ts`（4 项）共 29 项覆盖真实布局/吸附/持久化数学；`drag-input.test.ts`、
  `voice-ui.test.ts`、`shell-render.test.ts`、`transcript-model.test.ts` 覆盖源码接线，harness 覆盖实际渲染与 IPC。
- 最新验收输出在 `tools/visual-harness/out/skydive-bar/`（`report.json`、`run.log`、PNG 预览）：
  112/112 checks 通过（原 74 条 + floating Circle-to-Ask 7 条 + circle overlay 31 条）。
