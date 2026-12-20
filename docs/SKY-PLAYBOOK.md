# `sky_playbook` — 可复用、带版本和参数的结构化浏览器工作流

状态：**代码、5个纯逻辑/集成测试和1个真实 Chromium 重复执行测试通过；bundle 中默认不注册（需 enabled:true + loopback endpoint + recipesDir）。** 尚未交付真实 B 站生产 recipe。

这是 P1 的可复用工作流底座：把一次成功路径沉淀为经过审阅的 JSON 数据，之后仅换参数重放，不让每个任务重新推理坐标、键盘绕路或临时脚本。

## 1. Recipe 是数据，不是可执行代码

recipe 是操作者 `recipesDir` 目录里的直接 `.json` 文件（最多扫描64个、单文件≤64KB）；模型只能按合法 kebab-case `name` 从已加载配方中选择，不能传文件路径、任意步骤或脚本。无效 JSON/schema 被跳过，并只返回有界的 `RECIPES_DIR_NOT_FOUND`/`RECIPE_INVALID` 诊断。

结构：

```json
{
  "schemaVersion": 1,
  "name": "local-upload-form",
  "version": "1.0.0",
  "description": "Upload a local file on the fixture form.",
  "params": {
    "title": { "type": "string", "minLength": 1, "maxLength": 200 },
    "desc": { "type": "string", "minLength": 0, "maxLength": 2000 },
    "video": { "type": "file" }
  },
  "steps": [
    {
      "id": "details", "action": "fill",
      "fields": [
        { "target": { "name": "标题", "role": "textbox", "type": "text" }, "text": "{{title}}" },
        { "target": { "name": "简介", "role": "textbox" }, "text": "{{desc}}" }
      ]
    },
    { "id": "prepare", "action": "click", "target": { "name": "准备投稿", "role": "button" } },
    { "id": "attach", "action": "upload", "target": { "type": "file" }, "file": "{{video}}" },
    { "id": "accepted", "action": "expect", "text": "已接收 {{videoName}}", "timeoutMs": 3000 }
  ]
}
```

以上是本地 Chromium 夹具的测试配方，**不是已验证的 B 站 selector 映射**。

### 参数

- 1..12 个；`string` 可声明 `minLength/maxLength`（0..20000），`file` 必须是绝对、存在、非空普通文件的 canonical path，不能嵌入任意字符串。
- 未知/缺失参数在执行前失败，零浏览器操作。
- 只支持 `{{param}}` 文本替换；file 参数还派生 `{{paramName}}`（basename）。未声明的占位符在校验配方时直接拒绝；不执行表达式/模板代码。
- template 可进入 literal 值/上传路径/期望文本；target name/role/type 是静态语义描述，不接受模型临时注入的选择器。

### 允许的步骤（1..24，id 唯一）

| action | 语义 |
|---|---|
| `fill` | 1..8 项 `{target,text}`；先 inspect 后，每个 target 在当前快照必须恰好匹配1个 ref；批量 typed fill 逐项读回 |
| `click` | 语义 target 恰好1个；typed click；file input 会由底层拒绝 |
| `upload` | 语义 target 必须恰好1个 file input；模板值渲染成单个绝对文件路径；typed upload+FileList读回 |
| `expect` | 只读轮询 inspect 的可见文本摘要是否包含渲染后的期望文本；500..15000ms，默认5000ms；超时 `EXPECT_TIMEOUT` |

每个动作重新 inspect，不复用旧 refs；语义 target 0个 → `TARGET_NOT_FOUND`，多个 → `TARGET_NOT_UNIQUE`，不猜。底层仍只接受 typed op，没有执行模型给出的 JavaScript/CSS/坐标字段。

## 2. 执行与回执

工具操作：

- `list`：已加载配方 name/version/description/param names + diagnostics；无浏览器调用。
- `show`：返回完整声明式配方；无浏览器调用。
- `run`：`mode` 默认 `preview`。preview 只校验配方/参数/文件并给出计划，**不打开浏览器、零派发**。用户已明确授权该具体动作时显式 `mode:"run"`。

运行模式按序执行；每个已完成步骤记录 `{id,action,ok,status,receipt}`。任何 mutation 失败/读回不一致/超时立即停止，保留已派发计数、已完成回执、失败步骤和 `mayHaveSideEffects:true`（若已有写入）；**不自动重试 mutation，也不继续后面的上传/点击**。只有 `expect` 的只读轮询会重试。

顶层结果：`ok,status,name,recipeVersion,mode,plan,completed,failedStep?,final?,dispatched,mayHaveSideEffects,metrics{browserCalls,durationMs}`。`final` 只是最后一个 receipt 的页面信息；是否业务成功取决于配方声明的 `expect`。`completed` 不等于服务器已审核/发布。

## 3. 验证证据

### 3.1 `tests/sky-playbook.spec.ts` — 5 tests passed

1. 合法目录加载有效配方；同目录坏配方被跳过并带文件名/原因；非 JSON 忽略；缺失目录诊断。
2. 拒绝 schemaVersion 错、非法名称/版本、未知/可执行字段、坏范围、重复 step id、空 target、NUL、非法 timeout、未声明占位符；合法配方通过。
3. preview 不调用浏览器（browserCalls0）；缺失/未知/空 title/相对文件路径在派发前失败。
4. list/show 输出；仅当 enabled + endpoint + recipesDir 时 Cordis 注册；模型可见参数根封闭。
5. 注入 fake browser：fill 返回 `READBACK_MISMATCH, dispatched:2, mayHaveSideEffects:true` 后只调用 inspect+fill 两次，记录 failedStep=details，不点击、不上传、不重试。

### 3.2 真实 headless Chromium 夹具复放两次

在 `tests/sky-browser.spec.ts` 的隔离真实 Chrome/临时 profile 测试中，将同一 `local-upload-form@1.0.0` JSON 加载后：

1. preview 指定“不会派发的预览标题/不会写入”，浏览器实际仍为空，browserCalls0。
2. run 参数一：标题 `第一轮参数标题`、多行简介、`示例 稿件.mp4` 4096 bytes → details/prepare/attach/accepted 全部 ok，dispatched4；页面实际显示 `已接收 示例 稿件.mp4 (4096) events=1/1`。
3. 同一 recipe 不修改，仅换参数：标题 `第二轮复用标题`、简介 `同一配方，不同参数`、`第二轮视频.mp4` 8192 bytes → 再次 completed/dipatched4；页面显示 `已接收 第二轮视频.mp4 (8192) events=2/2`；最终独立 inspect 的标题、简介、FileList 都是第二轮值。
4. 整个真实测试（包含两次 run、preview、最终核对）本机约855ms；不包含模型回合/外层调度，不能当作 B 站上传耗时。

还观察到：如果第二次给完全相同的文件，浏览器可能不发新的 change，expect 会超时并 fail-closed，不会伪报完成。真实配方需要根据页面实际行为决定是否刷新/重新选择或调整后置条件。

### 3.3 回归

- `tsc --noEmit` 通过；package/bundle assemble 通过；bundle 安装/契约测试11/11。
- 全 `computer-use`：**407 passed / 3 failed**；3失败仍为改动前基线已有的 `lasso.spec.ts`。新增33 tests全通过（文件框11、守卫10、浏览器/真实recipe7、纯playbook5）。

## 4. 当前边界与下一步

- 这是 recipe **引擎**，不是已经验证的某站点成品。真实 B 站 DOM/富文本/标签下拉/封面裁切还未校准，因此没有把猜测的 selectors 写进内置生产配方。
- 下一步：专用已登录测试 Chrome profile + 只读 targets/inspect，记录真实 B 站页面；把确认的语义 target 与后置条件写成 recipe，先在草稿/不发布模式跑；成功后再保存为上传播放本并在发布前验证媒体版本/标题/摘要/标签/声明/封面。
- 配方包含看得到的文本和页面语义，不含 Cookie/Token/密码；`show` 仅回传给当前操作者，不写日志。recipesDir 应由操作者审阅和版本控制；不要自动把未经验证的模型生成步骤提升为默认配方。
