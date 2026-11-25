import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDingPollingLoop } from "../src/main/ding-loop";

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("createDingPollingLoop - 贴图鼠标穿透轮询去重与停止", () => {
    it("连续多次调用 start() 不会叠加多个 10ms 轮询链", () => {
        let activeCount = 1;
        const onTick = vi.fn();
        const loop = createDingPollingLoop({
            intervalMs: 10,
            hasActiveWindows: () => activeCount > 0,
            onTick,
        });

        // 模拟连续贴 5 张图触发 5 次 createDingWindow -> start()
        loop.start();
        loop.start();
        loop.start();
        loop.start();
        loop.start();

        expect(loop.isRunning()).toBe(true);
        // 首次同步执行 1 次，推进 50ms 仅再触发 5 次（而非 5 * 5 = 25 次）
        expect(onTick).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(50);
        expect(onTick).toHaveBeenCalledTimes(6);

        activeCount = 0;
        loop.stop();
    });

    it("活跃贴图窗口归零时自动停止轮询，不再后台空转", () => {
        let activeCount = 2;
        const onTick = vi.fn();
        const loop = createDingPollingLoop({
            intervalMs: 10,
            hasActiveWindows: () => activeCount > 0,
            onTick,
        });

        loop.start();
        vi.advanceTimersByTime(20);
        const callsBeforeEmpty = onTick.mock.calls.length;
        expect(callsBeforeEmpty).toBe(3);

        // 全部贴图关闭
        activeCount = 0;
        vi.advanceTimersByTime(10);
        expect(loop.isRunning()).toBe(false);

        // 继续推进时间，确认无任何残留定时器触发
        vi.advanceTimersByTime(500);
        expect(onTick).toHaveBeenCalledTimes(callsBeforeEmpty);
    });

    it("显式 stop() 立即取消定时器，后续重新贴图可再次 start()", () => {
        let activeCount = 1;
        const onTick = vi.fn();
        const loop = createDingPollingLoop({
            intervalMs: 10,
            hasActiveWindows: () => activeCount > 0,
            onTick,
        });

        loop.start();
        expect(onTick).toHaveBeenCalledTimes(1);

        loop.stop();
        expect(loop.isRunning()).toBe(false);
        vi.advanceTimersByTime(100);
        expect(onTick).toHaveBeenCalledTimes(1);

        // 再次贴图重新启动轮询
        activeCount = 1;
        loop.start();
        expect(loop.isRunning()).toBe(true);
        vi.advanceTimersByTime(20);
        expect(onTick).toHaveBeenCalledTimes(4);
    });
});
