import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createDingClickThroughController,
    createDingPollingLoop,
} from "../src/main/ding-loop";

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

describe("createDingClickThroughController - 强制穿透快捷键注销与状态重置", () => {
    it("贴图全部关闭时注销注册时的原始快捷键，并将强制穿透状态重置回 null", () => {
        let configuredKey = "Alt+X";
        let capturedHandler: (() => void) | null = null;
        const registerShortcut = vi.fn((_key: string, cb: () => void) => {
            capturedHandler = cb;
            return true;
        });
        const unregisterShortcut = vi.fn();
        const applyIgnoreMouseEvents = vi.fn();

        const ctrl = createDingClickThroughController({
            getShortcutKey: () => configuredKey,
            registerShortcut,
            unregisterShortcut,
            applyIgnoreMouseEvents,
        });

        ctrl.register();
        expect(registerShortcut).toHaveBeenCalledTimes(1);
        expect(registerShortcut).toHaveBeenCalledWith(
            "Alt+X",
            expect.any(Function),
        );
        expect(ctrl.getForceState()).toBeNull();
        expect(ctrl.resolveIgnore(true)).toBe(true);
        expect(ctrl.resolveIgnore(false)).toBe(false);

        // 用户触发两次快捷键：null -> true -> false（此时若不重置会导致下次贴图全屏不可点击）
        capturedHandler!();
        expect(ctrl.getForceState()).toBe(true);
        expect(applyIgnoreMouseEvents).toHaveBeenLastCalledWith(true);
        expect(ctrl.resolveIgnore(false)).toBe(true);

        capturedHandler!();
        expect(ctrl.getForceState()).toBe(false);
        expect(applyIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
        expect(ctrl.resolveIgnore(true)).toBe(false);

        // 模拟贴图期间设置里的键位被修改，关闭时仍应精确注销当初注册的 "Alt+X"
        configuredKey = "Alt+Z";
        ctrl.cleanup();
        expect(unregisterShortcut).toHaveBeenCalledTimes(1);
        expect(unregisterShortcut).toHaveBeenCalledWith("Alt+X");
        expect(ctrl.getForceState()).toBeNull();
        // 重新回到跟随悬停状态，不会卡死在 false
        expect(ctrl.resolveIgnore(true)).toBe(true);

        // 重复 cleanup 幂等，不会二次注销
        ctrl.cleanup();
        expect(unregisterShortcut).toHaveBeenCalledTimes(1);
    });

    it("与 createDingPollingLoop 联动：活跃窗口归零自动触发 cleanup", () => {
        let activeCount = 1;
        let toggleHandler: (() => void) | null = null;
        const unregisterShortcut = vi.fn();

        const ctrl = createDingClickThroughController({
            getShortcutKey: () => "Ctrl+Shift+T",
            registerShortcut: (_k, cb) => {
                toggleHandler = cb;
                return true;
            },
            unregisterShortcut,
            applyIgnoreMouseEvents: () => {},
        });

        const loop = createDingPollingLoop({
            intervalMs: 10,
            hasActiveWindows: () => activeCount > 0,
            onTick: () => {},
            onStop: () => ctrl.cleanup(),
        });

        ctrl.register();
        loop.start();
        toggleHandler!();
        expect(ctrl.getForceState()).toBe(true);

        // 关闭全部贴图窗口
        activeCount = 0;
        vi.advanceTimersByTime(10);
        expect(loop.isRunning()).toBe(false);
        expect(unregisterShortcut).toHaveBeenCalledWith("Ctrl+Shift+T");
        expect(ctrl.getForceState()).toBeNull();
    });
});
