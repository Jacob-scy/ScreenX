import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSafeStorePath, xget, xset } from "../lib/store/parse";
import type { SettingPath } from "../lib/store/renderStore";
import Store from "../lib/store/store";

let sandboxDir = "";
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    sandboxDir = mkdtempSync(join(tmpdir(), "screenx-store-test-"));
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
    warnSpy.mockRestore();
    if (sandboxDir && existsSync(sandboxDir)) {
        rmSync(sandboxDir, { recursive: true, force: true });
    }
});

describe("isSafeStorePath & xset/xget 原型污染防护", () => {
    it("拦截 __proto__ / prototype / constructor 与空段路径", () => {
        expect(isSafeStorePath("__proto__")).toBe(false);
        expect(isSafeStorePath("__proto__.polluted")).toBe(false);
        expect(isSafeStorePath("全局.__proto__.x")).toBe(false);
        expect(isSafeStorePath("constructor.prototype.polluted")).toBe(false);
        expect(isSafeStorePath("快捷键.prototype.key")).toBe(false);
        expect(isSafeStorePath("")).toBe(false);
        expect(isSafeStorePath("全局..主题")).toBe(false);

        expect(isSafeStorePath("快捷键.截屏搜索.key")).toBe(true);
        expect(isSafeStorePath("全局.主题.dark.bg")).toBe(true);
        expect(isSafeStorePath("离线OCR.0.name")).toBe(true);
    });

    it("xset 拒绝写入危险段路径，全局 Object.prototype 零污染", () => {
        const target: Record<string, unknown> = {};

        xset(target, "__proto__.pollutedByXset" as SettingPath, "yes");
        xset(
            target,
            "constructor.prototype.pollutedByCtor" as SettingPath,
            "yes",
        );
        xset(target, "a.prototype.pollutedByProto" as SettingPath, "yes");

        expect(
            ({} as Record<string, unknown>).pollutedByXset,
        ).toBeUndefined();
        expect(
            ({} as Record<string, unknown>).pollutedByCtor,
        ).toBeUndefined();
        expect(target).toEqual({});
        expect(warnSpy).toHaveBeenCalledTimes(3);
    });

    it("xget 不沿原型链读取属性且拒绝危险段路径", () => {
        const target: Record<string, unknown> = {
            快捷键: { 截屏搜索: { key: "Alt+C" } },
        };

        expect(xget(target, "__proto__.toString" as SettingPath)).toBeUndefined();
        expect(xget(target, "constructor" as SettingPath)).toBeUndefined();
        expect(xget(target, "快捷键.toString" as SettingPath)).toBeUndefined();
        expect(xget(target, "快捷键.截屏搜索.key")).toBe("Alt+C");
    });

    it("正常嵌套配置路径与 Store.getAll 合并行为保持一致且过滤配置文件中的 __proto__", () => {
        const configPath = join(sandboxDir, "config.json");
        writeFileSync(
            configPath,
            '{"__proto__":{"pollutedFromDisk":true},"OCR":{"识别段落":false}}',
        );

        const store = new Store({
            configPath,
            defaultData: {
                OCR: { 识别段落: true, 类型: "0" },
            },
        });

        store.set("快捷键.截屏搜索.key", "Alt+S");
        expect(store.get("快捷键.截屏搜索.key")).toBe("Alt+S");
        expect(store.get("OCR.识别段落")).toBe(false);
        expect(store.get("OCR.类型")).toBe("0");

        const merged = store.getAll();
        expect(
            ({} as Record<string, unknown>).pollutedFromDisk,
        ).toBeUndefined();
        expect(Object.hasOwn(merged, "__proto__")).toBe(false);
    });
});
