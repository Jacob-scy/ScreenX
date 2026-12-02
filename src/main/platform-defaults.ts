import type { setting } from "../ShareTypes";

export interface PlatformShortcutDefaults {
    tray: setting["托盘"];
    globalShortcuts: {
        自动识别: string;
        截屏搜索: string;
        剪贴板贴图: string;
    };
    globalToolLong: string;
    editorShortcuts: setting["主页面快捷键"];
}

/**
 * 按平台返回默认快捷键与托盘样式：
 * - Windows / Linux 保持既有默认值完全不变（Alt+C / Alt+V / Alt+B / Alt+Shift+L）
 * - macOS 改用 Control+Shift 组合，避开 Option+字母输入特殊字符（ç/√/∫）及系统截图键冲突；
 *   主页面内快捷键采用符合 Mac 习惯的 Command 组合；托盘默认采用自适应深浅色的模板图标。
 */
export function getPlatformShortcutDefaults(
    platform: NodeJS.Platform = process.platform,
): PlatformShortcutDefaults {
    if (platform === "darwin") {
        return {
            tray: "跟随系统",
            globalShortcuts: {
                自动识别: "Control+Shift+V",
                截屏搜索: "Control+Shift+C",
                剪贴板贴图: "Control+Shift+B",
            },
            globalToolLong: "Control+Shift+L",
            editorShortcuts: {
                搜索: "Command+Shift+S",
                翻译: "Command+Shift+T",
                打开链接: "Command+Shift+L",
                删除换行: "Command+Enter",
                图片区: "Command+P",
                关闭: "Command+W",
            },
        };
    }

    return {
        tray: "彩色",
        globalShortcuts: {
            自动识别: "Alt+V",
            截屏搜索: "Alt+C",
            剪贴板贴图: "Alt+B",
        },
        globalToolLong: "Alt+Shift+L",
        editorShortcuts: {
            搜索: "Ctrl+Shift+S",
            翻译: "Ctrl+Shift+T",
            打开链接: "Ctrl+Shift+L",
            删除换行: "Ctrl+Enter",
            图片区: "Ctrl+P",
            关闭: "Ctrl+W",
        },
    };
}

/**
 * 规范化保存文件名：
 * - Windows 路径保持原有替换行为不变
 * - macOS 过滤 APFS/Finder 非法分隔符（/ 与 :）与控制字符，避免保存报错或路径越界
 */
export function sanitizeSaveFileName(
    rawName: string,
    platform: NodeJS.Platform = process.platform,
): string {
    if (platform !== "darwin") {
        return rawName;
    }
    const withoutCtrl = Array.from(rawName)
        .filter((ch) => {
            const code = ch.charCodeAt(0);
            return code > 0x1f && code !== 0x7f;
        })
        .join("");
    const cleaned = withoutCtrl
        .replace(/[/:\\]/g, "-")
        .replace(/^\.+/, "")
        .trim();
    return cleaned || "Screenshot";
}

/**
 * macOS 贴图初始矩形自适应约束：
 * - 当剪贴板贴图（Retina 2x PNG）或超长拼接长截图尺寸超出目标显示器可视范围时，按原比例缩放到屏幕 86% 以内
 * - 确保左上角与顶部悬浮工具栏始终位于当前屏幕边界内，不改变非 darwin 平台既有尺寸
 */
export function clampMacDingBounds(
    rect: { x: number; y: number; w: number; h: number },
    displayBounds: { x: number; y: number; width: number; height: number },
    platform: NodeJS.Platform = process.platform,
): { x: number; y: number; w: number; h: number } {
    if (platform !== "darwin") {
        return rect;
    }
    const maxW = Math.max(160, Math.floor(displayBounds.width * 0.86));
    const maxH = Math.max(160, Math.floor(displayBounds.height * 0.86));
    const scale = Math.min(
        1,
        maxW / Math.max(1, rect.w),
        maxH / Math.max(1, rect.h),
    );
    const w = Math.max(48, Math.round(rect.w * scale));
    const h = Math.max(48, Math.round(rect.h * scale));
    const minX = displayBounds.x + 16;
    const minY = displayBounds.y + 32;
    const maxX = Math.max(minX, displayBounds.x + displayBounds.width - w - 16);
    const maxY = Math.max(
        minY,
        displayBounds.y + displayBounds.height - h - 16,
    );
    const x = Math.min(maxX, Math.max(minX, Math.round(rect.x)));
    const y = Math.min(maxY, Math.max(minY, Math.round(rect.y)));
    return { x, y, w, h };
}
