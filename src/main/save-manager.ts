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

const SUPPORTED_SAVE_FORMATS = ["png", "jpg", "webp", "bmp", "svg"] as const;
export type SupportedSaveFormat = (typeof SUPPORTED_SAVE_FORMATS)[number];

const SAVE_DIALOG_FILTER_MAP: Record<
    SupportedSaveFormat,
    { name: string; extensions: string[] }
> = {
    png: { name: "PNG (*.png)", extensions: ["png"] },
    jpg: { name: "JPEG (*.jpg)", extensions: ["jpg", "jpeg"] },
    webp: { name: "WebP (*.webp)", extensions: ["webp"] },
    bmp: { name: "BMP (*.bmp)", extensions: ["bmp"] },
    svg: { name: "SVG (*.svg)", extensions: ["svg"] },
};

/**
 * 规范化截图保存格式：
 * - 支持 png/jpg/webp/bmp/svg，将 jpeg 归并到 jpg
 * - 空值或未知格式统一回退为 png，避免生成尾随点文件名或编码分支漏匹配
 */
export function normalizeSaveFormat(
    raw: unknown,
    fallback: SupportedSaveFormat = "png",
): SupportedSaveFormat {
    const rawStr = typeof raw === "string" ? raw : "";
    const cleaned = rawStr.trim().replace(/^\./, "").toLowerCase();
    if (cleaned === "jpeg") return "jpg";
    if ((SUPPORTED_SAVE_FORMATS as readonly string[]).includes(cleaned)) {
        return cleaned as SupportedSaveFormat;
    }
    return fallback;
}

/**
 * 构造原生保存对话框的文件类型过滤器：
 * 将首选格式置顶，并同时提供其余受支持格式供用户在系统对话框内直接切换。
 */
export function buildSaveDialogFilters(
    preferredExt?: string,
): { name: string; extensions: string[] }[] {
    const primary = normalizeSaveFormat(preferredExt);
    const ordered: SupportedSaveFormat[] = [
        primary,
        ...SUPPORTED_SAVE_FORMATS.filter((fmt) => fmt !== primary),
    ];
    return ordered.map((fmt) => ({
        name: SAVE_DIALOG_FILTER_MAP[fmt].name,
        extensions: [...SAVE_DIALOG_FILTER_MAP[fmt].extensions],
    }));
}

/**
 * 解析截图默认保存目录：
 * - 优先使用用户配置的有效非空路径
 * - 配置为空时回退到系统图片目录（Pictures）
 */
export function resolveDefaultSaveDir(
    configuredDir: unknown,
    fallbackPicturesDir: unknown,
): string {
    const trimmed =
        typeof configuredDir === "string" ? configuredDir.trim() : "";
    if (trimmed) return trimmed;
    return typeof fallbackPicturesDir === "string"
        ? fallbackPicturesDir.trim()
        : "";
}

/**
 * 解析保存对话框的初始目录：
 * - 若默认保存目录存在且为目录，直接作为对话框起始路径
 * - 若已配置路径无效/不存在，则回退到系统图片目录避免原生对话框异常
 * - 若系统图片目录亦不可用且提供了 extraFallbackDir（如用户主目录），再回退到有效目录
 */
export function resolveDialogInitialDir(
    configuredDir: unknown,
    fallbackPicturesDir: unknown,
    fsDeps: Pick<SaveFsDeps, "existsSync" | "isDirectory"> = defaultFsDeps,
    extraFallbackDir?: string,
): string {
    const preferred = resolveDefaultSaveDir(configuredDir, fallbackPicturesDir);
    if (
        preferred &&
        fsDeps.existsSync(preferred) &&
        fsDeps.isDirectory(preferred)
    ) {
        return preferred;
    }
    const fallback =
        typeof fallbackPicturesDir === "string"
            ? fallbackPicturesDir.trim()
            : "";
    if (
        fallback &&
        fsDeps.existsSync(fallback) &&
        fsDeps.isDirectory(fallback)
    ) {
        return fallback;
    }
    const extra =
        typeof extraFallbackDir === "string" ? extraFallbackDir.trim() : "";
    if (extra && fsDeps.existsSync(extra) && fsDeps.isDirectory(extra)) {
        return extra;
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
