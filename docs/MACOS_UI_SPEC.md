# ScreenX macOS 原生视觉与交互设计规范 (`MACOS_UI_SPEC`)

> 适用范围：仅对 macOS (`html[data-platform="darwin"]`) 生效。所有视觉样式通过 `data-platform="darwin"` 隔离，不改变 Windows/Linux 的 DOM 结构、样式与交互行为。

---

## 1. 设计目标与参考基准

参考 macOS Sequoia 原生系统设置、系统截屏、CleanShot X 与 Snipaste 的桌面级视觉克制感：
- **原生融合**：使用 macOS 系统字体、系统蓝强调色、窗口毛玻璃材质（`vibrancy: "under-window"` 及其不透明回退），融入 macOS 桌面环境。
- **清晰层级**：以卡片分组、细腻 hairline 边框（`0.5px` / `1px` 低不透明度）与克制投影区分层次，告别生硬纯黑纯白与 `1px solid` 强描边。
- **明确反馈**：每个可交互按钮具备清晰且轻量的 Hover、Active、Selected（选中态）和 Focus Ring 视觉状态。
- **零溢出与多语言稳健**：严格适配 `zh-HANS` / `en` / `zh-HANT` 三语、浅色/深色双主题及多种窗口宽度/缩放比例。

---

## 2. 字体与字号体系 (Typography)

- **界面无衬线字体 (`--mac-font-sans`)**：
  `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", "Helvetica Neue", sans-serif`
- **等宽数字与代码字体 (`--mac-font-mono`)**：
  `"SF Mono", ui-monospace, Menlo, Monaco, "Cascadia Mono", monospace`
- **数字排版**：尺寸胶囊、坐标、快捷键徽章、缩放百分比统一启用 `font-variant-numeric: tabular-nums`，避免拖拽或滚动时数字抖动。

| 层级 | 字号 | 字重 | 行高 | 用途 |
| :--- | :--- | :--- | :--- | :--- |
| Page Title | `18px` | `600` | `1.3` | 设置页分组主标题、引导弹窗主标题 |
| Section Header | `13px` | `600` | `1.35` | 设置卡片标题、快捷键分组头 |
| Body / Control | `13px` | `400` | `1.45` | 常规正文、设置项名称、按钮与下拉框文字 |
| Secondary / Hint | `12px` | `400` | `1.4` | 说明文字、快捷键提示、尺寸胶囊 |
| Micro / Badge | `11px` | `500` | `1.2` | 快捷键徽章 (`⌘⌥⇧⌃`)、状态标签 |

---

## 3. 间距、圆角与阴影 (8px Grid & Elevation)

### 3.1 间距网格（基准 `8px`，微调 `4px`）
- 微间距：`4px`（工具栏图标间隙、标签与说明垂直间距）
- 常规间距：`8px`（顶栏控件间距、表单项间距）
- 区块内边距：`12px` / `16px`（设置卡片内边距、侧边栏内边距）
- 区块间距：`16px` / `20px`（卡片之间、页面四周留白）

### 3.2 圆角体系
- **窗口 / 模态弹窗 / 浮出工具栏**：`12px`
- **设置卡片容器**：`10px`
- **常规按钮 / 输入框 / 下拉框 / 侧边栏项**：`7px`（区间 `6px–8px`）
- **胶囊提示 / 尺寸坐标条 / 状态标签**：`999px` (Full Pill)
- **快捷键键帽徽章 (`kbd`)**：`5px`

### 3.3 阴影层级
- **浅色模式**：
  - Card / Control：`0 1px 2px rgba(0, 0, 0, 0.04)`
  - Floating Bar / Popover：`0 10px 30px rgba(0, 0, 0, 0.16), 0 1px 3px rgba(0, 0, 0, 0.08)`
- **深色模式**：
  - Card / Control：`0 1px 2px rgba(0, 0, 0, 0.24)`
  - Floating Bar / Popover：`0 12px 32px rgba(0, 0, 0, 0.48), 0 1px 4px rgba(0, 0, 0, 0.3)`

---

## 4. 浅色 / 深色配色与强调色选择 (Color Palette)

### 4.1 强调色选择理由
选用 **Apple System Blue**（浅色 `#007AFF`，深色 `#0A84FF`）作为主强调色：
1. 与 macOS 系统菜单、System Settings、系统截屏和 Finder 保持一致的视觉语言，降低学习成本与违和感；
2. 与截图默认标注红（`#FF3B30`）形成清晰的功能区分——蓝色代表 UI 控件主操作/选中态，红色代表画布标注与告警/冲突态；
3. 在浅色（`#FFFFFF` / `#F5F5F7`）和深色（`#1E1E1F` / `#2C2C2E`）表面上均满足 WCAG AA 可读对比度。

### 4.2 语义色表

| Token | 浅色模式 (Light) | 深色模式 (Dark) | 用途 |
| :--- | :--- | :--- | :--- |
| `--bg` | `#F5F5F7` | `#1C1C1E` | 窗口底层画布背景（Vibrancy 不可用时的纯色回退） |
| `--mac-surface` | `#FFFFFF` | `#262629` | 编辑器文本区、设置卡片表面 |
| `--mac-surface-elevated` | `rgba(246, 246, 248, 0.86)` | `rgba(38, 38, 42, 0.86)` | 浮出工具栏、Popover、毛玻璃顶栏 |
| `--mac-sidebar-bg` | `rgba(236, 236, 240, 0.72)` | `rgba(30, 30, 33, 0.78)` | 设置页左侧分类栏 |
| `--font-color` | `#1D1D1F` | `#F5F5F7` | 主文本 |
| `--font-color-l` | `#6E6E73` | `#98989D` | 次要说明文本 |
| `--border-color` | `rgba(0, 0, 0, 0.10)` | `rgba(255, 255, 255, 0.12)` | 卡片、输入框、分隔线 |
| `--hover-color` | `rgba(0, 0, 0, 0.06)` | `rgba(255, 255, 255, 0.10)` | 按钮 Hover 态 |
| `--accent-color` | `#007AFF` | `#0A84FF` | 主操作按钮、激活工具、焦点环 |
| `--accent-soft` | `rgba(0, 122, 255, 0.14)` | `rgba(10, 132, 255, 0.22)` | 选中态柔和底色 |
| `--mac-danger` | `#FF3B30` | `#FF453A` | 冲突警告、删除、停止长截图 |
| `--mac-success` | `#34C759` | `#30D158` | 权限已授权、成功状态 |

---

## 5. 图标规范 (Iconography)

- **风格**：统一单色线性 SVG 图标（`stroke-width` 视觉等效 `1.5px`，圆角端点），通过 `filter: var(--icon-color)` 自动适配浅色/深色主题。
- **尺寸**：
  - 常规工具栏按钮图标：`18px × 18px`（容器 `28px–30px`）
  - 紧凑工具栏 / 侧边栏图标：`16px × 16px`
- **不新增第三方图标库依赖**：复用 `src/renderer/assets/icons/` 现有 GPL-3.0 兼容线性 SVG 资源。

---

## 6. 窗口材质与交互细节

1. **Vibrancy 材质与回退**：
   - 主编辑器窗口（`editor.html`）与设置窗口（`setting.html`）在 macOS 启用 `vibrancy: "under-window"` + `visualEffectState: "followWindow"`；
   - CSS 为 `body` 提供半透明表面色并在无透明支持环境下自动回退到高对比度纯色 `--bg`，避免透明发灰或看不清文字。
2. **主编辑器顶部工具栏**：
   - 预留红绿灯安全区（`left >= 78px`），图标按钮间距 `6px`，无挤兑与重叠；
   - 选中/开关类按钮使用 `--accent-soft` 背景 + `--accent-color` 描边提示状态。
3. **截图浮出工具栏、尺寸胶囊与取色放大镜**：
   - 尺寸/坐标胶囊 `#clip_wh` 采用深色磨砂胶囊 + `tabular-nums` 等宽数字；
   - 取色放大镜 `#mouse_bar` 采用圆角磨砂卡片，框选完成后进入标注态自动隐藏，不遮挡标注内容；
   - 浮出工具栏 `#mac_clip_toolbar` 横向单层直出，按钮 Hover/Active/Selected 状态清晰。
4. **贴图浮窗工具栏 (`ding.html`)**：
   - 顶部工具栏采用克制的毛砂胶囊条，悬停平滑滑出，图标尺寸与间距统一，避免贴图内容被粗重黑边干扰。
5. **快捷键提示与 Tooltip**：
   - 统一使用原生 `title` 属性及轻量自定义样式提示，展示 macOS 符号（`⌘` `⌥` `⇧` `⌃`）。
