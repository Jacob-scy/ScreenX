// biome-ignore format:
const { ipcRenderer, ipcMain} = require("electron") as typeof import("electron");

import type {
    Display,
    MessageBoxSyncOptions,
    NativeTheme,
    OpenDialogOptions,
} from "electron";
import { z } from "zod";
import type {
    BrowserAction,
    DingResize,
    DingStart,
    GithubUrlType,
    MainWinType,
    SaveLogEntry,
    SaveScreenshotResult,
    ShortcutStatusEntry,
    ToastPayload,
    setting,
    translateWinType,
    功能,
} from "../src/ShareTypes";
import { isSafeStorePath } from "./store/parse";

type Equals<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y
    ? 1
    : 2
    ? true
    : false;

// biome-ignore lint/suspicious/noExplicitAny: 相信ai
type IsVoidFunction<T> = T extends (...args: any[]) => any
    ? Equals<ReturnType<T>, void>
    : false;

type VoidKeys<M> = {
    [K in keyof M]: IsVoidFunction<M[K]> extends true ? K : never;
}[keyof M];

/**
 * store 通道（config.json 读写）的负载联合类型。
 * 原渲染进程直接走裸通道 "store"，现统一收敛到单入口 "ipc" + key "store"，
 * 由 storeIpcArgsSchema 在 mainOn 注册时做运行时校验。
 */
export type StoreIpc =
    | { type: "get"; path: string }
    // biome-ignore lint/suspicious/noExplicitAny: 写入值随各设置项形态变化，结构由 zod schema 运行时校验
    | { type: "set"; path: string; value: any }
    | { type: "path" }
    | { type: "getAll" }
    // biome-ignore lint/suspicious/noExplicitAny: 写入值随各设置项形态变化，结构由 zod schema 运行时校验
    | { type: "setAll"; value: any };

const safeStorePathSchema = z.string().refine(isSafeStorePath);

/** store 通道单条目负载的 zod 校验 schema（与 StoreIpc 一一对应） */
export const storeIpcSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("get"), path: safeStorePathSchema }),
    z.object({
        type: z.literal("set"),
        path: safeStorePathSchema,
        value: z.unknown(),
    }),
    z.object({ type: z.literal("path") }),
    z.object({ type: z.literal("getAll") }),
    z.object({ type: z.literal("setAll"), value: z.unknown() }),
]);

/** store 通道完整负载（参数数组）的 zod 校验 schema，供 mainOn 第三参数使用 */
export const storeIpcArgsSchema = z.tuple([storeIpcSchema]);

/** saveLog 通道单条目负载的 zod 校验 schema */
export const saveLogEntrySchema = z.object({
    level: z.enum(["info", "warn", "error"]),
    source: z.string().min(1).max(64),
    step: z.string().min(1).max(120),
    traceId: z.string().max(80).optional(),
    timestamp: z.string().max(64).optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    error: z
        .object({
            name: z.string().max(120).optional(),
            message: z.string().max(1000),
            stack: z.string().max(4000).optional(),
        })
        .optional(),
});

export const saveLogArgsSchema = z.tuple([saveLogEntrySchema]);

type Message = {
    clip_show: () => void;
    clip_close: () => void;
    clip_ocr: (img: string, type: string) => void;
    clip_hide: () => void;
    clip_save: (ext: string) => string;
    clip_ding: (
        img: string,
        type: "translate" | "ding",
        rect: { w: number; h: number; x: number; y: number },
    ) => void;
    getMousePos: () => {
        ab: { x: number; y: number };
        po: { x: number; y: number };
    };
    save_file_path: (type: string) => string;
    save_screenshot_file: (
        filePath: string,
        data: Uint8Array,
        options?: { copyToClipboard?: boolean },
    ) => SaveScreenshotResult;
    save_error_dialog: (filePath: string, reason: string) => "retry" | "back";
    openSavedFolder: (targetPath: string) => boolean;
    openLogsDir: () => boolean;
    saveLog: (entry: SaveLogEntry) => void;
    getDefaultPicturesDir: () => string;
    toastShow: (payload: ToastPayload) => void;
    toastReady: () => void;
    ok_save: (m: string) => void;
    clip_stop_long: () => void;
    mac_long_state: (running: boolean) => void;
    clip_switch_screen: (displayId: number) => void;
    clip_init: (
        displays: Electron.Display[],
        imgBuffer: Buffer | undefined,
        mainid: number,
        act: 功能 | undefined,
        reqId?: string,
        macDisplayBuffers?: Record<number, Uint8Array>,
    ) => void;
    open_this_browser: (window_name: number, url: string) => void;
    edit_pic: (img: Buffer<ArrayBufferLike>) => void;
    dialogMessage: (op: MessageBoxSyncOptions) => number;
    openUrl: (url: string) => void;
    noti: (op: { body: string; title: string }) => void;
    windowClose: () => void;
    windowMax: () => void;
    windowTop: (ignore: boolean) => void;
    windowTopest: (ignore: boolean) => void;
    windowIgnoreMouse: (top: boolean) => void;
    windowShow: () => void;
    runPath: () => string;
    systemLan: () => string;
    /** 设置存储通道，负载结构见 StoreIpc / storeIpcArgsSchema */
    // biome-ignore lint/suspicious/noExplicitAny: 各 type 分支返回值形态不同，由调用侧按 type 断言
    store: (x: StoreIpc) => any;
    feedbackBug: (op?: {
        title?: string;
        main?: string;
        steps?: string;
        expected?: string;
        more?: string;
    }) => string;
    feedbackFeature: (op?: {
        title?: string;
        main?: string;
    }) => string;
    selectPath: (
        defalutPath: string,
        p: OpenDialogOptions["properties"],
    ) => string;
    tabView: (id: number, type: BrowserAction) => void;
    tabViewSize: (size: { top: number; bottom: number }) => void;
    viewEvent: (type: BrowserAction | "add_history" | "browser") => void;
    hotkey:
        | ((
              type: "快捷键",
              name: keyof setting["快捷键"],
              key: string,
          ) => boolean)
        | ((type: "快捷键2", name: 功能, key: string) => boolean);
    getShortcutStatuses: () => Record<string, ShortcutStatusEntry>;
    shortcutStatusUpdated: (
        statuses: Record<string, ShortcutStatusEntry>,
    ) => void;
    reloadMainFromSetting: () => void;
    openSetting: (tab?: string) => void;
    settingSelectTab: (tab: string) => void;
    macPermissionStatus: () => { screen: string; accessibility: boolean };
    macOpenPrivacySettings: (kind: "screen" | "accessibility") => void;
    getDefaultSetting: () => setting;
    reload: () => void;
    exit: () => void;
    clearStorage: () => void;
    clearCache: () => void;
    move_user_data: (target: string) => void;
    getAutoStart: () => boolean;
    setAutoStart: (value: boolean) => void;
    theme: (t: NativeTheme["themeSource"]) => void;
    dingIgnore: (ignore: boolean) => void;
    dingShare: (
        data:
            | { type: "close"; id: string; closeAll: boolean }
            | { type: "move_start"; more: DingStart }
            | { type: "move_end" }
            | { type: "back"; id: string }
            | { type: "resize"; more: DingResize },
    ) => void;
    addDing: (
        wid: number,
        x: number,
        y: number,
        w: number,
        h: number,
        url: string,
        type: "translate" | "ding",
    ) => void;
    dingMouse: (x: number, y: number) => void;
    editorInit: (name: number, list: MainWinType) => void;
    browserNew: (id: number, url: string) => void;
    browserTitle: (id: number, title: string) => void;
    browserIcon: (id: number, icon: string) => void;
    browserUrl: (id: number, url: string) => void;
    browserLoad: (id: number, load: boolean) => void;
    userDataPath: () => string;
    isPortableMode: () => boolean;
    githubUrl: (path: string, _type?: GithubUrlType | "auto") => string;
    getScreens: () => Display[];
    getLogs: () => {
        from: "screenShot" | "ding" | "mainWindow";
        message: string;
        type: "info" | "warning" | "error";
        lineCount: number;
    }[];
    trigger_screenshot: () => void;
    trigger_long_screenshot: () => void;
    isMacAccessibilityTrusted: () => boolean;
};

const name = "ipc";
const invokeName = "ipc_invoke";

// biome-ignore lint/suspicious/noExplicitAny: <explanation>
const renderOnData = new Map<string, ((data: any) => void)[]>();
const mainOnData = new Map<
    string,
    // biome-ignore lint/suspicious/noExplicitAny: <explanation>
    ((data: any, event: any) => any)[]
>();

function mainSend<K extends keyof Message>(
    webContents: Electron.WebContents | undefined,
    key: K,
    data: Parameters<Message[K]>,
): void {
    webContents?.send(name, key, data);
}

function renderOn<K extends keyof Message>(
    key: K,
    callback: (data: Parameters<Message[K]>) => void,
) {
    const callbacks = renderOnData.get(key) || [];
    callbacks.push(callback);
    renderOnData.set(key, callbacks);
}

function renderSend<K extends keyof Message>(
    key: K,
    data: Parameters<Message[K]>,
): void {
    ipcRenderer.send(name, key, data);
}

function renderSendSync<K extends keyof Message>(
    key: K,
    data: Parameters<Message[K]>,
): ReturnType<Message[K]> {
    return ipcRenderer.sendSync(name, key, data);
}

/**
 * 异步请求-响应 IPC（基于 ipcRenderer.invoke / ipcMain.handle）：
 * 适用于原生对话框（showSaveDialog / showOpenDialog / showMessageBox）与大文件写盘，
 * 避免 Windows 上 sendSync 阻塞渲染线程与原生模态消息循环互锁。
 */
function renderInvoke<K extends keyof Message>(
    key: K,
    data: Parameters<Message[K]>,
): Promise<ReturnType<Message[K]>> {
    return ipcRenderer.invoke(invokeName, key, data);
}

function mainOn<K extends keyof Message>(
    key: K,
    callback: (
        data: Parameters<Message[K]>,
        event: Electron.IpcMainEvent,
    ) => ReturnType<Message[K]> | Promise<ReturnType<Message[K]>>,
    schema?: z.ZodType<Parameters<Message[K]>>,
) {
    const callbacks = mainOnData.get(key) || [];
    const guarded: (
        data: Parameters<Message[K]>,
        event: Electron.IpcMainEvent,
    ) => any = schema
        ? async (data, event) => {
              const parsed = schema.safeParse(data);
              if (!parsed.success) {
                  console.warn(
                      `[ipc] ${String(key)} 参数校验失败，已丢弃: ${parsed.error.message}`,
                  );
                  return undefined;
              }
              return callback(parsed.data, event);
          }
        : callback;
    callbacks.push(guarded);
    mainOnData.set(key, callbacks);
}

/**
 * 渲染进程之间的通信，主进程起到中转作用
 */
function mainOnReflect<K extends VoidKeys<Message>>(
    key: K,
    callback: (
        data: Parameters<Message[K]>,
        event: Electron.IpcMainEvent,
    ) => Electron.WebContents[],
) {
    // @ts-ignore 适用于无返回的函数
    mainOn(key, async (data, event) => {
        const webContents = await callback(data, event);
        if (webContents) {
            for (const wc of webContents) {
                wc.send(name, key, data);
            }
        }
    });
}

ipcRenderer?.on(name, (event, key, data) => {
    const callbacks = renderOnData.get(key);
    if (callbacks) {
        for (const callback of callbacks) {
            callback(data);
        }
    } else {
        console.log(`ipcRenderer.on: ${key} not found`);
    }
});

type IpcSenderEvent = Pick<Electron.IpcMainEvent, "sender" | "senderFrame">;

/**
 * 取 IPC 事件对应的渲染进程页面 URL。
 * 主路径为 event.sender.getURL()；senderFrame 自 Electron 43 起废弃，仅作兜底。
 */
function getSenderUrl(event: IpcSenderEvent): string {
    try {
        const url = event.sender.getURL();
        if (url) return url;
    } catch {
        // getURL 不可用（异常或缺失）时走 senderFrame 兜底
    }
    return (event.senderFrame as { url?: string } | undefined)?.url ?? "";
}

/**
 * 校验 IPC 消息是否来自可信的渲染进程页面：
 * - file: 协议（生产包页面由 loadFile 加载）
 * - http:/https: 且 hostname 为 localhost / 127.0.0.1（electron-vite dev server）
 * 其余来源（远程页面、自定义协议、无法解析的 URL）一律视为不可信。
 */
export function isTrustedIpcSender(event: IpcSenderEvent): boolean {
    let parsed: URL;
    try {
        parsed = new URL(getSenderUrl(event));
    } catch {
        return false;
    }
    if (parsed.protocol === "file:") return true;
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return (
            parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1"
        );
    }
    return false;
}

type IpcDiagnosticHook = (info: {
    level: "info" | "warn" | "error";
    step: string;
    meta?: Record<string, unknown>;
    error?: unknown;
}) => void;

const SAVE_TRACED_IPC_KEYS = new Set<string>([
    "clip_hide",
    "clip_show",
    "clip_close",
    "clip_save",
    "save_file_path",
    "save_screenshot_file",
    "save_error_dialog",
    "openSavedFolder",
    "toastReady",
    "toastShow",
    "ok_save",
]);

let ipcDiagnosticHook: IpcDiagnosticHook | null = null;

export function setIpcDiagnosticHook(hook: IpcDiagnosticHook | null): void {
    ipcDiagnosticHook = hook;
}

function emitIpcDiagnostic(
    level: "info" | "warn" | "error",
    step: string,
    meta?: Record<string, unknown>,
    error?: unknown,
): void {
    try {
        ipcDiagnosticHook?.({ level, step, meta, error });
    } catch {
        // 诊断钩子异常不得影响 IPC 分发
    }
}

/**
 * 单入口分发器工厂：渲染→主的全部 IPC 都经此处的 sender 可信校验与异常兜底。
 * 抽成工厂函数以便测试在无 Electron 运行时直接驱动同一份逻辑。
 */
export function createIpcMainHandler() {
    return async (
        event: Electron.IpcMainEvent,
        key: unknown,
        data: unknown,
    ): Promise<void> => {
        let returnAssigned = false;
        const keyStr = String(key);
        const traceSave = SAVE_TRACED_IPC_KEYS.has(keyStr);
        try {
            if (!isTrustedIpcSender(event)) {
                const senderUrl = getSenderUrl(event);
                console.warn(
                    `[ipc] 已拒绝不可信来源的 IPC 消息: key=${keyStr} url=${senderUrl}`,
                );
                emitIpcDiagnostic("warn", "ipc_send_rejected_untrusted", {
                    key: keyStr,
                    senderUrl,
                });
                return;
            }
            if (traceSave) {
                emitIpcDiagnostic("info", "ipc_send_recv", {
                    key: keyStr,
                    argCount: Array.isArray(data) ? data.length : 0,
                });
            }
            const callbacks = mainOnData.get(key as string);
            if (callbacks) {
                for (const callback of callbacks) {
                    try {
                        const result = await callback(data, event);
                        if (result !== undefined) {
                            event.returnValue = result;
                            returnAssigned = true;
                        }
                    } catch (error) {
                        // 同步通道（sendSync）下，未捕获异常会导致 returnValue 永不设置、
                        // 渲染进程无限期挂起，因此在此捕获异常并由 finally 统一兜底赋值
                        console.error(
                            `[ipc] 处理器抛出异常: key=${keyStr}`,
                            error,
                        );
                        emitIpcDiagnostic(
                            "error",
                            "ipc_send_handler_throw",
                            { key: keyStr },
                            error,
                        );
                    }
                }
            } else {
                console.log(`ipcMain.on: ${keyStr} not found`);
                if (traceSave) {
                    emitIpcDiagnostic("warn", "ipc_send_handler_missing", {
                        key: keyStr,
                    });
                }
            }
        } finally {
            if (!returnAssigned) {
                event.returnValue = undefined;
            }
        }
    };
}

/**
 * 异步 invoke 分发器工厂：与 createIpcMainHandler 复用同一份 mainOnData 与可信来源白名单，
 * 不阻塞渲染进程线程，专门承载原生文件对话框、弹窗与二进制落盘等异步主进程操作。
 */
export function createIpcInvokeHandler() {
    return async (
        event: IpcSenderEvent,
        key: unknown,
        data: unknown,
    ): Promise<unknown> => {
        const keyStr = String(key);
        const traceSave = SAVE_TRACED_IPC_KEYS.has(keyStr);
        if (!isTrustedIpcSender(event)) {
            const senderUrl = getSenderUrl(event);
            console.warn(
                `[ipc] 已拒绝不可信来源的 IPC invoke: key=${keyStr} url=${senderUrl}`,
            );
            emitIpcDiagnostic("warn", "ipc_invoke_rejected_untrusted", {
                key: keyStr,
                senderUrl,
            });
            return undefined;
        }
        const callbacks = mainOnData.get(key as string);
        if (!callbacks) {
            console.log(`ipcMain.handle: ${keyStr} not found`);
            if (traceSave) {
                emitIpcDiagnostic("warn", "ipc_invoke_handler_missing", {
                    key: keyStr,
                });
            }
            return undefined;
        }
        if (traceSave) {
            emitIpcDiagnostic("info", "ipc_invoke_recv", {
                key: keyStr,
                argCount: Array.isArray(data) ? data.length : 0,
            });
        }
        let lastResult: unknown = undefined;
        for (const callback of callbacks) {
            try {
                const result = await callback(data, event);
                if (result !== undefined) {
                    lastResult = result;
                }
            } catch (error) {
                console.error(
                    `[ipc] invoke 处理器抛出异常: key=${keyStr}`,
                    error,
                );
                emitIpcDiagnostic(
                    "error",
                    "ipc_invoke_handler_throw",
                    { key: keyStr },
                    error,
                );
            }
        }
        if (traceSave) {
            emitIpcDiagnostic("info", "ipc_invoke_done", {
                key: keyStr,
                hasResult: lastResult !== undefined,
                resultType: typeof lastResult,
            });
        }
        return lastResult;
    };
}

ipcMain?.on(name, createIpcMainHandler());
ipcMain?.handle(invokeName, createIpcInvokeHandler());

export {
    mainSend,
    renderOn,
    renderSend,
    renderSendSync,
    renderInvoke,
    mainOn,
    mainOnReflect,
};
