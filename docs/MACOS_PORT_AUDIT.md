# ScreenX macOS (Apple Silicon arm64) 移植阶段 0 摸底报告

## 1. 本地开发工具链与环境验证

- **系统环境**: macOS 27.2.1 (`darwin`, `arm64`, Apple Silicon)
- **已安装工具链**:
  - Node.js `v22.14.0` (`darwin-arm64`)
  - pnpm `10.17.0`（与 `package.json` `packageManager` 一致）
  - Xcode Command Line Tools (`/Library/Developer/CommandLineTools`, 含 `codesign`, `hdiutil`, `clang`)
- **`pnpm install` 与原生模块 `darwin-arm64` 可用性核对**:
  - `electron@43.4.0`: 自动下载并就绪 `darwin-arm64` 运行时二进制
  - `onnxruntime-node@1.27.0`: 已包含 `node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/{onnxruntime_binding.node,libonnxruntime.1.27.0.dylib}`，`require("onnxruntime-node")` 加载成功（注：`electron-builder.config.js` 旧排除规则仍写死 `napi-v3`，需在阶段 3 同步适配 `napi-v6`）
  - `node-screenshots@0.2.8` + `node-screenshots-darwin-arm64@0.2.8`: `require("node-screenshots")` 与 `Monitor.all()` 正常加载，且返回的显示器 `id` / `bounds` / `scaleFactor` 与 Electron `screen.getAllDisplays()` 1:1 对齐
  - `uiohook-napi@1.5.4`: 已内置 `node_modules/uiohook-napi/prebuilds/darwin-arm64`，`require("uiohook-napi")` 加载成功
  - `esearch-ocr@8.5.2` / `esearch-seg@1.1.9` / `edge_det@0.1.3`: 均正常加载；`assets/onnx/ppocr` 与 `assets/onnx/seg` 本地模型已就位

---

## 2. `main` 基线在 macOS 上直接运行的报错记录

1. **`pnpm run build` 直接失败 (`exit code 1`)**:
   - `package.json` 中 `"build:native"` 硬编码调用 `powershell -ExecutionPolicy Bypass -Command "... csc.exe ... WinCapture.cs"`，在 macOS 下直接报 `sh: powershell: command not found`。
2. **`pnpm run dev` 依赖扫描报错与截屏静默失败**:
   - Vite 渲染进程预构建扫描 `src/renderer/screenShot/screenShot.ts` 中 `require("node-screenshots")` 时报 `[ERROR] Failed to resolve entry for package "node-screenshots" [plugin vite:dep-scan]`。
   - 主进程启动并注册快捷键成功，但触发截屏（`startScreenshot` / `startLongScreenshot`）时，`src/main/main.ts` 的 `captureDesktopPhysicalBuffer()` 首行 `if (process.platform !== "win32") return null;` 直接返回 `null`，导致截屏与长截屏在 macOS 上完全无响应、静默退出。
   - 本机当前 `systemPreferences.getMediaAccessStatus("screen")` 为 `"denied"`、`isTrustedAccessibilityClient(false)` 为 `false`，原代码无任何 macOS 屏幕录制或辅助功能权限检测与引导。
3. **`pnpm run typecheck` 基线存在 22 处类型错误**:
   - `src/main/clip-window-state.ts` 的 `ClipWebContentsLike` 事件签名与 Electron 43 `WebContents.on` 重载逆变不兼容，导致 `createClipWindowState` 未能推断出 `BrowserWindow` 具体类型。
4. **`pnpm run test` 基线存在 1 处单测失败**:
   - `lib/store/store.ts` 的 `deepMerge` 使用 `{ ...target }` 拷贝磁盘 JSON 对象时保留了自有 `"__proto__"` 数据属性，导致 `test/store-parse.test.ts` 第 94 行断言失败。

---

## 3. 全仓平台假设与移植改造点清单

| 模块 / 文件 | 现有平台假设 / 问题 | 计划处理阶段 |
| :--- | :--- | :--- |
| `package.json` (`build:native`) | 无条件调用 Windows `powershell` 与 `csc.exe` 编译 `WinCapture.cs` | 阶段 1（非 `win32` 跳过，Windows 行为零改动） |
| `electron.vite.config.ts` | 未在 `optimizeDeps.exclude` 排除原生 CJS 包 `node-screenshots` 等 | 阶段 1 |
| `src/main/main.ts` (`captureDesktopPhysicalBuffer`, `startScreenshot`, `startLongScreenshot`) | 强依赖 `wincapture.exe` 返回单屏 PNG Buffer；传入 `imgBuffer` 会使 `screenShot.ts` 走 `type: "img"`（`scaleFactor: 1`、无多屏、长截图无法实时重采样） | 阶段 1（macOS 检测屏幕录制权限后走 `screenShot.ts` 跨平台多屏物理像素捕获链路） |
| `src/renderer/screenShot/screenShot.ts` | `node-screenshots` 捕获与 `desktopCapturer` 兜底已具备雏形，需核对 Retina `scaleFactor`、多屏匹配与未授权空画面防护 | 阶段 1 |
| `src/main/main.ts` (`defaultSetting`, `setTray`, Dock 生命周期) | 默认全局快捷键为 `Alt+C`/`Alt+V`/`Alt+B`（macOS 下 Option+字母会产生特殊字符 `ç`/`√`/`∫` 或冲突）；`setTray()` 在设置 `macTem` 后被后续黑白图标分支覆盖；缺少 `activate` / `window-all-closed` Dock 交互处理 | 阶段 2 |
| `lib/key.ts`, `src/renderer/setting/setting.ts`, `src/renderer/editor/editor.ts`, `src/renderer/clip/clip_window.ts` | `ele2jsKeyCode` 未将 `Ctrl` 映射为 `Control`（缺失 `⌃` 符号），`KeyA-KeyZ` 循环漏了 `KeyZ`；编辑器与截屏页存在硬编码 `Ctrl+...` / `Alt+C` 提示与快捷键 | 阶段 2 |
| `src/main/main.ts` (`createDingWindow`, `createClipWindow`, `dingIgnore`) | macOS 下贴图窗口与截屏覆盖层未设置 `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`；鼠标穿透需在 macOS 下传递 `{ forward: true }` 保持流畅交互 | 阶段 2 |
| `src/main/main.ts` (`copyText`) | macOS 使用 `osascript` 模拟 `Cmd+C`，但未检测 `systemPreferences.isTrustedAccessibilityClient`，未授权时静默失败且可能误还原或超时 | 阶段 2 |
| `electron-builder.config.js`, `scripts/build-release.js`, `scripts/publish-r2.js` | `onnxruntime-node` 路径仍写 `napi-v3`（实际为 `napi-v6`）；缺少 Apple Silicon 必需的 ad-hoc `codesign --force --deep --sign -`；未关闭公证/签名环境变量时易尝试寻找证书；发布脚本仅处理 `.exe` | 阶段 3 |
| `src/main/clip-window-state.ts`, `lib/store/store.ts`, `AGENTS.md`, `test/` | 修复基线 `typecheck` / `test` 问题，补充 macOS 平台纯函数 Vitest 单测，更新 `AGENTS.md` 平台隔离规范 | 阶段 1 & 阶段 4 |
