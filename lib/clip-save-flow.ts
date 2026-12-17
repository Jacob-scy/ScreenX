import type { SaveScreenshotResult } from "../src/ShareTypes";

export const CLIP_SAVE_FORMATS = ["png", "jpg", "webp", "bmp", "svg"] as const;
export type ClipSaveFormat = (typeof CLIP_SAVE_FORMATS)[number];

export function normalizeClipSaveFormat(
    raw: string | undefined,
    fallback: ClipSaveFormat = "png",
): ClipSaveFormat {
    const cleaned = (raw ?? "").trim().replace(/^\./, "").toLowerCase();
    if (cleaned === "jpeg") return "jpg";
    if ((CLIP_SAVE_FORMATS as readonly string[]).includes(cleaned)) {
        return cleaned as ClipSaveFormat;
    }
    return fallback;
}

export function inferFormatFromPath(
    filePath: string,
    fallback: ClipSaveFormat,
): ClipSaveFormat {
    const trimmed = (filePath ?? "").trim();
    const dotIdx = trimmed.lastIndexOf(".");
    if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
        return fallback;
    }
    const ext = trimmed.slice(dotIdx + 1);
    return normalizeClipSaveFormat(ext, fallback);
}

export interface ClipSaveFlowDeps {
    isQuickSaveEnabled: () => boolean;
    getDefaultFormat: () => string | undefined;
    setDefaultFormat: (fmt: Exclude<ClipSaveFormat, "svg">) => void;
    shouldCopyOnSave: () => boolean;
    hideSaveBar: () => void;
    hideClip: () => Promise<void> | void;
    showClip: () => Promise<void> | void;
    closeClip: () => Promise<void> | void;
    requestQuickSavePath: (format: ClipSaveFormat) => Promise<string>;
    requestSaveDialogPath: (format: ClipSaveFormat) => Promise<string>;
    encodeImage: (format: ClipSaveFormat) => Promise<Uint8Array | null>;
    writeScreenshotFile: (
        filePath: string,
        data: Uint8Array,
        options?: { copyToClipboard?: boolean },
    ) => Promise<SaveScreenshotResult | undefined>;
    showSaveErrorDialog: (
        targetPath: string,
        reason: string,
    ) => Promise<"retry" | "back" | undefined>;
    t?: (msg: string) => string;
}

export interface ClipSaveFlowResult {
    status: "saved" | "canceled" | "failed" | "busy";
    filePath?: string;
    error?: string;
}

export interface ClipSaveController {
    runSave: () => Promise<ClipSaveFlowResult>;
    saveWithDialog: (format?: string) => Promise<ClipSaveFlowResult>;
    saveToPath: (
        targetPath: string,
        preferredFormat?: string,
    ) => Promise<ClipSaveFlowResult>;
    isSaving: () => boolean;
}

/**
 * 截屏保存全链路状态机（渲染层）：
 * - 统一走异步 IPC（renderInvoke），避免 Windows 上 sendSync + showSaveDialog 互锁或无对话框关闭
 * - 无论快速保存还是普通保存，点保存立即执行（普通保存直出系统保存对话框，不再卡在中间格式栏）
 * - 仅当主进程确认落盘成功（writeRes.ok === true）时才关闭浮层；取消或失败均保留选区并恢复浮层
 * - 失败必弹错误框，支持「重新选择位置」立即重试且保留选区与标注
 * - 内置重入保护，防止双击「保存」导致多次并发保存竞态
 */
export function createClipSaveController(
    deps: ClipSaveFlowDeps,
): ClipSaveController {
    const tr = deps.t ?? ((s: string) => s);
    let saving = false;

    async function safeShowClip(): Promise<void> {
        try {
            await deps.showClip();
        } catch (err) {
            console.error("[SCREENSHOT_SAVE_RESTORE_ERROR]", err);
        }
    }

    async function persistToPath(
        targetPath: string,
        preferredFormat: ClipSaveFormat,
    ): Promise<ClipSaveFlowResult> {
        const normalizedPath = (targetPath ?? "").trim();
        if (!normalizedPath) {
            await safeShowClip();
            return { status: "canceled" };
        }

        const format = inferFormatFromPath(normalizedPath, preferredFormat);
        if (format !== "svg") {
            deps.setDefaultFormat(format);
        }

        const handleFailure = async (
            failedPath: string,
            reason: string,
        ): Promise<ClipSaveFlowResult> => {
            console.error("[SCREENSHOT_SAVE_ERROR]", failedPath, reason);
            let action: "retry" | "back" | undefined;
            try {
                action = await deps.showSaveErrorDialog(failedPath, reason);
            } catch (dialogErr) {
                console.error("[SCREENSHOT_SAVE_ERROR_DIALOG_FAIL]", dialogErr);
            }
            if (action === "retry") {
                let nextPath = "";
                try {
                    nextPath = await deps.requestSaveDialogPath(format);
                } catch (retryErr) {
                    console.error(
                        "[SCREENSHOT_SAVE_RETRY_DIALOG_FAIL]",
                        retryErr,
                    );
                }
                if (nextPath?.trim()) {
                    return await persistToPath(nextPath, format);
                }
                await safeShowClip();
                return { status: "canceled" };
            }
            await safeShowClip();
            return { status: "failed", filePath: failedPath, error: reason };
        };

        let encoded: Uint8Array | null = null;
        try {
            encoded = await deps.encodeImage(format);
        } catch (err) {
            const msg =
                err instanceof Error ? err.message : tr("图片编码失败，请重试");
            return await handleFailure(normalizedPath, msg);
        }

        if (!encoded || encoded.byteLength === 0) {
            return await handleFailure(
                normalizedPath,
                tr("图片编码失败，请重试"),
            );
        }

        let writeRes: SaveScreenshotResult | undefined;
        try {
            writeRes = await deps.writeScreenshotFile(normalizedPath, encoded, {
                copyToClipboard: Boolean(deps.shouldCopyOnSave()),
            });
        } catch (err) {
            const msg = err instanceof Error ? err.message : tr("保存文件失败");
            return await handleFailure(normalizedPath, msg);
        }

        if (writeRes?.ok) {
            console.log(
                `[SCREENSHOT_SAVE] File written to ${writeRes.filePath} (${encoded.byteLength} bytes)`,
            );
            console.log("[SCREENSHOT_COMPLETE] Successfully saved to disk");
            await deps.closeClip();
            return { status: "saved", filePath: writeRes.filePath };
        }

        return await handleFailure(
            writeRes?.filePath || normalizedPath,
            writeRes?.error || tr("保存文件失败"),
        );
    }

    async function runWithGuard(
        fn: () => Promise<ClipSaveFlowResult>,
    ): Promise<ClipSaveFlowResult> {
        if (saving) {
            return { status: "busy" };
        }
        saving = true;
        try {
            return await fn();
        } catch (err) {
            console.error("[SCREENSHOT_SAVE_UNEXPECTED_ERROR]", err);
            await safeShowClip();
            return {
                status: "failed",
                error: err instanceof Error ? err.message : tr("保存文件失败"),
            };
        } finally {
            saving = false;
        }
    }

    async function saveWithDialog(
        explicitFormat?: string,
    ): Promise<ClipSaveFlowResult> {
        return runWithGuard(async () => {
            const format = normalizeClipSaveFormat(
                explicitFormat ?? deps.getDefaultFormat(),
            );
            deps.hideSaveBar();
            await deps.hideClip();
            let chosenPath = "";
            try {
                chosenPath = await deps.requestSaveDialogPath(format);
            } catch (err) {
                console.error("[SCREENSHOT_SAVE_DIALOG_IPC_ERROR]", err);
                await safeShowClip();
                return {
                    status: "failed",
                    error:
                        err instanceof Error ? err.message : tr("保存文件失败"),
                };
            }
            if (!chosenPath?.trim()) {
                await safeShowClip();
                return { status: "canceled" };
            }
            return await persistToPath(chosenPath, format);
        });
    }

    async function runSave(): Promise<ClipSaveFlowResult> {
        if (deps.isQuickSaveEnabled()) {
            return runWithGuard(async () => {
                const format = normalizeClipSaveFormat(deps.getDefaultFormat());
                deps.hideSaveBar();
                await deps.hideClip();
                let targetPath = "";
                try {
                    targetPath = await deps.requestQuickSavePath(format);
                } catch (err) {
                    console.error("[SCREENSHOT_QUICK_SAVE_PATH_ERROR]", err);
                    await safeShowClip();
                    return {
                        status: "failed",
                        error:
                            err instanceof Error
                                ? err.message
                                : tr("保存文件失败"),
                    };
                }
                if (!targetPath?.trim()) {
                    await safeShowClip();
                    return { status: "canceled" };
                }
                return await persistToPath(targetPath, format);
            });
        }
        return saveWithDialog(deps.getDefaultFormat());
    }

    async function saveToPath(
        targetPath: string,
        preferredFormat?: string,
    ): Promise<ClipSaveFlowResult> {
        return runWithGuard(async () => {
            const format = normalizeClipSaveFormat(
                preferredFormat ?? deps.getDefaultFormat(),
            );
            return await persistToPath(targetPath, format);
        });
    }

    return {
        runSave,
        saveWithDialog,
        saveToPath,
        isSaving: () => saving,
    };
}
