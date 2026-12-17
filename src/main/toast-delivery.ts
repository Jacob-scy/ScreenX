export interface ToastDeliveryControllerOptions {
    isWindowAlive: () => boolean;
    sendToastShow: (trigger: "toastReady" | "did-finish-load-fallback") => void;
    showWindow: () => void;
    closeWindow: () => void;
    fallbackNotify: (reason: string) => void;
    onLog?: (
        level: "info" | "warn" | "error",
        step: string,
        meta?: Record<string, unknown>,
    ) => void;
    didFinishFallbackMs?: number;
    fallbackNotifyMs?: number;
}

export interface ToastDeliveryController {
    onToastReady: () => void;
    onDidFinishLoad: () => void;
    onDidFailLoad: (errorCode: number, errorDescription: string) => void;
    onClosed: () => void;
    isReadyConfirmed: () => boolean;
    hasDelivered: () => boolean;
}

/**
 * Windows Toast 浮窗投递状态机：
 * - 修复 ES Module (type="module") 渲染脚本尚未注册 renderOn("toastShow") 时，
 *   did-finish-load 抢先投递并清空 pendingToastDelivery 导致显示空白透明窗的竞态。
 * - toastReady 作为主投递路径；did-finish-load 仅启动延迟兜底定时器，且不阻断后续 toastReady 的补发。
 * - 若页面加载失败或在超时窗口内仍未收到 toastReady，自动关闭空白窗并降级到系统托盘气泡/通知。
 */
export function createToastDeliveryController(
    options: ToastDeliveryControllerOptions,
): ToastDeliveryController {
    const didFinishFallbackMs = options.didFinishFallbackMs ?? 400;
    const fallbackNotifyMs = options.fallbackNotifyMs ?? 2500;

    let readyConfirmed = false;
    let deliveredCount = 0;
    let closed = false;
    let fallbackNotified = false;
    let didFinishTimer: ReturnType<typeof setTimeout> | null = null;
    let failSafeTimer: ReturnType<typeof setTimeout> | null = null;

    function clearTimers() {
        if (didFinishTimer !== null) {
            clearTimeout(didFinishTimer);
            didFinishTimer = null;
        }
        if (failSafeTimer !== null) {
            clearTimeout(failSafeTimer);
            failSafeTimer = null;
        }
    }

    function triggerFallback(reason: string) {
        if (fallbackNotified || readyConfirmed) return;
        fallbackNotified = true;
        clearTimers();
        options.onLog?.("warn", "toast_delivery_fallback", {
            reason,
            deliveredCount,
        });
        if (options.isWindowAlive()) {
            try {
                options.closeWindow();
            } catch {}
        }
        options.fallbackNotify(reason);
    }

    function deliver(trigger: "toastReady" | "did-finish-load-fallback") {
        if (closed || !options.isWindowAlive()) return;
        deliveredCount += 1;
        options.sendToastShow(trigger);
        options.showWindow();
        options.onLog?.("info", "toast_delivery_sent", {
            trigger,
            deliveredCount,
        });
    }

    function onToastReady() {
        if (closed || !options.isWindowAlive()) return;
        readyConfirmed = true;
        clearTimers();
        // 即便 did-finish-load 兜底定时器已提前发过一次，也必须再补发一次确保渲染层已注册监听后真正绘制内容
        deliver("toastReady");
    }

    function onDidFinishLoad() {
        if (closed || readyConfirmed || !options.isWindowAlive()) return;
        options.onLog?.("info", "toast_did_finish_load_wait_ready", {
            didFinishFallbackMs,
            fallbackNotifyMs,
        });
        if (didFinishTimer === null) {
            didFinishTimer = setTimeout(() => {
                didFinishTimer = null;
                if (!closed && !readyConfirmed && options.isWindowAlive()) {
                    deliver("did-finish-load-fallback");
                }
            }, didFinishFallbackMs);
        }
        if (failSafeTimer === null) {
            failSafeTimer = setTimeout(() => {
                failSafeTimer = null;
                if (!closed && !readyConfirmed) {
                    triggerFallback("toast_ready_timeout");
                }
            }, fallbackNotifyMs);
        }
    }

    function onDidFailLoad(errorCode: number, errorDescription: string) {
        options.onLog?.("warn", "toast_did_fail_load", {
            errorCode,
            errorDescription,
        });
        triggerFallback(`did_fail_load:${errorCode}`);
    }

    function onClosed() {
        closed = true;
        clearTimers();
    }

    return {
        onToastReady,
        onDidFinishLoad,
        onDidFailLoad,
        onClosed,
        isReadyConfirmed: () => readyConfirmed,
        hasDelivered: () => deliveredCount > 0,
    };
}
