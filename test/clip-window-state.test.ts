import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    type ClipWindowLike,
    createClipWindowState,
} from "../src/main/clip-window-state";

class FakeWebContents extends EventEmitter {
    loading = true;
    isLoading() {
        return this.loading;
    }
    finishLoad() {
        this.loading = false;
        this.emit("did-finish-load");
    }
    startLoad() {
        this.loading = true;
        this.emit("did-start-loading");
    }
}

class FakeClipWindow implements ClipWindowLike {
    destroyed = false;
    reloadCalls = 0;
    webContents = new FakeWebContents();

    isDestroyed() {
        return this.destroyed;
    }

    reload() {
        this.reloadCalls += 1;
        this.webContents.startLoad();
    }

    close() {
        this.destroyed = true;
    }
}

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    vi.useFakeTimers();
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    logSpy.mockRestore();
    vi.useRealTimers();
});

describe("createClipWindowState - keepClip 重载竞态与持续监听", () => {
    it("首次加载未完成时 getReadyWindow 等待 did-finish-load，完成后立即返回", async () => {
        const win = new FakeClipWindow();
        const onFinishLoad = vi.fn();
        const state = createClipWindowState({
            createWindow: () => win,
            timeoutMs: 1200,
            onFinishLoad,
        });

        state.initWindow();
        expect(state.isLoaded()).toBe(false);

        let resolved = false;
        const p = state.getReadyWindow().then((w) => {
            resolved = true;
            return w;
        });

        await Promise.resolve();
        expect(resolved).toBe(false);

        win.webContents.finishLoad();
        const readyWin = await p;
        expect(readyWin).toBe(win);
        expect(state.isLoaded()).toBe(true);
        expect(onFinishLoad).toHaveBeenCalledTimes(1);
    });

    it("reloadWindow() 立即将 loaded 置为 false，且后续多次 reload 均能通过持久监听器恢复就绪", async () => {
        const win = new FakeClipWindow();
        const onFinishLoad = vi.fn();
        const state = createClipWindowState({
            createWindow: () => win,
            timeoutMs: 1200,
            onFinishLoad,
        });

        state.initWindow();
        win.webContents.finishLoad();
        expect(state.isLoaded()).toBe(true);
        expect(onFinishLoad).toHaveBeenCalledTimes(1);

        // 模拟 exitFullScreen (keepClip=true) 触发 reload
        // 即便底层 isLoading 在极短窗口内尚未置 true，loaded 也必须已是 false
        win.reload = () => {
            win.reloadCalls += 1;
            // 故意延迟置位 loading，模拟同步调用 reload 瞬间的竞态窗口
        };
        state.reloadWindow();
        expect(state.isLoaded()).toBe(false);

        let secondResolved = false;
        const secondReady = state.getReadyWindow().then((w) => {
            secondResolved = true;
            return w;
        });
        await Promise.resolve();
        // 修复前因 clipWindowLoaded || !loading 会误判就绪立即返回；修复后必须等待新页面加载完成
        expect(secondResolved).toBe(false);

        win.webContents.startLoad();
        win.webContents.finishLoad();
        await secondReady;
        expect(secondResolved).toBe(true);
        expect(state.isLoaded()).toBe(true);
        // 验证使用的是持久 .on("did-finish-load") 而非仅首次生效的 .once
        expect(onFinishLoad).toHaveBeenCalledTimes(2);
    });

    it("重载异常卡住时，1200ms 超时兜底仍可解封并清理临时监听器", async () => {
        const win = new FakeClipWindow();
        const state = createClipWindowState({
            createWindow: () => win,
            timeoutMs: 1200,
        });

        state.initWindow();
        const p = state.getReadyWindow();
        expect(win.webContents.listenerCount("did-finish-load")).toBe(2);

        vi.advanceTimersByTime(1200);
        const readyWin = await p;
        expect(readyWin).toBe(win);
        expect(state.isLoaded()).toBe(true);
        // 临时 once 监听器已被移除，仅剩持久生命周期监听器
        expect(win.webContents.listenerCount("did-finish-load")).toBe(1);
    });

    it("等待就绪期间窗口被关闭/销毁后，超时定时器不会触发 Object has been destroyed 异常", async () => {
        const win = new FakeClipWindow();
        const origWebContents = win.webContents;
        Object.defineProperty(win, "webContents", {
            get() {
                if (win.destroyed) {
                    throw new TypeError("Object has been destroyed");
                }
                return origWebContents;
            },
        });

        const state = createClipWindowState({
            createWindow: () => win,
            timeoutMs: 1200,
        });

        state.initWindow();
        const p = state.getReadyWindow();

        // 模拟窗口在超时前被外部销毁（未走 closeWindow）
        win.destroyed = true;
        expect(() => vi.advanceTimersByTime(1200)).not.toThrow();
        await p;
        expect(state.isLoaded()).toBe(false);

        // 模拟通过 closeWindow() 主动关闭窗口：定时器应被立即清理
        const win2 = new FakeClipWindow();
        const state2 = createClipWindowState({
            createWindow: () => win2,
            timeoutMs: 1200,
        });
        state2.initWindow();
        void state2.getReadyWindow();
        state2.closeWindow();
        expect(() => vi.advanceTimersByTime(1200)).not.toThrow();
    });
});
