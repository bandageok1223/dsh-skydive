# `sky_browser` — 已登录 Chromium 的结构化控制与直接上传 canary

状态：**代码、单测和真实 headless Chromium 集成测试通过；bundle 中默认不注册（无 endpoint），仅在操作者显式提供 loopback CDP 端点时启用。**

这是全链路优化 P0b 的第一块：绕开截图、坐标、键盘和原生文件选择框，直接在页面 DOM 上做有界、可读回的 typed 操作。尚未在真实 B 站登录页/上传服务器上运行，不将合成夹具结果宣传为 B 站端到端成功。

## 1. 接口

工具名 `sky_browser`。输入是 closed JSON schema，不接受任意 JS/CSS selector/坐标：

| op | 参数 | 行为与回执 |
|---|---|---|
| `targets` | 无 | GET 配置端点的 `/json/list`，只列 `type:page` 的 target id/title/url（最多30） |
| `inspect` | 可选 `targetId`; `query` 字面量过滤；`maxElements` 1..200 默认80 | 返回当前 URL/title、有界交互元素 `sN` refs（tag/role/type/name/value/placeholder/disabled/checked/files/hidden）及最多6000字符可见文本摘要 |
| `fill` | `fields:[{ref,text}]` 1..8，ref 不重复；text≤20000字符、无 NUL | 先全量预检 refs/类型/可见/可写，再写值；每项独立读回；返回 verified/changed/chars/160字符摘要。任一读回不相等则 `READBACK_MISMATCH`、存在副作用 |
| `click` | 一个 ref | 只点击当前 refs 中可见、启用、非 file 的普通 DOM 控件；file input 必须用 `upload` |
| `upload` | ref + `files` 1..4 个绝对已存在非空普通文件 canonical path | 对启用的 `<input type=file>` 调 `DOM.setFileInputFiles` 直接附加；独立读取 `FileList` 校验每个 name/size；返回逐文件 verified |

普通失败也有结构化回执：`INVALID_ARGUMENT`、`BROWSER_NOT_CONFIGURED`、`BROWSER_UNAVAILABLE`、`TARGET_AMBIGUOUS`、`TARGET_NOT_FOUND`、`STALE_REF`、`NOT_FILLABLE`、`NOT_VISIBLE`、`READ_ONLY`、`USE_UPLOAD`、`NOT_A_FILE_INPUT`、`FILE_READBACK_MISMATCH` 等；只有已发生写入/点击/附加才提高 `dispatched`，不确定时 `mayHaveSideEffects:true`。

## 2. 关键实现选择

### 2.1 绑定显式 loopback endpoint，不自动启动/劫持浏览器

- 配置：`SkyBrowserConfig { enabled?: boolean; endpoint?: string; timeoutMs?: number }`。
- bundle preset 行：`enabled:false, endpoint:''` → `apply()` 不注册工具。
- canary：`DSH_SKYDIVE_SKY_BROWSER=http://127.0.0.1:9222`（或 profile 中 enabled:true + endpoint）；`0/false/off/no/空` 禁用；env 为 HTTP URL 时直接作为端点。
- 只接受 `http://`、无用户名/密码/query/hash/path 的 loopback（`127.0.0.1`/`localhost`/`[::1]`）。`/json/list` 返回的 target WebSocket URL也再次校验 loopback + ws/wss。
- 不调用 Chrome 启动参数、不读用户 profile/cookie、不连接公网端点、不修改浏览器安全策略。要使用已登录会话，由用户自行以 remote debugging 启动专用浏览器 profile，或后续做经过评审的扩展桥。

### 2.2 无边界的模型输入不进页面代码

- 模型只给 op、`sN` ref、字面量文本/路径；不存在 `expression`/`javascript` 字段。
- `Runtime.evaluate` 程序中固定：文本通过 `JSON.stringify(fields)` 作为数据字面量进入脚本；ref 受 `s^[1-9]\d{0,3}$` 约束且只用于查询我们刚设置的属性。
- 每次 `inspect` 先移除旧 `data-dsh-sky-ref` 再给当前可见元素从 s1 顺序编号；任何新 inspect/页面重绘会让旧 refs 消失 → `STALE_REF`，不会落到同名新元素。
- password/hidden input 不进入 snapshot；password 也不可 fill。公开文本输出上限240字符/元素、总体6000；回执不回传完整本地路径，只回文件名与字节数。

### 2.3 真正通知现代页面框架

`fill` 不是直接改普通属性后假成功：

- input 用 `HTMLInputElement.prototype.value` 的原生 setter，textarea 用对应的原生 setter；contenteditable 写 `textContent`。
- 聚焦后发冒泡/可组合的 `InputEvent('input', inputType:'insertText')` 与 `Event('change')`，让 React/Vue 等追踪的原生值变更；
- 读回必须等于请求文本。

`upload` 实测校准了一个容易误报的细节：当前真实 headless Chromium 的 `DOM.setFileInputFiles` 自己会为附加文件触发**恰好一次原生 input 和一次原生 change**。适配器不重复合成事件：夹具监听器计到 `input×1 / change×1`，并实际更新了页面状态。若适配器再手工 dispatch 会变成 `2/2`，可能让从事件启动上传的应用重复提交。回归测试专门断言原生事件计数为 `events=1/1`。这只证明文件已附加且页面已收到原生事件，不证明服务器上传完成或审核/发布成功。

### 2.4 极小的 CDP transport

- 直接使用 Node 24 自带 `WebSocket`/`fetch`，零新依赖；短连接 attach 一个 page，每次调用最多一条 Runtime/File 操作，完成后关闭。
- JSON-RPC id 独立映射，请求超时、连接断开/发送失败有稳定错误码；仅缓存单次调用结果，不持有跨模型回合的连接。
- 目标页不唯一时必须给 `targetId`；多标签返回 `TARGET_AMBIGUOUS` 和候选，不猜“当前活动标签”。

## 3. 验证证据

### 3.1 自动化

`packages/computer-use/tests/sky-browser.spec.ts` 共 **7 tests passed**（其中新增的真实重复 recipe 执行见 [SKY-PLAYBOOK.md](SKY-PLAYBOOK.md)）：

1. endpoint 默认无/显式 loopback/env 关闭覆盖；拒绝公网、https、credentials、path、ws scheme。
2. 各 op closed schema 规范化；拒绝 evaluate/任意 JS、未知字段、重复/非法 ref、超量、NUL、空 upload。
3. 本地文件 canonical path/存在/非空普通文件校验；未配置 endpoint 返回 unavailable；非法 op 零派发。
4. **真实 Chromium 隔离 temp profile**：inspect 找到中文 label 标题/简介/隐藏 file input；fill 含中文引号/换行/反斜线的字面量并二次 inspect 读回；click 按钮；upload 直接附加 `示例 稿件.mp4` 4096 bytes；二次 inspect 的 FileList、页面 JS 状态文本 `已接收 示例 稿件.mp4 (4096) events=1/1` 均正确，证明原生事件未被手工重复触发。
5. 真实 Chromium 负路径：多标签 ambiguity（若存在）、非 file ref 调 upload、click file ref、重新 inspect 后旧 ref → 均无错误写入且 dispatched0。
6. Cordis 注册：无 endpoint 不注册；enabled + endpoint 后参数封闭且不含 expression；经真实 DSH tool runtime 调非法字段返回 typed invalid receipt。

（第4/5项在找不到 Chrome 的非开发 CI 机器自动 skip；本机真实执行的记录见下。）

### 3.2 真实 headless Chromium smoke（2026-12-18）

- 环境：本机安装的 Chrome，`--headless=new --remote-debugging-port=0 --user-data-dir=<临时目录>`；独立随机端口本地 HTTP 页面，仅用于此测试，不含真实账号、视频、服务器或 B 站代码。
- 页面：中文 label 的标准 input/textarea、隐藏 `<input type=file accept=video/*>`、button 事件、change handler 把 FileList 名称/字节写进 `output`。
- 实际 typed 调用序列：`targets` → `inspect` → `fill` 2项 → `inspect` 验证 → `click` → `upload` → `inspect` 验证页面状态。
- 工具自测耗时（进程内，Chrome 已启动；不含模型回合/工具外层调度/浏览器启动）去重后的两次运行：

```text
运行1: inspect 49 ms, fill 12 ms, click 9 ms, upload 12 ms, verify 4 ms
运行2: inspect 67 ms, fill 12 ms, click 9 ms, upload 9 ms, verify 8 ms
```

- 结果：`fill` 两项 verified；button click dispatched1；`DOM.setFileInputFiles` 后 FileList 逐项 verified，页面实际 handler 收到恰好一次原生 input/change（计数1/1）并显示正确文件名/大小；全程无原生 picker、无键盘/鼠标/坐标/截图。
- 单元/集成合计总回归：**407 passed / 3 failed**；3失败仍是改前基线已有的 `lasso.spec.ts` 环境问题。全部新增（文件框11 + 守卫10 + 浏览器/真实recipe7 + 纯playbook5 =33）通过。bundle 安装/契约测试 **11/11**。

### 3.3 证据限度

- **真实页面是本地合成夹具**，不是 B 站生产页面；B 站可能有 iframe、Shadow DOM、自绘编辑器、上传分片/秒传/风控或额外字段，当前 snapshot 只遍历主文档 light DOM 常规交互元素。
- 本次不测试真实视频上传完成、账号登录态复用、封面裁切、标签联想、草稿/发布按钮确认，也不宣称已替代整条 B 站流程。
- `upload` 已证明 attachment 本身很快；服务端传输/转码仍是独立阶段，必须验证页面“上传完成”等业务后置条件，不能把 `dispatched` 或 FileList 当作服务器成功。
- 默认关闭；启用 remote debugging 会扩大本机控制面，应仅用专用/测试浏览器 profile，canary 完成后才讨论默认启用。

## 4. 下一步

1. 用专用测试 Chrome profile 启动 loopback CDP，对 B 站上传页先只读 `targets/inspect` 校准 refs、iframe/编辑器/标签控件；不触碰正式发布，直至只读与草稿验证通过。
2. 根据真实 DOM 结果增加必要的类型化操作（例如打开下拉后从选项 ref 选择），继续禁止任意 JS/CSS。
3. 把成功的真实操作序列保存为参数化 workflow：输入视频路径、标题、摘要、标签、声明、封面；发布前比较最终页面与实际媒体版本。
4. Progress Guard 已对 `sky_browser` 的实际写操作 receipt 清零 CUA 失败窗口；浏览器健康时它就是比视觉重试更快的替代路径。
