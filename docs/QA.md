# 质量与发布验证

当前发布版本：**1.2.0**（2026-12-17）。本页只保留当前版本的质量结论与可复现验证；历史调试流水不再堆叠在仓库中。

## 发布检查

| 项目 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过 |
| `pnpm build` | 通过，bundle 与 helper 产物同步 |
| helper 回归 `packages/helper/tests/*.test.ts` | **302 / 302** |
| host runtime `packages/host/tests/runtime.test.ts` | **69 / 69** |
| 安装包 | `dsh-skydive-1.2.0.tgz`，profile 已安装并实测运行 |
| 版本 / 命名 / 许可 | 统一 Skydive 标识；MIT、上游归属与第三方声明保留 |

> 本机是 Windows。语音 `child-capture` 中有一条调用 macOS `say` 的环境用例，在全量并发 `pnpm test` 下还出现过受机器负载影响的等待超时；对应文件单独运行时通过，发布相关改动均以定向与顺序回归确认。

## 1.2.0 动效与吸附

**实现位置**：`packages/helper/src/geometry.ts`、`packages/helper/src/main.ts`、`packages/helper/assets/skydive-bar.css`、`packages/helper/assets/shell.js`。

- **稳定舞台**：折叠与展开共用 620px 宽窗口，顶部内容只向下生长；标识在左/中/右的真实锚点分别为边缘内 142px 与工作区中心。此前 400↔620 的窗口横跳完全移除。
- **标识 plip**：点击展开触发 620ms 的压缩→上弹→回稳，叠加错峰蓝色水纹；`prefers-reduced-motion` 下关闭，不改变会话或语音状态。
- **水滴键入栏**：从标识正下方 48×52px 的玻璃水珠开始，`clip-path` 按 680ms 先蓄势后铺开的曲面拉成 580px 胶囊；300ms 后控件淡入，避免边界裁切文字。收起沿同一曲面回缩。
- **统一层次**：胶囊淡出 → 水珠铺开 → 对话面板以同一 drop 曲线向下展开（560ms）。
- **最近锚点吸附**：1920px 屏的左/中边界为 551px、中/右边界为 1369px；左右停靠键入栏保持 20px 边距。
- **原生与 CSS 同步**：释放后窗口以 340ms easeOutCubic 滑向泊位，标识/胶囊相对 `left` 使用同曲线同时过渡；拖动期间逐帧回传布局并关闭过渡，贴边后仍紧跟光标。`snapBounds` 只用于真实拖拽释放，程序化布局立即提交。

**回归覆盖**：

- `helper/tests/geometry.test.ts`：稳定舞台所有停靠布局、最近锚点边界、多显示器原点、拖拽追踪屏幕边缘、仅释放走 native snap 钩子。
- `helper/tests/drag-input.test.ts`：CSS 运动变量、水珠 clip 几何、plip/ripple/panel 关键帧、`--drop-origin-x`、主进程拖拽布局流与 snap 适配器。
- 真机逐帧截屏（PrintWindow）：展开时小水珠在 160–303ms 可见生长，图标与提示渐次显现，758ms 稳定；窗口高度变化不移动顶部标识。
- 右侧泊位拖回中间：窗口物理 x `738→788→824→856→880→897→910→919→923→926→927`，标识相对窗口同步反向移动，屏幕位置稳定。
- 展开状态拖到左侧：窗口物理 x `247→195→166→117→81→54→33→17→8→3→1→0`；键入栏左边相对窗口恒约 24px（含缩放），整条控件随窗口丝滑滑入左泊位。

## 1.1.1 空闲误报修复

- 根因：renderer 对重放历史里的失败工具卡也设置 `indicatorError`，空闲时一直亮红环，直到新回合才清除。
- 修复：host 连接与切换历史的最终状态带 `snapshot:true`；renderer 在 snapshot 上清除瞬时错误，正常回合结束亦清除；实时中断/失败仍显示红色，失败工具卡继续保留在历史。
- 回归：`runtime.test.ts` 新用例 `marks startup replay as an idle snapshot even when history contains a failed tool`；真机空闲截屏为蓝色聆听状态，不再误报。

## 1.1.0 命名与数据迁移

- 代码、包名、插件 ID、服务、函数、资源变量、测试、当前文档统一为 Skydive；持久化改为 `skydive-agent-models.json`、`skydive-avatar.json`、`skydive-update.json`、`skydive-history.json`、`skydive-workspace.json`、`skydive-voice.json`、`skydive-whats-new.json`。
- 当前 desktop profile 已原地迁移，迁移前后 SHA-256 一致；源码不再含旧文件名兼容路径。
- 旧默认 Mesh 地址替换为 `https://mesh.skydive.example`；真实服务通过 `defaultServer` 或 `DSH_SKYDIVE_DEFAULT_MESH_SERVER` 配置。
- 上游归属、MIT 与第三方声明保留；全仓扫描仅 README 归属与 `THIRD-PARTY-NOTICES.md` 中允许保留的历史来源文字。

## 关键功能回归

| 能力 | 验证要点 |
| --- | --- |
| 连续语音 | 本地 SenseVoice / Matcha 桥接；背词、噪声与媒体幻觉过滤；停止词、纠偏抢占、最多 8 条软队列合并；Stop 不暂停聆听 |
| Computer Use | 官方 `cua_run_code`、目标窗口钴蓝边框与虚拟指针；首次应用访问/系统键鼠审批走官方流程，完全权限下 auto-approve 仅限 approval-intent |
| Circle-to-Ask | `Alt` 全屏圈选、闭合确认、缩略图芯片；`agent/pre-step` 把截图作为带图首帧注入模型上下文，语音与文字两条提交路径均携带 |
| 长会话 | 继承思考强度降档且尊重显式选择；空闲达阈值自动新会话并保留历史；官方 compaction 提前介入 |
| 前台安全边界 | 透明白边点击穿透；运行中物理输入接管；提问/审批卡可见；截图不包含 Skydive 自身 chrome |

## 演示素材

`docs/assets/demo-open.gif` 与 `docs/assets/demo-dock.gif`（附同名 MP4）由真实 helper 运行截帧合成：控件画面为实际渲染，极光桌面背景与鼠标指针为展示包装。两者分别展示 1.2.0 的水滴展开与展开态靠边吸附。

更早版本的设计与调试过程以源码历史和发布记录为准；本页不再重复。
