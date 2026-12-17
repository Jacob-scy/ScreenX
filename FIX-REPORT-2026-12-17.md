# ScreenX 测试问题修复报告（2026-12-17）

- **执行分支**：`fix/screenx-test-2026-12-17`（基于 `main` 基线 `22b8da4`）
- **隔离工作区**：`~/devlab/worktrees/ScreenX-fix-test-2026-12-17`
- **主工作区保护**：`~/devlab/projects/ScreenX` 未做任何改动，未触碰其未提交的 `LICENSE` / `PROGRESS.md` 删除
- **报告提交说明**：本报告 `FIX-REPORT-2026-12-17.md` 已提交至 `fix/screenx-test-2026-12-17` 分支根目录，方便在 Windows G15 拉取分支时直接审阅（未合并至 `main`，未重新打包部署）

---

## 1. 修复项明细（根因、改动文件与 Commit）

### P2-1：截屏浮层失焦后 Esc 不生效、残留遮挡桌面
- **Commit**：`b5b7019` — `fix(clip): close capture overlay on unfocused Esc and keep close button always clickable`
- **根因**：
  1. Windows 上 `fullScreen()` 仅调用 `win.show(); win.focus();`，在全局快捷键或后台触发时易受前台窗口锁影响或被其他弹窗抢走焦点；同时浮层设为 `alwaysOnTop("screen-saver")` 全屏置顶，失焦后按键无法到达渲染进程。
  2. 非 macOS 路径的 `Esc` 关闭完全依赖渲染进程 `hotkeys-js`（`window` 未聚焦时完全收不到键盘事件，且作用域切换或自定义快捷键易漏捕获）。
  3. 工具栏关闭按钮 `#tool_close` 依赖工具栏可见性（受 `工具栏.稍后出现`、`隐藏或显示栏`、工具栏按钮自定义及 `e.target === el.el` 限制影响），在部分状态下不可见或点击子图标无效。
- **修法**：
  1. 新增主进程模块 `src/main/clip-escape-controller.ts`：浮层显示时主动 `moveTop()` + `focus()` + `webContents.focus()` 抢焦点；仅当浮层**可见且未聚焦**（含刚打开即抢焦失败、后续 `blur`）时临时注册主进程全局 `Escape`，按下后立即关闭浮层并注销；当浮层聚焦（`focus`）、隐藏（`hideClip`，如弹系统保存框）或关闭（`exitFullScreen` / `will-quit`）时立即注销全局 `Escape`，绝不干扰浮层内文字编辑/保存格式栏/绘图退出，也绝不误关其他应用窗口。
  2. 在 `src/renderer/clip/clip_window.ts` 中为非 darwin 平台补齐捕获阶段 `Escape` 键盘兜底（依次尊重文字编辑态、输入框、长截图、保存格式栏、绘制态，普通态直接 `closeWin()`），并放宽 `#tool_close` 子图标点击命中判断。
  3. 在 `src/renderer/clip/clip_window.ts` 与 `src/renderer/css/clip.css` 新增独立右上角常驻关闭按钮 `#clip_always_close`（`z-index: 9999`、`pointer-events: auto`，不受工具栏显隐或隐藏快捷键影响），任何状态可见可点。
- **改动文件**：
  - `src/main/clip-escape-controller.ts`（新增）
  - `src/main/main.ts`
  - `src/renderer/clip/clip_window.ts`
  - `src/renderer/css/clip.css`
  - `test/clip-escape-controller.test.ts`（新增 5 项回归测试，含连续 20 次打开→失焦→Esc 关闭无泄漏验证）

---

### P2-2：快捷键注册失败静默无提示
- **Commit**：`632fc34` — `fix(hotkey): track shortcut registration status and surface failure alerts in UI and tray`
- **根因**：
  1. 启动注册阶段未持久化/暴露每个快捷键的真实注册状态，设置页无从得知哪些快捷键启动即注册失败（如旧配置 `Alt+Shift+A` 返回 `ok=false`）。
  2. Windows 端未调用 `app.setAppUserModelId("com.personal.screenx")`，便携包/无开始菜单快捷方式场景下 `new Notification().show()` 容易被系统静默丢弃，导致启动失败无任何可见提示。
  3. 设置页改键失败的红字提示 4 秒后自动消失、整行未标红，且设置页不展示每个快捷键的当前生效状态。
- **修法**：
  1. 新增 `src/main/shortcut-registry.ts` 统一管理 `快捷键` 与 `全局工具快捷键` 的启动注册、应用内冲突检测、改键校验与失败回滚，记录每项真实状态（`registered` / `failed` / `unset`）及原因；改键失败时绝不把失败组合键保存为生效状态，旧键原本即失败时继续保持 `failed`。
  2. `src/main/main.ts` 在 `win32` 启动时设置 `app.setAppUserModelId("com.personal.screenx")`；启动或改键存在失败时，Windows 优先通过托盘气泡 `tray.displayBalloon`（点击直达快捷键设置）并同步更新托盘 Tooltip，非 Windows 走系统 `Notification`（点击打开设置）；新增 IPC `getShortcutStatuses` 与推送事件 `shortcutStatusUpdated`。
  3. `src/renderer/setting/setting.ts` 在 Windows/Linux（`hotkeyX`）与 macOS（`renderMacShortcutsPage`）均为每个全局快捷键展示状态徽标（`已生效` / `注册失败` / `未设置`），失败项整行标红并持久显示原因，并在「快捷键」页顶部显示汇总红框告警。
  4. `src/renderer/editor/editor.ts` 主窗口顶部增加可关闭的快捷键冲突提示条，附「修改快捷键」直达按钮。
- **改动文件**：
  - `src/ShareTypes.d.ts`
  - `src/main/shortcut-registry.ts`（新增）
  - `src/main/main.ts`
  - `lib/ipc.ts`
  - `lib/translate/source.json`
  - `src/renderer/setting/setting.ts`
  - `src/renderer/editor/editor.ts`
  - `test/shortcut-registry.test.ts`（新增 5 项回归测试）

---

### P2-3：点「保存」无反馈、找不到文件
- **Commit**：`38dc834` — `fix(save): surface save path feedback, keep selection on error, and expose default save directory`
- **根因**：
  1. **默认保存目录不可见且无法在设置中修改**：实际保存读取 `保存.保存路径.图片`（默认 `app.getPath("pictures")`，若旧配置写入空串则变为 `""` 无回退），但设置页「截图与保存 → 保存设置」里**完全缺失** `保存.保存路径.图片` 设置项（只放了用于后台快速截屏的 `快速截屏.路径`）。
  2. **Windows 成功/失败提示静默丢失**：保存完成后在渲染进程直接 `fs.writeFile` 并立即关闭浮层，`ok_save` 仅调用 `new Notification()`；Windows 便携版/未注册 AUMID 或专注助手开启时系统通知被吞，导致看起来“浮层直接关闭、无反馈、找不到文件”。
  3. **坏路径/异常路径缺少保护与显式报错**：`save_file_path`（快速保存）未校验目标目录是否存在、未做同名去重；`sanitizeSaveFileName` 在 Windows 上原样放行非法文件名字符（`:*?"<>|`）；`clip_save` 中 `dialog.showSaveDialog` 异常时 `clip_hide` 已隐藏浮层却未重新 `clip_show`；`runSave()` 未兜底 `默认格式` 索引为 `-1` 的情况。
- **修法**：
  1. 新增 `src/main/save-manager.ts`：`resolveDefaultSaveDir`（空配置回退 Pictures）、`resolveDialogInitialDir`（对话框起始目录校验）、`sanitizeSaveTargetFileName`（清理 Windows 与 macOS 非法文件名字符）、`buildQuickSaveFilePath`（同名自动递增 `(1)`/`(2)`）、`writeScreenshotBuffer`（严格校验父目录存在且可写，不静默吞错或改写坏路径）。
  2. 新增轻量无焦点右下角浮窗提示 `src/renderer/toast.html` + `src/renderer/toast/toast.ts`（已注册到 `electron.vite.config.ts`）：Windows 保存成功后展示完整落盘路径与「打开所在文件夹」按钮（调用 `openSavedFolder` -> `shell.showItemInFolder`），不受系统通知吞掉或专注助手影响；macOS/Linux 保持原生 `Notification` 点击打开目录。
  3. 保存失败（编码失败或目录不存在/不可写）时**绝不关闭浮层**：弹出必现错误对话框 `save_error_dialog` 展示目标路径与原因，提供「重新选择位置」（立即弹保存框重试且保留选区与标注）和「返回选区」（重新显示浮层且保留选区与标注）。
  4. 设置页「截图与保存 → 保存设置」顶部新增 `保存.保存路径.图片`（**默认保存目录**），明确显示当前实际生效目录，支持选择修改与一键「打开目录」。
- **改动文件**：
  - `src/main/save-manager.ts`（新增）
  - `src/renderer/toast.html`、`src/renderer/toast/toast.ts`（新增）
  - `electron.vite.config.ts`
  - `src/ShareTypes.d.ts`、`lib/ipc.ts`、`lib/translate/source.json`
  - `src/main/main.ts`
  - `src/renderer/clip/clip_window.ts`
  - `src/renderer/setting/setting.ts`
  - `test/save-manager.test.ts`（新增 7 项回归测试，覆盖 PNG/JPG 成功落盘与坏路径/目录不存在/空路径/空数据失败路径）

---

### P3-1：矩形标注默认白填充遮字
- **Commit**：`a627c53` — `fix(clip): default shape annotation fill to transparent and preserve fill memory`
- **根因**：
  1. `src/main/main.ts` 中 `defaultSetting.图像编辑.默认属性.填充颜色` 为 `"#fff"`（纯白不透明），Windows/Linux 下绘制矩形、圆形、多边形时均默认实心白底，直接遮挡框内文字。
  2. `src/renderer/clip/clip_window.ts` 的 `setFObjectV` 在未选中对象改颜色时未将新建的 `pro` 回写到 `shapePro[editType.shape]`，且选中对象改边框时会用全局默认填充覆盖已有填充。
- **修法**：
  1. 新增 `lib/annotation-defaults.ts`，将默认填充颜色改为透明 `"#0000"`（仅留边框），同时显式保留 `mask: { fc: "#0005" }`、`arrow: { sw: 3 }` 与 `number: { fc: "#fff" }` 的各自默认值。
  2. 修复 `clip_window.ts` 中 `setFObjectV` 的样式合并与内存记忆逻辑，保证修改填充或边框后正确记住上次设置且不回退为白填充。
- **改动文件**：
  - `lib/annotation-defaults.ts`（新增）
  - `src/main/main.ts`
  - `src/renderer/clip/clip_window.ts`
  - `test/annotation-defaults.test.ts`（新增 3 项回归测试）

---

### P3-2：便携版与安装版共用配置（便携标记 -> exe 同目录 `data/`）
- **Commit**：`288000d` — `feat(portable): isolate portable userData via portable.flag into ./data and inject marker into win zip`
- **根因**：
  1. 原路径解析仅检测 `join(runPath, "portable")` 是否为目录（打包后 `runPath` 实际指向 `resources/app`，而非 `ScreenX.exe` 同级目录），且 `statSync` 在目录不存在时直接抛异常跳出。
  2. 便携包（`ScreenX-<version>-win.zip`）与安装版（`ScreenX-Setup-<version>.exe`）打包内容完全一致，未携带便携标记，导致便携版启动后也读写 `%APPDATA%\ScreenX`。
- **方案与配置落点说明**：
  - **便携标记文件名**：`portable.flag`（放置在 `ScreenX.exe` 同级根目录）
  - **便携版配置/数据落点**：检测到 `ScreenX.exe` 同级存在 `portable.flag` 文件时，自动将 Electron `userData` 切换至 `ScreenX.exe` 同级 **`data/`** 子目录（即 `<exe目录>\data\config.json`、`history.json`、`models\` 等），并在启动前自动 `mkdirSync(..., { recursive: true })`。
  - **安装版行为**：NSIS 安装包（`ScreenX-Setup-<version>.exe`）**不含** `portable.flag`，无标记时返回默认路径，继续保持现有 `%APPDATA%\ScreenX` 行为完全不变。
  - **优先级顺序**：CLI `--userData` > `preload_config` > `portable.flag`（`./data`） > 旧版兼容 `portable/` 目录 > 系统默认 `%APPDATA%\ScreenX`。
  - **打包产物注入**：`electron-builder.config.js` 增加 `afterAllArtifactBuild` 钩子调用 `scripts/portable-zip-marker.js`，仅向 Windows 便携包（匹配 `*-win*.zip`、排除源码包与 NSIS 安装包）根目录注入 `portable.flag`，不修改 `win-unpacked` 目录，从而确保安装版不受任何影响；`scripts/build-release.js` 在 `electron-builder` 之后计算 `SHA256SUMS.txt`，自动包含注入后的真实校验和。
- **改动文件**：
  - `src/main/user-data-path.ts`（新增）
  - `scripts/portable-zip-marker.js`（新增）
  - `electron-builder.config.js`
  - `lib/ipc.ts`
  - `src/main/main.ts`
  - `src/renderer/setting/setting.ts`
  - `test/user-data-path.test.ts`（新增 7 项回归测试，含真实 zip 注入并用 `yauzl` 校验根目录存在 `portable.flag`）

---

## 2. 测试命令与结果

在隔离 worktree `~/devlab/worktrees/ScreenX-fix-test-2026-12-17` 执行全量检查：

```bash
pnpm run format
pnpm run lint
pnpm run typecheck
pnpm run test
```

- **Biome Format (`pnpm run format`)**：通过（39 files，0 差异）
- **Biome Lint (`pnpm run lint`)**：通过（39 files，0 errors / 0 warnings）
- **TypeScript 类型检查 (`pnpm run typecheck`)**：通过（`tsc -b --noEmit` 退出码 0）
- **Vitest 回归测试 (`pnpm run test`)**：
  - **Test Files**：`18 passed | 1 skipped (19)`
  - **Tests**：**`173 passed | 1 skipped (174)`**，**0 failed**（相对基线 146 passed 新增 27 项本轮回归测试，全部通过）
  - **Skipped 说明**：唯一的 skipped 用例为既有 `src/renderer/screenShot/test/waylandShot.test.ts`（仅 Linux Wayland 环境运行，与本轮改动无关）

---

## 3. 构建结果

```bash
pnpm run build
```

- **结果**：**通过**（退出码 0）
- `pnpm run build:native` 在 macOS 环境按预期跳过 Windows 原生 `wincapture.exe` 编译（`src/main/native/WinCapture.cs` 零改动）
- `electron-vite build` 成功构建主进程（`out/main/main.js`）及全部渲染进程入口（含新增 `toast.html` / `toast-*.js`）

---

## 4. P3-3 双数据目录盘点结论（只读）

经全局代码检索（`src/`、`lib/`、`scripts/`、`package.json`、`electron-builder.config.js`）与 Git 历史核对，结论如下：

1. **目录来源**：
   - `%APPDATA%\screenshot`（配置版本 `15.4.2`）源自 ScreenX v1.0.0 品牌化（commit `17221e2`）之前的历史开发/测试包——当时沿用上游 eSearch `15.4.2` 版本号并将包名设为 `screenshot`，因此 Electron 默认 `userData` 落盘到 `%APPDATA%\screenshot`。
   - 自 `17221e2` 品牌化为 ScreenX v1.0.0 起，`package.json`（`name: "screenx"`, `productName: "ScreenX"`, `version: "1.0.0"`）与 `src/main/main.ts`（`L105 app.setName("ScreenX")`, `L132 app.name = "ScreenX"`）已全部切换为 `ScreenX`，Electron 默认 `userData` 为 `%APPDATA%\ScreenX`。
2. **代码引用清单**：
   - **当前所有运行时配置/数据读写均统一走 `app.getPath("userData")`（即安装版 `%APPDATA%\ScreenX` / 便携版 `<exeDir>\data`）**：
     - `src/main/main.ts`：`L105/132`（`app.setName/name = "ScreenX"`）、`L135`（`config.json`）、`L538`（`--config`）、`L2242`（`move_user_data`）、`L3228`（`userDataPath` IPC）
     - `src/renderer/editor/editor.ts:115`（`history.json`）
     - `src/renderer/setting/setting.ts:1394, 1421, 1456, 3566`（`history.json`、`config.json`、`models/`）
   - **`%APPDATA%\screenshot` 是否仍被读写**：**否**。当前 `src/` 与 `lib/` 代码中**零引用** `%APPDATA%\screenshot` 或 `app.setName("screenshot")`，不存在“正在写错目录”的 bug。
   - 仅存非数据目录的纯文本/脚本残留：`src/main/main.ts:722`（启动日志字符串 `"Screenshot ..."`）、`L939`（反馈标题替换 `"Screenshot - "`）、`L3506`（截图默认文件名前缀 `"Screenshot-"`）、`src/main/platform-defaults.ts:84`（兜底文件名 `"Screenshot"`），以及 `scripts/find_legacy_paths.js` 等旧迁移排查脚本中对 `D:\ClaudeCodePj\Screenshot` 的只读引用。
3. **迁移可行性与建议**：
   - 两个目录内 `config.json`、`history.json`、`models/` 结构基本兼容（`versionTrans()` 在 `main.ts` 仅针对 `<= 14.6.4` 做格式转换），技术上支持手动拷贝迁移。
   - **但强烈建议不要自动迁移或自动删除 `%APPDATA%\screenshot`**：一方面旧 `15.4.2` 配置可能夹带陈旧冲突键位（如被占用的 `Alt+Shift+A`）、旧失效保存路径或旧 `#fff` 默认白填充，自动覆盖反而会把历史脏配置带入新版 ScreenX；另一方面遵守只读原则，保留旧目录由用户自行决定是否备份/清理最为稳妥。

---

## 5. 未解决项与风险

1. **Windows 实机验收待 G15 执行**：
   - 本轮开发与自动化验证在 macOS 环境完成，以下实机行为需由下发方在 Windows G15 真机验收：
     - **P2-1**：浮层打开抢焦、切换其他窗口失焦后按 `Esc` 关闭、连续 20 次打开/失焦/关闭无残留、右上角关闭按钮任意状态可点、正常选区/标注/OCR/保存对话框 `Esc` 无误关。
     - **P2-2**：故意设置被占用快捷键（如 `Alt+Shift+A`）重启与设置页改键，确认托盘气泡/主窗口提示、设置页状态徽标与标红原因符合预期。
     - **P2-3**：PNG/JPG 保存（含普通保存与快速保存）落盘路径与右下角浮窗提示一致且可点开所在文件夹；将默认保存目录改为不存在的坏路径并开启快速保存，确认弹错误框且保留选区可重试。
     - **P3-1**：全新配置下画矩形标注默认透明填充不遮字，改填充颜色后可记住。
     - **P3-2**：在 Windows 执行 `pnpm run dist` 或 `pnpm run build:release` 后，验证便携包 `ScreenX-1.0.0-win.zip` 根目录含 `portable.flag` 且干净目录解压运行后配置落盘在 `<exeDir>\data\config.json`；验证安装版 `ScreenX-Setup-1.0.0.exe` 不含 `portable.flag` 且配置仍在 `%APPDATA%\ScreenX`。
2. **老配置升级的默认填充色（P3-1 边界说明）**：
   - `defaultSetting.图像编辑.默认属性.填充颜色` 已改为 `"#0000"`，新配置/干净配置立即生效；如果用户既有 `config.json` 中曾显式保存过 `"填充颜色": "#fff"`，为避免覆盖用户主动设定，未强制覆写已有配置，用户可在截屏颜色栏改透明（改一次即持久记住）或在设置中修改。
3. **非中文语言包增量译文**：
   - 新增中文 UI 文案已全部登记到 `lib/translate/source.json` 并通过 `node lib/translate/tool.js -u` 生成 ID；英文/繁体等其他语言 JSON 文件未做机器翻译（缺失时框架自动回退显示中文原文），如需多语言同步可后续按 `lib/translate/readme.md` 流程导出补齐。
