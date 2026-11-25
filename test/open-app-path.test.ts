import {
    existsSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    SCREENX_TEMP_DIR_NAME,
    getScreenXTempDir,
    writeTempScreenshot,
} from "../lib/temp_file";

let sandboxDir = "";
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    sandboxDir = mkdtempSync(join(tmpdir(), "screenx-openapp-test-"));
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    errorSpy.mockRestore();
    if (sandboxDir && existsSync(sandboxDir)) {
        rmSync(sandboxDir, { recursive: true, force: true });
    }
});

describe("writeTempScreenshot - openApp 临时文件路径与落盘保障", () => {
    it("临时目录名称与主进程 ScreenX 保持一致（不再使用废弃的 Screenshot）", () => {
        const dir = getScreenXTempDir(sandboxDir);
        expect(basename(dir)).toBe(SCREENX_TEMP_DIR_NAME);
        expect(basename(dir)).toBe("ScreenX");
    });

    it("父目录 ScreenX 不存在时自动递归创建，写入成功后触发打开回调", async () => {
        const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
        const expectedDir = join(sandboxDir, "ScreenX");
        expect(existsSync(expectedDir)).toBe(false);

        const readyPath = await new Promise<string>((resolve, reject) => {
            writeTempScreenshot(payload, resolve, {
                baseTmpDir: sandboxDir,
                onError: reject,
            });
        });

        expect(dirname(readyPath)).toBe(expectedDir);
        expect(basename(readyPath)).toBe("tmp.png");
        expect(existsSync(readyPath)).toBe(true);
        expect(Buffer.compare(readFileSync(readyPath), payload)).toBe(0);
    });

    it("目录创建或文件写入失败时不触发打开回调，避免用不存在的路径调用 open_with", async () => {
        // 用同名普通文件占位，使 mkdirSync/writeFile 必然失败
        const occupiedFile = join(sandboxDir, "occupied");
        writeFileSync(occupiedFile, "not-a-dir");

        const onReady = vi.fn();
        const onError = vi.fn();

        writeTempScreenshot(Buffer.from([1, 2, 3]), onReady, {
            baseTmpDir: occupiedFile,
            onError,
        });

        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(onReady).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledTimes(1);
    });
});
