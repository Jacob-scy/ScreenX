export interface DialogOwnerWindowLike {
    isDestroyed: () => boolean;
    setAlwaysOnTop: (
        flag: boolean,
        level?: "modal-panel" | "screen-saver",
    ) => void;
    show: () => void;
    moveTop: () => void;
    focus: () => void;
    close: () => void;
    destroy?: () => void;
}

export interface DialogOwnerDisplayWorkArea {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface Win32DialogOwnerDeps<W extends DialogOwnerWindowLike> {
    platform?: NodeJS.Platform;
    getWorkArea: () => DialogOwnerDisplayWorkArea;
    createOwnerWindow: (bounds: {
        x: number;
        y: number;
        width: number;
        height: number;
    }) => W;
    onLog?: (
        level: "info" | "warn" | "error",
        step: string,
        meta?: Record<string, unknown>,
        error?: unknown,
    ) => void;
}

/**
 * Windows 原生保存/错误对话框属主窗口协调器（严格隔离在 process.platform === "win32"）：
 * - 在 ScreenX 托盘常驻、无可见主窗口且截屏浮层即将隐藏时，若直接调用 dialog.showSaveDialog(options)
 *   不传父窗口句柄（hwndOwner = NULL），先 hideClip() 会立即把 Windows 前台激活权交还底层应用，
 *   后续 IFileSaveDialog::Show(NULL) / MessageBoxW(NULL) 在前台锁下极易被压到其他窗口之后。
 * - 本函数先在当前屏幕工作区中央创建 1x1 不可见（opacity: 0）且置顶可聚焦的临时属主窗口并夺取焦点，
 *   再触发 onOwnerReady()（例如 hideClip() 隐藏全屏截屏浮层），最后以该窗口作为显式父句柄打开原生对话框，
 *   确保 Win32 对话框继承置顶 Z-order 与前台焦点、必现于最顶层；finally 中可靠销毁临时窗口。
 * - 非 Windows 平台（darwin / linux）不创建临时窗口，保持既有调用路径不变。
 */
export async function withWin32DialogOwner<W extends DialogOwnerWindowLike, T>(
    deps: Win32DialogOwnerDeps<W>,
    runDialog: (owner: W | undefined) => Promise<T>,
    options?: {
        onOwnerReady?: () => Promise<void> | void;
    },
): Promise<T> {
    const platform = deps.platform ?? process.platform;
    if (platform !== "win32") {
        if (options?.onOwnerReady) {
            await options.onOwnerReady();
        }
        return await runDialog(undefined);
    }

    let owner: W | undefined;
    try {
        const workArea = deps.getWorkArea();
        const centerX = Math.round(workArea.x + workArea.width / 2);
        const centerY = Math.round(workArea.y + workArea.height / 2);
        owner = deps.createOwnerWindow({
            x: centerX,
            y: centerY,
            width: 1,
            height: 1,
        });
        owner.setAlwaysOnTop(true, "modal-panel");
        owner.show();
        owner.moveTop();
        owner.focus();
        deps.onLog?.("info", "win32_dialog_owner_ready", {
            centerX,
            centerY,
            workArea,
        });
    } catch (error) {
        deps.onLog?.(
            "warn",
            "win32_dialog_owner_create_failed",
            undefined,
            error,
        );
        if (owner && !owner.isDestroyed()) {
            try {
                owner.close();
            } catch {}
        }
        owner = undefined;
    }

    try {
        if (options?.onOwnerReady) {
            await options.onOwnerReady();
        }
        return await runDialog(owner);
    } finally {
        if (owner && !owner.isDestroyed()) {
            try {
                owner.close();
                deps.onLog?.("info", "win32_dialog_owner_closed");
            } catch (closeErr) {
                deps.onLog?.(
                    "warn",
                    "win32_dialog_owner_close_warn",
                    undefined,
                    closeErr,
                );
                try {
                    owner.destroy?.();
                } catch {}
            }
        }
    }
}
