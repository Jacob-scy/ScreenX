import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    type ClipEscapeWindowLike,
    createClipEscapeController,
} from "../src/main/clip-escape-controller";

class FakeOverlayWindow extends EventEmitter implements ClipEscapeWindowLike {
    destroyed = false;
    visible = false;
    focused = false;
    focusCalls = 0;
    moveTopCalls = 0;
    webFocusCalls = 0;
    webContents = {
        focus: () => {
            this.webFocusCalls += 1;
        },
    };

    isDestroyed() {
        return this.destroyed;
    }

    isVisible() {
        return this.visible;
    }

    isFocused() {
        return this.focused;
    }

    moveTop() {
        this.moveTopCalls += 1;
    }

    focus() {
        this.focusCalls += 1;
    }

    show(focused: boolean) {
        this.visible = true;
        this.focused = focused;
    }

    blurWindow() {
        this.focused = false;
        this.emit("blur");
    }

    focusWindow() {
        this.focused = true;
        this.emit("focus");
    }

    hideWindow() {
        this.visible = false;
        this.focused = false;
        this.emit("hide");
    }
}

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("createClipEscapeController - 截屏浮层失焦 Esc 关闭与隔离", () => {
    it("浮层打开时主动抢焦点；聚焦状态下不注册全局 Escape（不干扰浮层内编辑/保存栏）", () => {
        const win = new FakeOverlayWindow();
        win.show(true);

        const registerGlobalEscape = vi.fn(() => true);
        const unregisterGlobalEscape = vi.fn();
        const onEscapeClose = vi.fn();

        const controller = createClipEscapeController({
            registerGlobalEscape,
            unregisterGlobalEscape,
            onEscapeClose,
        });

        controller.activate(win);
        expect(win.moveTopCalls).toBe(1);
        expect(win.focusCalls).toBe(1);
        expect(win.webFocusCalls).toBe(1);
        expect(controller.isActive()).toBe(true);
        expect(controller.isGlobalEscapeRegistered()).toBe(false);
        expect(registerGlobalEscape).not.toHaveBeenCalled();

        vi.advanceTimersByTime(100);
        expect(controller.isGlobalEscapeRegistered()).toBe(false);
    });

    it("浮层打开但抢焦失败（isFocused=false）时立刻注册全局 Escape，按 Esc 立即关闭并注销", () => {
        const win = new FakeOverlayWindow();
        win.show(false);

        const handlers: (() => void)[] = [];
        const registerGlobalEscape = vi.fn((handler: () => void) => {
            handlers.push(handler);
            return true;
        });
        const unregisterGlobalEscape = vi.fn(() => {
            handlers.length = 0;
        });
        const onEscapeClose = vi.fn(() => {
            win.hideWindow();
        });

        const controller = createClipEscapeController({
            registerGlobalEscape,
            unregisterGlobalEscape,
            onEscapeClose,
        });

        controller.activate(win);
        expect(registerGlobalEscape).toHaveBeenCalledTimes(1);
        expect(controller.isGlobalEscapeRegistered()).toBe(true);

        handlers[0]?.();
        expect(onEscapeClose).toHaveBeenCalledTimes(1);
        expect(unregisterGlobalEscape).toHaveBeenCalledTimes(1);
        expect(controller.isActive()).toBe(false);
        expect(controller.isGlobalEscapeRegistered()).toBe(false);
    });

    it("浮层先聚焦后失焦时动态接管全局 Escape，重新聚焦后立即交还浮层内处理", () => {
        const win = new FakeOverlayWindow();
        win.show(true);

        const handlers: (() => void)[] = [];
        const registerGlobalEscape = vi.fn((handler: () => void) => {
            handlers.push(handler);
            return true;
        });
        const unregisterGlobalEscape = vi.fn(() => {
            handlers.length = 0;
        });
        const onEscapeClose = vi.fn();

        const controller = createClipEscapeController({
            registerGlobalEscape,
            unregisterGlobalEscape,
            onEscapeClose,
        });

        controller.activate(win);
        expect(controller.isGlobalEscapeRegistered()).toBe(false);

        // 切走焦点 -> 立刻注册全局 Escape
        win.blurWindow();
        expect(registerGlobalEscape).toHaveBeenCalledTimes(1);
        expect(controller.isGlobalEscapeRegistered()).toBe(true);

        // 重新聚焦浮层 -> 立刻注销全局 Escape，避免拦截文字编辑/保存格式栏 Esc
        win.focusWindow();
        expect(unregisterGlobalEscape).toHaveBeenCalledTimes(1);
        expect(controller.isGlobalEscapeRegistered()).toBe(false);
        expect(onEscapeClose).not.toHaveBeenCalled();

        // 再次失焦并按 Esc -> 关闭浮层
        win.blurWindow();
        expect(controller.isGlobalEscapeRegistered()).toBe(true);
        handlers[0]?.();
        expect(onEscapeClose).toHaveBeenCalledTimes(1);
        expect(controller.isActive()).toBe(false);
    });

    it("浮层隐藏（如弹出系统保存对话框）后立即注销全局 Escape，绝不误关其他窗口", () => {
        const win = new FakeOverlayWindow();
        win.show(false);

        const registerGlobalEscape = vi.fn(() => true);
        const unregisterGlobalEscape = vi.fn();
        const onEscapeClose = vi.fn();

        const controller = createClipEscapeController({
            registerGlobalEscape,
            unregisterGlobalEscape,
            onEscapeClose,
        });

        controller.activate(win);
        expect(controller.isGlobalEscapeRegistered()).toBe(true);

        controller.deactivate();
        expect(unregisterGlobalEscape).toHaveBeenCalledTimes(1);
        expect(controller.isGlobalEscapeRegistered()).toBe(false);
        expect(controller.isActive()).toBe(false);

        // 隐藏后再次触发 blur 也不得重新注册 Escape
        win.blurWindow();
        expect(registerGlobalEscape).toHaveBeenCalledTimes(1);
        expect(controller.isGlobalEscapeRegistered()).toBe(false);
    });

    it("连续 20 次打开 -> 失焦 -> Esc 关闭循环无残留监听器和全局快捷键泄漏", () => {
        const win = new FakeOverlayWindow();
        const handlers: (() => void)[] = [];
        const registerGlobalEscape = vi.fn((handler: () => void) => {
            handlers.push(handler);
            return true;
        });
        const unregisterGlobalEscape = vi.fn(() => {
            handlers.length = 0;
        });
        const onEscapeClose = vi.fn(() => {
            win.visible = false;
        });

        const controller = createClipEscapeController({
            registerGlobalEscape,
            unregisterGlobalEscape,
            onEscapeClose,
        });

        for (let i = 0; i < 20; i++) {
            win.show(true);
            controller.activate(win);
            win.blurWindow();
            expect(controller.isGlobalEscapeRegistered()).toBe(true);
            handlers[0]?.();
            expect(win.visible).toBe(false);
            expect(controller.isActive()).toBe(false);
            expect(controller.isGlobalEscapeRegistered()).toBe(false);
        }

        expect(onEscapeClose).toHaveBeenCalledTimes(20);
        expect(registerGlobalEscape).toHaveBeenCalledTimes(20);
        expect(unregisterGlobalEscape).toHaveBeenCalledTimes(20);
        expect(win.listenerCount("blur")).toBe(0);
        expect(win.listenerCount("focus")).toBe(0);
        expect(win.listenerCount("hide")).toBe(0);
        expect(win.listenerCount("closed")).toBe(0);
    });
});
