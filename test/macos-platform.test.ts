import { describe, expect, it, vi } from "vitest";
import {
    ele2jsKeyCode,
    formatAcceleratorDisplay,
    jsKeyCodeDisplay,
    macKeyFomat,
} from "../lib/key";
import { buildOpenWithCommand } from "../lib/open_with";
import { getScreenXTempDir } from "../lib/temp_file";
import {
    MACOS_ACCESSIBILITY_PRIVACY_URL,
    MACOS_SCREEN_CAPTURE_PRIVACY_URL,
    checkAndGuideMacAccessibilityPermission,
    checkAndGuideMacScreenCapturePermission,
    isScreenCaptureGranted,
} from "../src/main/macos-permissions";
import {
    clampMacDingBounds,
    getPlatformShortcutDefaults,
    sanitizeSaveFileName,
} from "../src/main/platform-defaults";
import { parseCommandArgv } from "../src/renderer/screenShot/screenShot";

describe("platform-defaults - 平台默认快捷键与文件名隔离", () => {
    it("win32 默认值保持完全不变", () => {
        const win = getPlatformShortcutDefaults("win32");
        expect(win.tray).toBe("彩色");
        expect(win.globalShortcuts).toEqual({
            自动识别: "Alt+V",
            截屏搜索: "Alt+C",
            剪贴板贴图: "Alt+B",
        });
        expect(win.globalToolLong).toBe("Alt+Shift+L");
        expect(win.editorShortcuts).toEqual({
            搜索: "Ctrl+Shift+S",
            翻译: "Ctrl+Shift+T",
            打开链接: "Ctrl+Shift+L",
            删除换行: "Ctrl+Enter",
            图片区: "Ctrl+P",
            关闭: "Ctrl+W",
        });
    });

    it("darwin 默认快捷键改用 Control+Shift 避开 Option 特殊字符，主页面采用 Command 组合，托盘默认跟随系统模板图标", () => {
        const mac = getPlatformShortcutDefaults("darwin");
        expect(mac.tray).toBe("跟随系统");
        expect(mac.globalShortcuts).toEqual({
            自动识别: "Control+Shift+V",
            截屏搜索: "Control+Shift+C",
            剪贴板贴图: "Control+Shift+B",
        });
        expect(mac.globalToolLong).toBe("Control+Shift+L");
        expect(mac.editorShortcuts).toEqual({
            搜索: "Command+Shift+S",
            翻译: "Command+Shift+T",
            打开链接: "Command+Shift+L",
            删除换行: "Command+Enter",
            图片区: "Command+P",
            关闭: "Command+W",
        });
    });

    it("sanitizeSaveFileName 仅在 darwin 清理 APFS/Finder 分隔符，win32 原样返回", () => {
        expect(sanitizeSaveFileName("Shot:2026/11/27", "win32")).toBe(
            "Shot:2026/11/27",
        );
        expect(sanitizeSaveFileName("Shot:2026/11\\27", "darwin")).toBe(
            "Shot-2026-11-27",
        );
        expect(sanitizeSaveFileName(".../\u0000:", "darwin")).toBe("--");
        expect(sanitizeSaveFileName("...", "darwin")).toBe("Screenshot");
    });
});

describe("lib/key - macOS 快捷键符号映射与 Option 特殊字符还原", () => {
    it("formatAcceleratorDisplay 在 darwin 输出符合 Mac 习惯的 ⌘ ⌥ ⇧ ⌃ 符号，win32 保持原字符串", () => {
        expect(formatAcceleratorDisplay("Control+Shift+C", "darwin")).toBe(
            "⌃⇧C",
        );
        expect(
            formatAcceleratorDisplay("Command+Option+Shift+K", "darwin"),
        ).toBe("⌘⌥⇧K");
        expect(formatAcceleratorDisplay("CmdOrCtrl+Enter", "darwin")).toBe(
            "⌘⏎",
        );
        expect(formatAcceleratorDisplay("Alt+C", "win32")).toBe("Alt+C");
    });

    it("macKeyFomat 还原 Option 组合产生的特殊字符且 KeyA-KeyZ 完整包含 KeyZ", () => {
        expect(macKeyFomat("ç")).toBe("c");
        expect(macKeyFomat("√")).toBe("v");
        expect(macKeyFomat("∫")).toBe("b");
        expect(macKeyFomat("¬")).toBe("l");
        expect(jsKeyCodeDisplay("KeyZ").primary).toBe("Z");
        expect(ele2jsKeyCode("Command")).toBe("Meta");
        expect(ele2jsKeyCode("Option")).toBe("Alt");
    });
});

describe("macos-permissions - 屏幕录制与辅助功能权限检测及引导", () => {
    it("非 darwin 平台直接放行且不弹窗", async () => {
        expect(isScreenCaptureGranted("denied", "win32")).toBe(true);
        const showGuideDialog = vi.fn(async () => true);
        const openSystemSettings = vi.fn();

        const screenOk = await checkAndGuideMacScreenCapturePermission({
            platform: "win32",
            getScreenAccessStatus: () => "denied",
            showGuideDialog,
            openSystemSettings,
        });
        const accOk = await checkAndGuideMacAccessibilityPermission({
            platform: "win32",
            isTrustedAccessibility: () => false,
            showGuideDialog,
            openSystemSettings,
        });

        expect(screenOk).toBe(true);
        expect(accOk).toBe(true);
        expect(showGuideDialog).not.toHaveBeenCalled();
        expect(openSystemSettings).not.toHaveBeenCalled();
    });

    it("darwin 屏幕录制未决时先触发注册探测，仍未授权则弹窗并一键打开系统录屏设置", async () => {
        const probe = vi.fn(async () => {});
        const showGuideDialog = vi.fn(async () => true);
        const openSystemSettings = vi.fn();

        const ok = await checkAndGuideMacScreenCapturePermission({
            platform: "darwin",
            getScreenAccessStatus: () => "not-determined",
            probeScreenCaptureRegistration: probe,
            showGuideDialog,
            openSystemSettings,
        });

        expect(ok).toBe(false);
        expect(probe).toHaveBeenCalledTimes(1);
        expect(showGuideDialog).toHaveBeenCalledTimes(1);
        expect(openSystemSettings).toHaveBeenCalledWith(
            MACOS_SCREEN_CAPTURE_PRIVACY_URL,
        );
    });

    it("darwin 屏幕录制被拒绝且用户点击取消时不打开系统设置并返回 false", async () => {
        const openSystemSettings = vi.fn();
        const ok = await checkAndGuideMacScreenCapturePermission({
            platform: "darwin",
            getScreenAccessStatus: () => "denied",
            showGuideDialog: async () => false,
            openSystemSettings,
        });

        expect(ok).toBe(false);
        expect(openSystemSettings).not.toHaveBeenCalled();
    });

    it("darwin 辅助功能未授权时触发系统列表注册并引导打开辅助功能设置页", async () => {
        const isTrusted = vi.fn(() => false);
        const openSystemSettings = vi.fn();

        const ok = await checkAndGuideMacAccessibilityPermission({
            platform: "darwin",
            isTrustedAccessibility: isTrusted,
            showGuideDialog: async () => true,
            openSystemSettings,
        });

        expect(ok).toBe(false);
        expect(isTrusted).toHaveBeenCalledWith(false);
        expect(isTrusted).toHaveBeenCalledWith(true);
        expect(openSystemSettings).toHaveBeenCalledWith(
            MACOS_ACCESSIBILITY_PRIVACY_URL,
        );
    });
});

describe("macOS 路径与外部命令分支兼容性", () => {
    it("macOS open_with 与 screencapture 外部截屏命令解析正确，且不影响 win32 分支", () => {
        const macTmpDir = getScreenXTempDir("/var/folders/xx/T");
        expect(macTmpDir).toBe("/var/folders/xx/T/ScreenX");

        expect(
            buildOpenWithCommand(`${macTmpDir}/截屏 2026.png`, {
                platform: "darwin",
            }),
        ).toEqual({
            file: "open",
            args: ["/var/folders/xx/T/ScreenX/截屏 2026.png"],
        });

        expect(
            parseCommandArgv(
                '/usr/sbin/screencapture -x "/tmp/ScreenX/mac shot.png"',
            ),
        ).toEqual({
            file: "/usr/sbin/screencapture",
            args: ["-x", "/tmp/ScreenX/mac shot.png"],
        });
    });

    it("clampMacDingBounds 在 darwin 下按比例约束超长长截图贴图尺寸并保持 win32 原样返回", () => {
        const display = { x: 0, y: 0, width: 1920, height: 1080 };
        const tall = clampMacDingBounds(
            { x: 1800, y: 950, w: 1000, h: 3000 },
            display,
            "darwin",
        );
        expect(tall.h).toBeLessThanOrEqual(Math.floor(1080 * 0.86));
        expect(Math.abs(tall.w / tall.h - 1 / 3)).toBeLessThan(0.01);
        expect(tall.x + tall.w).toBeLessThanOrEqual(1920 - 16);
        expect(tall.y + tall.h).toBeLessThanOrEqual(1080 - 16);

        const winUnchanged = clampMacDingBounds(
            { x: 1800, y: 950, w: 1000, h: 3000 },
            display,
            "win32",
        );
        expect(winUnchanged).toEqual({ x: 1800, y: 950, w: 1000, h: 3000 });
    });
});
