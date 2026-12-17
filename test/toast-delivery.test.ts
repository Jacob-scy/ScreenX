import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createToastDeliveryController } from "../src/main/toast-delivery";

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("toast-delivery - 修复 did-finish-load 与 ES Module toastReady 竞态", () => {
    it("did-finish-load 早于 toastReady 时不抢先吞掉投递，toastReady 到达后必发 toastShow 并展示窗口", () => {
        const sent: string[] = [];
        let showCalls = 0;
        let fallbackCalls = 0;

        const ctrl = createToastDeliveryController({
            isWindowAlive: () => true,
            sendToastShow: (trigger) => sent.push(trigger),
            showWindow: () => {
                showCalls += 1;
            },
            closeWindow: () => {},
            fallbackNotify: () => {
                fallbackCalls += 1;
            },
            didFinishFallbackMs: 400,
            fallbackNotifyMs: 2500,
        });

        // 1. did-finish-load 先于 <script type="module"> 执行
        ctrl.onDidFinishLoad();
        expect(sent).toEqual([]);
        expect(showCalls).toBe(0);

        // 2. 60ms 后 toast.ts 完成模块初始化并发送 toastReady
        vi.advanceTimersByTime(60);
        ctrl.onToastReady();
        expect(sent).toEqual(["toastReady"]);
        expect(showCalls).toBe(1);
        expect(ctrl.isReadyConfirmed()).toBe(true);

        // 3. 超过全部超时后不会重复发兜底或降级通知
        vi.advanceTimersByTime(5000);
        expect(sent).toEqual(["toastReady"]);
        expect(fallbackCalls).toBe(0);
    });

    it("即便 did-finish-load 兜底定时器先触发，后续 toastReady 到达时仍补发一次确保不出现空白窗", () => {
        const sent: string[] = [];
        let fallbackCalls = 0;

        const ctrl = createToastDeliveryController({
            isWindowAlive: () => true,
            sendToastShow: (trigger) => sent.push(trigger),
            showWindow: () => {},
            closeWindow: () => {},
            fallbackNotify: () => {
                fallbackCalls += 1;
            },
            didFinishFallbackMs: 400,
            fallbackNotifyMs: 2500,
        });

        ctrl.onDidFinishLoad();
        vi.advanceTimersByTime(450);
        expect(sent).toEqual(["did-finish-load-fallback"]);

        // 渲染层 ES module 较慢完成并上报 toastReady -> 必须再次投递，绝不留空白透明窗
        ctrl.onToastReady();
        expect(sent).toEqual(["did-finish-load-fallback", "toastReady"]);

        vi.advanceTimersByTime(5000);
        expect(fallbackCalls).toBe(0);
    });

    it("toastReady 长时间未到达时自动关闭空白窗并降级到系统托盘气泡/通知", () => {
        const fallbacks: string[] = [];
        let closed = false;

        const ctrl = createToastDeliveryController({
            isWindowAlive: () => !closed,
            sendToastShow: () => {},
            showWindow: () => {},
            closeWindow: () => {
                closed = true;
            },
            fallbackNotify: (reason) => fallbacks.push(reason),
            didFinishFallbackMs: 400,
            fallbackNotifyMs: 2500,
        });

        ctrl.onDidFinishLoad();
        vi.advanceTimersByTime(2500);

        expect(closed).toBe(true);
        expect(fallbacks).toEqual(["toast_ready_timeout"]);
    });

    it("did-fail-load 时立即关闭窗口并降级通知", () => {
        const fallbacks: string[] = [];
        let closed = false;

        const ctrl = createToastDeliveryController({
            isWindowAlive: () => !closed,
            sendToastShow: () => {},
            showWindow: () => {},
            closeWindow: () => {
                closed = true;
            },
            fallbackNotify: (reason) => fallbacks.push(reason),
        });

        ctrl.onDidFailLoad(-6, "ERR_FILE_NOT_FOUND");
        expect(closed).toBe(true);
        expect(fallbacks).toEqual(["did_fail_load:-6"]);
    });
});
