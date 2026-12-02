import { describe, expect, it } from "vitest";
import {
    LATEST_META_URLS,
    RELEASE_PAGE_URL,
    evaluateLatestUpdate,
    normalizeVersion,
    versionCompare,
} from "../src/main/update-check";

describe("versionCompare 与 normalizeVersion", () => {
    it("去除前导 v/V 与空白后正确比较语义化版本", () => {
        expect(normalizeVersion(" v1.2.3 ")).toBe("1.2.3");
        expect(versionCompare("1.0.0", "1.0.0")).toBe(0);
        expect(versionCompare("v1.0.1", "1.0.0")).toBe(1);
        expect(versionCompare("1.0.0", "1.1.0")).toBe(-1);
        expect(versionCompare("1.0", "1.0.1")).toBe(-1);
        expect(versionCompare("2.0.0-beta.1", "1.9.9")).toBe(1);
    });
});

describe("更新源与发布页常量", () => {
    it("按主备顺序配置 latest.json 并指向发布页而非直链", () => {
        expect(LATEST_META_URLS).toEqual([
            "https://download.jacobscy.xyz/latest.json",
            "https://download.jacobscy.xyz/screenx/latest.json",
        ]);
        expect(RELEASE_PAGE_URL).toBe("https://screenx.jacobscy.xyz/release");
    });
});

describe("evaluateLatestUpdate - 正常更新判定", () => {
    const sampleMeta = {
        name: "ScreenX",
        version: "1.2.0",
        installer:
            "https://download.jacobscy.xyz/screenx/v1.2.0/ScreenX-Setup-1.2.0.exe",
    };

    it("小版本模式下检测到更高次版本时返回发布页链接而非 installer 直链", () => {
        const res = evaluateLatestUpdate(sampleMeta, {
            currentVersion: "1.0.0",
            mode: "小版本",
        });
        expect(res).toEqual({
            status: "update",
            version: "1.2.0",
            url: RELEASE_PAGE_URL,
        });
    });

    it("大版本模式下仅次版本升高时自动检查返回 up-to-date，手动检查返回 update", () => {
        expect(
            evaluateLatestUpdate(sampleMeta, {
                currentVersion: "1.0.0",
                mode: "大版本",
            }),
        ).toEqual({ status: "up-to-date" });

        expect(
            evaluateLatestUpdate(sampleMeta, {
                currentVersion: "1.0.0",
                mode: "大版本",
                manual: true,
            }),
        ).toEqual({
            status: "update",
            version: "1.2.0",
            url: RELEASE_PAGE_URL,
        });
    });

    it("大版本模式下主版本升高时返回 update", () => {
        expect(
            evaluateLatestUpdate(
                { version: "2.0.0" },
                { currentVersion: "1.9.0", mode: "大版本" },
            ),
        ).toEqual({
            status: "update",
            version: "2.0.0",
            url: RELEASE_PAGE_URL,
        });
    });

    it("相同或更旧版本返回 up-to-date（修复启动误报）", () => {
        expect(
            evaluateLatestUpdate(
                { version: "1.0.0" },
                { currentVersion: "1.0.0", mode: "小版本", manual: true },
            ),
        ).toEqual({ status: "up-to-date" });
        expect(
            evaluateLatestUpdate(
                { version: "0.9.5" },
                { currentVersion: "1.0.0", mode: "小版本" },
            ),
        ).toEqual({ status: "up-to-date" });
    });

    it("dev 模式下只要版本号不同即提示更新", () => {
        expect(
            evaluateLatestUpdate(
                { version: "1.0.0-rc.2" },
                { currentVersion: "1.0.0", mode: "dev" },
            ),
        ).toEqual({
            status: "update",
            version: "1.0.0-rc.2",
            url: RELEASE_PAGE_URL,
        });
    });

    it("命中忽略版本时自动检查返回 ignored，手动检查仍提示更新", () => {
        expect(
            evaluateLatestUpdate(sampleMeta, {
                currentVersion: "1.0.0",
                mode: "小版本",
                ignoreVersion: "v1.2.0",
            }),
        ).toEqual({ status: "ignored", version: "1.2.0" });

        expect(
            evaluateLatestUpdate(sampleMeta, {
                currentVersion: "1.0.0",
                mode: "小版本",
                ignoreVersion: "1.2.0",
                manual: true,
            }),
        ).toEqual({
            status: "update",
            version: "1.2.0",
            url: RELEASE_PAGE_URL,
        });
    });
});

describe("evaluateLatestUpdate - 空值与异常结构防护", () => {
    it("对 null、undefined、空数组、GitHub 限流对象或缺失 version 一律返回 invalid 且不抛错", () => {
        for (const bad of [
            null,
            undefined,
            [],
            [{ name: "15.0.0" }],
            {},
            { message: "API rate limit exceeded" },
            { version: "" },
            { version: "   " },
            { version: "not-a-version" },
            { version: 100 },
        ]) {
            expect(
                evaluateLatestUpdate(bad, {
                    currentVersion: "1.0.0",
                    mode: "小版本",
                }),
            ).toEqual({ status: "invalid" });
        }
    });
});
