export interface ClipWebContentsLike {
    isLoading: () => boolean;
    // biome-ignore lint/suspicious/noExplicitAny: 兼容 Electron WebContents 事件重载签名
    on: (event: any, listener: () => void) => unknown;
    // biome-ignore lint/suspicious/noExplicitAny: 兼容 Electron WebContents 事件重载签名
    once: (event: any, listener: () => void) => unknown;
    // biome-ignore lint/suspicious/noExplicitAny: 兼容 Electron WebContents 事件重载签名
    removeListener: (event: any, listener: () => void) => unknown;
}

export interface ClipWindowLike {
    isDestroyed: () => boolean;
    reload: () => void;
    close: () => void;
    webContents: ClipWebContentsLike;
}

export interface ClipWindowStateOptions<W extends ClipWindowLike> {
    createWindow: () => W;
    timeoutMs?: number;
    onFinishLoad?: (win: W) => void;
}

export interface ClipWindowState<W extends ClipWindowLike> {
    initWindow: () => W;
    getWindow: () => W | null;
    isLoaded: () => boolean;
    getReadyWindow: () => Promise<W>;
    reloadWindow: () => void;
    closeWindow: () => void;
}

/**
 * 管理截屏窗口（keepClip 常驻/重载）的加载就绪状态：
 * - 持久监听 did-start-loading / did-finish-load（不用 once），每次 reload 均能同步状态
 * - reloadWindow() 同步将 loaded 置为 false，防止 reload 尚未置位 isLoading 时被误判已就绪
 * - 就绪条件收敛为 loaded && !isLoading()，避免正在重载时提前放行导致 clip_init 消息丢失
 */
export function createClipWindowState<W extends ClipWindowLike>(
    options: ClipWindowStateOptions<W>,
): ClipWindowState<W> {
    const timeoutMs = options.timeoutMs ?? 1200;
    let currentWindow: W | null = null;
    let loaded = false;
    let pendingReady: Promise<W> | null = null;
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;

    function clearPendingTimer() {
        if (pendingTimer !== null) {
            clearTimeout(pendingTimer);
            pendingTimer = null;
        }
    }

    function attachLifecycleListeners(win: W) {
        win.webContents.on("did-start-loading", () => {
            if (currentWindow === win) {
                loaded = false;
            }
        });
        win.webContents.on("did-finish-load", () => {
            if (currentWindow === win) {
                loaded = true;
                options.onFinishLoad?.(win);
            }
        });
    }

    function initWindow(): W {
        clearPendingTimer();
        loaded = false;
        pendingReady = null;
        const win = options.createWindow();
        currentWindow = win;
        attachLifecycleListeners(win);
        return win;
    }

    function getReadyWindow(): Promise<W> {
        console.log("[GET_CLIP_WIN_ENTER]");
        let targetWin: W;
        if (currentWindow && !currentWindow.isDestroyed()) {
            const loading = currentWindow.webContents.isLoading();
            console.log(
                `[GET_CLIP_WIN_STATE] clipWindowLoaded=${loaded} isLoading=${loading}`,
            );
            if (loaded && !loading) {
                console.log(
                    "[GET_CLIP_WIN_RETURN] Immediate return existing ready window",
                );
                return Promise.resolve(currentWindow);
            }
            targetWin = currentWindow;
        } else {
            console.log("[GET_CLIP_WIN_STATE] Creating new clip window");
            targetWin = initWindow();
        }

        if (pendingReady) {
            return pendingReady;
        }

        pendingReady = new Promise<W>((resolve) => {
            let settled = false;
            const onLoad = () => {
                if (settled) return;
                settled = true;
                clearPendingTimer();
                loaded = true;
                pendingReady = null;
                console.log("[GET_CLIP_WIN_RESOLVE] did-finish-load triggered");
                console.log("[GET_CLIP_WIN_RETURN] Returning window on load");
                resolve(targetWin);
            };
            clearPendingTimer();
            pendingTimer = setTimeout(() => {
                pendingTimer = null;
                if (settled) return;
                settled = true;
                if (!targetWin.isDestroyed()) {
                    try {
                        targetWin.webContents.removeListener(
                            "did-finish-load",
                            onLoad,
                        );
                    } catch {}
                }
                loaded = !targetWin.isDestroyed();
                pendingReady = null;
                console.log(
                    `[GET_CLIP_WIN_TIMEOUT] Forced resolving after ${timeoutMs}ms`,
                );
                console.log(
                    "[GET_CLIP_WIN_RETURN] Returning window after timeout",
                );
                resolve(targetWin);
            }, timeoutMs);

            targetWin.webContents.once("did-finish-load", onLoad);
        });

        return pendingReady;
    }

    function reloadWindow() {
        clearPendingTimer();
        if (!currentWindow || currentWindow.isDestroyed()) {
            return;
        }
        loaded = false;
        pendingReady = null;
        try {
            currentWindow.reload();
        } catch {}
    }

    function closeWindow() {
        clearPendingTimer();
        if (currentWindow && !currentWindow.isDestroyed()) {
            currentWindow.close();
        }
        currentWindow = null;
        loaded = false;
        pendingReady = null;
    }

    return {
        initWindow,
        getWindow: () => currentWindow,
        isLoaded: () => loaded,
        getReadyWindow,
        reloadWindow,
        closeWindow,
    };
}
