import type { SaveLogLevel, SaveScreenshotResult } from "../src/ShareTypes";

export const CLIP_SAVE_FORMATS = ["png", "jpg", "webp", "bmp", "svg"] as const;
export type ClipSaveFormat = (typeof CLIP_SAVE_FORMATS)[number];

export interface ClipSaveLogEvent {
    level: SaveLogLevel;
    step: string;
    traceId: string;
    meta?: Record<string, unknown>;
    error?: unknown;
}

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
    /**
     * 是否在发起保存对话框 IPC 之前先单独隐藏截屏浮层。
     * - macOS / Linux 默认 true（与既有流程一致）
     * - Windows 设为 false：由主进程 clip_save 趁浮层仍处前台时先创建/聚焦 Win32 对话框属主窗口，
     *   再原子隐藏截屏浮层并弹出带父句柄的 IFileSaveDialog，避免先隐藏交出前台焦点导致对话框被压到底层。
     */
    hideClipBeforeDialog?: boolean;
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
    onLog?: (event: ClipSaveLogEvent) => void;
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
    let traceSeq = 0;

    function nextTraceId(): string {
        traceSeq += 1;
        return `save-${Date.now()}-${traceSeq}`;
    }

    function emitLog(
        level: SaveLogLevel,
        step: string,
        traceId: string,
        meta?: Record<string, unknown>,
        error?: unknown,
    ): void {
        try {
            deps.onLog?.({ level, step, traceId, meta, error });
        } catch {
            // 日志异常不得影响主流程
        }
    }

    async function safeShowClip(
        traceId: string,
        reason: string,
    ): Promise<void> {
        emitLog("info", "restore_clip_start", traceId, { reason });
        try {
            await deps.showClip();
            emitLog("info", "restore_clip_done", traceId, { reason });
        } catch (err) {
            console.error("[SCREENSHOT_SAVE_RESTORE_ERROR]", err);
            emitLog("error", "restore_clip_error", traceId, { reason }, err);
        }
    }

    async function persistToPath(
        targetPath: string,
        preferredFormat: ClipSaveFormat,
        traceId: string,
    ): Promise<ClipSaveFlowResult> {
        const normalizedPath = (targetPath ?? "").trim();
        if (!normalizedPath) {
            emitLog("info", "persist_empty_path_canceled", traceId, {
                preferredFormat,
            });
            await safeShowClip(traceId, "empty_target_path");
            return { status: "canceled" };
        }

        const format = inferFormatFromPath(normalizedPath, preferredFormat);
        emitLog("info", "persist_start", traceId, {
            targetPath: normalizedPath,
            preferredFormat,
            resolvedFormat: format,
        });
        if (format !== "svg") {
            deps.setDefaultFormat(format);
        }

        const handleFailure = async (
            failedPath: string,
            reason: string,
            stage: string,
            err?: unknown,
        ): Promise<ClipSaveFlowResult> => {
            console.error("[SCREENSHOT_SAVE_ERROR]", failedPath, reason);
            emitLog(
                "error",
                "save_failure_enter",
                traceId,
                { stage, failedPath, reason },
                err,
            );
            let action: "retry" | "back" | undefined;
            try {
                emitLog("info", "save_error_dialog_send", traceId, {
                    failedPath,
                    reason,
                });
                action = await deps.showSaveErrorDialog(failedPath, reason);
                emitLog("info", "save_error_dialog_result", traceId, {
                    action: action ?? "undefined",
                });
            } catch (dialogErr) {
                console.error("[SCREENSHOT_SAVE_ERROR_DIALOG_FAIL]", dialogErr);
                emitLog(
                    "error",
                    "save_error_dialog_throw",
                    traceId,
                    { failedPath },
                    dialogErr,
                );
            }
            if (action === "retry") {
                let nextPath = "";
                try {
                    emitLog("info", "save_retry_dialog_send", traceId, {
                        format,
                    });
                    nextPath = await deps.requestSaveDialogPath(format);
                    emitLog("info", "save_retry_dialog_result", traceId, {
                        hasPath: Boolean(nextPath?.trim()),
                        nextPath: nextPath || "",
                    });
                } catch (retryErr) {
                    console.error(
                        "[SCREENSHOT_SAVE_RETRY_DIALOG_FAIL]",
                        retryErr,
                    );
                    emitLog(
                        "error",
                        "save_retry_dialog_throw",
                        traceId,
                        { format },
                        retryErr,
                    );
                }
                if (nextPath?.trim()) {
                    return await persistToPath(nextPath, format, traceId);
                }
                await safeShowClip(traceId, "retry_dialog_canceled");
                return { status: "canceled" };
            }
            await safeShowClip(traceId, "failure_back_to_selection");
            return { status: "failed", filePath: failedPath, error: reason };
        };

        let encoded: Uint8Array | null = null;
        try {
            emitLog("info", "encode_image_start", traceId, { format });
            encoded = await deps.encodeImage(format);
            emitLog("info", "encode_image_done", traceId, {
                format,
                byteLength: encoded?.byteLength ?? 0,
            });
        } catch (err) {
            const msg =
                err instanceof Error ? err.message : tr("图片编码失败，请重试");
            return await handleFailure(
                normalizedPath,
                msg,
                "encode_throw",
                err,
            );
        }

        if (!encoded || encoded.byteLength === 0) {
            return await handleFailure(
                normalizedPath,
                tr("图片编码失败，请重试"),
                "encode_empty",
            );
        }

        const copyToClipboard = Boolean(deps.shouldCopyOnSave());
        let writeRes: SaveScreenshotResult | undefined;
        try {
            emitLog("info", "write_file_ipc_send", traceId, {
                targetPath: normalizedPath,
                byteLength: encoded.byteLength,
                copyToClipboard,
            });
            writeRes = await deps.writeScreenshotFile(normalizedPath, encoded, {
                copyToClipboard,
            });
            emitLog("info", "write_file_ipc_result", traceId, {
                ok: Boolean(writeRes?.ok),
                filePath: writeRes?.filePath || "",
                error: writeRes?.error || "",
            });
        } catch (err) {
            const msg = err instanceof Error ? err.message : tr("保存文件失败");
            return await handleFailure(
                normalizedPath,
                msg,
                "write_ipc_throw",
                err,
            );
        }

        if (writeRes?.ok) {
            console.log(
                `[SCREENSHOT_SAVE] File written to ${writeRes.filePath} (${encoded.byteLength} bytes)`,
            );
            console.log("[SCREENSHOT_COMPLETE] Successfully saved to disk");
            emitLog("info", "save_success_close_clip", traceId, {
                filePath: writeRes.filePath,
                byteLength: encoded.byteLength,
            });
            await deps.closeClip();
            return { status: "saved", filePath: writeRes.filePath };
        }

        return await handleFailure(
            writeRes?.filePath || normalizedPath,
            writeRes?.error || tr("保存文件失败"),
            "write_failed",
        );
    }

    async function runWithGuard(
        mode: "dialog" | "quick" | "direct",
        fn: (traceId: string) => Promise<ClipSaveFlowResult>,
    ): Promise<ClipSaveFlowResult> {
        const traceId = nextTraceId();
        if (saving) {
            emitLog("warn", "save_busy_ignored", traceId, { mode });
            return { status: "busy" };
        }
        saving = true;
        emitLog("info", "save_flow_begin", traceId, { mode });
        try {
            const res = await fn(traceId);
            emitLog("info", "save_flow_end", traceId, {
                mode,
                status: res.status,
                filePath: res.filePath || "",
                error: res.error || "",
            });
            return res;
        } catch (err) {
            console.error("[SCREENSHOT_SAVE_UNEXPECTED_ERROR]", err);
            emitLog(
                "error",
                "save_flow_unexpected_error",
                traceId,
                { mode },
                err,
            );
            await safeShowClip(traceId, "unexpected_error");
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
        return runWithGuard("dialog", async (traceId) => {
            const format = normalizeClipSaveFormat(
                explicitFormat ?? deps.getDefaultFormat(),
            );
            const hideBeforeDialog = deps.hideClipBeforeDialog !== false;
            emitLog("info", "save_with_dialog_prepare", traceId, {
                explicitFormat: explicitFormat ?? "",
                resolvedFormat: format,
                hideBeforeDialog,
            });
            deps.hideSaveBar();
            if (hideBeforeDialog) {
                emitLog("info", "hide_clip_ipc_send", traceId, {
                    mode: "dialog",
                });
                await deps.hideClip();
                emitLog("info", "hide_clip_ipc_done", traceId, {
                    mode: "dialog",
                });
            }
            let chosenPath = "";
            try {
                emitLog("info", "clip_save_ipc_send", traceId, { format });
                chosenPath = await deps.requestSaveDialogPath(format);
                emitLog("info", "clip_save_ipc_result", traceId, {
                    hasPath: Boolean(chosenPath?.trim()),
                    chosenPath: chosenPath || "",
                });
            } catch (err) {
                console.error("[SCREENSHOT_SAVE_DIALOG_IPC_ERROR]", err);
                emitLog(
                    "error",
                    "clip_save_ipc_throw",
                    traceId,
                    { format },
                    err,
                );
                await safeShowClip(traceId, "dialog_ipc_error");
                return {
                    status: "failed",
                    error:
                        err instanceof Error ? err.message : tr("保存文件失败"),
                };
            }
            if (!chosenPath?.trim()) {
                emitLog("info", "clip_save_canceled", traceId, { format });
                await safeShowClip(traceId, "dialog_canceled");
                return { status: "canceled" };
            }
            return await persistToPath(chosenPath, format, traceId);
        });
    }

    async function runSave(): Promise<ClipSaveFlowResult> {
        const quickSave = Boolean(deps.isQuickSaveEnabled());
        if (quickSave) {
            return runWithGuard("quick", async (traceId) => {
                const format = normalizeClipSaveFormat(deps.getDefaultFormat());
                emitLog("info", "quick_save_prepare", traceId, {
                    resolvedFormat: format,
                });
                deps.hideSaveBar();
                emitLog("info", "hide_clip_ipc_send", traceId, {
                    mode: "quick",
                });
                await deps.hideClip();
                emitLog("info", "hide_clip_ipc_done", traceId, {
                    mode: "quick",
                });
                let targetPath = "";
                try {
                    emitLog("info", "save_file_path_ipc_send", traceId, {
                        format,
                    });
                    targetPath = await deps.requestQuickSavePath(format);
                    emitLog("info", "save_file_path_ipc_result", traceId, {
                        hasPath: Boolean(targetPath?.trim()),
                        targetPath: targetPath || "",
                    });
                } catch (err) {
                    console.error("[SCREENSHOT_QUICK_SAVE_PATH_ERROR]", err);
                    emitLog(
                        "error",
                        "save_file_path_ipc_throw",
                        traceId,
                        { format },
                        err,
                    );
                    await safeShowClip(traceId, "quick_path_ipc_error");
                    return {
                        status: "failed",
                        error:
                            err instanceof Error
                                ? err.message
                                : tr("保存文件失败"),
                    };
                }
                if (!targetPath?.trim()) {
                    emitLog("info", "quick_save_empty_path_canceled", traceId, {
                        format,
                    });
                    await safeShowClip(traceId, "quick_path_empty");
                    return { status: "canceled" };
                }
                return await persistToPath(targetPath, format, traceId);
            });
        }
        return saveWithDialog(deps.getDefaultFormat());
    }

    async function saveToPath(
        targetPath: string,
        preferredFormat?: string,
    ): Promise<ClipSaveFlowResult> {
        return runWithGuard("direct", async (traceId) => {
            const format = normalizeClipSaveFormat(
                preferredFormat ?? deps.getDefaultFormat(),
            );
            return await persistToPath(targetPath, format, traceId);
        });
    }

    return {
        runSave,
        saveWithDialog,
        saveToPath,
        isSaving: () => saving,
    };
}

export interface ToolbarPointerEventLike {
    button: number;
    target: unknown;
    preventDefault: () => void;
    stopPropagation: () => void;
}

/**
 * 工具栏按钮指针命中与按压配对守卫：
 * - 阻止 pointerdown / pointerup 向画布或外层容器冒泡，防止与选区拖拽/右键关闭逻辑冲突
 * - 仅当 pointerdown 落在同一按钮内（且非子菜单区域）并在同按钮抬起时才触发，
 *   同时兼容无前置 pointerdown 的直接合成 pointerup（如自动化派发单事件）
 */
export function createToolbarButtonActionGuard(options: {
    isValidTarget: (target: unknown) => boolean;
    onPrimaryAction: () => void;
    onMiddleAction?: () => void;
}) {
    let pressedButton: number | null = null;
    let sawPointerDown = false;

    function handlePointerDown(e: ToolbarPointerEventLike): boolean {
        if (!options.isValidTarget(e.target)) {
            pressedButton = null;
            return false;
        }
        e.stopPropagation();
        sawPointerDown = true;
        pressedButton = e.button;
        return true;
    }

    function handlePointerCancel(): void {
        pressedButton = null;
    }

    function handlePointerUp(e: ToolbarPointerEventLike): {
        matched: boolean;
        triggered: "primary" | "middle" | "none";
    } {
        const validTarget = options.isValidTarget(e.target);
        const downMatches = !sawPointerDown || pressedButton === e.button;
        pressedButton = null;
        if (!validTarget || !downMatches) {
            return { matched: validTarget && downMatches, triggered: "none" };
        }
        e.stopPropagation();
        if (e.button === 0) {
            e.preventDefault();
            options.onPrimaryAction();
            return { matched: true, triggered: "primary" };
        }
        if (e.button === 1) {
            e.preventDefault();
            options.onMiddleAction?.();
            return { matched: true, triggered: "middle" };
        }
        return { matched: true, triggered: "none" };
    }

    return {
        handlePointerDown,
        handlePointerUp,
        handlePointerCancel,
    };
}
