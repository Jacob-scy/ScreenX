import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    buildQuickSaveFilePath,
    buildSaveDialogFilters,
    normalizeSaveFormat,
    resolveDefaultSaveDir,
    resolveDialogInitialDir,
    sanitizeSaveTargetFileName,
    writeScreenshotBuffer,
} from "../src/main/save-manager";

const createdDirs: string[] = [];

function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), "screenx-save-test-"));
    createdDirs.push(dir);
    return dir;
}

afterEach(() => {
    for (const dir of createdDirs.splice(0)) {
        try {
            rmSync(dir, { recursive: true, force: true });
        } catch {}
    }
});

describe("save-manager - 截图保存路径解析与成功/失败路径校验", () => {
    it("resolveDefaultSaveDir 优先使用已配置目录，配置为空时回退系统图片目录", () => {
        expect(
            resolveDefaultSaveDir("C:\\Users\\Alice\\Shots", "C:\\Pictures"),
        ).toBe("C:\\Users\\Alice\\Shots");
        expect(resolveDefaultSaveDir("   ", "C:\\Pictures")).toBe(
            "C:\\Pictures",
        );
        expect(resolveDefaultSaveDir(undefined, "/Users/alice/Pictures")).toBe(
            "/Users/alice/Pictures",
        );
    });

    it("resolveDialogInitialDir 在已配置目录不存在时安全回退到 Pictures，避免保存对话框异常", () => {
        const tempDir = makeTempDir();
        const missingDir = join(tempDir, "does-not-exist");

        expect(resolveDialogInitialDir(missingDir, tempDir)).toBe(tempDir);
        expect(resolveDialogInitialDir(tempDir, "/fallback")).toBe(tempDir);
    });

    it("sanitizeSaveTargetFileName 清理 Windows 和 macOS 非法文件名字符", () => {
        expect(
            sanitizeSaveTargetFileName('Shot:2026/12*17?|"<> ', "win32"),
        ).toBe("Shot-2026-12-17-----");
        expect(sanitizeSaveTargetFileName("report...", "win32")).toBe("report");
        expect(sanitizeSaveTargetFileName("Shot:2026/12\\17", "darwin")).toBe(
            "Shot-2026-12-17",
        );
    });

    it("buildQuickSaveFilePath 遇到同名文件自动递增编号不静默覆盖", () => {
        const dir = makeTempDir();
        const first = buildQuickSaveFilePath(dir, "Screenshot-2026", "png");
        expect(first).toBe(join(dir, "Screenshot-2026.png"));

        writeFileSync(first, Buffer.from([1, 2, 3]));
        const second = buildQuickSaveFilePath(dir, "Screenshot-2026", "png");
        expect(second).toBe(join(dir, "Screenshot-2026(1).png"));

        writeFileSync(second, Buffer.from([4, 5, 6]));
        const third = buildQuickSaveFilePath(dir, "Screenshot-2026", "png");
        expect(third).toBe(join(dir, "Screenshot-2026(2).png"));
    });

    it("保存成功路径：PNG 与 JPG 写入真实文件且返回完整落盘路径", () => {
        const dir = makeTempDir();
        const pngPath = join(dir, "clip-test.png");
        const jpgPath = join(dir, "clip-test.jpg");
        const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
        const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

        const pngRes = writeScreenshotBuffer(pngPath, pngBytes);
        expect(pngRes).toEqual({ ok: true, filePath: pngPath });
        expect(readFileSync(pngPath)).toEqual(pngBytes);

        const jpgRes = writeScreenshotBuffer(jpgPath, jpgBytes);
        expect(jpgRes).toEqual({ ok: true, filePath: jpgPath });
        expect(readFileSync(jpgPath)).toEqual(jpgBytes);
    });

    it("保存失败路径：不存在的目录返回明确错误且不静默创建或吞错", () => {
        const dir = makeTempDir();
        const badPath = join(dir, "non-existent-sub", "shot.png");
        const res = writeScreenshotBuffer(badPath, Buffer.from([1, 2, 3, 4]));

        expect(res.ok).toBe(false);
        expect(res.filePath).toBe(badPath);
        expect(res.error).toContain("保存目录不存在或不可访问");
    });

    it("normalizeSaveFormat 与 buildSaveDialogFilters 将首选格式置顶并保留其余格式供对话框切换", () => {
        expect(normalizeSaveFormat("jpeg")).toBe("jpg");
        expect(normalizeSaveFormat("")).toBe("png");
        expect(normalizeSaveFormat("BMP")).toBe("bmp");

        const jpgFirst = buildSaveDialogFilters("jpeg");
        expect(jpgFirst[0]).toEqual({
            name: "JPEG (*.jpg)",
            extensions: ["jpg", "jpeg"],
        });
        expect(jpgFirst.map((f) => f.extensions[0])).toEqual([
            "jpg",
            "png",
            "webp",
            "bmp",
            "svg",
        ]);
    });

    it("保存失败路径：目标路径是文件夹、空路径或空数据时返回明确错误", () => {
        const dir = makeTempDir();

        const dirTargetRes = writeScreenshotBuffer(dir, Buffer.from([1, 2, 3]));
        expect(dirTargetRes.ok).toBe(false);
        expect(dirTargetRes.error).toContain("文件夹");

        const emptyPathRes = writeScreenshotBuffer("", Buffer.from([1, 2, 3]));
        expect(emptyPathRes.ok).toBe(false);
        expect(emptyPathRes.error).toContain("未指定保存路径");

        const emptyDataRes = writeScreenshotBuffer(
            join(dir, "empty.png"),
            new Uint8Array(0),
        );
        expect(emptyDataRes.ok).toBe(false);
        expect(emptyDataRes.error).toContain("截图内容为空");
    });

    it("脏配置容错：非字符串配置值不抛异常，且配置目录与 Pictures 均不可用时回退到 extraFallbackDir", () => {
        const extraDir = makeTempDir();
        expect(normalizeSaveFormat(null)).toBe("png");
        expect(normalizeSaveFormat(123)).toBe("png");
        expect(resolveDefaultSaveDir(null, extraDir)).toBe(extraDir);
        expect(
            resolveDialogInitialDir(
                join(extraDir, "missing-1"),
                join(extraDir, "missing-2"),
                undefined,
                extraDir,
            ),
        ).toBe(extraDir);
    });
});
