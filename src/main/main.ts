/// <reference types="vite/client" />

import { Buffer } from "node:buffer";
import {
    type BaseWindow,
    BrowserWindow,
    Menu,
    type NativeImage,
    Notification,
    Tray,
    type View,
    WebContentsView,
    app,
    clipboard,
    crashReporter,
    desktopCapturer,
    dialog,
    globalShortcut,
    nativeImage,
    nativeTheme,
    screen,
    session,
    shell,
    systemPreferences,
} from "electron";

import minimist from "minimist";

import initScreenShots from "../renderer/screenShot/screenShot";

import { exec, execFile } from "node:child_process";
import {
    cpSync,
    existsSync,
    mkdir,
    mkdirSync,
    readFile,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    writeFile,
    writeFileSync,
} from "node:fs";
import { homedir, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import url from "node:url";
import main, { matchFitLan } from "xtranslator";
import {
    DEFAULT_ANNOTATION_ATTRS,
    DEFAULT_SHAPE_PROPS,
} from "../../lib/annotation-defaults";
import { githubMirrorList } from "../../lib/github_mirror";
import {
    mainOn,
    mainOnReflect,
    mainSend,
    saveLogArgsSchema,
    setIpcDiagnosticHook,
    storeIpcArgsSchema,
} from "../../lib/ipc";
import {
    type MacCaptureEndReason,
    type MacWindowCandidate,
    computeMacOverlayBoundsCheck,
    decideMacWindowRestoreAction,
    detectSuspectedBlankOrWallpaperFrame,
    pickMacTargetDisplay,
    selectMacWindowsToHide,
} from "../../lib/mac-capture-utils";
import type { SettingPath } from "../../lib/store/renderStore";
import Store from "../../lib/store/store";
import time_format from "../../lib/time_format";
import { getLans, lan, t } from "../../lib/translate/translate";
import { typedEntries } from "../../lib/utils";
import type {
    EditToolsType,
    GithubUrlType,
    MainWinType,
    ToastPayload,
    setting,
    translateWinType,
    功能,
} from "../ShareTypes";
import { createClipEscapeController } from "./clip-escape-controller";
import { createClipWindowState } from "./clip-window-state";
import {
    createDingClickThroughController,
    createDingPollingLoop,
} from "./ding-loop";
import {
    type MacMediaAccessStatus,
    checkAndGuideMacAccessibilityPermission,
    checkAndGuideMacScreenCapturePermission,
} from "./macos-permissions";
import {
    isSafeExternalUrl,
    isSafeWebNavigationUrl,
    safeOpenExternal,
} from "./open-url";
import {
    clampMacDingBounds,
    getPlatformShortcutDefaults,
    sanitizeSaveFileName,
} from "./platform-defaults";
import {
    type SaveFileLogger,
    createSaveFileLogger,
    formatErrorForLog,
} from "./save-logger";
import {
    buildQuickSaveFilePath,
    buildSaveDialogFilters,
    normalizeSaveFormat,
    resolveDefaultSaveDir,
    resolveDialogInitialDir,
    sanitizeSaveTargetFileName,
    writeScreenshotBuffer,
} from "./save-manager";
import { createShortcutRegistry } from "./shortcut-registry";
import {
    type ToastDeliveryController,
    createToastDeliveryController,
} from "./toast-delivery";
import {
    LATEST_META_URLS,
    RELEASE_PAGE_URL,
    evaluateLatestUpdate,
    versionCompare,
} from "./update-check";
import { resolveUserDataPath } from "./user-data-path";
import { withWin32DialogOwner } from "./win32-dialog-owner";

app.setName("ScreenX");
if (process.platform === "win32") {
    app.setAppUserModelId("com.personal.screenx");
}

const runPath = join(resolve(__dirname, ""), "../../");
const tmpDir = join(tmpdir(), "ScreenX");

// 自定义用户路径 / 便携版隔离（检测 exe 同目录 portable.flag -> ./data）
const resolvedUserData = resolveUserDataPath({
    argv: process.argv.slice(1),
    execPath: process.execPath,
    runPath,
    isPackaged: app.isPackaged,
});
try {
    if (resolvedUserData.userDataPath) {
        mkdirSync(resolvedUserData.userDataPath, { recursive: true });
        app.setPath("userData", resolvedUserData.userDataPath);
    }
    console.log(
        `[USER_DATA_PATH] mode=${resolvedUserData.mode} portable=${resolvedUserData.isPortable} path=${app.getPath("userData")}`,
    );
} catch (e) {
    console.error("[USER_DATA_PATH_ERROR]", e);
}

app.name = "ScreenX";

const saveLogger: SaveFileLogger = createSaveFileLogger({
    userDataDir: app.getPath("userData"),
});

setIpcDiagnosticHook((info) => {
    saveLogger.log({
        level: info.level,
        source: "ipc",
        step: info.step,
        meta: info.meta,
        error: info.error ? formatErrorForLog(info.error) : undefined,
    });
});

mainOn(
    "saveLog",
    ([entry]) => {
        saveLogger.log(entry);
    },
    saveLogArgsSchema,
);

function openLogsDirectory(): boolean {
    try {
        const dir = saveLogger.getLogsDir();
        if (!existsSync(dir)) {
            mkdirSync(dir, { recursive: true });
        }
        void shell.openPath(dir);
        saveLogger.info("open_logs_dir", { dir });
        return true;
    } catch (error) {
        saveLogger.error("open_logs_dir_error", error);
        return false;
    }
}

mainOn("openLogsDir", () => {
    return openLogsDirectory();
});

const store = new Store({
    configPath: join(app.getPath("userData"), "config.json"),
});

// store 通道原为裸 ipcMain.on("store")，config.json 可被任意来源全量读写；
// 现收敛到单入口 "ipc"（isTrustedIpcSender 白名单）+ zod 参数校验。
// 同步语义不变：mainOn 分发器会把非 undefined 返回值写入 event.returnValue。
mainOn(
    "store",
    ([x]) => {
        if (x.type === "get") {
            return store.get(x.path as SettingPath);
        }
        if (x.type === "set") {
            store.set(x.path as SettingPath, x.value);
        }
        if (x.type === "path") {
            return store.path();
        }
        if (x.type === "getAll") {
            return store.getAll();
        }
        if (x.type === "setAll") {
            store.setAll(x.value);
        }
    },
    storeIpcArgsSchema,
);

let /** 是否开启开发模式 */ dev: boolean;
// 自动开启开发者模式
if (
    process.argv.includes("-d") ||
    import.meta.env.DEV ||
    process.env.SCREENX_DEV ||
    process.env.ESEARCH_DEV ||
    store.get("dev")
) {
    dev = true;
} else {
    dev = false;
}

// dev 模式内存日志刷屏已停用（诊断后移除）
// if (dev) {
//     setInterval(() => {
//         const usage = process.memoryUsage();
//         const main = usage.rss / 1024 / 1024;
//         let rander = 0;
//         for (const i of app.getAppMetrics().filter((i) => i.type === "Tab")) {
//             rander += i.memory.workingSetSize;
//         }
//         rander = rander / 1024;
//         console.log(
//             `Memory： ${main.toFixed(7)} + ${rander.toFixed(7)} = ${main + rander}`,
//         );
//     }, 1500);
// }

const logs: {
    from: "screenShot" | "ding" | "mainWindow";
    message: string;
    type: "info" | "warning" | "error";
    lineCount: number;
}[] = [];

const screenShotArgs = [
    { c: store.get("额外截屏器.命令"), path: store.get("额外截屏器.位置") },
    (m: string) =>
        feedbackUrl({
            title: "截屏库调用错误",
            main: "截屏库调用错误",
            steps: "截屏",
            more: m,
        }),
    t,
    store.get("使用XDGDesktopPortal"),
] as const;

function shouldKeepClip(): boolean {
    return store.get("保留截屏窗口") ?? true;
}

function runWithSaveDialogOwner<T>(
    runDialog: (owner: BrowserWindow | undefined) => Promise<T>,
    onOwnerReady?: () => Promise<void> | void,
): Promise<T> {
    return withWin32DialogOwner(
        {
            platform: process.platform,
            getWorkArea: () => {
                const display =
                    screen.getDisplayNearestPoint(
                        screen.getCursorScreenPoint(),
                    ) || screen.getPrimaryDisplay();
                return display.workArea;
            },
            createOwnerWindow: (bounds) =>
                new BrowserWindow({
                    x: bounds.x,
                    y: bounds.y,
                    width: bounds.width,
                    height: bounds.height,
                    frame: false,
                    opacity: 0,
                    resizable: false,
                    minimizable: false,
                    maximizable: false,
                    skipTaskbar: true,
                    alwaysOnTop: true,
                    focusable: true,
                    show: false,
                    hasShadow: false,
                }),
            onLog: (level, step, meta, error) => {
                saveLogger.log({
                    level,
                    source: "main",
                    step,
                    meta,
                    error: error ? formatErrorForLog(error) : undefined,
                });
            },
        },
        runDialog,
        { onOwnerReady },
    );
}

function mainUrl(fileName: string) {
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
        const mainUrl = `${process.env.ELECTRON_RENDERER_URL}/${fileName}`;
        return mainUrl;
    }
    return join(__dirname, "../renderer", fileName);
}

/** 加载网页 */
function rendererPath(window: BrowserWindow, fileName: string) {
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
        const x = new url.URL(mainUrl(fileName));
        window.loadURL(x.toString());
    } else {
        window.loadFile(mainUrl(fileName));
    }
    window.webContents.on("will-navigate", (event) => {
        event.preventDefault();
    });
    window.webContents.setWindowOpenHandler(() => {
        return { action: "deny" };
    });
}
function rendererPath2(
    window: Electron.WebContents,
    fileName: string,
    q: Electron.LoadFileOptions,
) {
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
        const x = new url.URL(mainUrl(fileName));
        if (q) {
            if (q.search) x.search = q.search;
            if (q.query) {
                for (const i in q.query) {
                    x.searchParams.set(i, q.query[i]);
                }
            }
            if (q.hash) x.hash = q.hash;
        }
        window.loadURL(x.toString());
    } else {
        window.loadFile(mainUrl(fileName), q);
    }
}

if (!store.get("硬件加速")) {
    app.disableHardwareAcceleration();
}

async function ensureMacAccessibilityPermission(): Promise<boolean> {
    if (process.platform !== "darwin") return true;
    return checkAndGuideMacAccessibilityPermission({
        platform: process.platform,
        isTrustedAccessibility: (prompt) =>
            systemPreferences.isTrustedAccessibilityClient(prompt),
        showGuideDialog: async () => {
            const res = await dialog.showMessageBox({
                type: "warning",
                title: t("需要辅助功能权限"),
                message: t("需要辅助功能权限才能模拟复制选区文字"),
                detail: t(
                    "请在“系统设置 → 隐私与安全性 → 辅助功能”中勾选 ScreenX，授权后即可使用划词取词。",
                ),
                buttons: [t("打开系统设置"), t("取消")],
                defaultId: 0,
                cancelId: 1,
            });
            return res.response === 0;
        },
        openSystemSettings: (targetUrl) => shell.openExternal(targetUrl),
    });
}

function snapshotMacClipboard() {
    const formats = clipboard.availableFormats();
    const text = clipboard.readText();
    const html = clipboard.readHTML();
    const rtf = clipboard.readRTF();
    const image = clipboard.readImage();
    const hasImage = !image.isEmpty();
    return {
        hadContent:
            formats.length > 0 ||
            Boolean(text) ||
            Boolean(html) ||
            Boolean(rtf) ||
            hasImage,
        text,
        html,
        rtf,
        image: hasImage ? image : undefined,
    };
}

function restoreMacClipboard(
    snap: ReturnType<typeof snapshotMacClipboard>,
): void {
    if (!snap.hadContent) {
        clipboard.clear();
        return;
    }
    const data: Electron.Data = {};
    if (snap.text) data.text = snap.text;
    if (snap.html) data.html = snap.html;
    if (snap.rtf) data.rtf = snap.rtf;
    if (snap.image) data.image = snap.image;
    if (Object.keys(data).length > 0) {
        clipboard.write(data);
    }
}

/**
 * 复制选区，存在变化，回调
 */
async function copyText(callback: (t: string) => void) {
    if (process.platform === "darwin") {
        const trusted = await ensureMacAccessibilityPermission();
        if (!trusted) {
            return;
        }
        const snap = snapshotMacClipboard();
        clipboard.clear();
        await sleep(60);
        await new Promise<void>((resolve) => {
            execFile(
                "/usr/bin/osascript",
                [
                    "-e",
                    'tell application "System Events" to key code 8 using command down',
                ],
                { timeout: 1500 },
                () => resolve(),
            );
        });
        let selected = "";
        for (let attempt = 0; attempt < 10; attempt++) {
            await sleep(30);
            selected = clipboard.readText();
            if (selected) break;
        }
        let v = selected;
        for (const i of store.get("主搜索功能.自动搜索排除")) {
            if (selected.match(i)) {
                v = "";
                break;
            }
        }
        restoreMacClipboard(snap);
        callback(v);
        return;
    }
    const oClipboard = clipboard.readText();
    if (process.platform === "win32") {
        exec(`"${join(runPath, "lib/copy.exe")}"`);
    } else if (process.platform === "linux") {
        // @ts-ignore
        exec(store.get("主搜索功能.linux_copy") || "xdotool key ctrl+c");
    }
    setTimeout(() => {
        const t = clipboard.readText();
        let v = "";
        if (oClipboard !== t) v = t;
        for (const i of store.get("主搜索功能.自动搜索排除")) {
            if (t.match(i)) {
                v = "";
                break;
            }
        }
        callback(v);
        clipboard.writeText(oClipboard);
    }, 300);
}

/** 自动判断选中搜索还是截屏搜索 (空剪贴板安全返回，不触发截屏) */
function autoOpen() {
    copyText((text) => {
        if (text) {
            createMainWindow({ type: "text", content: text });
        } else {
            console.log(
                "[AUTO_OPEN] clipboard empty, skip screenshot fallback",
            );
            if (Notification.isSupported()) {
                new Notification({
                    title: app.name,
                    body: `${t("剪贴板")}: ${t("未找到内容") || "未检测到内容"}`,
                    icon: join(runPath, "assets/logo/64x64.png"),
                }).show();
            }
        }
    });
}

/** 选区搜索 */
function openSelection() {
    copyText((t) => {
        if (t) createMainWindow({ type: "text", content: t });
    });
}

/** 剪贴板搜索 */
function openClipBoard() {
    const t = clipboard.readText(
        process.platform === "linux" && store.get("主搜索功能.剪贴板选区搜索")
            ? "selection"
            : "clipboard",
    );
    createMainWindow({ type: "text", content: t });
}

// cli参数重复启动;
const isFirstInstance = app.requestSingleInstanceLock();
if (!isFirstInstance) {
    app.quit();
} else {
    app.on("second-instance", (_event, commanLine, _workingDirectory) => {
        argRun(commanLine);
    });
}

function sleep(time: number) {
    if (!time) return;
    return new Promise((rj: (v: boolean) => void) => {
        setTimeout(() => {
            rj(true);
        }, time);
    });
}

/**
 * 根据命令运行
 * @param {string[]} c 命令
 */
async function argRun(c: string[], first?: boolean) {
    const argv = minimist(c.slice(1));

    const ocrE = store
        .get("离线OCR")
        .map((i) => `${i.id}(${i.name})`)
        .concat(["baidu", "youdao"]);
    const searchE = ["baidu, yandex, google"];

    function getEngine(e: string, list: string[], df: string) {
        if (!list.includes(e)) {
            console.log(`${e} ∉ ${list.join(", ")}`);
        }
        return e || df;
    }

    if (argv.dev) {
        dev = true;
    }

    if (argv.v || argv.version) {
        console.log(app.getVersion());
        if (first) app.exit();
    }
    if (argv.h || argv.help) {
        const list: (string | [string | [string, string], number, string])[] = [
            [["v", "version"], 0, app.getVersion()],
            [["h", "help"], 0, t("帮助")],
            ["config", 0, t("打开配置")],
            ["userData", 0, t("用户数据路径")],
            "",
            [["i", "input"], 0, t("输入图片，如果空，则截屏")],
            ["delay", 0, t("延时截屏")],
            "",
            `[${t("动作")}] [i] [more]`,
            t("动作"),
            ["c", 0, t("截屏")],
            [["s", "save"], 0, t("保存到路径或剪贴板")],
            [["p", "path"], 1, t("保存的路径")],
            ["n", 1, t("连拍数")],
            ["dt", 1, t("连拍间隔（ms）")],
            ["clipborad", 1, t("保存到剪贴板")],
            [["o", "ocr"], 0, t("文字识别")],
            ["engine", 1, ocrE.join(", ")],
            ["[mode]", 1, ""],
            [["d", "ding"], 0, t("贴图")],
            [["t", "text"], 0, t("主页面打开文字")],
            ["[mode]", 1, ""],
            ["setting", 0, t("设置")],
            "",
            t("文字处理模式，不设置则自动判断"),
            ["trans", 0, t("翻译")],
            ["search", 0, t("搜索")],
        ];
        function add(t: string) {
            return t.length === 1 ? `-${t}` : t.startsWith("[") ? t : `--${t}`;
        }
        const list1: (string | [string, string])[] = list.map((i) => {
            if (typeof i === "string") {
                return i;
            }
            const t =
                typeof i[0] === "string"
                    ? add(i[0])
                    : i[0].map((x) => add(x)).join(",");
            return [`${" ".repeat(i[1] * 2)}${t}`, i[2]];
        });
        const maxWidth =
            Math.max(
                ...list1
                    .filter((i) => typeof i !== "string")
                    .map((i) => i[0].length),
            ) + 8;
        console.log(
            list1
                .map((i) => {
                    if (typeof i === "string") return i;
                    return `${i[0]}${" ".repeat(maxWidth - i[0].length)}${i[1]}`;
                })
                .join("\n"),
        );
        if (first) app.exit();
    }
    if (argv.config) {
        shell.openExternal(join(app.getPath("userData"), "config.json"));
        if (first) app.exit();
    }

    const path = argv.i || argv.input;
    async function getImg() {
        let img: NativeImage | undefined = undefined;
        if (!path) {
            if (
                process.platform === "darwin" &&
                !(await ensureMacScreenCapturePermission())
            ) {
                return undefined;
            }
            const screenShots = initScreenShots(...screenShotArgs);
            await sleep(argv.delay || 0);
            img = (
                await (await screenShots()).screen[0].capture()
            ).toNativeImage();
        } else {
            img = nativeImage.createFromBuffer(readFileSync(path));
        }
        return img;
    }
    const textMode: setting["主页面"]["模式"] = argv.trans
        ? "translate"
        : argv.search
          ? "search"
          : "auto";
    const e = argv.engine;
    if (argv.s || argv.save) {
        const n = argv.n as number;
        const dt = (argv.dt as number) || 100;

        const savePath = argv.p || argv.path;
        const sp =
            typeof savePath !== "string"
                ? checkFile(
                      join(
                          store.get("快速截屏.路径") ||
                              store.get("保存.保存路径.图片"),
                          getFileName(),
                      ),
                  )
                : statSync(savePath).isDirectory()
                  ? checkFile(join(savePath, getFileName()))
                  : savePath;

        if (n) {
            if (!sp) return;
            try {
                mkdirSync(sp, { recursive: true });
            } catch (error) {}
            const screenShots = initScreenShots(...screenShotArgs);
            for (let i = 0; i < n; i++) {
                setTimeout(async () => {
                    const image = (
                        await (await screenShots()).screen[0].capture()
                    ).toNativeImage();
                    const buffer = image.toPNG();
                    const filePath = join(sp, `${i}.png`);
                    writeFile(filePath, buffer, () => {});
                }, dt * n);
            }
        } else {
            const img = await getImg();
            if (!img) return;
            if (argv.clipboard) {
                clipboard.writeImage(img);
            } else {
                writeFileSync(`${sp}.png`, img.toPNG());
            }
        }
    } else if (argv.o || argv.ocr) {
        const img = await getImg();
        if (!img) return;
        createMainWindow({
            type: "ocr",
            content: img.toDataURL(),
            arg0: getEngine(e, ocrE, store.get("OCR.类型")),
            mode: textMode,
        });
    } else if (argv.d || argv.ding) {
        const img = await getImg();
        if (!img) return;
        ding(img);
    } else if (argv.t || argv.text) {
        createMainWindow({
            type: "text",
            content: argv.t || argv.text,
            mode: textMode,
        });
    } else if (argv.c) {
        showPhoto();
    } else if (argv.setting) {
        createSettingWindow();
    } else {
        const path = argv._.find((i) => i.match(/(\.png)|(\.jpg)|(\.svg)$/i));
        if (path) showPhoto(path);
    }
}

function rmR(dir_path: string) {
    try {
        rmSync(dir_path, { recursive: true });
    } catch (error) {}
}

// 快捷键
const 快捷键函数: Record<keyof setting["快捷键"], () => void> = {
    自动识别: autoOpen,
    截屏搜索: showPhoto,
    选中搜索: openSelection,
    剪贴板搜索: openClipBoard,
    快速截屏: quickClip,
    连拍: async () => {
        lianPai();
    },
    结束广截屏: () => {
        mainSend(
            clipWindowState.getWindow()?.webContents,
            "clip_stop_long",
            [],
        );
    },
    剪贴板贴图: () => dingFromClipBoard(),
    主页面: () => createMainWindow({ type: "text", content: "" }),
};

let contextMenu: Electron.Menu | null = null;
let tray: Tray | null = null;
let trayBalloonAction: (() => void) | null = null;

const shortcutRegistry = createShortcutRegistry({
    register: (accelerator, callback) =>
        globalShortcut.register(accelerator, callback),
    unregister: (accelerator) => globalShortcut.unregister(accelerator),
    isRegistered: (accelerator) => globalShortcut.isRegistered(accelerator),
});

function updateTrayShortcutTooltip() {
    if (!tray || tray.isDestroyed()) return;
    const failed = shortcutRegistry.getFailedStatuses();
    if (failed.length > 0) {
        const failedSummary = failed
            .map((entry) => `${entry.name}(${entry.key})`)
            .join(", ");
        tray.setToolTip(
            `${app.getName()} - ${t("快捷键注册失败")}: ${failedSummary}`,
        );
    } else {
        tray.setToolTip(app.getName());
    }
}

function broadcastShortcutStatuses() {
    const statuses = shortcutRegistry.getAllStatuses();
    if (settingWindow && !settingWindow.isDestroyed()) {
        mainSend(settingWindow.webContents, "shortcutStatusUpdated", [
            statuses,
        ]);
    }
    for (const entry of Object.values(mainWindowL)) {
        if (entry?.win && !entry.win.isDestroyed()) {
            mainSend(entry.win.webContents, "shortcutStatusUpdated", [
                statuses,
            ]);
        }
    }
    updateTrayShortcutTooltip();
}

function notifyShortcutFailureVisible(failedKeys: string[]) {
    const uniqueFailed = Array.from(new Set(failedKeys.filter(Boolean)));
    if (uniqueFailed.length === 0) return;
    const title = `${app.name} ${t("快捷键注册失败")}`;
    const body = t("以下快捷键可能被占用或无效：$1").replace(
        "$1",
        uniqueFailed.join(", "),
    );
    if (process.platform === "win32" && tray && !tray.isDestroyed()) {
        trayBalloonAction = () => {
            createSettingWindow("shortcuts");
        };
        try {
            tray.displayBalloon({
                iconType: "warning",
                title,
                content: `${body}\n${t("点击打开快捷键设置")}`,
            });
            return;
        } catch (err) {
            console.warn("[TRAY_BALLOON_WARN]", err);
        }
    }
    if (Notification.isSupported()) {
        const notification = new Notification({
            title,
            body,
            icon: join(runPath, "assets/logo/64x64.png"),
        });
        notification.on("click", () => {
            createSettingWindow("shortcuts");
        });
        notification.show();
    }
}
const trayIcons: Record<string, NativeImage> = {
    macTem: (() => {
        const icon = nativeImage.createFromPath(
            join(runPath, "assets/logo/bw/macIconTemplate.png"),
        );
        if (process.platform === "darwin") {
            icon.setTemplateImage(true);
        }
        return icon;
    })(),
    color: nativeImage.createFromPath(join(runPath, "assets/logo/32x32.png")),
    white: nativeImage.createFromPath(
        join(runPath, "assets/logo/bw/32x32_white.png"),
    ),
    black: nativeImage.createFromPath(
        join(runPath, "assets/logo/bw/32x32_black.png"),
    ),
};

app.commandLine.appendSwitch(
    "enable-experimental-web-platform-features",
    "enable",
);

function handleError(e: string) {
    if (app.isReady()) {
        const id = dialog.showMessageBoxSync({
            type: "error",
            title: t("错误"),
            message: e,
            buttons: [t("反馈"), t("复制")],
        });
        if (id === 0) {
            shell.openExternal(feedbackUrl({ title: "主进程错误", main: e }));
        }
        if (id === 1) {
            clipboard.writeText(e);
        }
    } else {
        dialog.showErrorBox(t("错误"), e);
    }
}

process.on("uncaughtException", (e) => {
    saveLogger.error("main_uncaught_exception", e);
    handleError(`${e.stack ?? e.name}`);
});

process.on("unhandledRejection", (e) => {
    saveLogger.error("main_unhandled_rejection", e);
    handleError(String(e));
});

app.whenReady().then(() => {
    console.log(`[MAIN_PROCESS_PID] ${process.pid} ppid=${process.ppid}`);
    console.log(`Screenshot ${app.getVersion()} 启动`);

    crashReporter.start({ uploadToServer: false });

    store.setDefaultData(defaultSetting);

    saveLogger.info("app_ready", {
        platform: process.platform,
        arch: process.arch,
        appVersion: app.getVersion(),
        electronVersion: process.versions.electron,
        userDataMode: resolvedUserData.mode,
        isPortable: resolvedUserData.isPortable,
        userDataDir: app.getPath("userData"),
        logFilePath: saveLogger.getLogFilePath(),
        keepClipConfig: store.get("保留截屏窗口"),
        shouldKeepClip: shouldKeepClip(),
        quickSave: Boolean(store.get("保存.快速保存")),
        defaultFormat: store.get("保存.默认格式"),
        configuredSaveDir: store.get("保存.保存路径.图片"),
        picturesDir: getPicturesDirSafe(),
        copyOnSave: Boolean(store.get("保存.保存并复制")),
    });

    if (store.get("首次运行") === undefined) {
        store.set("首次运行", false);
    }
    fixSettingTree();

    // 初始化语言
    lan(store.get("语言.语言") || "");

    argRun(process.argv, true);

    if (store.get("托盘") !== "无") {
        // 托盘
        tray = new Tray(
            process.platform === "darwin"
                ? trayIcons.macTem
                : join(runPath, "assets/logo/32x32.png"),
        );
        console.log("[TRAY_CREATE]");

        function update() {
            tray?.setContextMenu(contextMenu);
        }

        contextMenu = Menu.buildFromTemplate([
            {
                label: `${t("自动识别")}`,
                ...(isMac && store.get("快捷键.自动识别.key")
                    ? { accelerator: store.get("快捷键.自动识别.key") }
                    : {}),
                click: () => {
                    autoOpen();
                },
            },
            {
                label: t("截屏搜索"),
                ...(isMac && store.get("快捷键.截屏搜索.key")
                    ? { accelerator: store.get("快捷键.截屏搜索.key") }
                    : {}),
                click: () => {
                    setTimeout(() => {
                        showPhoto();
                    }, store.get("主搜索功能.截屏搜索延迟"));
                },
            },
            ...(isMac
                ? [
                      {
                          label: t("长截图"),
                          ...(store.get("全局工具快捷键.long")
                              ? {
                                    accelerator: store.get(
                                        "全局工具快捷键.long",
                                    ),
                                }
                              : {}),
                          click: () => {
                              startLongScreenshot();
                          },
                      },
                  ]
                : []),
            {
                label: t("选中搜索"),
                click: () => {
                    openSelection();
                },
            },
            {
                label: t("剪贴板搜索"),
                click: () => {
                    openClipBoard();
                },
            },
            {
                type: "separator",
            },
            {
                label: t("文字识别（OCR）"),
                click: () => {
                    setTimeout(() => {
                        sendCaptureEvent(undefined, "ocr");
                    }, store.get("主搜索功能.截屏搜索延迟"));
                },
            },
            {
                label: t("剪贴板贴图"),
                ...(isMac && store.get("快捷键.剪贴板贴图.key")
                    ? { accelerator: store.get("快捷键.剪贴板贴图.key") }
                    : {}),
                click: () => {
                    dingFromClipBoard();
                },
            },
            {
                type: "separator",
            },
            {
                label: t("从剪贴板贴图"),
                click: () => {
                    dingFromClipBoard();
                },
            },
            {
                type: "separator",
            },
            {
                label: t("主页面模式"),
                type: "submenu",
                submenu: [
                    {
                        label: t("自动"),
                        type: "radio",
                        checked: store.get("主页面.模式") === "auto",
                        click: () => {
                            store.set("主页面.模式", "auto");
                            update();
                        },
                    },
                    {
                        label: t("搜索"),
                        type: "radio",
                        checked: store.get("主页面.模式") === "search",
                        click: () => {
                            store.set("主页面.模式", "search");
                            update();
                        },
                    },
                    {
                        label: t("翻译"),
                        type: "radio",
                        checked: store.get("主页面.模式") === "translate",
                        click: () => {
                            store.set("主页面.模式", "translate");
                            update();
                        },
                    },
                ],
            },
            {
                label: t("复用主页面"),
                toolTip: t("可加快OCR加载"),
                type: "checkbox",
                checked: store.get("主页面.复用"),
                click: (i) => {
                    store.set("主页面.复用", i.checked);
                    update();
                },
            },
            { type: "separator" },
            {
                label: t("主页面"),
                click: () => {
                    createMainWindow({ type: "text", content: "" });
                },
            },
            ...(isMac
                ? [
                      {
                          label: t("偏好设置…"),
                          accelerator: "Command+,",
                          click: () => {
                              createSettingWindow();
                          },
                      },
                      {
                          label: t("快捷键…"),
                          click: () => {
                              createSettingWindow("shortcuts");
                          },
                      },
                  ]
                : [
                      {
                          label: t("设置"),
                          click: () => {
                              createSettingWindow();
                          },
                      },
                  ]),
            {
                label: t("教程帮助"),
                click: () => {
                    createHelpWindow();
                },
            },
            {
                label: t("打开日志目录"),
                click: () => {
                    openLogsDirectory();
                },
            },
            {
                type: "separator",
            },
            ...(dev
                ? [
                      {
                          label: t("退出开发者模式"),
                          click: () => {
                              store.set("dev", false);
                              app.relaunch();
                              app.exit(0);
                          },
                      },
                  ]
                : []),
            {
                label: t("检查更新"),
                click: async () => {
                    checkUpdate(true);
                },
            },
            {
                label: t("反馈"),
                click: (_i, win) => {
                    shell.openExternal(
                        feedbackUrl({
                            title: `[${win?.getTitle()?.replace("Screenshot - ", "") ?? "……界面"}] 存在……问题`,
                        }),
                    );
                },
            },
            {
                label: t("重启"),
                click: () => {
                    app.relaunch();
                    app.exit(0);
                },
            },
            {
                label: t("退出"),
                click: () => {
                    app.quit();
                },
            },
        ]);
        tray?.setToolTip(app.getName());
        tray?.on("click", () => {
            console.log("[TRAY_CLICK]");
            toggleMainWindowFromTray();
        });
        tray?.on("right-click", () => {
            if (contextMenu) tray?.popUpContextMenu(contextMenu);
        });
        tray?.on("balloon-click", () => {
            trayBalloonAction?.();
        });
        if (contextMenu) tray?.setContextMenu(contextMenu);
    }

    // 启动时提示
    if (store.get("启动提示"))
        new Notification({
            title: app.name,
            body: `${app.name} ${t("已经在后台启动")}`,
            icon: join(runPath, "assets/logo/64x64.png"),
        }).show();

    console.log(`[SHORTCUT_REGISTER_PID] ${process.pid}`);
    const 快捷键 = store.get("快捷键");
    console.log("【快捷键配置】:", JSON.stringify(快捷键));
    for (const [k, m] of typedEntries(快捷键)) {
        const keyStr = m.key || "";
        const entry = shortcutRegistry.registerInitial(
            "快捷键",
            k,
            keyStr,
            () => {
                const nowIso = new Date().toISOString();
                if (keyStr.toLowerCase() === "alt+c" || k === "截屏搜索") {
                    console.log(`[REAL_ALT_C_KEYDOWN] ${nowIso}`);
                    console.log(
                        "[ALT_C_TO_SCREENSHOT] Calling startScreenshot from Alt+C",
                    );
                    try {
                        startScreenshot(undefined, "global-shortcut");
                    } catch (error) {
                        console.error("[REAL_ALT_C_EXCEPTION]", error);
                    }
                } else {
                    console.log(
                        `[GLOBAL_SHORTCUT_TRIGGER] key=${keyStr} action=${k}`,
                    );
                    快捷键函数[k]();
                }
            },
        );
        if (keyStr) {
            const ok = entry.status === "registered";
            console.log(
                `[SHORTCUT_REGISTER_RESULT] ${k}: ${keyStr} -> ok=${ok}`,
            );
            if (keyStr.toLowerCase() === "alt+c") {
                console.log(
                    "[SHORTCUT_IS_REGISTERED] Alt+C =",
                    globalShortcut.isRegistered("Alt+C"),
                );
            }
        }
    }

    const 工具快捷键 = store.get("全局工具快捷键");
    console.log("【全局工具快捷键配置】:", JSON.stringify(工具快捷键));
    for (const [k, m] of typedEntries(工具快捷键)) {
        const keyStr = m || "";
        const entry = shortcutRegistry.registerInitial(
            "全局工具快捷键",
            k,
            keyStr,
            () => {
                console.log(`【触发全局工具快捷键】: ${k} (${keyStr})`);
                if (isMac && k === "long") {
                    startLongScreenshot("global-shortcut");
                } else {
                    sendCaptureEvent(undefined, k as 功能);
                }
            },
        );
        if (keyStr) {
            const ok = entry.status === "registered";
            console.log(
                `【注册全局工具快捷键】 ${k}: ${keyStr} -> 结果: ${ok}`,
            );
        }
    }

    updateTrayShortcutTooltip();
    const failedStartupEntries = shortcutRegistry.getFailedStatuses();
    if (failedStartupEntries.length > 0) {
        notifyShortcutFailureVisible(
            failedStartupEntries.map((entry) => entry.key),
        );
    }

    // tmp目录
    if (!existsSync(tmpDir)) mkdir(tmpDir, () => {});
    if (shouldKeepClip()) {
        clipWindowState.initWindow();
    } else {
        new BrowserWindow({ show: false });
    }

    nativeTheme.themeSource = store.get("全局.深色模式");

    if (process.platform === "darwin" && !app.isPackaged) {
        try {
            app.dock?.setIcon(join(runPath, "assets/logo/512x512.png"));
        } catch {}
    }

    // 菜单栏设置
    setMenu();

    setTray();

    // 恢复原版行为：启动仅驻留托盘，不强制弹出主窗口
    // createMainWindow({ type: "text", content: "" });
});

app.on("activate", () => {
    if (process.platform === "darwin") {
        toggleMainWindowFromTray();
    }
});

app.on("window-all-closed", () => {
    if (process.platform === "darwin") {
        return;
    }
});

function setTray() {
    if (!tray) return;
    const i = store.get("托盘");
    if (i === "彩色") {
        tray.setImage(trayIcons.color);
    }
    if (i === "白") {
        tray.setImage(trayIcons.white);
    }
    if (i === "黑") {
        tray.setImage(trayIcons.black);
    }
    if (i === "跟随系统" || i === "跟随系统反") {
        if (isMac) {
            tray.setImage(trayIcons.macTem);
            return;
        }
    }
    if (i === "跟随系统") {
        if (nativeTheme.shouldUseDarkColors) {
            tray.setImage(trayIcons.black);
        } else {
            tray.setImage(trayIcons.white);
        }
    }
    if (i === "跟随系统反") {
        if (nativeTheme.shouldUseDarkColors) {
            tray.setImage(trayIcons.white);
        } else {
            tray.setImage(trayIcons.black);
        }
    }
}

const isMac = process.platform === "darwin";

function setMenu() {
    const menuTemplate = [
        ...(isMac
            ? [
                  {
                      label: app.name,
                      submenu: [
                          { label: `${t("关于")} ${app.name}`, role: "about" },
                          { type: "separator" },
                          {
                              label: t("设置"),
                              click: () => {
                                  createSettingWindow();
                              },
                              accelerator: "CmdOrCtrl+,",
                          },
                          { type: "separator" },
                          { label: t("服务"), role: "services" },
                          { type: "separator" },
                          { label: `${t("隐藏")} ${app.name}`, role: "hide" },
                          { label: t("隐藏其他"), role: "hideOthers" },
                          { label: t("全部显示"), role: "unhide" },
                          { type: "separator" },
                          { label: `退出 ${app.name}`, role: "quit" },
                      ],
                  },
              ]
            : []),
        {
            label: t("文件"),
            submenu: [
                {
                    label: t("设置"),
                    click: () => {
                        createSettingWindow();
                    },
                    accelerator: "CmdOrCtrl+,",
                },
                {
                    id: "close",
                    label: t("关闭"),
                    role: "close",
                    accelerator: "CmdOrCtrl+W",
                },
            ],
        },
        {
            label: t("视图"),
            submenu: [
                { label: t("重新加载"), role: "reload" },
                { label: t("强制重载"), role: "forceReload" },
                { label: t("开发者工具"), role: "toggleDevTools" },
                { type: "separator" },
                { label: t("实际大小"), role: "resetZoom", accelerator: "" },
                { label: t("放大"), role: "zoomIn" },
                { label: t("缩小"), role: "zoomOut" },
                { type: "separator" },
                { label: t("全屏"), role: "togglefullscreen" },
            ],
        },
        {
            label: t("窗口"),
            submenu: [
                { label: t("最小化"), role: "minimize" },
                { label: t("关闭"), role: "close" },
                ...(isMac
                    ? [
                          { type: "separator" },
                          { label: t("置于最前面"), role: "front" },
                          { type: "separator" },
                          { label: t("窗口"), role: "window" },
                      ]
                    : []),
            ],
        },
        {
            label: t("帮助"),
            role: "help",
            submenu: [
                {
                    label: t("教程帮助"),
                    click: () => {
                        createHelpWindow();
                    },
                },
            ],
        },
    ] as Electron.MenuItemConstructorOptions[];
    const menu = Menu.buildFromTemplate(menuTemplate);
    Menu.setApplicationMenu(menu);
}

app.on("will-quit", () => {
    clipEscapeController.deactivate();
    globalShortcut.unregisterAll();
    rmR(tmpDir);
});

function feedbackUrl(op?: {
    title?: string;
    main?: string;
    steps?: string;
    expected?: string;
    more?: string;
}) {
    const url = new URL(
        "https://github.com/Jacob-scy/ScreenX/issues/new?assignees=&labels=bug&projects=&template=bug_report.yaml",
    );
    url.searchParams.append("title", op?.title || "...存在...的错误");
    url.searchParams.append("main", op?.main || "");
    url.searchParams.append("steps", op?.steps || "");
    url.searchParams.append("expected", op?.expected || "");
    url.searchParams.append("more", op?.more || "");
    url.searchParams.append("v", app.getVersion());
    url.searchParams.append(
        "os",
        `${process.platform} ${release()} (${process.arch})`,
    );
    return url.toString();
}

function feedbackUrl2(op?: {
    title?: string;
    main?: string;
}) {
    const url = new URL(
        "https://github.com/Jacob-scy/ScreenX/issues/new?template=feature_request.yaml&labels=新需求",
    );
    if (op?.title) url.searchParams.append("title", op.title);
    url.searchParams.append("main", op?.main || "");
    url.searchParams.append("v", app.getVersion());
    url.searchParams.append(
        "os",
        `${process.platform} ${release()} (${process.arch})`,
    );
    return url.toString();
}

const theIcon =
    process.platform === "win32"
        ? join(runPath, "assets/logo/icon.ico")
        : join(runPath, "assets/logo/1024x1024.png");

const baseWinConfig: () => Electron.BrowserWindowConstructorOptions = () => {
    const bg = nativeTheme.shouldUseDarkColors
        ? store.get("全局.主题.dark.bg")
        : store.get("全局.主题.light.bg");
    return {
        icon: theIcon,
        autoHideMenuBar: true,
        backgroundColor: bg,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            sandbox: false,
        },
    };
};

mainOn("dialogMessage", ([arg0]) => {
    const id = dialog.showMessageBoxSync(arg0);
    return id;
});

function pushLog(op: (typeof logs)[0]) {
    if (logs.length > 50) {
        logs.shift();
    }
    logs.push(op);
}

// 截屏窗口
const clipWindowState = createClipWindowState({
    createWindow: createClipWindow,
    timeoutMs: 1200,
    onFinishLoad: (_clipWindow) => {
        console.log(
            `[CLIP_WINDOW_LOAD] did-finish-load SUCCESS url=${_clipWindow.webContents.getURL()} isLoading=${_clipWindow.webContents.isLoading()} webContentsId=${_clipWindow.webContents.id} windowId=${_clipWindow.id}`,
        );
    },
});
const clipEscapeController = createClipEscapeController({
    registerGlobalEscape: (handler) =>
        globalShortcut.register("Escape", handler),
    unregisterGlobalEscape: () => {
        globalShortcut.unregister("Escape");
    },
    onEscapeClose: () => {
        console.log("[CLIP_GLOBAL_ESCAPE] Closing unfocused capture overlay");
        exitFullScreen();
    },
});
const getClipWin = () => clipWindowState.getReadyWindow();
/** 初始化截屏后台窗口 */
function createClipWindow() {
    const primaryDisplay = screen.getPrimaryDisplay();
    const initialSize = isMac
        ? primaryDisplay.bounds
        : primaryDisplay.workAreaSize;
    const _clipWindow = new BrowserWindow({
        icon: theIcon,
        ...(isMac
            ? { x: primaryDisplay.bounds.x, y: primaryDisplay.bounds.y }
            : {}),
        width: initialSize.width,
        height: initialSize.height,
        show: false,
        alwaysOnTop: true,
        transparent: true,
        frame: false,
        resizable: isMac,
        fullscreenable: false,
        skipTaskbar: true,
        autoHideMenuBar: true,
        movable: false,
        enableLargerThanScreen: true,
        hasShadow: false,
        ...(isMac ? { acceptFirstMouse: true } : {}),
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false,
            zoomFactor: isMac ? 1.0 : store.get("全局.缩放") || 1.0,
        },
    });
    if (isMac) {
        _clipWindow.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
        });
    }

    if (isMac) {
        _clipWindow.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
        });
    }
    _clipWindow.setAlwaysOnTop(true, "screen-saver");

    rendererPath(_clipWindow, "capture.html");

    // 覆盖层窗口绝对不能打开 DevTools，否则会破坏透明通道并弹出开发者工具窗口
    // if (dev) _clipWindow.webContents.openDevTools();

    _clipWindow.webContents.on(
        "did-fail-load",
        (_e, errorCode, errorDescription, validatedURL) => {
            console.error(
                `[CREATE_CLIP_WINDOW] did-fail-load: code=${errorCode}, desc=${errorDescription}, url=${validatedURL}`,
            );
        },
    );

    _clipWindow.webContents.on("render-process-gone", (_e, d) => {
        console.log(d);
        const id = dialog.showMessageBoxSync({
            message: t("截屏程序崩溃，是否重启？"),
            buttons: [t("重启"), t("退出应用")],
            defaultId: 0,
            cancelId: 1,
            detail: JSON.stringify(d),
        });
        if (id === 0) exitFullScreen();
        if (id === 1) app.exit();
    });
    _clipWindow.webContents.on("console-message", (d) => {
        console.log(`[CLIP_RENDERER][${d.level}] ${d.message}`);
        if (d.level !== "debug")
            pushLog({
                from: "screenShot",
                lineCount: d.lineNumber,
                type: d.level,
                message: d.message,
            });
    });
    return _clipWindow;
}

let macLongScreenshotRunning = false;
mainOn("mac_long_state", ([running]) => {
    if (isMac) {
        macLongScreenshotRunning = Boolean(running);
    }
});

mainOn("clip_show", async () => {
    console.log(
        "[MAIN] Received clip_show message from renderer, executing fullScreen()",
    );
    saveLogger.info("main_clip_show_recv");
    await fullScreen();
    saveLogger.info("main_clip_show_done");
});
mainOn("clip_switch_screen", async ([displayId]) => {
    if (process.platform !== "darwin") return;
    const targetDisplay = screen
        .getAllDisplays()
        .find((d) => d.id === displayId);
    if (!targetDisplay) return;
    const win = await getClipWin();
    win.setBounds(targetDisplay.bounds);
    win.setAlwaysOnTop(true, "screen-saver");
});
mainOn("clip_close", () => {
    saveLogger.info("main_clip_close_recv", {
        shouldKeepClip: shouldKeepClip(),
    });
    exitFullScreen();
});
mainOn("clip_ocr", ([img, type]) => {
    if (isMac) macPendingCaptureEndReason = "ocr";
    createMainWindow({ type: "ocr", content: img, arg0: type });
});
mainOn("clip_hide", async () => {
    saveLogger.info("main_clip_hide_recv");
    hideClip();
    saveLogger.info("main_clip_hide_done");
});
mainOn("clip_save", async ([rawType]) => {
    try {
        const type = normalizeSaveFormat(rawType);
        const configuredDir = store.get("保存.保存路径.图片");
        const picturesDir = getPicturesDirSafe();
        const initialDir = resolveDialogInitialDir(
            configuredDir,
            picturesDir,
            undefined,
            homedir(),
        );
        const defaultPath = initialDir
            ? join(initialDir, `${getFileName()}.${type}`)
            : `${getFileName()}.${type}`;
        const clipWin = clipWindowState.getWindow();
        saveLogger.info("main_clip_save_enter", {
            rawType,
            normalizedType: type,
            configuredDir,
            picturesDir,
            initialDir,
            defaultPath,
            quickSave: Boolean(store.get("保存.快速保存")),
            clipWinVisible: Boolean(
                clipWin && !clipWin.isDestroyed() && clipWin.isVisible(),
            ),
            platform: process.platform,
        });
        const filters = buildSaveDialogFilters(type);
        const x = await runWithSaveDialogOwner(
            async (ownerWin) => {
                saveLogger.info("main_clip_save_dialog_open", {
                    defaultPath,
                    filterCount: filters.length,
                    primaryFilter: filters[0]?.name || "",
                    hasOwnerWindow: Boolean(ownerWin),
                    ownerWindowId: ownerWin?.id ?? null,
                });
                const dialogOptions: Electron.SaveDialogOptions = {
                    title: t("选择要保存的位置"),
                    defaultPath,
                    filters,
                };
                return ownerWin
                    ? await dialog.showSaveDialog(ownerWin, dialogOptions)
                    : await dialog.showSaveDialog(dialogOptions);
            },
            () => {
                if (process.platform === "win32") {
                    saveLogger.info("main_clip_save_hide_clip_after_owner");
                    hideClip();
                }
            },
        );
        saveLogger.info("main_clip_save_dialog_return", {
            canceled: Boolean(x.canceled),
            hasFilePath: Boolean(x.filePath),
            filePath: x.filePath || "",
        });
        if (x.canceled || !x.filePath) {
            return "";
        }
        return x.filePath;
    } catch (error) {
        console.error("[CLIP_SAVE_DIALOG_ERROR]", error);
        saveLogger.error("main_clip_save_dialog_throw", error, {
            rawType,
        });
        return "";
    }
});
mainOn("clip_ding", ([img, type, rect]) => {
    createDingWindow(rect.x, rect.y, rect.w, rect.h, img, type);
});
mainOn("getMousePos", (_, e) => {
    const w = BrowserWindow.fromWebContents(e.sender)?.getBounds();
    const p = screen.getCursorScreenPoint();
    return {
        po: { x: p.x - (w?.x || 0), y: p.y - (w?.y || 0) },
        ab: p,
    };
});
mainOn("trigger_screenshot", () => {
    console.log(
        "[MAIN_SCREENSHOT_IPC] Received trigger_screenshot from renderer",
    );
    startScreenshot(undefined, "button");
});
mainOn("trigger_long_screenshot", () => {
    console.log(
        "[BUTTON_SCREENSHOT_CLICK] trigger_long_screenshot IPC received in main process",
    );
    startLongScreenshot("button");
});
mainOn("isMacAccessibilityTrusted", () => {
    if (process.platform !== "darwin") return true;
    return systemPreferences.isTrustedAccessibilityClient(false);
});

let nativeCaptureInProgress = false;

function notifyScreenshotError() {
    new Notification({
        title: `${app.name} ${t("截屏失败")}`,
        body: t("无法获取屏幕画面，请重试"),
        icon: join(runPath, "assets/logo/64x64.png"),
    }).show();
}

async function captureDesktopPhysicalBuffer(): Promise<Buffer | "busy" | null> {
    if (process.platform !== "win32") return null;
    if (nativeCaptureInProgress) {
        console.warn("[NATIVE_CAPTURE_IGNORED] reason=in-progress");
        return "busy";
    }
    nativeCaptureInProgress = true;
    console.log("[NATIVE_CAPTURE_START]");
    const fs = require("node:fs");
    const path = require("node:path");
    const cp = require("node:child_process");
    const os = require("node:os");

    const candidates = [
        path.join(process.cwd(), "resources", "bin", "wincapture.exe"),
        path.join(__dirname, "..", "..", "resources", "bin", "wincapture.exe"),
        path.join(
            __dirname,
            "..",
            "..",
            "..",
            "resources",
            "bin",
            "wincapture.exe",
        ),
    ];
    const exe = candidates.find((p) => fs.existsSync(p));
    if (!exe) {
        console.error("[NATIVE_CAPTURE_ERROR] wincapture.exe not found");
        nativeCaptureInProgress = false;
        return null;
    }

    let tmpFile = "";
    try {
        const tmpDir = os.tmpdir();
        tmpFile = path.join(
            tmpDir,
            `wincap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`,
        );
        await new Promise<void>((resolve, reject) => {
            let settled = false;
            const done = (err?: Error | null) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                child.removeListener("error", onError);
                if (err) reject(err);
                else resolve();
            };
            const onError = (err: Error) => done(err);
            const child = cp.execFile(
                exe,
                [tmpFile],
                { windowsHide: true },
                (err: Error | null) => done(err),
            );
            const timeout = setTimeout(() => {
                child.kill();
                console.error("[NATIVE_CAPTURE_ERROR] timed out after 5000ms");
            }, 5000);
            child.once("error", onError);
        });
        if (fs.existsSync(tmpFile)) {
            const buf = await fs.promises.readFile(tmpFile);
            if (buf && buf.length > 20 * 1024) {
                return buf;
            }
            console.error("[NATIVE_CAPTURE_ERROR] invalid PNG output");
        }
    } catch (err) {
        console.error("[NATIVE_CAPTURE_ERROR]", err);
    } finally {
        if (tmpFile) {
            try {
                await fs.promises.unlink(tmpFile);
            } catch {}
        }
        nativeCaptureInProgress = false;
    }
    return null;
}

async function ensureMacScreenCapturePermission(
    forcePrompt = false,
): Promise<boolean> {
    if (process.platform !== "darwin") return true;
    return checkAndGuideMacScreenCapturePermission({
        platform: process.platform,
        forcePrompt,
        getScreenAccessStatus: () =>
            systemPreferences.getMediaAccessStatus(
                "screen",
            ) as MacMediaAccessStatus,
        probeScreenCaptureRegistration: async () => {
            await Promise.race([
                desktopCapturer.getSources({
                    types: ["screen"],
                    thumbnailSize: { width: 1, height: 1 },
                }),
                sleep(1200),
            ]);
        },
        showGuideDialog: async () => {
            const res = await dialog.showMessageBox({
                type: "warning",
                title: t("需要屏幕录制权限"),
                message: t("需要屏幕录制权限才能截取屏幕画面"),
                detail: t(
                    "请在“系统设置 → 隐私与安全性 → 录屏与系统录音”中勾选 ScreenX，授权后重新触发截图。",
                ),
                buttons: [t("打开系统设置"), t("取消")],
                defaultId: 0,
                cancelId: 1,
            });
            return res.response === 0;
        },
        openSystemSettings: (targetUrl) => shell.openExternal(targetUrl),
    });
}

async function captureMacDisplaysPhysicalBuffers(): Promise<Record<
    number,
    Uint8Array
> | null> {
    if (process.platform !== "darwin") return null;
    const allowed = await ensureMacScreenCapturePermission();
    if (!allowed) {
        console.warn(
            "[MAC_CAPTURE_ABORT] Screen capture permission not granted",
        );
        return null;
    }

    const displays = screen.getAllDisplays();
    const screenShots = initScreenShots(...screenShotArgs);
    const shotData = await screenShots(displays);
    const buffers: Record<number, Uint8Array> = {};

    let suspectedBlankDetail: {
        reason: string;
        stdDev: number;
        edgeRatio: number;
    } | null = null;
    const nonSystemWinCount = shotData.window.filter(
        (w) => w.rect.w >= 120 && w.rect.h >= 80,
    ).length;

    for (const s of shotData.screen) {
        try {
            const captured = await s.capture();
            const nImg = captured.toNativeImage();
            if (nImg && !nImg.isEmpty()) {
                const sz = nImg.getSize();
                if (sz.width > 0 && sz.height > 0) {
                    const check = detectSuspectedBlankOrWallpaperFrame(
                        nImg.toBitmap(),
                        sz.width,
                        sz.height,
                        nonSystemWinCount,
                    );
                    if (check.suspected) {
                        suspectedBlankDetail = {
                            reason: check.reason,
                            stdDev: check.stdDev,
                            edgeRatio: check.edgeRatio,
                        };
                    }
                    buffers[s.id] = nImg.toPNG();
                }
            }
        } catch (err) {
            console.error(`[MAC_CAPTURE_DISPLAY_ERROR] id=${s.id}`, err);
        }
    }

    if (Object.keys(buffers).length === 0) {
        console.error("[MAC_CAPTURE_ERROR] All displays returned empty image");
        await ensureMacScreenCapturePermission(true);
        return null;
    }

    if (suspectedBlankDetail) {
        console.warn(
            `[MAC_CAPTURE_STALE_TCC_SUSPECTED] reason=${suspectedBlankDetail.reason} stdDev=${suspectedBlankDetail.stdDev.toFixed(2)} edgeRatio=${suspectedBlankDetail.edgeRatio.toFixed(4)} nonSystemWinCount=${nonSystemWinCount}`,
        );
        const res = await dialog.showMessageBox({
            type: "warning",
            title: t("屏幕录制授权可能已失效"),
            message: t("捕获到空白或无内容画面"),
            detail: t(
                "屏幕录制授权可能已失效，请在系统设置中移除 ScreenX 后重新授权并重启应用。",
            ),
            buttons: [t("打开系统设置"), t("继续截图")],
            defaultId: 0,
            cancelId: 1,
        });
        if (res.response === 0) {
            shell.openExternal(
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
            );
            return null;
        }
    }

    return buffers;
}

/**
 * 统一截图入口 (按钮、快捷键、托盘共享同一函数)
 */
let screenshotInProgress = false;
let screenshotStartedAt = 0;

let macHiddenWindowsBeforeCapture: BrowserWindow[] = [];
let macPendingCaptureEndReason: MacCaptureEndReason = "cancel";

async function hideMacOwnWindowsForCapture(): Promise<BrowserWindow[]> {
    if (!isMac) return [];
    const clipWin = clipWindowState.getWindow();
    const candidates: MacWindowCandidate[] = [];
    const winById = new Map<number, BrowserWindow>();

    for (const entry of Object.values(mainWindowL)) {
        const w = entry?.win;
        if (w && !w.isDestroyed()) {
            candidates.push({
                id: w.id,
                kind: "editor",
                visible: w.isVisible(),
                minimized: w.isMinimized(),
            });
            winById.set(w.id, w);
        }
    }
    if (settingWindow && !settingWindow.isDestroyed()) {
        candidates.push({
            id: settingWindow.id,
            kind: "setting",
            visible: settingWindow.isVisible(),
            minimized: settingWindow.isMinimized(),
        });
        winById.set(settingWindow.id, settingWindow);
    }
    for (const [, entry] of dingwindowList.entries()) {
        const w = entry?.win;
        if (w && !w.isDestroyed()) {
            candidates.push({
                id: w.id,
                kind: "ding",
                visible: w.isVisible(),
                minimized: w.isMinimized(),
            });
            winById.set(w.id, w);
        }
    }
    if (clipWin && !clipWin.isDestroyed()) {
        candidates.push({
            id: clipWin.id,
            kind: "clip",
            visible: clipWin.isVisible(),
            minimized: clipWin.isMinimized(),
        });
    }

    const hideDing = store.get("截屏时隐藏贴图") === true;
    const idsToHide = selectMacWindowsToHide(candidates, hideDing);
    if (idsToHide.length === 0) {
        macHiddenWindowsBeforeCapture = [];
        return [];
    }

    const hidden: BrowserWindow[] = [];
    const waitHidePromises: Promise<void>[] = [];
    for (const id of idsToHide) {
        const w = winById.get(id);
        if (!w || w.isDestroyed() || !w.isVisible()) continue;
        hidden.push(w);
        waitHidePromises.push(
            new Promise<void>((resolve) => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    resolve();
                };
                w.once("hide", finish);
                setTimeout(finish, 120);
                w.hide();
            }),
        );
    }
    macHiddenWindowsBeforeCapture = hidden;
    macPendingCaptureEndReason = "cancel";
    await Promise.all(waitHidePromises);
    // 等待约 2 帧让 WindowServer 完成桌面合成，避免 ScreenX 自身窗口残留在冻结画面中
    await new Promise((r) => setTimeout(r, 40));
    console.log(
        `[MAC_HIDE_OWN_WINDOWS] hiddenCount=${hidden.length} hideDing=${hideDing}`,
    );
    return hidden;
}

function restoreMacHiddenWindows(reason?: MacCaptureEndReason) {
    if (!isMac) return;
    const effectiveReason = reason ?? macPendingCaptureEndReason;
    macPendingCaptureEndReason = "cancel";
    const toRestore = macHiddenWindowsBeforeCapture.splice(0);
    if (toRestore.length === 0) return;

    const decision = decideMacWindowRestoreAction(
        effectiveReason,
        toRestore.length,
    );
    console.log(
        `[MAC_RESTORE_OWN_WINDOWS] reason=${effectiveReason} count=${toRestore.length} restoreInactive=${decision.restoreInactive} focusEditor=${decision.focusEditor}`,
    );
    for (const w of toRestore) {
        if (w.isDestroyed()) continue;
        if (
            decision.focusEditor &&
            Object.values(mainWindowL).some((e) => e.win === w)
        ) {
            w.show();
            w.focus();
        } else if (decision.restoreInactive) {
            w.showInactive();
        }
    }
}

async function startScreenshot(imgPath?: string, source = "unknown") {
    if (isMac && !imgPath) {
        const activeClipWin = clipWindowState.getWindow();
        if (
            activeClipWin &&
            !activeClipWin.isDestroyed() &&
            activeClipWin.isVisible()
        ) {
            console.log(
                `[SCREENSHOT_TOGGLE_CLOSE] source=${source} closing active capture overlay`,
            );
            exitFullScreen();
            return;
        }
    }
    if (screenshotInProgress) {
        if (isMac && Date.now() - screenshotStartedAt > 10000) {
            console.warn(
                `[SCREENSHOT_LOCK_RESET] source=${source} resetting stale in-progress lock`,
            );
            screenshotInProgress = false;
        } else {
            console.warn(
                `[SCREENSHOT_IGNORED] source=${source} reason=in-progress`,
            );
            return;
        }
    }
    screenshotInProgress = true;
    screenshotStartedAt = Date.now();
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    console.log(`[SCREENSHOT_START] requestId=${requestId} source=${source}`);
    console.log(`[NATIVE_CAPTURE_BEGIN] requestId=${requestId}`);

    try {
        if (!imgPath && process.platform === "darwin") {
            await hideMacOwnWindowsForCapture();
            const macBuffers = await captureMacDisplaysPhysicalBuffers();
            if (!macBuffers) {
                console.error(`[MAC_CAPTURE_ERROR] requestId=${requestId}`);
                restoreMacHiddenWindows("cancel");
                return;
            }
            console.log(
                `[MAC_CAPTURE_SUCCESS] requestId=${requestId} displays=${Object.keys(macBuffers).length}`,
            );
            await sendCaptureEvent(undefined, undefined, requestId, macBuffers);
            return;
        }

        let data: Buffer | undefined;
        if (imgPath) {
            data = await new Promise<Buffer | undefined>((resolve) => {
                readFile(imgPath, (err, buffer) => {
                    if (err) {
                        console.error(
                            `[NATIVE_CAPTURE_ERROR] requestId=${requestId}:`,
                            err,
                        );
                        resolve(undefined);
                    } else {
                        resolve(buffer);
                    }
                });
            });
        } else {
            const captured = await captureDesktopPhysicalBuffer();
            if (captured === "busy") {
                return;
            }
            data = captured || undefined;
        }
        if (!data) {
            console.error(`[NATIVE_CAPTURE_ERROR] requestId=${requestId}`);
            notifyScreenshotError();
            return;
        }
        console.log(
            `[NATIVE_CAPTURE_SUCCESS] requestId=${requestId} size=${data.length} bytes`,
        );
        await sendCaptureEvent(data, undefined, requestId);
    } catch (error) {
        console.error(`[SCREENSHOT_ERROR] requestId=${requestId}`, error);
        notifyScreenshotError();
    } finally {
        screenshotInProgress = false;
    }
}

async function startLongScreenshot(source = "unknown") {
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    console.log(
        `[SCREENSHOT_REQUEST] requestId=${requestId} source=${source} type=long`,
    );
    console.log(`[SCREENSHOT_CAPTURE_START] requestId=${requestId}`);
    if (process.platform === "darwin") {
        const activeClipWin = clipWindowState.getWindow();
        if (
            macLongScreenshotRunning &&
            activeClipWin &&
            !activeClipWin.isDestroyed() &&
            activeClipWin.isVisible()
        ) {
            console.log(
                `[MAC_LONG_STOP_TOGGLE] requestId=${requestId} stopping active long screenshot`,
            );
            mainSend(activeClipWin.webContents, "clip_stop_long", []);
            return;
        }
        await hideMacOwnWindowsForCapture();
        const macBuffers = await captureMacDisplaysPhysicalBuffers();
        if (!macBuffers) {
            console.error(`[MAC_CAPTURE_ERROR] requestId=${requestId}`);
            restoreMacHiddenWindows("cancel");
            return;
        }
        await sendCaptureEvent(undefined, "long", requestId, macBuffers);
        return;
    }
    try {
        const realBuf = await captureDesktopPhysicalBuffer();
        if (realBuf === "busy") {
            return;
        }
        if (!realBuf) {
            console.error(`[NATIVE_CAPTURE_ERROR] requestId=${requestId}`);
            notifyScreenshotError();
            return;
        }
        console.log(
            `[SCREENSHOT_CAPTURE_SUCCESS] requestId=${requestId} size=${realBuf.length} bytes (native captured)`,
        );
        await sendCaptureEvent(realBuf, "long", requestId);
    } catch (error) {
        console.error(`[SCREENSHOT_ERROR] requestId=${requestId}`, error);
        notifyScreenshotError();
    }
}

function showPhoto(imgPath?: string) {
    startScreenshot(imgPath, "global-shortcut");
}

let macActiveCaptureDisplayId: number | undefined;

function verifyAndCorrectMacOverlayBounds(
    win: BrowserWindow,
    target: Electron.Rectangle,
    requestId?: string,
) {
    if (!isMac || win.isDestroyed()) return;
    const actual = win.getBounds();
    const content = win.getContentBounds();
    const check = computeMacOverlayBoundsCheck(actual, target);
    if (!check.ok) {
        console.warn(
            `[CLIP_WINDOW_BOUNDS_MISMATCH] requestId=${requestId || "unknown"} actual=${JSON.stringify(actual)} content=${JSON.stringify(content)} target=${JSON.stringify(target)} mismatch=${JSON.stringify(check.mismatch)} -> auto-correcting`,
        );
        try {
            win.setResizable(true);
            win.setBounds(target, false);
            win.setContentSize(target.width, target.height);
        } catch (err) {
            console.error("[CLIP_WINDOW_BOUNDS_CORRECT_ERROR]", err);
        }
    }
}

async function fullScreen(requestId?: string, targetDisplayId?: number) {
    const allDisplays = screen.getAllDisplays();
    const cursorPt = screen.getCursorScreenPoint();
    const nearestScreen = isMac
        ? (pickMacTargetDisplay(
              allDisplays,
              cursorPt,
              targetDisplayId ?? macActiveCaptureDisplayId,
          ) ?? screen.getPrimaryDisplay())
        : screen.getDisplayNearestPoint(cursorPt);
    console.log(
        `[MAIN] SCREENSHOT_DISPLAY_DETECTED: id=${nearestScreen.id}, bounds=[${nearestScreen.bounds.x},${nearestScreen.bounds.y},${nearestScreen.bounds.width},${nearestScreen.bounds.height}], scaleFactor=${nearestScreen.scaleFactor}`,
    );
    const win = await getClipWin();

    if (isMac) {
        macActiveCaptureDisplayId = nearestScreen.id;
        win.webContents.setZoomFactor(1.0);
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        win.setResizable(true);
        win.setBounds(nearestScreen.bounds, false);
        win.setAlwaysOnTop(true, "screen-saver");
        win.show();
        win.setIgnoreMouseEvents(false);
        verifyAndCorrectMacOverlayBounds(win, nearestScreen.bounds, requestId);
        win.focus();
        setTimeout(() => {
            if (!win.isDestroyed() && win.isVisible()) {
                verifyAndCorrectMacOverlayBounds(
                    win,
                    nearestScreen.bounds,
                    requestId,
                );
            }
        }, 60);
    } else {
        // Windows 平台必须完整设置宽高！
        win.setBounds({
            x: nearestScreen.bounds.x,
            y: nearestScreen.bounds.y,
            width: nearestScreen.bounds.width,
            height: nearestScreen.bounds.height,
        });
        win.setAlwaysOnTop(true, "screen-saver");
        win.show();
        win.moveTop();
        win.focus();
        win.webContents.focus();
    }
    clipEscapeController.activate(win);
    console.log(
        `[CLIP_WINDOW_BOUNDS] requestId=${requestId || "unknown"} bounds=[${nearestScreen.bounds.x},${nearestScreen.bounds.y},${nearestScreen.bounds.width},${nearestScreen.bounds.height}] scaleFactor=${nearestScreen.scaleFactor}`,
    );
    console.log(
        `[CLIP_WINDOW_SHOW] requestId=${requestId || "unknown"} bounds=[${win.getBounds().x},${win.getBounds().y},${win.getBounds().width},${win.getBounds().height}], contentBounds=[${win.getContentBounds().x},${win.getContentBounds().y},${win.getContentBounds().width},${win.getContentBounds().height}], isVisible=${win.isVisible()}, isAlwaysOnTop=${win.isAlwaysOnTop()}`,
    );
    console.log(`[OVERLAY_VISIBLE] requestId=${requestId || "unknown"}`);
}

async function sendCaptureEvent(
    data?: Buffer,
    type?: 功能,
    requestId = "req-default",
    macDisplayBuffers?: Record<number, Uint8Array>,
) {
    if (
        process.platform === "darwin" &&
        type === "long" &&
        macLongScreenshotRunning
    ) {
        const activeClipWin = clipWindowState.getWindow();
        if (
            activeClipWin &&
            !activeClipWin.isDestroyed() &&
            activeClipWin.isVisible()
        ) {
            console.log(
                `[MAC_LONG_STOP_SHORTCUT] requestId=${requestId} stopping active long screenshot`,
            );
            mainSend(activeClipWin.webContents, "clip_stop_long", []);
            return;
        }
    }
    let resolvedMacBuffers = macDisplayBuffers;
    if (process.platform === "darwin" && !data && !resolvedMacBuffers) {
        const captured = await captureMacDisplaysPhysicalBuffers();
        if (!captured) return;
        resolvedMacBuffers = captured;
    }

    console.log(`[CLIP_WINDOW_CREATE] requestId=${requestId}`);

    const allDisplays = screen.getAllDisplays();
    const targetDisplay = isMac
        ? (pickMacTargetDisplay(allDisplays, screen.getCursorScreenPoint()) ??
          screen.getPrimaryDisplay())
        : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (isMac) {
        macActiveCaptureDisplayId = targetDisplay.id;
    }

    // The overlay must be visible before its renderer receives the image. Its
    // canvas starts transparent, so users never see an uninitialised frame.
    await fullScreen(requestId, targetDisplay.id);

    const win = await getClipWin();
    console.log(
        `[CLIP_INIT] requestId=${requestId} clipWindowLoaded=${clipWindowState.isLoaded()}, isVisible=${win?.isVisible()}`,
    );
    console.log(
        `[CLIP_IMAGE_INJECT] requestId=${requestId} bufferLength=${data?.length || 0}`,
    );
    mainSend(win?.webContents, "clip_init", [
        allDisplays,
        data,
        targetDisplay.id,
        type,
        requestId,
        resolvedMacBuffers,
    ]);
}

/** 关闭或隐藏截屏 */
function exitFullScreen() {
    const timestamp = new Date().toISOString();
    console.log(`[${timestamp}][MAIN] SCREENSHOT_OVERLAY_CLOSE`);
    clipEscapeController.deactivate();
    const win = clipWindowState.getWindow();
    if (isMac) {
        macLongScreenshotRunning = false;
        if (win && !win.isDestroyed()) {
            win.setIgnoreMouseEvents(false);
        }
    }
    if (shouldKeepClip()) {
        if (win && !win.isDestroyed()) {
            if (isMac) {
                win.setSimpleFullScreen(false);
            }
            win.hide();
        }
        clipWindowState.reloadWindow();
    } else {
        clipWindowState.closeWindow();
    }
    if (isMac) {
        restoreMacHiddenWindows();
    }
}

/** 隐藏截屏窗口 */
function hideClip() {
    clipEscapeController.deactivate();
    const win = clipWindowState.getWindow();
    if (!win || win.isDestroyed()) return;
    if (isMac) {
        win.setSimpleFullScreen(false);
    } else {
        win.setAlwaysOnTop(false);
    }
    win.hide();
}

/** 快速截屏 */
async function quickClip() {
    if (
        process.platform === "darwin" &&
        !(await ensureMacScreenCapturePermission())
    ) {
        return;
    }
    const screenShots = initScreenShots(...screenShotArgs);
    for (const c of (await screenShots()).screen) {
        const image: NativeImage = (await c.capture()).toNativeImage();
        if (process.platform === "darwin" && image.isEmpty()) {
            await ensureMacScreenCapturePermission(true);
            return;
        }
        if (store.get("快速截屏.模式") === "clip") {
            clipboard.writeImage(image);
        } else if (
            store.get("快速截屏.模式") === "path" &&
            store.get("快速截屏.路径")
        ) {
            const filename = checkFile(
                join(store.get("快速截屏.路径"), `${getFileName()}.png`),
            );
            if (!image) return;
            writeFileSync(filename, image.toPNG());
            noti(filename);
        }
    }
}
function checkFile(name: string, baseName = name, n = 1) {
    // 检查文件是否存在于当前目录中。
    if (existsSync(name)) {
        /* 存在文件，需要重命名 */
        const name = baseName.replace(/\.(\w+$)/, `(${n}).$1`);
        return checkFile(name, baseName, n + 1);
    }
    return name;
}

/** 连拍 */
async function lianPai(
    d = store.get("连拍.间隔"),
    maxN = store.get("连拍.数"),
) {
    const basePath = store.get("快速截屏.路径");
    if (!basePath) return;
    if (
        process.platform === "darwin" &&
        !(await ensureMacScreenCapturePermission())
    ) {
        return;
    }
    const screenShots = initScreenShots(...screenShotArgs);
    const dirPath = checkFile(join(basePath, getFileName()));
    mkdirSync(dirPath, { recursive: true });
    for (let i = 0; i < maxN; i++) {
        setTimeout(async () => {
            const image = (
                await (await screenShots()).screen[0].capture()
            ).toNativeImage();
            const buffer = image.toPNG();
            const filePath = join(dirPath, `${i}.png`);
            writeFile(filePath, buffer, () => {});
        }, d * maxN);
    }
}

mainOn("reloadMainFromSetting", () => {
    const win = clipWindowState.getWindow();
    if (win && !win.isDestroyed() && !win.isVisible()) {
        clipWindowState.reloadWindow();
    }
});
mainOn("getDefaultSetting", async () => {
    return defaultSetting;
});
mainOn("reload", () => {
    app.relaunch();
    app.exit(0);
});
mainOn("exit", () => {
    app.exit(0);
});
const SEARCH_VIEW_PARTITION = "persist:search";

mainOn("clearStorage", () => {
    session.defaultSession.clearStorageData();
    session.fromPartition(SEARCH_VIEW_PARTITION).clearStorageData();
});
mainOn("clearCache", () => {
    const sessions = [
        session.defaultSession,
        session.fromPartition(SEARCH_VIEW_PARTITION),
    ];
    Promise.all(
        sessions.flatMap((ses) => [
            ses.clearAuthCache(),
            ses.clearCache(),
            ses.clearCodeCaches({}),
            ses.clearHostResolverCache(),
        ]),
    );
});
mainOn("move_user_data", ([target]) => {
    if (!target) return;
    const toPath = resolve(target);
    const prePath = app.getPath("userData");
    mkdirSync(toPath, { recursive: true });
    try {
        // 原实现用 execSync 拼接 xcopy/cp 命令，target 来自渲染进程，
        // 存在 shell 注入面；改为 node:fs 逐条目复制，完全去掉 shell
        for (const entry of readdirSync(prePath)) {
            cpSync(join(prePath, entry), join(toPath, entry), {
                recursive: true,
            });
        }
    } catch (error) {
        // 原实现静默吞错，失败时渲染进程无任何感知
        console.error("[move_user_data] 复制用户数据失败:", error);
    }
    // todo 错误返回
});
mainOn("getAutoStart", () => {
    if (process.platform === "linux") {
        try {
            const autoStartPath = join(
                homedir(),
                ".config/autostart/e-search.desktop",
            );
            return existsSync(autoStartPath);
        } catch (error) {
            return false;
        }
    }
    return app.getLoginItemSettings().openAtLogin;
});
mainOn("setAutoStart", ([arg1]) => {
    if (process.platform === "linux") {
        try {
            const autoStartDir = join(homedir(), ".config/autostart");
            const autoStartFile = join(autoStartDir, "e-search.desktop");
            if (arg1) {
                mkdirSync(autoStartDir, { recursive: true });
                cpSync(join(runPath, "assets/e-search.desktop"), autoStartFile);
            } else {
                rmSync(autoStartFile, { recursive: true });
            }
        } catch {}
    } else {
        app.setLoginItemSettings({ openAtLogin: arg1 });
    }
});
mainOn("theme", ([arg1]) => {
    nativeTheme.themeSource = arg1;
    store.set("全局.深色模式", arg1);
});

mainOn("getShortcutStatuses", () => {
    return shortcutRegistry.getAllStatuses();
});

mainOn("hotkey", ([type, name, key]) => {
    if (type === "快捷键") {
        // @ts-ignore
        const oldKey = (store.get(`快捷键.${name}.key`) as string) || "";
        const res = shortcutRegistry.updateHotkey(
            "快捷键",
            name,
            oldKey,
            key,
            () => {
                if (name === "截屏搜索") {
                    console.log(
                        `[REAL_ALT_C_KEYDOWN] ${new Date().toISOString()}`,
                    );
                    startScreenshot(undefined, "global-shortcut");
                } else {
                    快捷键函数[name]();
                }
            },
        );
        if (res.ok && isMac) {
            // @ts-ignore
            store.set(`快捷键.${name}.key`, key);
        }
        if (!res.ok) {
            notifyShortcutFailureVisible([key]);
        }
        broadcastShortcutStatuses();
        return res.ok;
    }
    // @ts-ignore
    const oldKey = (store.get(`全局工具快捷键.${name}`) as string) || "";
    const res = shortcutRegistry.updateHotkey(
        "全局工具快捷键",
        name,
        oldKey,
        key,
        () => {
            if (isMac && name === "long") {
                startLongScreenshot("global-shortcut");
            } else {
                sendCaptureEvent(undefined, name);
            }
        },
    );
    if (res.ok && isMac) {
        // @ts-ignore
        store.set(`全局工具快捷键.${name}`, key);
    }
    if (!res.ok) {
        notifyShortcutFailureVisible([key]);
    }
    broadcastShortcutStatuses();
    return res.ok;
});

// 长截屏

function dingObj() {
    const obj = new Map<
        number,
        { win: BrowserWindow; display: Electron.Display }
    >();
    return {
        set: (
            id: number,
            v: { win: BrowserWindow; display: Electron.Display },
        ) => {
            obj.set(id, v);
            v.win.on("closed", () => {
                obj.delete(id);
                if (obj.size === 0) {
                    dingPollingLoop.stop();
                }
            });
        },
        delete: (id: number) => {
            const x = obj.get(id);
            if (x && !x.win.isDestroyed()) {
                x.win.close();
            }
            const deleted = obj.delete(id);
            if (obj.size === 0) {
                dingPollingLoop.stop();
            }
            return deleted;
        },
        entries: () => {
            return Array.from(obj.entries()).filter(
                ([_, v]) => !v.win.isDestroyed(),
            );
        },
        keys: () => {
            return Array.from(obj.keys());
        },
        size: () => {
            return obj.size;
        },
    };
}

// ding窗口
const dingwindowList = dingObj();
const dingClickThroughController = createDingClickThroughController({
    getShortcutKey: () => store.get("贴图.强制鼠标穿透"),
    registerShortcut: (key, handler) => globalShortcut.register(key, handler),
    unregisterShortcut: (key) => globalShortcut.unregister(key),
    applyIgnoreMouseEvents: (ignore) => {
        for (const [_, win] of dingwindowList.entries()) {
            if (win.win.isDestroyed()) continue;
            if (isMac) {
                win.win.setIgnoreMouseEvents(
                    ignore,
                    ignore ? { forward: true } : undefined,
                );
            } else {
                win.win.setIgnoreMouseEvents(ignore);
            }
        }
    },
});
const dingPollingLoop = createDingPollingLoop({
    intervalMs: 10,
    hasActiveWindows: () => dingwindowList.entries().length > 0,
    onTick: () => {
        const nowXY = screen.getCursorScreenPoint();
        for (const [_, win] of dingwindowList.entries()) {
            if (win.win.isDestroyed()) continue;
            const b = win.win.getBounds();
            mainSend(win.win.webContents, "dingMouse", [
                nowXY.x - b.x,
                nowXY.y - b.y,
            ]);
        }
    },
    onStop: () => {
        dingClickThroughController.cleanup();
    },
});

function dingFromClipBoard() {
    const img = clipboard.readImage();
    if (img.getSize().height && img.getSize().width) {
        console.log("ding img");
        ding(img);
    }
}

function ding(img: NativeImage) {
    const nowPoint = screen.getCursorScreenPoint();
    const size = img.getSize();
    if (!size.width || !size.height) return;
    if (isMac) {
        const disp = screen.getDisplayNearestPoint(nowPoint);
        const sf = disp.scaleFactor || 1;
        // macOS Retina 下若剪贴板图像尺寸超过半屏物理分辨率，优先按逻辑尺寸还原再做屏幕边界保护
        const logicalW =
            sf > 1 && size.width > disp.bounds.width
                ? Math.round(size.width / sf)
                : size.width;
        const logicalH =
            sf > 1 && size.height > disp.bounds.height
                ? Math.round(size.height / sf)
                : size.height;
        createDingWindow(
            nowPoint.x,
            nowPoint.y,
            logicalW,
            logicalH,
            img.toDataURL(),
        );
        return;
    }
    createDingWindow(
        nowPoint.x,
        nowPoint.y,
        size.width,
        size.height,
        img.toDataURL(),
    );
}

function createDingWindow(
    rawX: number,
    rawY: number,
    rawW: number,
    rawH: number,
    img: string,
    type: "translate" | "ding" = "ding",
) {
    const targetDisplay = screen.getDisplayNearestPoint({ x: rawX, y: rawY });
    const { x, y, w, h } = clampMacDingBounds(
        { x: rawX, y: rawY, w: rawW, h: rawH },
        targetDisplay.bounds,
    );
    if (dingwindowList.size() === 0) {
        const screenL = screen.getAllDisplays();
        const id = Date.now();
        for (const i of screenL) {
            const dingWindow = new BrowserWindow({
                icon: theIcon,
                transparent: true,
                frame: false,
                alwaysOnTop: true,
                skipTaskbar: true,
                autoHideMenuBar: true,
                enableLargerThanScreen: true, // mac
                hasShadow: false,
                ...(isMac
                    ? { hiddenInMissionControl: true, acceptFirstMouse: true }
                    : {}),
                webPreferences: {
                    nodeIntegration: true,
                    contextIsolation: false,
                },
                x: i.bounds.x,
                y: i.bounds.y,
                width: i.bounds.width,
                height: i.bounds.height,
            });
            dingwindowList.set(i.id, { win: dingWindow, display: i });

            rendererPath(dingWindow, "ding.html");
            if (dev) dingWindow.webContents.openDevTools();
            dingWindow.webContents.on("did-finish-load", () => {
                if (!dingWindow.isDestroyed())
                    mainSend(dingWindow.webContents, "addDing", [
                        id,
                        x - i.bounds.x,
                        y - i.bounds.y,
                        w,
                        h,
                        img,
                        type,
                    ]);
            });
            dingWindow.webContents.on("console-message", (d) => {
                if (d.level !== "debug")
                    pushLog({
                        from: "ding",
                        lineCount: d.lineNumber,
                        message: d.message,
                        type: d.level,
                    });
            });
            if (isMac) {
                dingWindow.setVisibleOnAllWorkspaces(true, {
                    visibleOnFullScreen: true,
                });
                dingWindow.setAlwaysOnTop(true, "screen-saver", 1);
                dingWindow.setBounds(i.bounds);
                dingWindow.setIgnoreMouseEvents(true, { forward: true });
            } else {
                dingWindow.setIgnoreMouseEvents(true);
                dingWindow.setAlwaysOnTop(true, "screen-saver");
            }
        }
        forceDingThrogh();
    } else {
        const id = Date.now();
        for (const [_, win] of dingwindowList.entries()) {
            const b = win.win.getBounds();
            mainSend(win.win.webContents, "addDing", [
                id,
                x - b.x,
                y - b.y,
                w,
                h,
                img,
                isMac ? type : "ding",
            ]);
        }
    }
    // 自动改变鼠标穿透（单例轮询，无活跃贴图窗口时自动停止）
    dingPollingLoop.start();
}
mainOn("dingIgnore", ([v]) => {
    const ignore = dingClickThroughController.resolveIgnore(v);
    for (const [_, win] of dingwindowList.entries()) {
        if (isMac) {
            win.win.setIgnoreMouseEvents(
                ignore,
                ignore ? { forward: true } : undefined,
            );
        } else {
            win.win.setIgnoreMouseEvents(ignore);
        }
    }
});

function forceDingThrogh() {
    dingClickThroughController.register();
}

mainOnReflect("dingShare", ([data]) => {
    if (data.type === "close" && data.closeAll) {
        for (const i of dingwindowList.keys()) {
            dingwindowList.delete(i);
        }
        return [];
    }

    return dingwindowList.entries().map(([_, { win }]) => win.webContents);
});
mainOn("edit_pic", ([img]) => {
    sendCaptureEvent(img);
});

// 主页面
const mainWindowL: {
    [n: number]: {
        win: BrowserWindow;
        browser: { top: number; bottom: number };
    };
} = {};

const mainToSearchL: { [n: number]: Array<number> } = {};
async function createMainWindow(op: MainWinType) {
    if (store.get("主页面.复用") && Object.keys(mainWindowL).length > 0) {
        const name = Math.max(
            ...Object.keys(mainWindowL).map((i) => Number(i)),
        );
        const mainWindow = mainWindowL[name].win;
        op.time = Date.now();
        mainSend(mainWindow.webContents, "editorInit", [name, op]);
        if (store.get("主页面.复用后聚焦")) mainWindow.focus();
        return name;
    }

    const windowName = Date.now();
    const [w, h, m] = store.get("主页面大小");
    const vr = screen.getDisplayNearestPoint(
        screen.getCursorScreenPoint(),
    ).bounds;
    const px = screen.getCursorScreenPoint().x;
    const py = screen.getCursorScreenPoint().y;
    const x = px > vr.x + vr.width / 2 ? px - w : px;
    const y = py > vr.y + vr.height / 2 ? py - h : py;
    const bg = nativeTheme.shouldUseDarkColors
        ? store.get("全局.主题.dark.bg")
        : store.get("全局.主题.light.bg");
    const mainWindow = new BrowserWindow({
        x: Math.max(vr.x, x),
        y: Math.max(vr.y, y),
        width: w,
        height: h,
        minWidth: 400,
        ...baseWinConfig(),
        ...(isMac
            ? {
                  vibrancy: "under-window" as const,
                  visualEffectState: "followWindow" as const,
              }
            : {}),
        titleBarStyle: "hidden",
        titleBarOverlay: {
            color: bg,
            symbolColor: nativeTheme.shouldUseDarkColors
                ? store.get("全局.主题.dark.fontColor")
                : store.get("全局.主题.light.fontColor"),
            height: 32,
        },
    });
    mainWindowL[windowName] = {
        browser: { top: 0, bottom: 48 },
        win: mainWindow,
    };

    mainToSearchL[windowName] = [];

    if (m) mainWindow.maximize();

    rendererPath(mainWindow, "editor.html");

    await mainWindow.webContents.session.setProxy(store.get("代理"));

    if (dev) mainWindow.webContents.openDevTools();

    op.time = windowName;

    mainWindow.webContents.on("did-finish-load", () => {
        mainWindow.webContents.setZoomFactor(store.get("全局.缩放") || 1.0);
        // 确保切换到index时能传递window_name
        mainSend(mainWindow.webContents, "editorInit", [windowName, op]);
    });
    mainWindow.webContents.on("console-message", (d) => {
        if (d.level !== "debug")
            pushLog({
                from: "mainWindow",
                lineCount: d.lineNumber,
                message: d.message,
                type: d.level,
            });
    });

    mainWindow.on("minimize", () => {
        console.log("[MAIN_WINDOW_MINIMIZE]");
    });

    mainWindow.on("restore", () => {
        console.log("[MAIN_WINDOW_RESTORE]");
    });

    mainWindow.on("hide", () => {
        console.log("[MAIN_WINDOW_HIDE]");
    });

    mainWindow.on("show", () => {
        console.log("[MAIN_WINDOW_SHOW]");
    });

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const clearResizeTimer = () => {
        if (resizeTimer !== null) {
            clearTimeout(resizeTimer);
            resizeTimer = null;
        }
    };

    mainWindow.on("close", () => {
        clearResizeTimer();
        store.set("主页面大小", [
            mainWindow.getNormalBounds().width,
            mainWindow.getNormalBounds().height,
            mainWindow.isMaximized(),
        ]);
        for (const i of mainWindow.contentView.children) {
            if (i instanceof WebContentsView) i.webContents.close();
        }
    });

    mainWindow.on("closed", () => {
        clearResizeTimer();
        delete mainWindowL[windowName];
    });

    // 浏览器大小适应
    mainWindow.on("resize", () => {
        clearResizeTimer();
        resizeTimer = setTimeout(() => {
            resizeTimer = null;
            const entry = mainWindowL[windowName];
            if (mainWindow.isDestroyed() || !entry) return;
            for (const i of mainWindow.contentView.children) {
                if (i.getBounds().width !== 0)
                    setViewSize(i, mainWindow, entry.browser);
            }
        }, 0);
    });

    return windowName;
}

/** 从托盘安全切换主窗口显示状态（绝不触发截屏） */
function toggleMainWindowFromTray() {
    const winKeys = Object.keys(mainWindowL);
    if (winKeys.length === 0) {
        createMainWindow({ type: "text", content: "" });
        return;
    }
    const latestId = Math.max(...winKeys.map((i) => Number(i)));
    const targetWin = mainWindowL[latestId]?.win;
    if (!targetWin || targetWin.isDestroyed()) {
        delete mainWindowL[latestId];
        createMainWindow({ type: "text", content: "" });
        return;
    }

    if (targetWin.isMinimized()) {
        targetWin.restore();
        targetWin.focus();
    } else if (targetWin.isVisible()) {
        if (targetWin.isFocused()) {
            targetWin.hide();
        } else {
            targetWin.focus();
        }
    } else {
        targetWin.show();
        targetWin.focus();
    }
}

let settingWindow: BrowserWindow | null = null;

async function createSettingWindow(initialTab?: string) {
    if (settingWindow && !settingWindow.isDestroyed()) {
        settingWindow.focus();
        if (initialTab) {
            mainSend(settingWindow.webContents, "settingSelectTab", [
                initialTab,
            ]);
        }
        return;
    }
    settingWindow = new BrowserWindow({
        minWidth: 600,
        width: 900,
        height: 700,
        ...baseWinConfig(),
        ...(isMac
            ? {
                  vibrancy: "under-window" as const,
                  visualEffectState: "followWindow" as const,
              }
            : {}),
    });

    rendererPath(settingWindow, "setting.html");

    await settingWindow.webContents.session.setProxy(store.get("代理"));

    if (dev) settingWindow.webContents.openDevTools();

    settingWindow.on("closed", () => {
        settingWindow = null;
    });

    settingWindow.webContents.on("did-finish-load", () => {
        if (!settingWindow || settingWindow.isDestroyed()) return;
        settingWindow.webContents.setZoomFactor(store.get("全局.缩放") || 1.0);
        if (initialTab) {
            mainSend(settingWindow.webContents, "settingSelectTab", [
                initialTab,
            ]);
        }
    });
}

mainOn("openSetting", ([tab]) => {
    createSettingWindow(tab);
});

mainOn("macPermissionStatus", () => {
    if (!isMac) {
        return { screen: "granted", accessibility: true };
    }
    let screenStatus = "unknown";
    try {
        screenStatus = systemPreferences.getMediaAccessStatus("screen");
    } catch {}
    let accessibility = false;
    try {
        accessibility = systemPreferences.isTrustedAccessibilityClient(false);
    } catch {}
    return { screen: screenStatus, accessibility };
});

mainOn("macOpenPrivacySettings", ([kind]) => {
    if (!isMac) return;
    const url =
        kind === "screen"
            ? "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
            : "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
    shell.openExternal(url);
});

async function createHelpWindow() {
    shell.openExternal("https://screenx.jacobscy.xyz/#usage");
}

const searchWindowL: { [n: number]: WebContentsView } = {};
mainOn("open_this_browser", ([window_name, url]) => {
    createBrowser(window_name, url);
});

function loadBrowserErrorPage(
    wc: Electron.WebContents,
    type:
        | "did-fail-load"
        | "render-process-gone"
        | "unresponsive"
        | "certificate-error",
    extra?: { err_code?: string; err_des?: string },
) {
    const titleMap = {
        "did-fail-load": t("加载失败"),
        "render-process-gone": t("进程崩溃"),
        unresponsive: t("页面未响应"),
        "certificate-error": t("证书错误"),
    } as const;
    rendererPath2(wc, "browser_bg.html", {
        query: {
            type,
            title: titleMap[type],
            offline_title: t("无网络连接"),
            code_label: t("错误代码："),
            des_label: t("错误描述："),
            ...(extra?.err_code ? { err_code: extra.err_code } : {}),
            ...(extra?.err_des ? { err_des: extra.err_des } : {}),
        },
    });
}

/** 创建浏览器页面 */
async function createBrowser(windowName: number, url: string) {
    const isTranslate = url.startsWith("translate");
    // translate 分支加载本地 translate.html，外部搜索视图仅放行 http/https
    // （若传入 mailto: 则交由系统外部处理，其余危险协议一律阻断）
    if (!isTranslate && !isSafeWebNavigationUrl(url)) {
        if (isSafeExternalUrl(url)) {
            safeOpenExternal(url);
            return null;
        }
        console.warn(`[open_this_browser] 已拦截不安全的 URL: ${url}`);
        return null;
    }
    console.log(url);

    if (!windowName)
        // biome-ignore lint: init window
        windowName = await createMainWindow({ type: "text", content: "" });

    const mainWindow = mainWindowL[windowName].win;

    if (mainWindow.isDestroyed()) return null;
    minViews(mainWindow);
    const view = Date.now();
    const webPreferences: Electron.WebPreferences = isTranslate
        ? {
              nodeIntegration: true,
              contextIsolation: false,
              webSecurity: false,
          }
        : {
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
              webSecurity: true,
              partition: SEARCH_VIEW_PARTITION,
          };
    const searchView = new WebContentsView({
        webPreferences,
    });
    searchWindowL[view] = searchView;
    await searchView.webContents.session.setProxy(store.get("代理"));
    mainWindow.contentView.addChildView(searchView);

    if (!isTranslate) {
        searchView.webContents.on("will-navigate", (event, targetUrl) => {
            if (!isSafeWebNavigationUrl(targetUrl)) {
                event.preventDefault();
                console.warn(
                    `[searchView] 已拦截不安全的页内导航: ${targetUrl}`,
                );
            }
        });
        searchView.webContents.on("will-redirect", (event, targetUrl) => {
            if (!isSafeWebNavigationUrl(targetUrl)) {
                event.preventDefault();
                console.warn(`[searchView] 已拦截不安全的重定向: ${targetUrl}`);
            }
        });
    }

    if (isTranslate) {
        rendererPath2(searchView.webContents, "translate.html", {
            query: { text: url.replace("translate/?text=", "") },
        });
    } else searchView.webContents.loadURL(url);
    const bSize = mainWindowL[windowName].browser;
    setViewSize(searchView, mainWindow, bSize);
    searchView.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
        if (isSafeWebNavigationUrl(popupUrl)) {
            createBrowser(windowName, popupUrl);
        }
        return { action: "deny" };
    });
    if (dev) searchView.webContents.openDevTools();
    if (!mainWindow.isDestroyed())
        mainSend(mainWindow.webContents, "browserNew", [view, url]);

    searchView.webContents.session.setPermissionRequestHandler((_, __, cb) =>
        cb(false),
    );
    searchView.webContents.session.setPermissionCheckHandler(() => false);

    searchView.webContents.on("page-title-updated", (_event, title) => {
        if (!mainWindow.isDestroyed())
            mainSend(mainWindow.webContents, "browserTitle", [view, title]);
    });
    searchView.webContents.on("page-favicon-updated", (_event, favlogo) => {
        if (!mainWindow.isDestroyed())
            mainSend(mainWindow.webContents, "browserIcon", [view, favlogo[0]]);
    });
    searchView.webContents.on("did-navigate", (_event, url) => {
        if (!mainWindow.isDestroyed())
            mainSend(mainWindow.webContents, "browserUrl", [view, url]);
    });
    searchView.webContents.on("did-start-loading", () => {
        if (!mainWindow.isDestroyed())
            mainSend(mainWindow.webContents, "browserLoad", [view, true]);
    });
    searchView.webContents.on("did-stop-loading", () => {
        if (!mainWindow.isDestroyed())
            mainSend(mainWindow.webContents, "browserLoad", [view, false]);
    });
    searchView.webContents.on(
        "did-fail-load",
        (_event, err_code, err_des, _validatedURL, isMainFrame) => {
            if (!isMainFrame || err_code === -3) return;
            loadBrowserErrorPage(searchView.webContents, "did-fail-load", {
                err_code: String(err_code),
                err_des,
            });
            if (dev) searchView.webContents.openDevTools();
        },
    );
    searchView.webContents.on("render-process-gone", () => {
        loadBrowserErrorPage(searchView.webContents, "render-process-gone");
        if (dev) searchView.webContents.openDevTools();
    });
    searchView.webContents.on("unresponsive", () => {
        loadBrowserErrorPage(searchView.webContents, "unresponsive");
        if (dev) searchView.webContents.openDevTools();
    });
    searchView.webContents.on("responsive", () => {
        searchView.webContents.loadURL(url);
    });
    searchView.webContents.on("certificate-error", () => {
        loadBrowserErrorPage(searchView.webContents, "certificate-error");
        if (dev) searchView.webContents.openDevTools();
    });
    return new Promise((resolve: (x: Electron.WebContents) => void) => {
        searchView.webContents.on("did-finish-load", () => {
            resolve(searchView.webContents);
        });
    });
}
/**
 * 标签页事件
 */
function viewEvents(
    w: BaseWindow | undefined,
    arg:
        | "home"
        | "back"
        | "forward"
        | "reload"
        | "stop"
        | "browser"
        | "add_history"
        | "dev",
) {
    if (w instanceof BrowserWindow) mainSend(w.webContents, "viewEvent", [arg]);
}

mainOn("tabView", ([id, arg], e) => {
    const mainWindow = BrowserWindow.fromWebContents(e.sender);
    const searchWindow = searchWindowL[id];
    if (!mainWindow) return;
    switch (arg) {
        case "close":
            mainWindow.contentView.removeChildView(searchWindow);
            searchWindow.webContents.close();
            delete searchWindowL[id];
            break;
        case "top": {
            // 有时直接把主页面当成浏览器打开，这时pid未初始化就触发top了，直接忽略
            if (!mainWindow) return;
            minViews(mainWindow);
            searchWindow.setVisible(true);
            break;
        }
        case "back":
            searchWindow.webContents.goBack();
            break;
        case "forward":
            searchWindow.webContents.goForward();
            break;
        case "stop":
            searchWindow.webContents.stop();
            break;
        case "reload":
            searchWindow.webContents.reload();
            break;
        case "home":
            minViews(mainWindow);
            break;
        case "dev":
            searchWindow.webContents.openDevTools();
            break;
    }
});

mainOn("openUrl", ([url]) => {
    safeOpenExternal(url);
});

mainOn("tabViewSize", ([arg2], e) => {
    const mainWindow = BrowserWindow.fromWebContents(e.sender);
    if (!mainWindow) return;
    const bSize = Object.values(mainWindowL).find(
        (i) => i.win === mainWindow,
    )?.browser;
    if (!bSize) return;
    bSize.bottom = arg2.bottom;
    bSize.top = arg2.top;
    for (const w of mainWindow.contentView.children) {
        if (w.getBounds().width !== 0) setViewSize(w, mainWindow, bSize);
    }
});

function setViewSize(
    w: View,
    window: BrowserWindow,
    size: (typeof mainWindowL)[0]["browser"],
) {
    w.setBounds({
        x: 0,
        y: size.top,
        width: window.getBounds().width,
        height: window.getBounds().height - size.bottom - size.top,
    });
}

/** 最小化某个窗口的所有标签页 */
function minViews(mainWindow?: BrowserWindow) {
    if (!mainWindow) return;
    for (const v of mainWindow.contentView.children) {
        v.setVisible(false);
    }
}

function getPicturesDirSafe(): string {
    try {
        return app.getPath("pictures");
    } catch {
        return "";
    }
}

/** 生成一个文件名 */
function getFileName() {
    const rawTimeFmt = store.get("保存名称.时间");
    const timeFmt =
        typeof rawTimeFmt === "string" ? rawTimeFmt : "YYYY-MM-DD-HH-mm-ss-S";
    const rawPrefix = store.get("保存名称.前缀");
    const prefix = typeof rawPrefix === "string" ? rawPrefix : "Screenshot-";
    const rawSuffix = store.get("保存名称.后缀");
    const suffix = typeof rawSuffix === "string" ? rawSuffix : "";
    const saveNameTime = time_format(timeFmt, new Date()).replace("\\", "");
    const fileName = prefix + saveNameTime + suffix;
    return sanitizeSaveTargetFileName(
        sanitizeSaveFileName(fileName, process.platform),
        process.platform,
    );
}

let toastWindow: BrowserWindow | null = null;
let activeToastDelivery: {
    webContentsId: number;
    controller: ToastDeliveryController;
} | null = null;

function fallbackSaveNotification(payload: ToastPayload) {
    saveLogger.warn("toast_fallback_notify_start", {
        platform: process.platform,
        hasTray: Boolean(tray && !tray.isDestroyed()),
        filePath: payload.filePath || "",
    });
    try {
        if (process.platform === "win32" && tray && !tray.isDestroyed()) {
            tray.displayBalloon({
                iconType: "info",
                title: payload.title,
                content: payload.body,
            });
            saveLogger.info("toast_fallback_tray_balloon_shown", {
                filePath: payload.filePath || "",
            });
            return;
        }
        if (Notification.isSupported()) {
            const notification = new Notification({
                title: payload.title,
                body: payload.body,
                icon: join(runPath, "assets/logo/64x64.png"),
            });
            if (payload.filePath) {
                const targetPath = payload.filePath;
                notification.on("click", () => {
                    if (existsSync(targetPath)) {
                        shell.showItemInFolder(targetPath);
                    }
                });
            }
            notification.show();
            saveLogger.info("toast_fallback_notification_shown", {
                filePath: payload.filePath || "",
            });
        }
    } catch (err) {
        console.warn("[TOAST_FALLBACK_NOTIFY_ERROR]", err);
        saveLogger.error("toast_fallback_notify_error", err);
    }
}

mainOn("toastReady", (_, event) => {
    saveLogger.info("toast_ready_recv", {
        senderId: event.sender.id,
        hasToastWindow: Boolean(toastWindow && !toastWindow.isDestroyed()),
        matchesActiveToast:
            activeToastDelivery?.webContentsId === event.sender.id,
    });
    if (
        activeToastDelivery &&
        activeToastDelivery.webContentsId === event.sender.id
    ) {
        activeToastDelivery.controller.onToastReady();
    }
});

function showToastWindow(payload: ToastPayload) {
    saveLogger.info("toast_window_create_start", {
        filePath: payload.filePath || "",
        durationMs: payload.durationMs ?? 6500,
    });
    try {
        activeToastDelivery?.controller.onClosed();
        activeToastDelivery = null;
        if (toastWindow && !toastWindow.isDestroyed()) {
            toastWindow.close();
        }
        const display =
            screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) ||
            screen.getPrimaryDisplay();
        const workArea = display.workArea;
        const width = 400;
        const height = 122;
        const win = new BrowserWindow({
            x: workArea.x + workArea.width - width - 16,
            y: workArea.y + workArea.height - height - 16,
            width,
            height,
            frame: false,
            transparent: true,
            alwaysOnTop: true,
            skipTaskbar: true,
            resizable: false,
            minimizable: false,
            maximizable: false,
            hasShadow: false,
            show: false,
            webPreferences: {
                nodeIntegration: true,
                contextIsolation: false,
                sandbox: false,
            },
        });
        toastWindow = win;
        const wcId = win.webContents.id;
        const delivery = createToastDeliveryController({
            isWindowAlive: () => !win.isDestroyed(),
            sendToastShow: (trigger) => {
                mainSend(win.webContents, "toastShow", [payload]);
                saveLogger.info("toast_show_ipc_sent", {
                    trigger,
                    windowId: win.id,
                    webContentsId: wcId,
                    filePath: payload.filePath || "",
                });
            },
            showWindow: () => {
                win.setAlwaysOnTop(true, "screen-saver");
                win.moveTop();
                win.showInactive();
                console.log(
                    `[SAVE_TOAST_SHOWN] title=${payload.title} filePath=${payload.filePath || ""}`,
                );
                saveLogger.info("toast_window_shown", {
                    windowId: win.id,
                    webContentsId: wcId,
                    filePath: payload.filePath || "",
                    isVisible: win.isVisible(),
                });
            },
            closeWindow: () => {
                if (!win.isDestroyed()) {
                    win.close();
                }
            },
            fallbackNotify: () => {
                fallbackSaveNotification(payload);
            },
            onLog: (level, step, meta) => {
                saveLogger.log({
                    level,
                    source: "main",
                    step,
                    meta,
                });
            },
        });
        activeToastDelivery = { webContentsId: wcId, controller: delivery };
        win.on("closed", () => {
            delivery.onClosed();
            if (activeToastDelivery?.controller === delivery) {
                activeToastDelivery = null;
            }
            if (toastWindow === win) {
                toastWindow = null;
            }
        });
        win.webContents.once(
            "did-fail-load",
            (_e, errorCode, errorDescription) => {
                console.warn(
                    `[TOAST_WINDOW_LOAD_FAIL] code=${errorCode} desc=${errorDescription}`,
                );
                delivery.onDidFailLoad(errorCode, errorDescription);
            },
        );
        rendererPath(win, "toast.html");
        win.webContents.once("did-finish-load", () => {
            delivery.onDidFinishLoad();
        });
    } catch (error) {
        console.warn("[TOAST_WINDOW_ERROR]", error);
        saveLogger.error("toast_window_create_throw", error);
        fallbackSaveNotification(payload);
    }
}

/** 提示保存成功 */
function noti(filePath: string) {
    if (process.platform === "win32") {
        trayBalloonAction = () => {
            if (existsSync(filePath)) {
                shell.showItemInFolder(filePath);
            }
        };
        showToastWindow({
            title: `${app.name} ${t("保存文件成功")}`,
            body: `${t("已保存文件到")} ${filePath}`,
            filePath,
            actionLabel: t("打开所在文件夹"),
            durationMs: 6500,
        });
        return;
    }
    const notification = new Notification({
        title: `${app.name} ${t("保存文件成功")}`,
        body: `${t("已保存文件到")} ${filePath}`,
        icon: join(runPath, "assets/logo/64x64.png"),
    });
    notification.on("click", () => {
        shell.showItemInFolder(filePath);
    });
    notification.show();
}

mainOn("noti", ([{ title, body }]) => {
    const notification = new Notification({
        title: `${app.name} ${title}`,
        body: body,
        icon: join(runPath, "assets/logo/64x64.png"),
    });
    notification.show();
});

mainOn("windowIgnoreMouse", ([arg], e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (isMac) {
        win?.setIgnoreMouseEvents(arg, arg ? { forward: true } : undefined);
    } else {
        win?.setIgnoreMouseEvents(arg);
    }
});
mainOn("windowClose", (_, e) => {
    BrowserWindow.fromWebContents(e.sender)?.close();
});
mainOn("windowMax", (_, e) => {
    BrowserWindow.fromWebContents(e.sender)?.maximize();
});
mainOn("windowTop", ([top], e) => {
    BrowserWindow.fromWebContents(e.sender)?.setAlwaysOnTop(top);
});
mainOn("windowTopest", ([top], e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    win?.setAlwaysOnTop(top, "screen-saver");
    if (isMac && top) {
        win?.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
});
mainOn("windowShow", (_, e) => {
    BrowserWindow.fromWebContents(e.sender)?.show();
});

mainOn("save_file_path", async ([rawType]) => {
    try {
        const type = normalizeSaveFormat(rawType);
        const configuredDir = store.get("保存.保存路径.图片");
        const picturesDir = getPicturesDirSafe();
        const quickSave = Boolean(store.get("保存.快速保存"));
        const effectiveDir = resolveDefaultSaveDir(configuredDir, picturesDir);
        saveLogger.info("main_save_file_path_enter", {
            rawType,
            normalizedType: type,
            quickSave,
            configuredDir,
            picturesDir,
            effectiveDir,
        });
        if (quickSave && effectiveDir) {
            const quickPath = buildQuickSaveFilePath(
                effectiveDir,
                getFileName(),
                type,
            );
            saveLogger.info("main_save_file_path_quick_resolved", {
                quickPath,
                dirExists: existsSync(effectiveDir),
            });
            return quickPath;
        }
        const dialogDir = resolveDialogInitialDir(
            configuredDir,
            picturesDir,
            undefined,
            homedir(),
        );
        const defaultPath = dialogDir
            ? join(dialogDir, `${getFileName()}.${type}`)
            : `${getFileName()}.${type}`;
        const x = await runWithSaveDialogOwner(async (ownerWin) => {
            saveLogger.info("main_save_file_path_dialog_open", {
                dialogDir,
                defaultPath,
                hasOwnerWindow: Boolean(ownerWin),
                ownerWindowId: ownerWin?.id ?? null,
            });
            const dialogOptions: Electron.SaveDialogOptions = {
                title: t("选择要保存的位置"),
                defaultPath,
                filters: buildSaveDialogFilters(type),
            };
            return ownerWin
                ? await dialog.showSaveDialog(ownerWin, dialogOptions)
                : await dialog.showSaveDialog(dialogOptions);
        });
        saveLogger.info("main_save_file_path_dialog_return", {
            canceled: Boolean(x.canceled),
            hasFilePath: Boolean(x.filePath),
            filePath: x.filePath || "",
        });
        return x.canceled ? "" : x.filePath || "";
    } catch (error) {
        console.error("[SAVE_FILE_PATH_DIALOG_ERROR]", error);
        saveLogger.error("main_save_file_path_dialog_throw", error, {
            rawType,
        });
        return "";
    }
});

mainOn("save_screenshot_file", ([filePath, data, options]) => {
    const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
    saveLogger.info("main_save_screenshot_file_enter", {
        filePath,
        byteLength: buf.byteLength,
        copyToClipboard: Boolean(options?.copyToClipboard),
        parentDir: filePath ? dirname(filePath) : "",
        parentExists: filePath ? existsSync(dirname(filePath)) : false,
    });
    const res = writeScreenshotBuffer(filePath, buf);
    if (res.ok) {
        console.log(
            `[SCREENSHOT_SAVE] File written to ${res.filePath} (${buf.byteLength} bytes)`,
        );
        saveLogger.info("main_save_screenshot_file_written", {
            filePath: res.filePath,
            byteLength: buf.byteLength,
        });
        if (options?.copyToClipboard) {
            try {
                const img = nativeImage.createFromBuffer(Buffer.from(buf));
                if (!img.isEmpty()) {
                    clipboard.writeImage(img);
                    saveLogger.info("main_save_copy_clipboard_ok");
                }
            } catch (copyErr) {
                console.warn("[SCREENSHOT_SAVE_COPY_WARN]", copyErr);
                saveLogger.warn("main_save_copy_clipboard_warn", {
                    message:
                        copyErr instanceof Error
                            ? copyErr.message
                            : String(copyErr),
                });
            }
        }
        store.set("保存.保存路径.图片", dirname(res.filePath));
        noti(res.filePath);
    } else {
        console.error(
            `[SCREENSHOT_SAVE_ERROR] path=${res.filePath} reason=${res.error}`,
        );
        saveLogger.error(
            "main_save_screenshot_file_failed",
            new Error(res.error || "writeScreenshotBuffer failed"),
            {
                filePath: res.filePath,
                error: res.error || "",
            },
        );
    }
    return res;
});

mainOn("save_error_dialog", async ([filePath, reason]) => {
    saveLogger.warn("main_save_error_dialog_open", { filePath, reason });
    const res = await runWithSaveDialogOwner(async (ownerWin) => {
        const msgOptions: Electron.MessageBoxOptions = {
            type: "error",
            title: `${app.name} ${t("保存文件失败")}`,
            message: t("保存文件失败"),
            detail: `${t("目标路径：")}${filePath || t("未指定")}\n${t("原因：")}${reason}`,
            buttons: [t("重新选择位置"), t("返回选区")],
            defaultId: 0,
            cancelId: 1,
        };
        return ownerWin
            ? await dialog.showMessageBox(ownerWin, msgOptions)
            : await dialog.showMessageBox(msgOptions);
    });
    const action = res.response === 0 ? "retry" : "back";
    saveLogger.info("main_save_error_dialog_return", {
        response: res.response,
        action,
    });
    return action;
});

mainOn("openSavedFolder", ([targetPath]) => {
    const trimmed = (targetPath ?? "").trim();
    if (!trimmed || !existsSync(trimmed)) return false;
    try {
        if (statSync(trimmed).isDirectory()) {
            shell.openPath(trimmed);
        } else {
            shell.showItemInFolder(trimmed);
        }
        return true;
    } catch {
        return false;
    }
});

mainOn("getDefaultPicturesDir", () => {
    return getPicturesDirSafe();
});

mainOn("ok_save", ([arg]) => {
    noti(arg);
    store.set("保存.保存路径.图片", dirname(arg));
});

mainOn("selectPath", async ([path, p]) => {
    try {
        const x = await dialog.showOpenDialog({
            title: t("选择文件"),
            defaultPath: path || app.getPath("pictures"),
            properties: p,
        });
        return x.filePaths[0] || "";
    } catch (error) {
        return "";
    }
});

mainOn("runPath", () => {
    return runPath;
});
mainOn("userDataPath", () => {
    return app.getPath("userData");
});
mainOn("isPortableMode", () => {
    return resolvedUserData.isPortable;
});

mainOn("systemLan", () => {
    return matchBestLan();
});
mainOn("feedbackBug", ([arg]) => {
    return feedbackUrl(arg);
});
mainOn("feedbackFeature", ([arg]) => {
    return feedbackUrl2(arg);
});

mainOn("getScreens", () => {
    return screen.getAllDisplays();
});

mainOn("getLogs", () => {
    return logs;
});

nativeTheme.on("updated", () => {
    setTray();
});

const platformShortcutDefaults = getPlatformShortcutDefaults(process.platform);

// 默认设置
const defaultSetting: setting = {
    首次运行: false,
    设置版本: app.getVersion(),
    启动提示: true,
    dev: false,
    保留截屏窗口: true,
    语言: { 语言: matchBestLan() },
    托盘: platformShortcutDefaults.tray,
    快捷键: {
        自动识别: {
            key: platformShortcutDefaults.globalShortcuts.自动识别,
        },
        截屏搜索: {
            key: platformShortcutDefaults.globalShortcuts.截屏搜索,
        },
        选中搜索: {},
        剪贴板搜索: {},
        快速截屏: {},
        连拍: { key: "" },
        主页面: {},
        结束广截屏: { key: "" },
        剪贴板贴图: {
            key: platformShortcutDefaults.globalShortcuts.剪贴板贴图,
        },
    },
    点击托盘自动截图: process.platform !== "linux",
    全局工具快捷键: {
        close: "",
        ocr: "",
        open: "",
        ding: "",
        long: platformShortcutDefaults.globalToolLong,
        copy: "",
        save: "",
        screens: "",
        translate: "",
    },
    工具快捷键: {
        close: "Escape",
        ocr: isMac ? "" : "Enter",
        open: "",
        ding: "",
        long: "",
        copy: isMac ? "Command+C" : "Control+C",
        save: isMac ? "Command+S" : "Control+S",
        screens: "",
        translate: "",
    },
    鼠标快捷键: {
        右键: "取色器",
        双击: "复制",
    },
    截屏编辑快捷键: {
        select: { 键: "1", 副: { rect: "1+2", free: "1+3", draw: "1+4" } },
        draw: { 键: "2", 副: { free: "2+3", eraser: "2+4", spray: "2+5" } },
        shape: {
            键: "3",
            副: {
                line: "3+4",
                circle: "3+5",
                rect: "3+6",
                polyline: "5",
                polygon: "6",
                text: "7",
                number: "8",
                arrow: "9",
                mask: "3+e",
            },
        },
        filter: {
            键: "4",
            副: {
                pixelate: "4+5",
                blur: "4+6",
                brightness: "",
                contrast: "",
                saturation: "",
                hue: "",
                noise: "",
                invert: "",
                sepia: "",
                bw: "",
                brownie: "",
                vintage: "",
                koda: "",
                techni: "",
                polaroid: "",
                gray_average: "",
                gray_lightness: "",
                gray_luminosity: "",
                gamma: "",
            },
        },
    },
    大小栏快捷键: {
        左上x: "",
        左上y: "",
        右下x: "",
        右下y: "",
        宽: "",
        高: "",
    },
    主页面快捷键: {
        ...platformShortcutDefaults.editorShortcuts,
    },
    其他快捷键: {
        复制颜色: "K",
        隐藏或显示栏: "",
    },
    主搜索功能: {
        自动搜索排除: [],
        剪贴板选区搜索: true,
        截屏搜索延迟: 0,
    },
    全局: {
        模糊: 25,
        缩放: 1,
        不透明度: 0.4,
        深色模式: "system",
        主题: {
            light: {
                emphasis: "#D7E3F8",
                barbg: "#D7E3F8",
                bg: "#FAFAFF",
                fontColor: "#1A1C1E",
                fontInEmphasis: "#1A1C1E",
                iconColor:
                    "invert(6%) sepia(11%) saturate(695%) hue-rotate(169deg) brightness(95%) contrast(88%)",
            },
            dark: {
                emphasis: "#3B4858",
                barbg: "#3B4858",
                bg: "#1A1C1E",
                fontColor: "#FAFAFF",
                fontInEmphasis: "#FAFAFF",
                iconColor:
                    "invert(99%) sepia(21%) saturate(4777%) hue-rotate(180deg) brightness(109%) contrast(106%)",
            },
        },
    },
    工具栏: {
        按钮大小: 48,
        按钮图标比例: 0.7,
        初始位置: { left: "10px", top: "100px" },
        功能: [
            "close",
            "screens",
            "ocr",
            "open",
            "ding",
            "long",
            "copy",
            "save",
        ],
        稍后出现: false,
    },
    字体: {
        主要字体: "",
        等宽字体: "",
        大小: 16,
    },
    编辑器: {
        自动换行: true,
        拼写检查: true,
        行号: true,
        工具: [],
    },
    工具栏跟随: "展示内容优先",
    自动搜索: true,
    鼠标跟随栏: {
        显示: true,
    },
    取色器: { 像素大小: 10, 大小: 15, 显示: true, 默认格式: "HEX" },
    显示四角坐标: true,
    框选: {
        自动框选: {
            图像识别: false,
            最小阈值: 50,
            最大阈值: 150,
        },
        识别窗口: true,
        记忆: { 开启: false, rects: {} },
        颜色: {
            遮罩: "#0008",
            光标参考线: "#00f",
            选区参考线: "#1115",
        },
        参考线: {
            光标: false,
            选区: { x: [], y: [] },
        },
    },
    图像编辑: {
        默认属性: { ...DEFAULT_ANNOTATION_ATTRS },
        复制偏移: {
            x: 10,
            y: 10,
        },
        形状属性: {
            arrow: { ...DEFAULT_SHAPE_PROPS.arrow },
            mask: { ...DEFAULT_SHAPE_PROPS.mask },
            number: { ...DEFAULT_SHAPE_PROPS.number },
        },
        记忆: {
            select: "rect",
            draw: "free",
            shape: "rect",
            filter: "pixelate",
        },
        arrow: {
            type: "stroke",
            w: 10,
            h: 16,
        },
        收藏: {
            color: [],
            形状: [],
        },
    },
    OCR: {
        类型: "0",
        离线切换: true,
        识别段落: true,
        整体方向识别: false,
        全局det路径: "ppocr6_small_det.onnx",
    },
    离线OCR: [
        {
            id: "0",
            name: "默认",
            detPath: "",
            recPath: "",
            dicPath: "",
            scripts: ["zh-HANS", "en"],
            accuracy: "low",
            speed: "fast",
        },
    ],
    保存: {
        默认格式: "png",
        保存路径: { 图片: "" },
        快速保存: false,
        保存并复制: false,
    },
    保存名称: { 前缀: "Screenshot-", 时间: "YYYY-MM-DD-HH-mm-ss-S", 后缀: "" },
    框选后默认操作: "no",
    截图后行为: "copy",
    截屏时隐藏贴图: false,
    快速截屏: { 模式: "clip", 路径: "" },
    引擎: {
        记忆: {
            搜索: "必应",
            翻译: "Deepl",
        },
        搜索: [
            { name: "必应", url: "https://cn.bing.com/search?q=%s" },
            { name: "Google", url: "https://www.google.com/search?q=%s" },
            { name: "百度", url: "https://www.baidu.com/s?wd=%s" },
            { name: "Yandex", url: "https://yandex.com/search/?text=%s" },
        ],
        翻译: [
            {
                name: "Google",
                url: "https://translate.google.com.hk/?op=translate&text=%s",
            },
            {
                name: "Deepl",
                url: "https://www.deepl.com/translator#any/any/%s",
            },
            { name: "金山词霸", url: "http://www.iciba.com/word?w=%s" },
            { name: "百度", url: "https://fanyi.baidu.com/#auto/auto/%s" },
            { name: "腾讯", url: "https://fanyi.qq.com/?text=%s" },
            { name: "翻译", url: "translate/?text=%s" },
        ],
    },
    历史记录设置: {
        保留历史记录: true,
        自动清除历史记录: false,
        d: 14,
    },
    ding_dock: [0, 0],
    贴图: {
        窗口: {
            变换: ["transform: rotateY(180deg);"],
            双击: "归位",
            提示: false,
        },
        强制鼠标穿透: "",
    },
    代理: {
        mode: "direct",
        pacScript: "",
        proxyRules: "",
        proxyBypassRules: "",
    },
    主页面: {
        模式: "auto",
        复用: true,
        复用后聚焦: true,
        失焦关闭: false,
        简洁模式: false,
        显示图片区: 10,
        自动复制OCR: false,
        复制OCR后提示: false,
    },
    主页面大小: [800, 600, false],
    时间格式: "MM/DD hh:mm:ss",
    硬件加速: true,
    更新: {
        检查更新: true,
        频率: "start",
        模式: "小版本",
        忽略版本: "",
    },
    翻译: {
        翻译器: [],
        收藏: {
            fetch: [],
            文件: [],
        },
        常用语言: [],
    },
    额外截屏器: { 命令: "", 位置: "" },
    使用XDGDesktopPortal: false,
    自定义屏幕属性: [],
    连拍: {
        数: 5,
        间隔: 100,
    },
    广截屏: {
        模式: "自动",
        t: 800,
        方向: "y",
    },
    网络: {
        github镜像: {
            启用: true,
            api: githubMirrorList.api[
                Math.floor(Math.random() * githubMirrorList.api.length)
            ],
            base: githubMirrorList.base[
                Math.floor(Math.random() * githubMirrorList.base.length)
            ],
        },
    },
};
try {
    defaultSetting.保存.保存路径.图片 = app.getPath("pictures");
} catch (e) {
    console.error(e);
}

function matchBestLan() {
    const supportLan = getLans();
    const l = matchFitLan(app.getLocale(), supportLan);
    if (l) return l;
    return "zh-HANS";
}

// 增加设置项后，防止undefined
function fixSettingTree() {
    if (store.get("设置版本") === app.getVersion() && !dev) return;
    versionTrans();
    store.set("设置版本", app.getVersion());
    if (store.get("网络.github镜像.启用") === undefined)
        store.set("网络.github镜像.启用", matchBestLan() === "zh-HANS");
}

function versionTrans() {
    const version = store.get("设置版本");
    if (versionCompare(version, "14.1.0") <= 0) {
        const oldSetting = store.get("贴图.窗口.变换");
        if (typeof oldSetting === "string") {
            store.set("贴图.窗口.变换", [oldSetting]);
        }
    }
    if (versionCompare(version, "14.6.4") <= 0) {
        const ocr = store.get("离线OCR") as unknown;
        if (Array.isArray(ocr) && ocr.some((i) => Array.isArray(i))) {
            const newOcr: {
                id: string;
                name: string;
                detPath: string;
                recPath: string;
                dicPath: string;
                scripts: string[];
            }[] = [];
            for (const i of ocr) {
                if (Array.isArray(i)) {
                    newOcr.push({
                        id: i[0] === "默认" ? "0" : i[0],
                        name: i[0],
                        detPath: i[1],
                        recPath: i[2],
                        dicPath: i[3],
                        scripts: [],
                    });
                } else if (i && typeof i === "object") {
                    newOcr.push(i as (typeof newOcr)[number]);
                }
            }
            store.set("离线OCR", newOcr);
        }
        if (store.get("OCR.类型") === "默认") {
            store.set("OCR.类型", "0");
        }
    }
}

function githubPath(url: string): {
    type: GithubUrlType;
    path: string;
} {
    const u = url.replace("https://", "");
    if (u.startsWith("api.github.com"))
        return {
            path: u.replace("api.github.com", ""),
            type: "api",
        };
    if (u.startsWith("github.com"))
        return { path: u.replace("github.com", ""), type: "base" };
    return { path: url, type: "base" };
}

function githubUrl(_path: string, _type: GithubUrlType | "auto" = "auto") {
    const s = store.get("网络.github镜像");
    function ap(x: string) {
        return x.replace(/\/$/, "");
    }
    function bp(x: string) {
        return x.replace(/^\//, "");
    }
    if (!s.启用) {
        if (_type === "auto") return _path;
        return _type === "api"
            ? `https://api.github.com/${bp(_path)}`
            : `https://github.com/${bp(_path)}`;
    }
    const { path, type } =
        _type === "auto" ? githubPath(_path) : { path: _path, type: _type };
    if (type === "api") {
        return `${ap(s.api)}/${bp(path)}`;
    }
    if (type === "base") {
        return `${ap(s.base)}/${bp(path)}`;
    }
    return path;
}

mainOn("githubUrl", ([p, t]) => githubUrl(p, t));

async function fetchLatestMetadata(): Promise<unknown> {
    let lastError: unknown;
    for (const endpoint of LATEST_META_URLS) {
        try {
            const res = await fetch(endpoint);
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            return await res.json();
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError ?? new Error("Failed to fetch latest.json");
}

function checkUpdate(s手动检查?: boolean) {
    const version = app.getVersion();
    const m = store.get("更新.模式");
    fetchLatestMetadata()
        .then((re) => {
            const decision = evaluateLatestUpdate(re, {
                currentVersion: version,
                mode: m,
                ignoreVersion: store.get("更新.忽略版本"),
                manual: s手动检查,
            });
            if (decision.status === "invalid") {
                if (s手动检查) showVersion("err");
                return;
            }
            if (decision.status === "update") {
                showVersion({
                    v: decision.version,
                    url: decision.url,
                });
            } else if (decision.status === "up-to-date" && s手动检查) {
                showVersion();
            }
        })
        .catch(() => {
            if (s手动检查) showVersion("err");
        });
}

function showVersion(arg?: { v: string; url: string } | "err") {
    let title = "";
    let b = "";
    let url = RELEASE_PAGE_URL;
    if (arg) {
        if (arg === "err") {
            title = t("无法检查更新");
            b = t("请检查网络，稍后重试");
        } else {
            title = `${app.name} ${t("有新版本：")}${arg.v}`;
            b = `${t("点击下载")}`;
            url = arg.url;
        }
    } else {
        title = t("已是最新版本");
    }
    const notification = new Notification({
        title,
        body: b,
        icon: join(runPath, "assets/logo/64x64.png"),
    });
    notification.on("click", () => {
        shell.openExternal(url);
    });
    notification.show();
}

if (store.get("更新.频率") === "start") checkUpdate();
