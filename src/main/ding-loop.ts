export interface DingPollingLoopOptions {
    intervalMs?: number;
    hasActiveWindows: () => boolean;
    onTick: () => void;
}

export interface DingPollingLoop {
    start: () => void;
    stop: () => void;
    isRunning: () => boolean;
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
        if (!running && timer === null) {
            return;
        }
        running = false;
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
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
