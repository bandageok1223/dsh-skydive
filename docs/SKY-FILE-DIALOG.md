# `sky_file_dialog` — 原生上传文件选择框的 typed fast path

状态：**canary / 默认关闭，源码与 bundle 已构建验证**。这是全链路优化 P0a 的第一块落地，不冒充整个浏览器上传已经优化完成。

## 为什么是它

2026-12-18 的真实 B 站上传中，从点“上传视频”到文件真正被接收用了约 10 分 48 秒；最后成功路线只是：把完整路径写入已打开的原生对话框文件名控件，读回，按 Enter。网络上传本身不到约 8 秒。

通用视觉 CUA 在这段反复遇到：

- Chrome 主窗截图不包含独立顶层 `#32770` 对话框；
- `FOREGROUND_DENIED/REQUIRED`、`NATIVE_EXITED/IO`、`OBSERVATION_REQUIRED`；
- 返回 `dispatched:true` 但文件名读回为空；
- 模型每次失败重新生成脚本，主导了总耗时。

## 设计

新增 Cordis 工具 `sky_file_dialog`，唯一输入操作 `op:"choose"`：

```json
{"op":"choose","path":"C:\\absolute\\existing\\file.mp4","dialogTitle":"打开","timeoutMs":8000}
```

执行边界：

1. **纯输入校验/规范化**：仅 Windows；路径是绝对、已有、非空普通文件；先 `realpath`，拒绝控制字符与引号；只接受 `op/path/dialogTitle/timeoutMs`。默认仅匹配标准标题 `打开` / `Open`，可传一个精确标题（例如本地测试的 `Skydive UIA Smoke`）。
2. **发现对话框**：短寿命隐藏 Windows PowerShell STA 子进程，用 UI Automation 顶层窗口枚举 `#32770`；等到截止时间仍无匹配 → `DIALOG_NOT_FOUND`；多个匹配 → `DIALOG_AMBIGUOUS` + 候选，不选择。
3. **校准真实输入控件**：不把 UIA 的 Edit 控件列表直接当文件名框。真实 WinForms/Common Open dialog 实测：UIA `ControlType.Edit` 只返回搜索框和大量 `UIProperty` 虚拟项；UIA `ValuePattern` 路线在 fixture 上发现65个可见 Edit、无法定位文件名。最终通过小型内存 C#/P-Invoke Win32 bridge `EnumChildWindows` 找原生子 HWND：
   - 只取 `IsWindowVisible && IsWindowEnabled && ClassName=="Edit"`；
   - 必须恰好1个，否则 `FILENAME_EDIT_AMBIGUOUS`，包括诊断数量/句柄长度信息，`dispatched:0`。
4. **写值并读回**：只向这一个 filename HWND `SendMessageW(WM_SETTEXT, path)`；180 ms 后 `WM_GETTEXT` 逐字符比较规范化路径，必须完全相等。写入未被确认时 `dispatched` 可区分0/1。
5. **有界提交**：只对 `ClassName=="Button" && visible && enabled && GetDlgCtrlID==1` 的唯一按钮发 `PostMessage(BM_CLICK)`。不按 Enter、不枚举任意名称按钮、不碰取消/帮助。按钮缺失返回 `OPEN_BUTTON_UNAVAILABLE`、`mayHaveSideEffects:true`（文件名已改但未提交）。
6. **独立关闭回执**：轮询原 dialog HWND 最多3秒；关闭才 `ok:true,status:"selected"`，并附 `filenameBeforeInvoke:true,dialogClosed:true`。若已写值并已点击但对话框仍在 → `status:"unconfirmed",code:"DIALOG_STILL_OPEN",dispatched:2,mayHaveSideEffects:true`，禁止盲目重放。
7. **不把路径全文回传给模型**：成功只返回 `fileName`、`sizeBytes`、对话框 title/processId/processName、验证布尔与耗时。模型已知它给的 path。

请求通过 `SKY_FILE_DIALOG_REQUEST` 环境变量 base64 JSON 传入；PowerShell 脚本为静态字符串经 `-EncodedCommand` 传递，调用者文本不参与代码拼接。子进程清掉继承的 `LIB/INCLUDE/LIBPATH`，避免无关 GTK 环境变量让 `Add-Type` 产生编译器警告；窗口隐藏且有界超时，stdout限制64KB并只接受最后一行的严格 JSON 回执。

## 安全/权限边界

- 只在 Skydive `computer-use` preset 的 bundle patch 中有注册行；配置 `enabled:false`，环境 `DSH_SKYDIVE_SKY_FILE_DIALOG=1` 或 profile 显式启用才注册。
- 不绕过官方 CUA 的 `getApp` 授权去读/写任意应用；此工具是独立的**文件选择** typed capability，不是任意 UIA/Win32 输入通道。它不读取目标应用内容，不发送键盘/鼠标事件，不控制浏览器页面。
- 对上传/发布等后续业务动作，仍由官方 CUA / 未来浏览器结构化桥执行并验证；用户授权边界不变。
- 不处理密码/OTP/支付/删除；不是通用“点任意原生按钮”工具。
- `sky_batch` 的既有描述“不用于 file picker”保留；新增独立工具描述明确适用唯一场景。

## 与官方 `sky_batch` 的互补

- `sky_batch`：一个窗口内已知精确标签的普通表单，官方 CUA `getState/setValue/invoke`；本仓库既有 v0。
- `sky_file_dialog`：网页上传前的标准原生 Open 框；文件选择不在官方 UIA 控制视图完整暴露，因此用校准过的原生子 HWND bridge。
- 两者都采用 preview/run 或 typed op、写后读回、fail-closed、稳定错误码、禁止不确定后重放。

## 验证证据

### 自动测试（2026-12-18）

- `pnpm --filter @dsh-skydive/computer-use exec tsc --noEmit` → 通过。
- `vitest run tests/sky-file-dialog.spec.ts` → **11 tests passed**；与既有 `sky-batch.spec.ts` 合并运行 **38 tests passed**。
- 新增测试覆盖：默认关/env覆盖；绝对/相对/缺失/空/目录/控制字符/未知参数拒绝；canonical path；成功回执不含路径；not_found/ambiguous/unsupported/timeout；dialog未关闭→unconfirmed；executor异常；UTF-8 JSON transport；脚本不含注入路径；严格模型可见参数根；canary注册。
- 全 `computer-use`：**385 passed / 3 failed**；失败仍是改动前基线已有的 `lasso.spec.ts` 三条环境相关用例（374 passed / 3 failed → 新增11全部通过），本轮未改 lasso。
- `pnpm --filter @dsh-skydive/computer-use build` → 生成 `lib/sky-file-dialog.js` / `.d.ts`；`pnpm --filter dsh-skydive build` → bundle assembled；`node --test packages/bundle/tests/*.test.mjs` → **11 passed**，安装布局校验包含新导出和 `dist/computer-use/sky-file-dialog.js`。

### 真实 Windows 原生对话框 smoke

方法：用独立 `powershell.exe -STA` 启动一个临时 `System.Windows.Forms.OpenFileDialog`，标题 `Skydive UIA Smoke`，不含真实上传/账号数据；目标文件 `native-dialog-smoke-target.txt` 56 bytes；对构建后的 `lib/sky-file-dialog.js` 调 `executeSkyFileDialog({op:'choose',path,dialogTitle:'Skydive UIA Smoke',timeoutMs:5000})`。

第一轮校准发现：

- UIA Edit 列表：65个可见 `UIProperty` 虚拟项，文件名未以 UIA Edit ValuePattern 暴露；
- 纯 `ClassName=="Edit"` UIA过滤得到0，仅搜索框为 `SearchEditBox`；
- 改走实际 Win32 子窗口后成功。

最终实测回执（2026-12-18 11:06 前后本机）：

```json
{
  "ok": true,
  "version": 1,
  "status": "selected",
  "fileName": "native-dialog-smoke-target.txt",
  "sizeBytes": 56,
  "dialog": {"title":"Skydive UIA Smoke","processId":37752,"processName":"powershell"},
  "verified": {"filenameBeforeInvoke":true,"dialogClosed":true},
  "metrics": {"durationMs":1194}
}
```

调用返回后对话框进程已退出；对话框自身写出的结果为 `OK|<canonical target path>`。即 adapter 的一次调用 **1.194 秒**完成发现→写值→原文读回→点击 Open→确认关闭。与本轮上传历史 picker 段647.64秒相比，即使计入模型一次工具回合（当前模型每步数秒），也把这段从十分钟级降到个秒级。

**证据限度：** 这是标准 WinForms OpenFileDialog 的真实系统对话框成功，证明桥接与回执在 Windows 真实 UIA/Win32 上可行；尚未在真实 Chrome+B站页面重跑完整投稿（避免重复发布），也未证明所有自定义/第三方文件对话框。Chrome 历史样本的 Win32 子窗口结构与本 fixture 同属标准 Common Item Dialog（Edit + Button ID1），但需在隔离测试账号做一次真实上传 canary 后才适合默认开启。

## 启用与回滚

- 保持默认：`enabled:false`，零行为变化。
- 单次 canary：`DSH_SKYDIVE_SKY_FILE_DIALOG=1` 或 profile 中把 `tool-sky-file-dialog.config.enabled` 改 `true`；构建/安装 bundle 后工具列表含 `sky_file_dialog`。
- 立即回滚：unset env / `enabled:false`；未改官方 CUA、旧工具、数据格式，回滚仅是取消注册。
- 建议下一步：在测试账号用实际 Chrome上传一次，检查 processName=`chrome`、title=`打开`、dialogClosed=true、页面出现“上传完成”；通过后再讨论默认启用。
