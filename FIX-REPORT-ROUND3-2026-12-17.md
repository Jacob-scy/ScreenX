# ScreenX P2-3 保存第 3 轮：文件日志与 Windows 保存链路根因修复报告（2026-12-17）

- **执行分支**：`fix/screenx-save3-2026-12-17`（基于最新 `origin/main` 基线 `cb77582`）
- **隔离工作区**：`~/devlab/worktrees/ScreenX-fix-save3-2026-12-17`
- **主工作区保护**：`~/devlab/projects/ScreenX` 未做任何修改、未合并、未部署，未触碰其未提交的 `LICENSE` / `PROGRESS.md` 删除
- **平台隔离约束**：Windows 专属对话框属主窗口逻辑严格通过 `process.platform === "win32"` 隔离；未改动 `src/main/native/WinCapture.cs`，未触碰既有 Windows 截屏路径
- **验证口径声明**：本轮严格按要求**不凭 macOS 探针判定 Windows 修复**；在 macOS 侧完成代码全段走查、持久化文件日志接入、根因修复、静态检查、自动化回归测试与生产构建，待下发方在 G15 Windows 实机打包后结合 `<userData>\logs\save.log` 完成最终实机验收

---

## 1. 保存链路持久化文件日志（落点、格式与脱敏）

### 1.1 日志落点与打开入口
- **日志目录**：`<userData>/logs/`
- **日志文件名**：`<userData>/logs/save.log`（超过 `5 MB` 自动轮转为 `save.prev.log`）
  - **Windows 安装版（NSIS）**：`%APPDATA%\ScreenX\logs\save.log`（通常为 `C:\Users\<用户名>\AppData\Roaming\ScreenX\logs\save.log`）
  - **Windows 便携版（同目录含 `portable.flag`）**：`<ScreenX.exe 所在目录>\data\logs\save.log`
- **快捷入口**：托盘右键菜单新增「**打开日志目录**」（已同步维护 `lib/translate/source.json` 翻译 ID `dd121a`），点击直接打开 `<userData>/logs/`；主进程同时暴露 `openLogsDir` IPC。

### 1.2 日志格式与全链路埋点
单行结构化格式，便于 `Select-String` / `Get-Content` 直接检索：

```text
[<ISO8601时间戳>] [<LEVEL>] [<SOURCE>] [<STEP>] [trace=<traceId>] {"meta":{...},"error":{...}}
```

全链路覆盖节点：
1. **启动快照**（`main` / `app_ready`）：`platform`、`arch`、`appVersion`、`electronVersion`、`userDataMode`、`isPortable`、`logFilePath`、`keepClipConfig`、`shouldKeepClip`、`quickSave`、`defaultFormat`、`configuredSaveDir`、`picturesDir`、`copyOnSave`。
2. **渲染层点击与浮层状态**（`renderer-clip`）：`clip_init_recv`、`toolbar_button_pointerdown`、`toolbar_button_pointerup`（含 `toolId`、`button`、`matched`、`triggered`、`clientX/Y`、`btnRect`、`dpr`）、`always_close_button_pointerup`、`center_bar_format_click`、`run_save_called`、`close_win_enter`。
3. **保存状态机**（`renderer-clip`，同一次点击共用唯一 `traceId`）：`save_flow_begin`、`save_busy_ignored`、`save_with_dialog_prepare`、`quick_save_prepare`、`hide_clip_ipc_send/done`、`clip_save_ipc_send/result/throw`、`save_file_path_ipc_send/result/throw`、`persist_start`、`encode_image_start/done`、`write_file_ipc_send/result`、`save_success_close_clip`、`save_failure_enter`、`save_error_dialog_send/result/throw`、`save_retry_dialog_send/result/throw`、`restore_clip_start/done/error`、`save_flow_end`、`save_flow_unexpected_error`。
4. **IPC 分发诊断**（`ipc`）：对保存相关通道（`clip_hide`/`clip_show`/`clip_close`/`clip_save`/`save_file_path`/`save_screenshot_file`/`save_error_dialog`/`toastReady`/`openSavedFolder` 等）记录 `ipc_invoke_recv`、`ipc_invoke_done`、`ipc_invoke_handler_throw`、`ipc_invoke_rejected_untrusted`、`ipc_invoke_handler_missing`、`ipc_send_recv`、`ipc_send_handler_throw`。
5. **主进程处理、对话框、落盘与 Toast**（`main` & `renderer-toast` & `renderer-ding`）：`main_clip_save_enter`、`win32_dialog_owner_ready`、`main_clip_save_hide_clip_after_owner`、`main_clip_save_dialog_open/return/throw`、`win32_dialog_owner_closed`、`main_save_file_path_enter/quick_resolved/dialog_open/dialog_return/dialog_throw`、`main_save_screenshot_file_enter/written/failed`、`main_save_error_dialog_open/return`、`toast_window_create_start`、`toast_did_finish_load_wait_ready`、`toast_ready_send`、`toast_ready_recv`、`toast_show_ipc_sent`、`toast_show_recv`、`toast_window_shown`、`toast_delivery_fallback`、`toast_fallback_tray_balloon_shown`。
6. **异常捕获**：主进程 `uncaughtException`/`unhandledRejection` 与截屏渲染进程 `window.error`/`unhandledrejection` 均落盘含完整堆栈。

### 1.3 安全脱敏与故障隔离
- `src/main/save-logger.ts` 内置 `sanitizeLogValue`：自动拦截任何二进制（`Uint8Array` / `Buffer` / `ArrayBuffer`，仅保留 `byteLength`）、`data:image/` URL 以及敏感字段名（`dataUrl`/`base64`/`clipboard`/`screenshot`/`pixel`/`image`/`img`/`buffer`/`content`/`text`/`body`/`svg`/`html`/`rtf`/`secret`/`token`/`password`），**绝不记录截图像素、剪贴板内容或用户文本**。
- 所有日志目录创建、轮转、追加写与渲染层上报均包裹在独立 `try/catch` 内，**日志写入失败绝不抛异常、不影响保存主流程**。

---

## 2. 逐段代码走查核查结论

针对本轮重点怀疑的 5 个环节与关联模块，逐段核查源码如下：

| 核查分段 | 对应源码位置 | 核查结论 |
| --- | --- | --- |
| **1. 工具栏保存按钮点击是否被浮层关闭逻辑抢先/吞掉** | `src/renderer/clip/clip_window.ts:3432-3495, 5001-5020, 5110-5161` | **正常左键路径未被关闭逻辑抢先，但存在事件冒泡与跨区漂移缺口**。`#tool_bar`（`z-index: 99`）与 `#clip_photo`（`z-index: 10`）为兄弟节点，左键点击 `#tool_save` 不会落入 `clipCanvas.onmousedown`；`trackPoint(pack(toolBar))` 仅在 `e.ctrlKey` 时接管；`document.onmouseup` 在 `selecting/moving === false` 时无关闭操作。但原 `toolsX` 仅监听 `pointerup` 且未在 `pointerdown`/`mousedown`/`pointerup` 上阻止冒泡，也未校验 `pointerdown` 与 `pointerup` 落在同一按钮。本轮已抽出 `createToolbarButtonActionGuard` 补齐按压配对守卫与冒泡隔离，并在 `save`/`close` 上打印完整点击日志。 |
| **2. 按钮坐标或事件绑定在 Windows 缩放下是否命中了关闭区** | `src/renderer/clip/clip_window.ts:2101-2193, 3504-3516, 3753-3770`；`src/renderer/css/clip.css:99-139, 822-853`；`src/main/main.ts:1416-1445, 2128-2139` | **不会错位命中关闭区**。Windows 下 `clipWindow` 边界按 DIP (`nearestScreen.bounds`) 设置，`#tool_bar` 与 `#clip_always_close` 均在 CSS 像素坐标系排版；默认 `工具栏.功能` 中 `close` 在最顶部 (`order: 0`)，`save` 在最底部 (`order: 7`)，两者相距 ≥ 288 CSS px；`#clip_always_close` 固定于右上角 (`top: 14px; right: 14px; 36x36`)，即便选区贴近屏幕右上角，`#tool_save` 位于工具栏底部（`y ≥ 302px`）也不与 `#clip_always_close` 重叠。`.icon` 设置了 `pointer-events: none`，点击落在父 `div#tool_save` 上。本轮在日志中记录 `clientX/Y`、`btnRect` 与 `dpr`，实机可直接核验命中坐标。 |
| **3. IPC 通道注册时机与分发可靠性** | `lib/ipc.ts:346-449`；`src/main/main.ts:54-59, 1521-1553, 3451-3517` | **注册时机正确，但存在异常静默吞错盲区**。`ipcMain.on("ipc")`、`ipcMain.handle("ipc_invoke")` 及全部保存 `mainOn(...)` 均在模块顶层同步注册（早于 `app.whenReady()` 与窗口创建）；生产包 `file:///` 满足 `isTrustedIpcSender`。但 `createIpcInvokeHandler` 捕获 handler 异常后仅 `console.error` 并静默返回 `undefined`，且 `clip_save` / `save_file_path` 的前置路径解析逻辑未在 `try/catch` 内。本轮已给 `lib/ipc.ts` 增加 `setIpcDiagnosticHook` 落盘全部收发/拦截/异常，并把 `clip_save` / `save_file_path` 整体纳入 `try/catch`。 |
| **4. 对话框父窗口句柄与 Win32 前台激活（核心根因 ①）** | `lib/clip-save-flow.ts:209-212`；`src/main/main.ts:1528-1553, 2242-2252, 3464-3476, 3506-3517` | **确认真实高危缺陷**。ScreenX 默认仅驻留托盘（无主窗口），截屏浮层 `clipWindow` 是进程唯一可见窗口。点击「保存」时，渲染层先 `await renderInvoke("clip_hide")` 隐藏 `clipWindow`，Windows 立刻将前台激活权（Foreground Activation）交回底层其他应用；紧接着主进程在**无可见窗口、无父窗口句柄（`hwndOwner = NULL`）**状态下调用 `dialog.showSaveDialog(options)` / `dialog.showMessageBox(options)`。受 Windows 10/11 前台锁（`AllowSetForegroundWindow`）约束，非前台进程创建的无属主 `IFileSaveDialog` / `MessageBox` 极易被压在当前全屏/最大化应用窗口背后且无法夺焦，用户侧直接表现为“浮层立即关闭、无保存对话框、无错误框、无落盘”。 |
| **5. G15 现有 config 下的配置取值、分支与并发竞态（核心根因 ② & ③）** | `src/main/main.ts:230-236, 819, 1440-1445, 3249-3260, 3307-3384`；`src/main/save-manager.ts:50-121` | **确认 3 处真实缺陷**：<br>① **Toast 空白透明窗竞态（核心根因 ②）**：`showToastWindow` 在 `did-finish-load` 立刻调用 `deliverToast()` 置 `delivered = true` 并清空 `pendingToastDelivery`；因 `toast.html` 加载 `<script type="module">`，若 `did-finish-load` 早于 `toast.ts` 注册 `renderOn("toastShow")`，消息被静默丢弃且随后到达的 `toastReady` 也被忽略，屏幕上只弹出空白透明窗（若 G15 配置开启 `保存.快速保存 = true`，即表现为“点保存→浮层立即关闭→无对话框→无 toast”）。<br>② **Windows `shouldKeepClip()` 时序错位（核心根因 ③）**：原 `const keepClip = store.get("保留截屏窗口")` 在模块顶层执行，早于 `app.whenReady()` 内的 `store.setDefaultData(defaultSetting)`；凡 `config.json` 未显式写入该键时 Windows 恒为 `false`。<br>③ **隐藏窗编码节流与脏配置容错**：`createClipWindow()` 未设 `backgroundThrottling: false`，隐藏后执行 `canvas.toBlob` 存在后台节流风险；`getFileName()` 未防 `null/undefined`；`resolveDialogInitialDir()` 在配置目录与 Pictures 均不可用时仍返回无效路径而非兜底 `homedir()`。 |

---

## 3. 根因修复改动与分组 Commit

按本轮顺序要求分 4 个独立 Commit 提交至 `fix/screenx-save3-2026-12-17`：

1. **`945a566` — `feat(logging): add persistent save-pipeline file logger under userData/logs`**
   - 新增 `src/main/save-logger.ts`（持久化文件日志、5MB 轮转、严格敏感信息脱敏、全链路容错）。
   - 更新 `src/ShareTypes.d.ts`、`lib/ipc.ts`（`saveLog`/`openLogsDir`、zod 校验、`setIpcDiagnosticHook`）、`lib/clip-save-flow.ts`（`onLog` + `traceId`）、`lib/translate/source.json`（「打开日志目录」ID `dd121a`）。
   - 接入 `src/main/main.ts`（含托盘「打开日志目录」）、`src/renderer/clip/clip_window.ts`、`src/renderer/toast/toast.ts`、`src/renderer/ding/ding.ts`。
2. **`35683bb` — `fix(save): fix Win32 dialog foreground owner, toast delivery race, keepClip timing, and toolbar isolation`**
   - 新增 `src/main/win32-dialog-owner.ts`（`withWin32DialogOwner`，严格 `process.platform === "win32"` 隔离）：在 `clipWindow` 尚处前台时创建 1×1 `opacity: 0` 居中置顶可聚焦属主窗口并夺焦 → 原子 `hideClip()` → 将属主窗口传入 `dialog.showSaveDialog(ownerWin, ...)` / `dialog.showMessageBox(ownerWin, ...)` → `finally` 销毁。
   - 新增 `src/main/toast-delivery.ts`（`createToastDeliveryController`）：以 `toastReady` 为主投递路径，`did-finish-load` 改为 400ms 延迟兜底且不阻断后续 `toastReady` 补发，2500ms 未就绪或 `did-fail-load` 自动关闭空白窗并降级到 Windows 托盘气泡/通知。
   - 更新 `lib/clip-save-flow.ts` & `src/renderer/clip/clip_window.ts`：新增 `hideClipBeforeDialog`（Windows 置 `false` 由 `clip_save` 原子交接前台后再隐藏浮层，macOS/Linux 保持 `true`）；接入 `createToolbarButtonActionGuard` 隔离按钮冒泡与按压配对；`clip_init` 全平台重置 `document.documentElement.style.display = ""`。
   - 更新 `src/main/main.ts` & `src/main/save-manager.ts`：修复 `shouldKeepClip()` 动态读取默认配置；`createClipWindow()` 启用 `backgroundThrottling: false`；加固 `getFileName()`、`normalizeSaveFormat()`、`resolveDefaultSaveDir()`、`resolveDialogInitialDir(..., homedir())` 及 `clip_save`/`save_file_path` 全量 `try/catch`。
3. **`acdd592` — `test(save): add regression tests for save logger, Win32 dialog owner, toast delivery race, and toolbar wiring`**
   - 新增 `test/save-logger.test.ts`（5 项）：日志落盘、敏感数据脱敏、轮转、只读/异常不阻断、schema 校验。
   - 新增 `test/win32-dialog-owner.test.ts`（4 项）：Win32 属主创建→聚焦→`hideClip`→对话框→销毁严格顺序、异常不泄漏、创建失败降级、非 Win32 严格隔离。
   - 新增 `test/toast-delivery.test.ts`（4 项）：精准复现 `did-finish-load` 早于 `toastReady` 竞态、兜底后 `toastReady` 补发、超时降级、`did-fail-load` 降级。
   - 扩充 `test/clip-save-flow.test.ts`（+4 项）与 `test/save-manager.test.ts`（+1 项）：覆盖 Windows `hideClipBeforeDialog: false` 顺序、`traceId` 贯穿、日志抛错不阻断、工具栏按钮守卫防冒泡/防误触关闭、IPC 诊断钩子、脏配置容错及源码接线校验。
4. **报告 Commit** — `docs(report): add FIX-REPORT-ROUND3-2026-12-17.md`。

---

## 4. 检查、测试与构建结果

在隔离 worktree `~/devlab/worktrees/ScreenX-fix-save3-2026-12-17` 执行全量验证：

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| Biome Format | `pnpm run format` | 通过（42 files，0 差异） |
| Biome Lint | `pnpm run lint` | 通过（42 files，0 errors / 0 warnings） |
| TypeScript 类型检查 | `pnpm run typecheck` (`tsc -b --noEmit`) | 通过（退出码 0） |
| Vitest 回归测试 | `pnpm run test` | **Test Files: `22 passed \| 1 skipped (23)`**；**Tests: `202 passed \| 1 skipped (203)`**，0 failed（相对第 2 轮 `184 passed` 新增 **18 项**本轮回归测试，全部通过；唯一 skipped 为既有 Linux-only `waylandShot.test.ts`） |
| 生产构建 | `pnpm run build` | 通过（退出码 0，`out/main/main.js` 与 `out/renderer/{capture,toast,setting,ding,...}.html` 全部构建完成；macOS 环境按预期跳过 `WinCapture.cs` 编译） |

---

## 5. G15 Windows 实机验收与日志断点定位指南（给下发方）

### 5.1 如何获取日志文件
1. 也可直接右键系统托盘 ScreenX 图标 → 点击「**打开日志目录**」。
2. 或在 PowerShell 查看实时日志：
   - **安装版**：
     ```powershell
     Get-Content "$env:APPDATA\ScreenX\logs\save.log" -Tail 80 -Encoding UTF8
     ```
   - **便携版**（将 `<DIR>` 替换为解压目录，确认同级含 `portable.flag`）：
     ```powershell
     Get-Content "<DIR>\data\logs\save.log" -Tail 80 -Encoding UTF8
     ```

### 5.2 验收动作与正常日志关键行序列
在 G15 启动应用后按 `Alt+C` 框选区域并点击工具栏「保存」，正常完整链路应按序出现以下关键行：

1. 启动快照：`[main] [app_ready]` — 核对 `quickSave`（默认 `false`）、`configuredSaveDir`、`picturesDir`、`shouldKeepClip`（应为 `true`）。
2. 截屏初始化：`[renderer-clip] [clip_init_recv]` — 确认收到截图与视口/DPI (`dpr`)。
3. 保存按钮命中：`[renderer-clip] [toolbar_button_pointerdown]`（`toolId:"save"`）→ `[renderer-clip] [toolbar_button_pointerup]`（`toolId:"save", matched:true, triggered:"primary"`）→ `[renderer-clip] [run_save_called]`。
4. 状态机进入：`[renderer-clip] [save_flow_begin] trace=save-...` → `[renderer-clip] [clip_save_ipc_send]`（普通保存）或 `[renderer-clip] [save_file_path_ipc_send]`（快速保存）。
5. 主进程属主窗口与对话框（普通保存）：
   - `[ipc] [ipc_invoke_recv]` (`key:"clip_save"`)
   - `[main] [main_clip_save_enter]`
   - `[main] [win32_dialog_owner_ready]`
   - `[main] [main_clip_save_hide_clip_after_owner]`
   - `[main] [main_clip_save_dialog_open]` (`hasOwnerWindow:true`)
   - 用户确认保存后：`[main] [main_clip_save_dialog_return]` (`canceled:false, hasFilePath:true`) → `[main] [win32_dialog_owner_closed]`
6. 编码与写盘：
   - `[renderer-clip] [encode_image_start]` → `[renderer-clip] [encode_image_done]` (`byteLength > 0`)
   - `[renderer-clip] [write_file_ipc_send]` → `[main] [main_save_screenshot_file_enter]` → `[main] [main_save_screenshot_file_written]`
7. Toast 反馈与关闭浮层：
   - `[main] [toast_window_create_start]` → `[renderer-toast] [toast_ready_send]` → `[main] [toast_ready_recv]` → `[main] [toast_show_ipc_sent]` → `[renderer-toast] [toast_show_recv]` → `[main] [toast_window_shown]`
   - `[renderer-clip] [save_success_close_clip]` → `[renderer-clip] [close_win_enter]` → `[main] [main_clip_close_recv]`

### 5.3 若仍异常：按最后一条日志快速判定断点

| `save.log` 中最后出现的关键行 | 直接判定的真实断点 |
| --- | --- |
| 只有 `toolbar_button_pointerup` 且 `toolId:"close"` 或出现 `always_close_button_pointerup`，**无** `run_save_called` | 实际点击命中了关闭按钮而非保存按钮（核对 `clientX/Y` 与 `btnRect`、`dpr`） |
| 出现 `toolbar_button_pointerdown` (`toolId:"save"`) 但无 `run_save_called` | `pointerup` 未匹配目标或被拦截（核对 `matched`/`triggered`/`targetId`） |
| 出现 `run_save_called` 且 `quickSave:true` | G15 现有 `config.json` 开启了快速保存，不会弹保存对话框；接着看 `main_save_file_path_quick_resolved` 的目标路径 |
| 停在 `save_busy_ignored` | 上一次保存流程尚未结束（重入锁生效），向上回溯前一个 `traceId` 卡在哪一步 |
| 出现 `ipc_invoke_rejected_untrusted` 或 `ipc_invoke_handler_missing` 或 `ipc_invoke_handler_throw` | IPC 来源校验或主进程处理异常（同日志行含 `senderUrl` / `error.stack`） |
| 停在 `main_clip_save_dialog_open` 且无 `main_clip_save_dialog_return` | Win32 原生保存对话框尚未返回或卡住（核对 `hasOwnerWindow`、`defaultPath`） |
| 出现 `main_clip_save_dialog_return` (`canceled:true`) 或 `main_clip_save_dialog_throw` | 对话框被取消或抛出异常（看 `error.stack`），随后应见 `restore_clip_start` → `main_clip_show_done` |
| 停在 `encode_image_start` 或出现 `save_failure_enter` (`stage:"encode_..."`) | 渲染层裁剪/编码失败（核对 `finalRect` 与 `error.stack`） |
| 出现 `main_save_screenshot_file_failed` | 目标路径不可写或目录不存在（核对 `filePath`、`parentExists`、`error`），随后应见 `main_save_error_dialog_open` |
| 出现 `main_save_screenshot_file_written` 但屏幕无提示 | 核对后续 `toast_window_create_start` → `toast_ready_recv` → `toast_window_shown` / `toast_delivery_fallback` |
