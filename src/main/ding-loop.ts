export interface DingPollingLoopOptions {
    intervalMs?: number;
    hasActiveWindows: () => boolean;
    onTick: () => void;
    onStop?: () => void;
}

export interface DingPollingLoop {
    start: () => void;
    stop: () => void;
    isRunning: () => boolean;
}

export interface DingClickThroughControllerOptions {
    getShortcutKey: () => string;
    registerShortcut: (key: string, handler: () => void) => unknown;
    unregisterShortcut: (key: string) => void;
    applyIgnoreMouseEvents: (ignore: boolean) => void;
}

export interface DingClickThroughController {
    register: () => void;
    cleanup: () => void;
    resolveIgnore: (hoverIgnore: boolean) => boolean;
    getForceState: () => boolean | null;
}

/**
 * 管理贴图鼠标穿透检测的单例轮询定时器：
 * - 多次调用 start() 幂等复用同一轮询链，避免每次新建贴图叠加 10ms 定时器
 * - 当活跃贴图窗口归零或显式调用 stop() 时立即清理定时器，避免后台空转
 */
export function createDingPollingLoop(
    options: DingPollingLoopOptions,
): DingPollingLoop {
    const intervalMs = options.intervalMs ?? 10;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;

    function stop() {
        const wasActive = running || timer !== null;
        if (!wasActive) {
            options.onStop?.();
            return;
        }
        running = false;
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        options.onStop?.();
    }

    function step() {
        timer = null;
        if (!running) {
            return;
        }
        if (!options.hasActiveWindows()) {
            stop();
            return;
        }
        options.onTick();
        if (running && options.hasActiveWindows()) {
            timer = setTimeout(step, intervalMs);
        } else {
            stop();
        }
    }

    function start() {
        if (running) {
            return;
        }
        if (!options.hasActiveWindows()) {
            return;
        }
        running = true;
        step();
    }

    return {
        start,
        stop,
        isRunning: () => running,
    };
}

/**
 * 管理贴图“强制鼠标穿透”全局快捷键与穿透覆盖状态：
 * - 记录注册时的真实快捷键字符串（避免运行期改设置后注销错键）
 * - 全部贴图关闭时幂等注销全局快捷键，并将强制穿透状态重置回 null（恢复自动悬停穿透）
 */
export function createDingClickThroughController(
    options: DingClickThroughControllerOptions,
): DingClickThroughController {
    let forceThrough: boolean | null = null;
    let registeredKey = "";

    function cleanup() {
        forceThrough = null;
        if (!registeredKey) {
            return;
        }
        const keyToUnregister = registeredKey;
        registeredKey = "";
        try {
            options.unregisterShortcut(keyToUnregister);
        } catch {}
    }

    function register() {
        cleanup();
        const key = (options.getShortcutKey() || "").trim();
        if (!key) {
            return;
        }
        try {
            const ok = options.registerShortcut(key, () => {
                forceThrough = !forceThrough;
                options.applyIgnoreMouseEvents(forceThrough);
            });
            if (ok !== false) {
                registeredKey = key;
            }
        } catch {}
    }

    function resolveIgnore(hoverIgnore: boolean): boolean {
        return forceThrough === null ? hoverIgnore : forceThrough;
    }

    return {
        register,
        cleanup,
        resolveIgnore,
        getForceState: () => forceThrough,
    };
}
