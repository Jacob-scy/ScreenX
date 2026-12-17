import { describe, expect, it, vi } from "vitest";
import {
    createShortcutRegistry,
    getShortcutStatusId,
} from "../src/main/shortcut-registry";

describe("createShortcutRegistry - 全局快捷键注册校验与状态传递", () => {
    it("启动注册正确记录成功、失败与未设置状态", () => {
        const occupied = new Set(["alt+shift+a"]);
        const registered = new Set<string>();

        const registry = createShortcutRegistry({
            register: (key) => {
                if (occupied.has(key.toLowerCase())) return false;
                registered.add(key.toLowerCase());
                return true;
            },
            unregister: (key) => {
                registered.delete(key.toLowerCase());
            },
            isRegistered: (key) => registered.has(key.toLowerCase()),
        });

        const failedEntry = registry.registerInitial(
            "快捷键",
            "截屏搜索",
            "Alt+Shift+A",
            vi.fn(),
        );
        const okEntry = registry.registerInitial(
            "快捷键",
            "自动识别",
            "Alt+V",
            vi.fn(),
        );
        const unsetEntry = registry.registerInitial(
            "快捷键",
            "选中搜索",
            "",
            vi.fn(),
        );

        expect(failedEntry.status).toBe("failed");
        expect(failedEntry.key).toBe("Alt+Shift+A");
        expect(failedEntry.reason).toBeTruthy();

        expect(okEntry.status).toBe("registered");
        expect(okEntry.key).toBe("Alt+V");

        expect(unsetEntry.status).toBe("unset");
        expect(unsetEntry.key).toBe("");

        const failedList = registry.getFailedStatuses();
        expect(failedList).toHaveLength(1);
        expect(failedList[0].id).toBe(getShortcutStatusId("快捷键", "截屏搜索"));
    });

    it("改键失败时不把失败组合键保存为已生效，且能回滚原有效快捷键", () => {
        const occupied = new Set(["alt+shift+a"]);
        const registered = new Set<string>();
        const registerSpy = vi.fn((key: string) => {
            if (occupied.has(key.toLowerCase())) return false;
            registered.add(key.toLowerCase());
            return true;
        });
        const unregisterSpy = vi.fn((key: string) => {
            registered.delete(key.toLowerCase());
        });

        const registry = createShortcutRegistry({
            register: registerSpy,
            unregister: unregisterSpy,
            isRegistered: (key) => registered.has(key.toLowerCase()),
        });

        registry.registerInitial("快捷键", "截屏搜索", "Alt+C", vi.fn());
        expect(registry.getStatus("快捷键", "截屏搜索")?.status).toBe(
            "registered",
        );

        const failRes = registry.updateHotkey(
            "快捷键",
            "截屏搜索",
            "Alt+C",
            "Alt+Shift+A",
            vi.fn(),
        );

        expect(failRes.ok).toBe(false);
        expect(failRes.attemptedKey).toBe("Alt+Shift+A");
        expect(failRes.activeKey).toBe("Alt+C");
        expect(failRes.status.status).toBe("registered");
        expect(failRes.status.key).toBe("Alt+C");
        expect(registered.has("alt+c")).toBe(true);
        expect(registered.has("alt+shift+a")).toBe(false);
    });

    it("旧键启动即失败时再改另一个被占用键仍保持 failed，改为空闲键 Alt+C 后立即转为 registered", () => {
        const occupied = new Set(["alt+shift+a", "ctrl+alt+x"]);
        const registered = new Set<string>();

        const registry = createShortcutRegistry({
            register: (key) => {
                if (occupied.has(key.toLowerCase())) return false;
                registered.add(key.toLowerCase());
                return true;
            },
            unregister: (key) => {
                registered.delete(key.toLowerCase());
            },
        });

        registry.registerInitial("快捷键", "截屏搜索", "Alt+Shift+A", vi.fn());
        expect(registry.getStatus("快捷键", "截屏搜索")?.status).toBe("failed");

        const stillFailed = registry.updateHotkey(
            "快捷键",
            "截屏搜索",
            "Alt+Shift+A",
            "Ctrl+Alt+X",
            vi.fn(),
        );
        expect(stillFailed.ok).toBe(false);
        expect(stillFailed.status.status).toBe("failed");
        expect(stillFailed.status.key).toBe("Alt+Shift+A");
        expect(registry.getFailedStatuses()).toHaveLength(1);

        const okRes = registry.updateHotkey(
            "快捷键",
            "截屏搜索",
            "Alt+Shift+A",
            "Alt+C",
            vi.fn(),
        );
        expect(okRes.ok).toBe(true);
        expect(okRes.status.status).toBe("registered");
        expect(okRes.status.key).toBe("Alt+C");
        expect(registry.getFailedStatuses()).toHaveLength(0);
    });

    it("应用内不同功能设置重复快捷键时拒绝并保留原状态", () => {
        const registered = new Set<string>();
        const registry = createShortcutRegistry({
            register: (key) => {
                registered.add(key.toLowerCase());
                return true;
            },
            unregister: (key) => {
                registered.delete(key.toLowerCase());
            },
        });

        registry.registerInitial("快捷键", "截屏搜索", "Alt+C", vi.fn());
        registry.registerInitial("快捷键", "自动识别", "Alt+V", vi.fn());

        const dupRes = registry.updateHotkey(
            "快捷键",
            "自动识别",
            "Alt+V",
            "Alt+C",
            vi.fn(),
        );
        expect(dupRes.ok).toBe(false);
        expect(dupRes.reason).toContain("冲突");
        expect(dupRes.activeKey).toBe("Alt+V");
        expect(registry.getStatus("快捷键", "自动识别")?.status).toBe(
            "registered",
        );
    });

    it("底层 register 抛异常时安全捕获并标记为 failed，清空后恢复 unset", () => {
        const registry = createShortcutRegistry({
            register: (key) => {
                if (key === "Bad+++Key") {
                    throw new Error("Invalid accelerator");
                }
                return true;
            },
            unregister: () => {},
        });

        const errEntry = registry.registerInitial(
            "全局工具快捷键",
            "long",
            "Bad+++Key",
            vi.fn(),
        );
        expect(errEntry.status).toBe("failed");
        expect(registry.getFailedStatuses()).toHaveLength(1);

        const clearRes = registry.updateHotkey(
            "全局工具快捷键",
            "long",
            "Bad+++Key",
            "",
            vi.fn(),
        );
        expect(clearRes.ok).toBe(true);
        expect(clearRes.status.status).toBe("unset");
        expect(registry.getFailedStatuses()).toHaveLength(0);
    });
});
