# ScreenX P2-3 保存实机失败修复报告（第 2 轮，2026-12-17）

- **执行分支**：`fix/screenx-save-2026-12-17`（基于最新 `origin/main` 基线 `5ffd26e`）
- **隔离工作区**：`~/devlab/worktrees/ScreenX-fix-save-2026-12-17`
- **主工作区保护**：`~/devlab/projects/ScreenX` 未做任何修改、未快进、未触碰其未提交的 `LICENSE` / `PROGRESS.md` 删除
- **未改动已通过项**：P2-1（失焦 Esc 与常驻关闭按钮）、P2-2（快捷键注册状态提示）、P3-1（矩形透明填充）、P3-2（便携版 `portable.flag` 隔离）及 `src/main/native/WinCapture.cs` 均保持原样未动

---

## 1. 保存链路全链路断点根因定位（代码证据）

沿 `工具栏「保存」按钮 (#tool_save) → 渲染层 runSave()/save() → IPC → 主进程 clip_hide / clip_save / save_file_path / save_screenshot_file → 落盘 / toast` 逐段排查，共定位到以下 5 处直接导致 Windows 实机保存失败/无反馈的断点：

1. **同步 IPC (`renderSendSync`) 阻塞驱动 Windows 异步原生对话框与大文件写盘（核心断点）**
   - **原代码位置**：
     - `src/renderer/clip/clip_window.ts:1218` (`renderSendSync("save_file_path", [type])`)
     - `src/renderer/clip/clip_window.ts:3834` (`renderSendSync("clip_save", [i])`)
     - `src/renderer/clip/clip_window.ts:1267, 1272` (`renderSendSync("save_error_dialog", ...)`、`renderSendSync("clip_save", ...)`)
     - `src/renderer/clip/clip_window.ts:1332` (`renderSendSync("save_screenshot_file", [message, dataBuffer])`)
     - `src/renderer/setting/setting.ts:2390` (`renderSendSync("selectPath", ...)`)、`src/renderer/ding/ding.ts:561` (`renderSendSync("save_file_path", ["png"])`)
     - `lib/ipc.ts:242-247, 349-390`（此前仅提供 `renderSendSync` / `ipcMain.on`，缺少基于 `ipcRenderer.invoke` / `ipcMain.handle` 的异步请求通道）
   - **根因**：`ipcRenderer.sendSync` 同步锁死渲染进程主线程，同时主进程在异步 `mainOn` 回调内 `await dialog.showSaveDialog(...)` / `await dialog.showMessageBox(...)`。在 Windows（Electron 43.4.0）上，渲染层先异步发送 `clip_hide` 隐藏全屏浮层，紧接着同步阻塞调用无父窗口的 Win32 原生模态 COM 对话框，极易出现对话框不弹出/被压到后台/竞态异常，用户侧表现即为“浮层立即消失、无保存对话框、无落盘、无提示”。
2. **Windows `hideClip()` 无条件调用 macOS 专属 API `setSimpleFullScreen(false)` 且未降级 `alwaysOnTop`**
   - **原代码位置**：`src/main/main.ts:2238-2243`（`hideClip()`）及 `src/main/main.ts:2225-2228`（`exitFullScreen()`）
   - **根因**：`BrowserWindow.setSimpleFullScreen` 为 `@platform darwin` 专属 API，在 Windows 上不应直接调用；同时隐藏前未将 `"screen-saver"` 级别 `alwaysOnTop` 降级，易与系统保存对话框及 toast 浮窗产生 Z-order 抢占；且渲染层以 fire-and-forget 的 `renderSend("clip_hide", [])` 发送隐藏指令后立刻调用保存对话框，存在时序竞态。
3. **点击「保存」未直接触发保存对话框且 `runSave()` 缺少重入保护与格式兜底**
   - **原代码位置**：`src/renderer/clip/clip_window.ts:1214-1254, 3826-3841`
   - **根因**：默认 `保存.快速保存 = false` 时，点工具栏「保存」只淡入屏幕中央的中间格式栏 `#center_bar`，未直接弹出系统保存对话框；`runSave()` 快速保存分支直接 `save(p)` 未 await 且无重入锁、未兜底空/非法 `保存.默认格式`（可能拼出非法尾随点文件名）；`clip_save` 取消时主进程与渲染层各触发一次 `fullScreen()` / `clip_show` 形成双显竞态。
4. **`保存.保存并复制` 在浮层隐藏后调用渲染层 `navigator.clipboard.write()` 触发焦点异常**
   - **原代码位置**：`src/renderer/clip/clip_window.ts:1320-1322` → `src/renderer/lib/clipboard.ts:9-12`
   - **根因**：`clip_hide` 已隐藏并使截屏窗口失焦，此时在 `save()` 写盘前调用浏览器 `navigator.clipboard.write()` 会因 `Document is not focused` 抛出 `NotAllowedError` 并中断落盘。
5. **Windows Toast 浮窗存在 ES Module 加载就绪竞态且缺少降级提示**
   - **原代码位置**：`src/main/main.ts:3234-3277`（`showToastWindow`）与 `src/renderer/toast/toast.ts:152-154`
   - **根因**：仅依赖一次性的 `did-finish-load` 推送 `toastShow`，无渲染层 `toastReady` 握手，若模块初始化滞后于 `did-finish-load` 会静默丢消息导致空透明窗；窗口仅设普通 `alwaysOnTop: true` 且固定主屏，未设 `"screen-saver"` 置顶与 `moveTop()`，加载失败时也无托盘气泡/原生通知兜底。

---

## 2. 本轮改动明细与 Commit

1. **`268e256` — `fix(ipc): add trusted async renderInvoke channel alongside mainOn`**
   - `lib/ipc.ts`：新增异步 `renderInvoke`（基于 `ipcRenderer.invoke("ipc_invoke", ...)`）与 `createIpcInvokeHandler()` / `ipcMain.handle("ipc_invoke", ...)`，复用同一套 `mainOnData` 注册表与 `isTrustedIpcSender` 来源白名单校验；补齐 `toastReady` 与 `save_screenshot_file` 可选 `options?: { copyToClipboard?: boolean }` 类型定义。
2. **`06e3f53` — `fix(save): switch save flow to async IPC, open save dialog directly, harden Win32 hide/toast/clipboard`**
   - `lib/clip-save-flow.ts`（新增）：抽离纯可测的保存全链路状态机 `createClipSaveController`：
     - 普通保存（`快速保存 = false`）：点保存 → `await hideClip` → 异步 `clip_save` 直出系统保存对话框（含 PNG/JPG/WebP/BMP/SVG 全部筛选器，首选格式置顶，无需中间格式栏中转；同时保留 `#save_type [data-value="..."]` 兼容入口）→ 编码 → 异步 `save_screenshot_file` → **仅当 `writeRes.ok === true` 时才关闭浮层**。
     - 快速保存（`快速保存 = true`）：空配置目录自动回退 Pictures、自动递增 `(1)/(2)` 去重、异步落盘后关闭浮层。
     - 取消或失败：绝不关闭浮层；失败必弹异步 `save_error_dialog` 展示目标路径与原因，选「重新选择位置」立即重开保存对话框重试且保留选区与标注，选「返回选区」恢复浮层；内置 `saveInProgress` 重入保护防止双击并发。
   - `src/main/save-manager.ts`：新增 `normalizeSaveFormat`（归并 `jpeg -> jpg`，空值/未知格式兜底 `png`）与 `buildSaveDialogFilters`。
   - `src/renderer/clip/clip_window.ts`：接入 `createClipSaveController` 与 `renderInvoke`，彻底移除保存链路对 `renderSendSync` 的依赖，移除隐藏窗口下的 `navigator.clipboard.write`，并修复 `showSaveBar(false)` 误弹非 `c_bar` 快捷键栈。
   - `src/main/main.ts`：
     - `hideClip()` 与 `exitFullScreen()` 用 `if (isMac)` 严格隔离 `setSimpleFullScreen(false)`；Windows `hideClip()` 先 `setAlwaysOnTop(false)` 再 `hide()`。
     - `clip_save` / `save_file_path` 接入 `normalizeSaveFormat` 与 `buildSaveDialogFilters`，移除 `clip_save` 内部重复的 `fullScreen()`。
     - `save_screenshot_file` 支持 `options.copyToClipboard`，在主进程通过 `clipboard.writeImage(nativeImage.createFromBuffer(buf))` 非致命写入剪贴板（不依赖窗口焦点）。
     - `showToastWindow()` 增加 `toastReady` 握手 + `did-finish-load` 去重双保险、跟随鼠标所在显示器工作区、`setAlwaysOnTop(true, "screen-saver") + moveTop() + showInactive()`，并在 `did-fail-load` 或异常时降级到 Windows `tray.displayBalloon` / `Notification`。
   - `src/renderer/toast/toast.ts`：注册 `renderOn("toastShow")` 后主动发送 `renderSend("toastReady", [])`。
   - `src/renderer/setting/setting.ts`、`src/renderer/ding/ding.ts`：同步将设置页目录选择 `selectPath` 与贴图保存 `save_file_path`/`save_screenshot_file` 切至异步 `renderInvoke`。
3. **`c2b8e7a` — `fix(main): guard destroyed windows in resize, clip-window-state, and ding timers`**
   - `src/main/main.ts`、`src/main/clip-window-state.ts`：修复全部排查到的 `Timeout._onTimeout` 销毁窗口竞态（详见第 3 节）。
4. **`b978fea` — `test(save): add regression tests for async IPC save flow, toolbar wiring, and destroyed-window timers`**
   - `test/clip-save-flow.test.ts`（新增 9 项回归测试）：覆盖普通保存完整顺序与真实落盘、取消恢复选区、快速保存空目录回退与去重、坏路径失败报错并重试恢复、编码失败返回选区、双击重入保护、`createIpcInvokeHandler` 可信/不可信来源契约、以及 `clip_window.ts` / `main.ts` / `setting.ts` 源码接线校验。
   - `test/save-manager.test.ts`（新增 1 项）：覆盖 `normalizeSaveFormat` 与 `buildSaveDialogFilters`。
   - `test/clip-window-state.test.ts`（新增 1 项）：覆盖等待加载期间窗口被销毁或 `closeWindow()` 后超时定时器不抛 `Object has been destroyed`。

---

## 3. 附带观察 `TypeError: Object has been destroyed at Timeout._onTimeout` 排查结论

对 `src/main/` 下全部 `setTimeout` / `setInterval` 逐一审计，定位到 **3 处** 定时器回调未做窗口销毁防护的真实竞态（另加 1 处设置窗口 `did-finish-load` 防护），全部已在本轮修复（commit `c2b8e7a`）：

1. **主窗口 `resize` 延迟回调（直接吻合“调窗口前台时”现象）** — `src/main/main.ts:2832-2839`
   - **现象原因**：从托盘恢复/前置主窗口（`toggleMainWindowFromTray` → `restore()`/`show()`）会触发 `resize` 事件并排入 `setTimeout(..., 0)`；若窗口在回调执行前关闭销毁，`mainWindow.contentView.children` 及 `mainWindowL[windowName].browser` 直接抛出 `TypeError: Object has been destroyed at Timeout._onTimeout`。
   - **修法**：记录并复用 `resizeTimer`，在 `close`/`closed` 时 `clearTimeout`，回调内校验 `if (mainWindow.isDestroyed() || !entry) return;`。
2. **截屏窗口加载就绪超时定时器** — `src/main/clip-window-state.ts:106-119`
   - **现象原因**：`getReadyWindow()` 创建的 `1200ms` 超时定时器在 `closeWindow()` / `reloadWindow()` 时未清理，且触发时直接调用 `targetWin.webContents.removeListener(...)` 未判 `targetWin.isDestroyed()`。
   - **修法**：持有 `pendingTimer` 并在 `initWindow`/`reloadWindow`/`closeWindow` 中 `clearTimeout`，回调内先判断 `!targetWin.isDestroyed()` 并 `try/catch`；已补 Vitest 回归测试验证不抛异常。
3. **贴图穿透轮询定时器** — `src/main/main.ts:2523-2548`
   - **现象原因**：10ms `dingPollingLoop` 回调（由 `ding-loop.ts` `setTimeout(step, 10)` 驱动）及 `applyIgnoreMouseEvents` 直接对 `dingwindowList` 内窗口调用 `getBounds()` / `webContents` / `setIgnoreMouseEvents()`，未判 `win.win.isDestroyed()`。
   - **修法**：循环内统一增加 `if (win.win.isDestroyed()) continue;`。
4. **设置窗口 `did-finish-load` 兜底** — `src/main/main.ts:2914-2922`
   - 补齐 `settingWindow.on("closed", () => { settingWindow = null; })` 及 `did-finish-load` 入口 `!settingWindow || settingWindow.isDestroyed()` 检查。

---

## 4. 检查、测试与构建结果

在隔离 worktree `~/devlab/worktrees/ScreenX-fix-save-2026-12-17` 执行全量验证：

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| Biome Format | `pnpm run format` | 通过（39 files，0 差异） |
| Biome Lint | `pnpm run lint` | 通过（39 files，0 errors / 0 warnings） |
| TypeScript 类型检查 | `pnpm run typecheck` (`tsc -b --noEmit`) | 通过（退出码 0） |
| Vitest 回归测试 | `pnpm run test` | **Test Files: `19 passed \| 1 skipped (20)`**；**Tests: `184 passed \| 1 skipped (185)`**，0 failed（相对第 1 轮 173 passed 新增 11 项回归测试全部通过；唯一 skipped 为既有 Linux-only `waylandShot.test.ts`） |
| 生产构建 | `pnpm run build` | 通过（退出码 0，`out/main/main.js` 与 `out/renderer/{capture,toast,setting,ding,...}.html` 全部构建完成，macOS 按预期跳过 `WinCapture.cs`） |
| Electron 43.4.0 真实产物端到端探针 | 基于 `out/renderer/capture.html` 模拟框选并点击 `#tool_save` | 通过：真实按序触发 `invoke clip_hide` → `invoke clip_save` → `invoke save_screenshot_file` → `send clip_close`，真实 PNG 文件落盘（1259 bytes）；异常路径按序触发 `invoke save_error_dialog` → `invoke clip_show` 且绝不关闭浮层 |

---

## 5. 待 G15 Windows 实机复测要点

本轮已在 macOS 完成代码修复、自动化回归、生产构建及 Electron 43 运行时探针验证，待下发方在 Windows G15 拉取 `fix/screenx-save-2026-12-17` 重新打包复测：

1. **普通保存（默认 `快速保存 = 关`）**：`Alt+C` 框选后点工具栏「保存」，确认直接弹出 Windows 原生保存对话框（默认目录为 Pictures 或已配置目录，支持下拉切换 PNG/JPG/WebP/BMP/SVG）；点保存后文件真实落盘，右下角弹出带完整路径与「打开所在文件夹」的 toast；点取消后浮层恢复且选区/标注保留。
2. **快速保存（`快速保存 = 开`）**：点「保存」后直接落盘至设置页「默认保存目录」（留空回退 Pictures），同名自动递增 `(1)`，右下角弹 toast 显示完整路径且文件一致。
3. **失败路径**：将默认保存目录改为不存在的坏路径并开启快速保存，点「保存」确认弹出错误框展示目标路径与原因，点「重新选择位置」可立即选有效目录重试成功，点「返回选区」恢复选区不丢标注。
4. **设置页验证**：「截图与保存 → 保存设置」顶部可见「默认保存目录」，点文件夹图标异步弹出选择目录对话框可修改并生效。
