import { existsSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SaveScreenshotResult } from "../ShareTypes";

export interface SaveFsDeps {
    existsSync: (p: string) => boolean;
    isDirectory: (p: string) => boolean;
    writeFileSync: (p: string, data: Uint8Array) => void;
    statSize?: (p: string) => number;
}

const defaultFsDeps: SaveFsDeps = {
    existsSync: (p) => existsSync(p),
    isDirectory: (p) => {
        try {
            return statSync(p).isDirectory();
        } catch {
            return false;
        }
    },
    writeFileSync: (p, data) => writeFileSync(p, data),
    statSize: (p) => {
        try {
            return statSync(p).size;
        } catch {
            return -1;
        }
    },
};

/**
 * 解析截图默认保存目录：
 * - 优先使用用户配置的有效非空路径
 * - 配置为空时回退到系统图片目录（Pictures）
 */
export function resolveDefaultSaveDir(
    configuredDir: string | undefined,
    fallbackPicturesDir: string,
): string {
    const trimmed = (configuredDir ?? "").trim();
    if (trimmed) return trimmed;
    return (fallbackPicturesDir ?? "").trim();
}

/**
 * 解析保存对话框的初始目录：
 * - 若默认保存目录存在且为目录，直接作为对话框起始路径
 * - 若已配置路径无效/不存在，则回退到系统图片目录避免原生对话框异常
 */
export function resolveDialogInitialDir(
    configuredDir: string | undefined,
    fallbackPicturesDir: string,
    fsDeps: Pick<SaveFsDeps, "existsSync" | "isDirectory"> = defaultFsDeps,
): string {
    const preferred = resolveDefaultSaveDir(configuredDir, fallbackPicturesDir);
    if (
        preferred &&
        fsDeps.existsSync(preferred) &&
        fsDeps.isDirectory(preferred)
    ) {
        return preferred;
    }
    const fallback = (fallbackPicturesDir ?? "").trim();
    if (
        fallback &&
        fsDeps.existsSync(fallback) &&
        fsDeps.isDirectory(fallback)
    ) {
        return fallback;
    }
    return preferred || fallback;
}

/**
 * 清理保存文件名中的非法字符：
 * - Windows 额外过滤 <>:"/\|?* 及尾随点/空格，避免 NTFS 写盘失败
 * - macOS / Linux 过滤 / : \ 与控制字符
 */
export function sanitizeSaveTargetFileName(
    rawName: string,
    platform: NodeJS.Platform = process.platform,
): string {
    const withoutCtrl = Array.from(rawName || "")
        .filter((ch) => {
            const code = ch.charCodeAt(0);
            return code > 0x1f && code !== 0x7f;
        })
        .join("");

    if (platform === "win32") {
        const cleaned = withoutCtrl
            .replace(/[<>:"/\\|?*]/g, "-")
            .replace(/[. ]+$/g, "")
            .trim();
        return cleaned || "Screenshot";
    }

    const cleaned = withoutCtrl
        .replace(/[/:\\]/g, "-")
        .replace(/^\.+/, "")
        .trim();
    return cleaned || "Screenshot";
}

/**
 * 构造快速保存的目标文件路径，遇到同名文件时自动递增 (1)/(2) 避免静默覆盖。
 */
export function buildQuickSaveFilePath(
    targetDir: string,
    fileName: string,
    ext: string,
    checkExists: (p: string) => boolean = existsSync,
): string {
    const cleanExt = ext.replace(/^\./, "") || "png";
    const base = join(targetDir, `${fileName}.${cleanExt}`);
    if (!checkExists(base)) {
        return base;
    }
    for (let n = 1; n < 10000; n++) {
        const candidate = join(targetDir, `${fileName}(${n}).${cleanExt}`);
        if (!checkExists(candidate)) {
            return candidate;
        }
    }
    return join(targetDir, `${fileName}_${Date.now()}.${cleanExt}`);
}

/**
 * 将截图数据安全写入目标路径：
 * - 严格校验父目录存在且为目录（不静默改写或吞掉坏路径错误）
 * - 写盘后校验结果，返回结构化成功/失败信息供 UI 反馈与重试
 */
export function writeScreenshotBuffer(
    filePath: string,
    data: Uint8Array,
    fsDeps: SaveFsDeps = defaultFsDeps,
): SaveScreenshotResult {
    const normalizedPath = (filePath ?? "").trim();
    if (!normalizedPath) {
        return {
            ok: false,
            filePath: "",
            error: "未指定保存路径",
        };
    }

    if (!data || data.byteLength === 0) {
        return {
            ok: false,
            filePath: normalizedPath,
            error: "截图内容为空，无法保存",
        };
    }

    const parentDir = dirname(normalizedPath);
    if (
        !parentDir ||
        !fsDeps.existsSync(parentDir) ||
        !fsDeps.isDirectory(parentDir)
    ) {
        return {
            ok: false,
            filePath: normalizedPath,
            error: `保存目录不存在或不可访问：${parentDir}`,
        };
    }

    if (
        fsDeps.existsSync(normalizedPath) &&
        fsDeps.isDirectory(normalizedPath)
    ) {
        return {
            ok: false,
            filePath: normalizedPath,
            error: `目标路径是文件夹而非文件：${normalizedPath}`,
        };
    }

    try {
        fsDeps.writeFileSync(normalizedPath, data);
        if (fsDeps.statSize) {
            const writtenSize = fsDeps.statSize(normalizedPath);
            if (writtenSize <= 0) {
                return {
                    ok: false,
                    filePath: normalizedPath,
                    error: "文件写入后大小异常，请重试",
                };
            }
        }
        return {
            ok: true,
            filePath: normalizedPath,
        };
    } catch (error) {
        const message =
            error instanceof Error
                ? error.message
                : String(error ?? "未知错误");
        return {
            ok: false,
            filePath: normalizedPath,
            error: message,
        };
    }
}
