import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    type ClipSaveLogEvent,
    createClipSaveController,
    createToolbarButtonActionGuard,
    inferFormatFromPath,
    normalizeClipSaveFormat,
} from "../lib/clip-save-flow";
import {
    createIpcInvokeHandler,
    mainOn,
    setIpcDiagnosticHook,
} from "../lib/ipc";
import {
    buildQuickSaveFilePath,
    resolveDefaultSaveDir,
    writeScreenshotBuffer,
} from "../src/main/save-manager";

const createdDirs: string[] = [];

function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), "screenx-save-flow-test-"));
    createdDirs.push(dir);
    return dir;
}

function makeInvokeEvent(pageUrl: string) {
    return {
        sender: { getURL: () => pageUrl },
        senderFrame: { url: pageUrl },
    } as unknown as Electron.IpcMainEvent;
}

beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of createdDirs.splice(0)) {
        try {
            rmSync(dir, { recursive: true, force: true });
        } catch {}
    }
});

describe("clip-save-flow - 保存按钮全链路状态机与契约回归", () => {
    it("格式归一化支持 jpeg -> jpg 并在空值/异常值时安全回退 png", () => {
        expect(normalizeClipSaveFormat("PNG")).toBe("png");
        expect(normalizeClipSaveFormat(".jpeg")).toBe("jpg");
        expect(normalizeClipSaveFormat("webp")).toBe("webp");
        expect(normalizeClipSaveFormat("")).toBe("png");
        expect(normalizeClipSaveFormat("unknown")).toBe("png");
        expect(inferFormatFromPath("D:\\Shots\\demo.JPEG", "png")).toBe("jpg");
        expect(inferFormatFromPath("D:\\Shots\\noext", "webp")).toBe("webp");
    });

    it("普通保存（快速保存关闭）：点保存直接走异步保存对话框 → 真实写盘 → 成功后才关闭浮层", async () => {
        const dir = makeTempDir();
        const chosenPath = join(dir, "clip-normal.png");
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
        const steps: string[] = [];
        let savedDefaultFmt = "png";
        let copyFlagSeen = false;

        const ctrl = createClipSaveController({
            isQuickSaveEnabled: () => false,
            getDefaultFormat: () => savedDefaultFmt,
            setDefaultFormat: (fmt) => {
                savedDefaultFmt = fmt;
            },
            shouldCopyOnSave: () => true,
            hideSaveBar: () => {
                steps.push("hideSaveBar");
            },
            hideClip: async () => {
                steps.push("hideClip");
            },
            showClip: async () => {
                steps.push("showClip");
            },
            closeClip: async () => {
                steps.push("closeClip");
            },
            requestQuickSavePath: async () => {
                throw new Error("should not call quick save path");
            },
            requestSaveDialogPath: async (fmt) => {
                steps.push(`dialog:${fmt}`);
                return chosenPath;
            },
            encodeImage: async (fmt) => {
                steps.push(`encode:${fmt}`);
                return pngBytes;
            },
            writeScreenshotFile: async (filePath, data, options) => {
                steps.push(`write:${filePath}`);
                copyFlagSeen = Boolean(options?.copyToClipboard);
                return writeScreenshotBuffer(filePath, data);
            },
            showSaveErrorDialog: async () => {
                throw new Error("should not show error dialog on success");
            },
        });

        const res = await ctrl.runSave();
        expect(res).toEqual({ status: "saved", filePath: chosenPath });
        expect(copyFlagSeen).toBe(true);
        expect(readFileSync(chosenPath)).toEqual(Buffer.from(pngBytes));
        // 严格顺序：先隐藏格式栏和浮层 -> 弹原生保存对话框 -> 编码 -> 写盘 -> 确认成功后再关闭浮层
        expect(steps).toEqual([
            "hideSaveBar",
            "hideClip",
            "dialog:png",
            "encode:png",
            `write:${chosenPath}`,
            "closeClip",
        ]);
    });

    it("普通保存取消时恢复浮层并保留选区，绝不关闭浮层也不写盘", async () => {
        const steps: string[] = [];
        const ctrl = createClipSaveController({
            isQuickSaveEnabled: () => false,
            getDefaultFormat: () => "png",
            setDefaultFormat: () => {},
            shouldCopyOnSave: () => false,
            hideSaveBar: () => {
                steps.push("hideSaveBar");
            },
            hideClip: async () => {
                steps.push("hideClip");
            },
            showClip: async () => {
                steps.push("showClip");
            },
            closeClip: async () => {
                steps.push("closeClip");
            },
            requestQuickSavePath: async () => "",
            requestSaveDialogPath: async () => "",
            encodeImage: async () => {
                throw new Error("should not encode on cancel");
            },
            writeScreenshotFile: async () => {
                throw new Error("should not write on cancel");
            },
            showSaveErrorDialog: async () => "back",
        });

        const res = await ctrl.runSave();
        expect(res).toEqual({ status: "canceled" });
        expect(steps).toEqual(["hideSaveBar", "hideClip", "showClip"]);
        expect(steps).not.toContain("closeClip");
    });

    it("快速保存（配置目录为空时回退 Pictures）：真实落盘并自动去重，不弹保存对话框", async () => {
        const picturesDir = makeTempDir();
        const bytes = new Uint8Array([1, 2, 3, 4, 5]);
        let closeCount = 0;

        const ctrl = createClipSaveController({
            isQuickSaveEnabled: () => true,
            getDefaultFormat: () => "",
            setDefaultFormat: () => {},
            shouldCopyOnSave: () => false,
            hideSaveBar: () => {},
            hideClip: async () => {},
            showClip: async () => {},
            closeClip: async () => {
                closeCount += 1;
            },
            requestQuickSavePath: async (fmt) => {
                const dir = resolveDefaultSaveDir("   ", picturesDir);
                return buildQuickSaveFilePath(dir, "Screenshot-Test", fmt);
            },
            requestSaveDialogPath: async () => {
                throw new Error("quick save should not open dialog");
            },
            encodeImage: async () => bytes,
            writeScreenshotFile: async (filePath, data) =>
                writeScreenshotBuffer(filePath, data),
            showSaveErrorDialog: async () => "back",
        });

        const first = await ctrl.runSave();
        const second = await ctrl.runSave();

        expect(first.status).toBe("saved");
        expect(first.filePath).toBe(join(picturesDir, "Screenshot-Test.png"));
        expect(second.status).toBe("saved");
        expect(second.filePath).toBe(
            join(picturesDir, "Screenshot-Test(1).png"),
        );
        expect(readFileSync(first.filePath!)).toEqual(Buffer.from(bytes));
        expect(readFileSync(second.filePath!)).toEqual(Buffer.from(bytes));
        expect(closeCount).toBe(2);
    });

    it("保存失败（坏路径目录不存在）：绝不关闭浮层，弹错误框选「重新选择位置」后可重试成功", async () => {
        const dir = makeTempDir();
        const badPath = join(dir, "missing-folder", "shot.png");
        const goodPath = join(dir, "recovered.jpg");
        const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
        const errorDialogs: Array<{ path: string; reason: string }> = [];
        let closeCount = 0;
        let showCount = 0;

        const ctrl = createClipSaveController({
            isQuickSaveEnabled: () => true,
            getDefaultFormat: () => "png",
            setDefaultFormat: () => {},
            shouldCopyOnSave: () => false,
            hideSaveBar: () => {},
            hideClip: async () => {},
            showClip: async () => {
                showCount += 1;
            },
            closeClip: async () => {
                closeCount += 1;
            },
            requestQuickSavePath: async () => badPath,
            requestSaveDialogPath: async () => goodPath,
            encodeImage: async () => jpgBytes,
            writeScreenshotFile: async (filePath, data) =>
                writeScreenshotBuffer(filePath, data),
            showSaveErrorDialog: async (targetPath, reason) => {
                errorDialogs.push({ path: targetPath, reason });
                return "retry";
            },
        });

        const res = await ctrl.runSave();
        expect(errorDialogs).toHaveLength(1);
        expect(errorDialogs[0].path).toBe(badPath);
        expect(errorDialogs[0].reason).toContain("保存目录不存在或不可访问");
        expect(res).toEqual({ status: "saved", filePath: goodPath });
        expect(readFileSync(goodPath)).toEqual(Buffer.from(jpgBytes));
        expect(closeCount).toBe(1);
        expect(showCount).toBe(0);
    });

    it("编码失败选「返回选区」时恢复浮层且保留选区不关闭", async () => {
        const dir = makeTempDir();
        const targetPath = join(dir, "fail-encode.png");
        let closeCount = 0;
        let showCount = 0;
        const errors: string[] = [];

        const ctrl = createClipSaveController({
            isQuickSaveEnabled: () => false,
            getDefaultFormat: () => "png",
            setDefaultFormat: () => {},
            shouldCopyOnSave: () => false,
            hideSaveBar: () => {},
            hideClip: async () => {},
            showClip: async () => {
                showCount += 1;
            },
            closeClip: async () => {
                closeCount += 1;
            },
            requestQuickSavePath: async () => "",
            requestSaveDialogPath: async () => targetPath,
            encodeImage: async () => null,
            writeScreenshotFile: async () => ({
                ok: true,
                filePath: targetPath,
            }),
            showSaveErrorDialog: async (_p, reason) => {
                errors.push(reason);
                return "back";
            },
        });

        const res = await ctrl.runSave();
        expect(res.status).toBe("failed");
        expect(errors).toEqual(["图片编码失败，请重试"]);
        expect(closeCount).toBe(0);
        expect(showCount).toBe(1);
    });

    it("双击保存具备重入保护：保存进行中忽略第二次点击，避免并发竞态", async () => {
        let resolveDialog!: (p: string) => void;
        const dialogPromise = new Promise<string>((resolve) => {
            resolveDialog = resolve;
        });
        const dir = makeTempDir();
        const target = join(dir, "once.png");
        let dialogCalls = 0;

        const ctrl = createClipSaveController({
            isQuickSaveEnabled: () => false,
            getDefaultFormat: () => "png",
            setDefaultFormat: () => {},
            shouldCopyOnSave: () => false,
            hideSaveBar: () => {},
            hideClip: async () => {},
            showClip: async () => {},
            closeClip: async () => {},
            requestQuickSavePath: async () => "",
            requestSaveDialogPath: async () => {
                dialogCalls += 1;
                return dialogPromise;
            },
            encodeImage: async () => new Uint8Array([9, 8, 7]),
            writeScreenshotFile: async (filePath, data) =>
                writeScreenshotBuffer(filePath, data),
            showSaveErrorDialog: async () => "back",
        });

        const firstPromise = ctrl.runSave();
        await Promise.resolve();
        expect(ctrl.isSaving()).toBe(true);

        const secondRes = await ctrl.runSave();
        expect(secondRes).toEqual({ status: "busy" });
        expect(dialogCalls).toBe(1);

        resolveDialog(target);
        const firstRes = await firstPromise;
        expect(firstRes).toEqual({ status: "saved", filePath: target });
        expect(ctrl.isSaving()).toBe(false);
    });

    it("IPC 异步 invoke 契约：可信 capture.html 可完成异步保存与落盘，不可信来源一律拦截", async () => {
        const invokeHandler = createIpcInvokeHandler();
        const dir = makeTempDir();
        const targetPath = join(dir, "ipc-save.png");
        const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

        mainOn("save_screenshot_file", ([filePath, data]) => {
            const buf =
                data instanceof Uint8Array ? data : new Uint8Array(data);
            return writeScreenshotBuffer(filePath, buf);
        });

        const trustedEvent = makeInvokeEvent(
            "file:///C:/Program%20Files/ScreenX/resources/app/out/renderer/capture.html",
        );
        const untrustedEvent = makeInvokeEvent("https://evil.example/a.html");

        const rejected = await invokeHandler(
            untrustedEvent,
            "save_screenshot_file",
            [targetPath, bytes],
        );
        expect(rejected).toBeUndefined();

        const accepted = await invokeHandler(
            trustedEvent,
            "save_screenshot_file",
            [targetPath, bytes, { copyToClipboard: false }],
        );
        expect(accepted).toEqual({ ok: true, filePath: targetPath });
        expect(readFileSync(targetPath)).toEqual(Buffer.from(bytes));
    });

    it("源码接线回归校验：clip_window 保存链路统一走异步 renderInvoke，main.ts 隔离 macOS setSimpleFullScreen", () => {
        const clipSrc = readFileSync(
            join(process.cwd(), "src/renderer/clip/clip_window.ts"),
            "utf8",
        );
        const mainSrc = readFileSync(
            join(process.cwd(), "src/main/main.ts"),
            "utf8",
        );
        const settingSrc = readFileSync(
            join(process.cwd(), "src/renderer/setting/setting.ts"),
            "utf8",
        );

        // 工具栏保存按钮 wired 到 runSave -> clipSaveController.runSave
        expect(clipSrc).toContain(
            'save: { el: iconEl("save").attr({ title: "保存" }), f: () => runSave() }',
        );
        expect(clipSrc).toContain("void clipSaveController.runSave()");
        // 不再使用会阻塞 Windows 原生对话框的 renderSendSync 调用保存 IPC
        expect(clipSrc).not.toContain('renderSendSync("clip_save"');
        expect(clipSrc).not.toContain('renderSendSync("save_file_path"');
        expect(clipSrc).not.toContain('renderSendSync("save_screenshot_file"');
        expect(clipSrc).not.toContain('renderSendSync("save_error_dialog"');
        expect(clipSrc).toContain('renderInvoke("clip_save"');
        expect(clipSrc).toContain('renderInvoke("save_file_path"');
        expect(clipSrc).toContain('renderInvoke("save_screenshot_file"');
        expect(clipSrc).toContain('renderInvoke("save_error_dialog"');

        // hideClip 中不得在 Windows 无条件调用 macOS-only setSimpleFullScreen
        const hideClipMatch = mainSrc.match(
            /function hideClip\(\) \{[\s\S]*?\n\}/,
        );
        expect(hideClipMatch).not.toBeNull();
        expect(hideClipMatch?.[0]).toContain("if (isMac)");
        expect(hideClipMatch?.[0]).toContain("setAlwaysOnTop(false)");

        // 设置页暴露默认保存目录并使用异步目录选择对话框
        expect(settingSrc).toContain('"保存.保存路径.图片"');
        expect(settingSrc).toContain('renderInvoke("selectPath"');

        // Round 3 关键修复接线校验：
        // 1) shouldKeepClip 在 Windows 不再受模块顶层早于 setDefaultData 的 stale keepClip 影响
        expect(mainSrc).not.toContain(
            'const keepClip = store.get("保留截屏窗口")',
        );
        expect(mainSrc).toContain('return store.get("保留截屏窗口") ?? true;');
        // 2) createClipWindow 禁用后台节流，避免隐藏后 canvas.toBlob 编码被节流
        expect(mainSrc).toContain("backgroundThrottling: false");
        // 3) Windows 对话框统一经 withWin32DialogOwner 提供有效前台父句柄，且 clip_window 在 win32 下延后隐藏
        expect(mainSrc).toContain("withWin32DialogOwner");
        expect(clipSrc).toContain(
            'hideClipBeforeDialog: process.platform !== "win32"',
        );
        // 4) Toast 浮窗接入 createToastDeliveryController 修复 did-finish-load 与 toastReady 竞态
        expect(mainSrc).toContain("createToastDeliveryController");
        // 5) 保存链路文件日志与托盘打开日志目录入口已接线
        expect(mainSrc).toContain("createSaveFileLogger");
        expect(mainSrc).toContain('label: t("打开日志目录")');
    });

    it("Windows 模式 (hideClipBeforeDialog=false)：先经主进程 clip_save 原子接管前台再隐藏浮层，并贯通同一次 traceId 日志", async () => {
        const dir = makeTempDir();
        const chosenPath = join(dir, "win32-direct.png");
        const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
        const steps: string[] = [];
        const logs: ClipSaveLogEvent[] = [];

        const ctrl = createClipSaveController({
            isQuickSaveEnabled: () => false,
            getDefaultFormat: () => "png",
            setDefaultFormat: () => {},
            shouldCopyOnSave: () => false,
            hideClipBeforeDialog: false,
            hideSaveBar: () => {
                steps.push("hideSaveBar");
            },
            hideClip: async () => {
                steps.push("hideClip");
            },
            showClip: async () => {
                steps.push("showClip");
            },
            closeClip: async () => {
                steps.push("closeClip");
            },
            requestQuickSavePath: async () => "",
            requestSaveDialogPath: async (fmt) => {
                steps.push(`dialog_with_owner:${fmt}`);
                return chosenPath;
            },
            encodeImage: async (fmt) => {
                steps.push(`encode:${fmt}`);
                return bytes;
            },
            writeScreenshotFile: async (filePath, data) => {
                steps.push(`write:${filePath}`);
                return writeScreenshotBuffer(filePath, data);
            },
            showSaveErrorDialog: async () => "back",
            onLog: (event) => {
                logs.push(event);
            },
        });

        const res = await ctrl.runSave();
        expect(res).toEqual({ status: "saved", filePath: chosenPath });
        // Windows 路径下不再先单独发 clip_hide 交出前台焦点
        expect(steps).toEqual([
            "hideSaveBar",
            "dialog_with_owner:png",
            "encode:png",
            `write:${chosenPath}`,
            "closeClip",
        ]);
        const traceIds = new Set(logs.map((l) => l.traceId));
        expect(traceIds.size).toBe(1);
        expect(logs.map((l) => l.step)).toContain("clip_save_ipc_send");
        expect(logs.map((l) => l.step)).toContain("write_file_ipc_result");
        expect(logs.map((l) => l.step)).toContain("save_success_close_clip");
    });

    it("日志回调抛异常时绝不中断保存流程", async () => {
        const dir = makeTempDir();
        const chosenPath = join(dir, "log-fault-tolerant.png");
        const bytes = new Uint8Array([1, 2, 3, 4]);

        const ctrl = createClipSaveController({
            isQuickSaveEnabled: () => false,
            getDefaultFormat: () => "png",
            setDefaultFormat: () => {},
            shouldCopyOnSave: () => false,
            hideSaveBar: () => {},
            hideClip: async () => {},
            showClip: async () => {},
            closeClip: async () => {},
            requestQuickSavePath: async () => "",
            requestSaveDialogPath: async () => chosenPath,
            encodeImage: async () => bytes,
            writeScreenshotFile: async (p, d) => writeScreenshotBuffer(p, d),
            showSaveErrorDialog: async () => "back",
            onLog: () => {
                throw new Error("disk full while logging");
            },
        });

        const res = await ctrl.runSave();
        expect(res).toEqual({ status: "saved", filePath: chosenPath });
        expect(readFileSync(chosenPath)).toEqual(Buffer.from(bytes));
    });

    it("工具栏按钮按压守卫：保存按钮正确拦截冒泡并触发 runSave，跨区漂移 pointerup 绝不误触关闭", () => {
        const saveBtn = { id: "tool_save" };
        const closeBtn = { id: "tool_close" };
        const sideSelect = { id: "side_select" };
        let saveTriggered = 0;
        let closeTriggered = 0;

        const saveGuard = createToolbarButtonActionGuard({
            isValidTarget: (t) => t === saveBtn,
            onPrimaryAction: () => {
                saveTriggered += 1;
            },
        });
        const closeGuard = createToolbarButtonActionGuard({
            isValidTarget: (t) => t === closeBtn,
            onPrimaryAction: () => {
                closeTriggered += 1;
            },
        });

        // 正常点击保存按钮：pointerdown + pointerup 均阻止冒泡并触发一次
        let downStopped = false;
        let upStopped = false;
        let upPrevented = false;
        expect(
            saveGuard.handlePointerDown({
                button: 0,
                target: saveBtn,
                stopPropagation: () => {
                    downStopped = true;
                },
                preventDefault: () => {},
            }),
        ).toBe(true);
        const saveRes = saveGuard.handlePointerUp({
            button: 0,
            target: saveBtn,
            stopPropagation: () => {
                upStopped = true;
            },
            preventDefault: () => {
                upPrevented = true;
            },
        });
        expect(saveRes).toEqual({ matched: true, triggered: "primary" });
        expect(saveTriggered).toBe(1);
        expect(downStopped).toBe(true);
        expect(upStopped).toBe(true);
        expect(upPrevented).toBe(true);

        // 先正常按过一次关闭按钮建立状态后，若在子菜单/外部按下却在关闭按钮上抬起，不应误触关闭
        closeGuard.handlePointerDown({
            button: 0,
            target: closeBtn,
            stopPropagation: () => {},
            preventDefault: () => {},
        });
        closeGuard.handlePointerCancel();
        const strayClose = closeGuard.handlePointerUp({
            button: 0,
            target: closeBtn,
            stopPropagation: () => {},
            preventDefault: () => {},
        });
        expect(strayClose.triggered).toBe("none");
        expect(closeTriggered).toBe(0);

        // 点击非按钮有效区域（如 side_select）不触发
        expect(
            saveGuard.handlePointerDown({
                button: 0,
                target: sideSelect,
                stopPropagation: () => {},
                preventDefault: () => {},
            }),
        ).toBe(false);
    });

    it("IPC 诊断钩子记录保存通道的收发、异常与不可信来源拦截", async () => {
        const events: Array<{ level: string; step: string; key?: unknown }> =
            [];
        setIpcDiagnosticHook((info) => {
            events.push({
                level: info.level,
                step: info.step,
                key: info.meta?.key,
            });
        });
        try {
            const invokeHandler = createIpcInvokeHandler();
            const trusted = makeInvokeEvent(
                "file:///C:/ScreenX/resources/app/out/renderer/capture.html",
            );
            const untrusted = makeInvokeEvent("https://untrusted.example/");

            await invokeHandler(untrusted, "clip_save", ["png"]);
            await invokeHandler(trusted, "clip_hide", []);

            expect(
                events.some(
                    (e) =>
                        e.step === "ipc_invoke_rejected_untrusted" &&
                        e.key === "clip_save",
                ),
            ).toBe(true);
        } finally {
            setIpcDiagnosticHook(null);
        }
    });
});
