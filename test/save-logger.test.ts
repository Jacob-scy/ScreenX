import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { saveLogArgsSchema } from "../lib/ipc";
import {
    createSaveFileLogger,
    sanitizeLogValue,
} from "../src/main/save-logger";

const createdDirs: string[] = [];

function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), "screenx-save-logger-test-"));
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

describe("save-logger - userData/logs 持久化保存链路日志", () => {
    it("自动创建 <userData>/logs/save.log 并写入带时间戳、步骤、traceId 与异常堆栈的结构化日志", () => {
        const userDataDir = makeTempDir();
        const logger = createSaveFileLogger({
            userDataDir,
            now: () => new Date("2026-12-17T04:30:00.123Z"),
        });

        expect(logger.getLogsDir()).toBe(join(userDataDir, "logs"));
        expect(logger.getLogFilePath()).toBe(
            join(userDataDir, "logs", "save.log"),
        );

        const ok1 = logger.info(
            "main_clip_save_enter",
            { defaultPath: "C:\\Users\\Demo\\Pictures\\shot.png" },
            "save-100-1",
        );
        const ok2 = logger.error(
            "main_clip_save_dialog_throw",
            new Error("dialog failed"),
            { stage: "dialog" },
            "save-100-1",
        );

        expect(ok1).toBe(true);
        expect(ok2).toBe(true);
        expect(existsSync(logger.getLogFilePath())).toBe(true);

        const lines = readFileSync(logger.getLogFilePath(), "utf8")
            .trim()
            .split("\n");
        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain(
            "[2026-12-17T04:30:00.123Z] [INFO] [main] [main_clip_save_enter] trace=save-100-1",
        );
        expect(lines[0]).toContain("shot.png");
        expect(lines[1]).toContain(
            "[ERROR] [main] [main_clip_save_dialog_throw] trace=save-100-1",
        );
        expect(lines[1]).toContain("dialog failed");
        expect(lines[1]).toContain("stack");
    });

    it("严格脱敏：绝不写入截图二进制、data:image URL、剪贴板内容或用户文本", () => {
        const userDataDir = makeTempDir();
        const logger = createSaveFileLogger({ userDataDir });
        const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xde, 0xad]);

        logger.log({
            level: "info",
            source: "renderer-clip",
            step: "sanitize_check",
            meta: {
                filePath: "C:\\Pictures\\ok.png",
                byteLength: fakePng.byteLength,
                data: fakePng,
                imageBuffer: fakePng,
                clipboardText: "SUPER_SECRET_CLIPBOARD_PASSWORD",
                screenshotDataUrl:
                    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
                nested: {
                    rawUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
                    userText: "PRIVATE_OCR_TEXT",
                },
            },
        });

        const raw = readFileSync(logger.getLogFilePath(), "utf8");
        expect(raw).toContain("ok.png");
        expect(raw).toContain('"byteLength":6');
        expect(raw).not.toContain("SUPER_SECRET_CLIPBOARD_PASSWORD");
        expect(raw).not.toContain("PRIVATE_OCR_TEXT");
        expect(raw).not.toContain("iVBORw0KGgo");
        expect(raw).not.toContain("/9j/4AAQSkZJRg");
        expect(raw).toContain("REDACTED");

        expect(sanitizeLogValue(new Uint8Array([1, 2, 3]))).toEqual({
            redactedBinary: true,
            byteLength: 3,
        });
    });

    it("日志文件超过 maxBytes 时自动轮转到 save.prev.log", () => {
        const userDataDir = makeTempDir();
        const logger = createSaveFileLogger({
            userDataDir,
            maxBytes: 120,
        });

        logger.info("step_one", { filePath: "C:\\Users\\Demo\\a.png" });
        logger.info("step_two", { filePath: "C:\\Users\\Demo\\b.png" });
        logger.info("step_three", { filePath: "C:\\Users\\Demo\\c.png" });

        const prevPath = join(userDataDir, "logs", "save.prev.log");
        expect(existsSync(prevPath)).toBe(true);
        expect(existsSync(logger.getLogFilePath())).toBe(true);
    });

    it("底层文件系统写入失败时绝不抛异常，不影响保存主流程", () => {
        const logger = createSaveFileLogger({
            userDataDir: "/nonexistent/readonly",
            fsDeps: {
                existsSync: () => false,
                mkdirSync: () => {
                    throw new Error("EACCES: permission denied");
                },
                appendFileSync: () => {
                    throw new Error("ENOSPC: no space left");
                },
                statSize: () => 0,
                renameSync: () => {},
            },
        });

        expect(() => logger.info("must_not_throw", { a: 1 })).not.toThrow();
        expect(logger.info("must_not_throw", { a: 1 })).toBe(false);
        expect(logger.error("must_not_throw_err", new Error("boom"))).toBe(
            false,
        );
    });

    it("saveLogArgsSchema 校验合法日志负载并拒绝非法结构", () => {
        const ok = saveLogArgsSchema.safeParse([
            {
                level: "info",
                source: "renderer-clip",
                step: "toolbar_button_pointerup",
                traceId: "save-1",
                meta: { toolId: "save" },
            },
        ]);
        expect(ok.success).toBe(true);

        const bad = saveLogArgsSchema.safeParse([
            {
                level: "debug",
                source: "",
                step: "x",
            },
        ]);
        expect(bad.success).toBe(false);
    });
});
