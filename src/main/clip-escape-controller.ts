export interface ClipEscapeWindowLike {
    isDestroyed: () => boolean;
    isVisible: () => boolean;
    isFocused: () => boolean;
    focus: () => void;
    moveTop?: () => void;
    webContents?: {
        focus: () => void;
    };
    // biome-ignore lint/suspicious/noExplicitAny: 兼容 Electron BrowserWindow 事件签名
    on: (event: any, listener: () => void) => unknown;
    // biome-ignore lint/suspicious/noExplicitAny: 兼容 Electron BrowserWindow 事件签名
    removeListener: (event: any, listener: () => void) => unknown;
}

export interface ClipEscapeControllerOptions {
    registerGlobalEscape: (handler: () => void) => boolean;
    unregisterGlobalEscape: () => void;
    onEscapeClose: () => void;
    focusRecheckMs?: number;
}

export interface ClipEscapeController {
    activate: (win: ClipEscapeWindowLike) => void;
    deactivate: () => void;
    isActive: () => boolean;
    isGlobalEscapeRegistered: () => boolean;
}

/**
 * 截屏浮层 Esc 兜底控制器：
 * - 浮层显示时主动抢焦点（moveTop + focus + webContents.focus）
 * - 仅在浮层“可见且未聚焦”时临时注册全局 Escape，触发后立即关闭浮层并注销全局 Escape
 * - 浮层聚焦时注销全局 Escape，确保浮层内的 Esc 语义（退出文字编辑、关闭保存格式栏、退出绘制态、停止长截图）不受干扰
 * - 浮层隐藏/关闭/销毁时立刻注销全局 Escape，绝不拦截其他窗口或系统保存对话框的 Esc
 */
export function createClipEscapeController(
    options: ClipEscapeControllerOptions,
): ClipEscapeController {
    const focusRecheckMs = options.focusRecheckMs ?? 80;
    let active = false;
    let registered = false;
    let boundWin: ClipEscapeWindowLike | null = null;
    let recheckTimer: ReturnType<typeof setTimeout> | null = null;

    function clearRecheckTimer() {
        if (recheckTimer !== null) {
            clearTimeout(recheckTimer);
            recheckTimer = null;
        }
    }

    function ensureUnregistered() {
        if (!registered) return;
        registered = false;
        try {
            options.unregisterGlobalEscape();
        } catch (err) {
            console.warn("[CLIP_ESCAPE_UNREGISTER_WARN]", err);
        }
    }

    function ensureRegistered() {
        if (!active || registered) return;
        if (!boundWin || boundWin.isDestroyed() || !boundWin.isVisible()) {
            return;
        }
        try {
            const ok = options.registerGlobalEscape(() => {
                if (
                    !active ||
                    !boundWin ||
                    boundWin.isDestroyed() ||
                    !boundWin.isVisible()
                ) {
                    ensureUnregistered();
                    return;
                }
                deactivate();
                options.onEscapeClose();
            });
            registered = Boolean(ok);
        } catch (err) {
            registered = false;
            console.warn("[CLIP_ESCAPE_REGISTER_WARN]", err);
        }
    }

    function syncEscapeState() {
        if (!active || !boundWin || boundWin.isDestroyed()) {
            ensureUnregistered();
            return;
        }
        if (!boundWin.isVisible()) {
            ensureUnregistered();
            return;
        }
        if (boundWin.isFocused()) {
            ensureUnregistered();
        } else {
            ensureRegistered();
        }
    }

    const onBlur = () => {
        syncEscapeState();
    };

    const onFocus = () => {
        ensureUnregistered();
    };

    const onHideOrClosed = () => {
        deactivate();
    };

    function detachWindowListeners() {
        if (!boundWin) return;
        const win = boundWin;
        boundWin = null;
        try {
            if (!win.isDestroyed()) {
                win.removeListener("blur", onBlur);
                win.removeListener("focus", onFocus);
                win.removeListener("hide", onHideOrClosed);
                win.removeListener("closed", onHideOrClosed);
            }
        } catch {}
    }

    function activate(win: ClipEscapeWindowLike) {
        clearRecheckTimer();
        if (boundWin !== win) {
            detachWindowListeners();
            boundWin = win;
            win.on("blur", onBlur);
            win.on("focus", onFocus);
            win.on("hide", onHideOrClosed);
            win.on("closed", onHideOrClosed);
        }
        active = true;

        try {
            if (!win.isDestroyed()) {
                win.moveTop?.();
                win.focus();
                win.webContents?.focus();
            }
        } catch {}

        syncEscapeState();

        if (focusRecheckMs > 0) {
            recheckTimer = setTimeout(() => {
                recheckTimer = null;
                syncEscapeState();
            }, focusRecheckMs);
        }
    }

    function deactivate() {
        clearRecheckTimer();
        active = false;
        ensureUnregistered();
        detachWindowListeners();
    }

    return {
        activate,
        deactivate,
        isActive: () => active,
        isGlobalEscapeRegistered: () => registered,
    };
}
