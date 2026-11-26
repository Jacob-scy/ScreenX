const { ipcRenderer, nativeImage, shell, dialog, desktopCapturer } =
    require("electron") as typeof import("electron");
import child_process from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { MessageBoxSyncOptions, NativeImage } from "electron";
import { renderSendSync } from "../../../lib/ipc";
import { tryxAwait } from "../../../lib/utils";
import { waylandShotInit } from "./waylandShot";

type ReturnData = {
    bounds: { x: number; y: number; width: number; height: number };
    size: { width: number; height: number };
    scaleFactor: number;
    id: number;
    capture: () => Promise<{
        toImageData: () => ImageData;
        toNativeImage: () => Electron.NativeImage;
    }>;
};

function d(op: MessageBoxSyncOptions) {
    if (ipcRenderer) {
        return renderSendSync("dialogMessage", [op]);
    }
    return dialog.showMessageBoxSync(op);
}

let _t: (t: string) => string = (t) => t;

let Screenshots: typeof import("node-screenshots");

function getCenterDistance(
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
): number {
    const centerA = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
    const centerB = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    return Math.sqrt(
        (centerA.x - centerB.x) ** 2 + (centerA.y - centerB.y) ** 2,
    );
}

let _command: string | undefined;
let commandSavePath = "/dev/shm/screenx-img.png";
let _useXDGDesktopProtal = false;

const UNQUOTED_SHELL_META = /[;|&`$<>]/;
const BATCH_SCRIPT_EXT = /\.(bat|cmd)$/i;

export class InvalidScreenshotCommandError extends Error {
    constructor() {
        super("Invalid screenshot command");
        this.name = "InvalidScreenshotCommandError";
    }
}

/**
 * 将外部截屏器配置命令切分为可执行文件与参数数组（不经过 Shell 解析）：
 * - 支持单引号与双引号包裹含空格路径，保留 Windows 路径中的反斜杠
 * - 拒绝未加引号的管道、重定向、命令连接符等 Shell 元字符、未闭合引号及 .bat/.cmd 批处理文件
 */
export function parseCommandArgv(
    command: string,
): { file: string; args: string[] } | null {
    const trimmed = command.trim();
    if (!trimmed || trimmed.includes("\n") || trimmed.includes("\r")) {
        return null;
    }

    const tokens: string[] = [];
    let current = "";
    let quote: "'" | '"' | null = null;
    let hasQuotedSegment = false;

    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (quote !== null) {
            if (ch === "\\" && trimmed[i + 1] === quote) {
                current += quote;
                i++;
            } else if (ch === quote) {
                quote = null;
            } else {
                current += ch;
            }
            continue;
        }

        if (ch === "'" || ch === '"') {
            quote = ch;
            hasQuotedSegment = true;
            continue;
        }

        if (/\s/.test(ch)) {
            if (current.length > 0 || hasQuotedSegment) {
                tokens.push(current);
                current = "";
                hasQuotedSegment = false;
            }
            continue;
        }

        if (UNQUOTED_SHELL_META.test(ch)) {
            return null;
        }

        current += ch;
    }

    if (quote !== null) {
        return null;
    }
    if (current.length > 0 || hasQuotedSegment) {
        tokens.push(current);
    }
    if (tokens.length === 0 || !tokens[0]) {
        return null;
    }
    const normalizedBin = tokens[0].trim().replace(/\.+$/, "");
    if (!normalizedBin || BATCH_SCRIPT_EXT.test(normalizedBin)) {
        return null;
    }

    return {
        file: tokens[0],
        args: tokens.slice(1),
    };
}

function init(
    command: { c: string; path?: string },
    feedback?: (m: string) => string,
    t?: (t: string) => string,
    useXDGDesktopProtal?: boolean,
) {
    _command = command.c;
    if (command.path) commandSavePath = command.path;
    if (t) _t = t;
    if (!_command)
        try {
            Screenshots = require("node-screenshots");
        } catch (error) {
            if (process.platform === "win32") {
                const id = d({
                    message: `${_t("截屏需要VS运行库才能正常使用")}\n${_t("是否需要从微软官网（https://aka.ms/vs）下载？")}`,
                    buttons: [_t("取消"), _t("下载")],
                    defaultId: 1,
                } as MessageBoxSyncOptions);
                if (id === 1) {
                    shell.openExternal(
                        `https://aka.ms/vs/17/release/vc_redist.${process.arch}.exe`,
                    );
                }
            } else {
                const me =
                    error && typeof error === "object" && "message" in error
                        ? (error.message as string)
                        : String(error);
                let m = `${_t("截屏库加载时遇到错误：")}\n${me}`;
                if (me.includes("GLIBC_")) {
                    m = `${_t("需要glibc")}${me.match(/GLIBC_([0-9.]+)/)?.[1]}\n${_t("请尝试更新glibc版本")}\n${_t("或者设置外部截屏器")}`;
                }
                const id = d({
                    message: m,
                    buttons: [_t("取消"), _t("反馈")],
                    defaultId: 1,
                });
                const f =
                    feedback ??
                    ((m: string) =>
                        renderSendSync("feedbackBug", [
                            {
                                title: "截屏库调用错误",
                                main: "截屏库调用错误",
                                steps: "截屏",
                                more: m,
                            },
                        ]));

                if (id === 1) {
                    shell.openExternal(f(me));
                }
            }
        }
    if (useXDGDesktopProtal) _useXDGDesktopProtal = true;
    return dispaly2screen;
}

async function dispaly2screen(
    displays?: Electron.Display[],
    imgBuffer?: Buffer,
): Promise<{
    screen: ReturnData[];
    window: { rect: { x: number; y: number; w: number; h: number } }[];
    type: "normal" | "img" | "command";
}> {
    let buffer = imgBuffer;

    if (!buffer && _command) {
        const fs = require("node:fs") as typeof import("node:fs");
        // biome-ignore format:
        const { execFileSync } = require("node:child_process") as typeof import("node:child_process");
        const x: ReturnData = {
            bounds: displays?.[0]?.bounds ?? {
                x: 0,
                y: 0,
                width: 0,
                height: 0,
            },
            size: displays?.[0]?.bounds ?? { width: 0, height: 0 },
            scaleFactor: displays?.[0]?.scaleFactor ?? 1,
            id: displays?.[0]?.id ?? -1,
            capture: async () => {
                const command = _command as string;
                try {
                    const parsed = parseCommandArgv(command);
                    if (!parsed) {
                        throw new InvalidScreenshotCommandError();
                    }
                    const path = commandSavePath;
                    fs.rm(path, () => {});
                    execFileSync(parsed.file, parsed.args, {
                        windowsHide: true,
                    });
                    buffer = fs.readFileSync(path);
                    fs.rm(path, () => {});
                } catch (error) {
                    const msg =
                        error instanceof InvalidScreenshotCommandError
                            ? _t(
                                  "不支持管道、重定向或批处理文件，请直接填写可执行文件及参数",
                              )
                            : _t("命令运行出错，无法读取截屏，请检查设置");
                    d({
                        message: msg,
                        buttons: [_t("确定")],
                    } as MessageBoxSyncOptions);

                    return {
                        toImageData: () => emptyImageData(),
                        toNativeImage: () => nativeImage.createEmpty(),
                    };
                }

                const data = toCanvas(buffer);
                const image = data.image;
                const s = image.getSize();
                x.bounds = { x: 0, y: 0, width: s.width, height: s.height };
                x.size = { width: s.width, height: s.height };
                x.scaleFactor = 1;
                return {
                    toImageData: () => data.data,
                    toNativeImage: () => data.image,
                };
            },
        };
        return { screen: [x], window: [], type: "command" };
    }
    if (buffer) {
        const data = toCanvas(buffer);
        const image = data.image;
        const s = image.getSize();
        const primary = displays?.[0];
        // 传入图片（如贴图编辑）时：按图片实际像素建立画布、1:1 编辑，
        // 而不是按主屏尺寸（否则小图会被塞进全屏画布导致“编辑不可用”）。
        const size = { width: s.width, height: s.height };
        return {
            screen: [
                {
                    bounds: { x: 0, y: 0, ...size },
                    size,
                    scaleFactor: 1,
                    id: primary?.id ?? 0,
                    capture: async () => ({
                        toImageData: () => data.data,
                        toNativeImage: () => data.image,
                    }),
                },
            ],
            window: [],
            type: "img",
        };
    }

    if (process.platform === "linux" && _useXDGDesktopProtal) {
        // biome-ignore format:
        const fs = require("node:fs/promises") as typeof import("node:fs/promises");
        const c = await waylandShotInit();
        const allScreens: ReturnData[] = [];
        const empty = {
            toImageData: () => emptyImageData(),
            toNativeImage: () => nativeImage.createEmpty(),
        };
        if (displays)
            for (const d of displays) {
                const x: ReturnData = {
                    bounds: d.bounds,
                    size: d.size,
                    scaleFactor: d.scaleFactor,
                    id: d.id,
                    capture: async () => {
                        const imgPath = await c.capture();
                        if (!imgPath) return empty;

                        const [imgBuffer] = await tryxAwait(() =>
                            fs.readFile(imgPath),
                        );
                        if (imgBuffer === null) return empty;
                        const data = toCanvas(imgBuffer);
                        const image = data.image;
                        fs.rm(imgPath);
                        // 在kde和gnome上，其他桌面环境也如此，获取的是多屏拼接图像
                        // 存在不同缩放时，会保证任何屏幕物理像素都被截取，缩放后几何关系表留
                        // 即选取缩放数值最大的作为基准，其物理像素不能舍去，其他屏幕放大（得到更多像素）
                        // 存在放大后缩小的模糊问题
                        const globalScale = Math.max(
                            ...displays.map((i) => i.scaleFactor),
                        );
                        const pix = {
                            x: d.bounds.x * globalScale,
                            y: d.bounds.y * globalScale,
                            height: d.bounds.height * globalScale,
                            width: d.bounds.width * globalScale,
                        };
                        const pixScreen = image.crop(pix);
                        const phy = pixScreen.resize({
                            width: d.bounds.width * d.scaleFactor,
                            height: d.bounds.height * d.scaleFactor,
                            quality: "best",
                        });

                        return {
                            toImageData: () => nImage2Imagedata(phy).data,
                            toNativeImage: () => {
                                return pixScreen;
                            },
                        };
                    },
                };
                allScreens.push(x);
            }
        else {
            allScreens.push({
                bounds: { x: 0, y: 0, width: 0, height: 0 },
                size: { width: 0, height: 0 },
                scaleFactor: 1,
                id: -1,
                capture: async () => empty,
            });
        }
        return { screen: allScreens, type: "normal", window: [] };
    }

    let screens: ReturnType<typeof Screenshots.Monitor.all> = [];
    try {
        screens = Screenshots.Monitor.all();
    } catch (error) {
        console.error("Monitor.all 失败:", error);
    }
    let windows: ReturnType<typeof Screenshots.Window.all> = [];
    try {
        windows = Screenshots.Window.all();
    } catch (error) {
        console.warn("Window.all 失败，降级为空窗口列表:", error);
    }

    const allScreens: ReturnData[] = [];

    // 使用displays作为参考，优化匹配方式

    function getWinCapturePath(): string | null {
        if (process.platform !== "win32") return null;
        const proc = process as unknown as { resourcesPath?: string };
        const candidates = [
            path.join(process.cwd(), "resources", "bin", "wincapture.exe"),
            path.join(
                __dirname,
                "..",
                "..",
                "resources",
                "bin",
                "wincapture.exe",
            ),
            path.join(
                __dirname,
                "..",
                "..",
                "..",
                "resources",
                "bin",
                "wincapture.exe",
            ),
            proc.resourcesPath
                ? path.join(proc.resourcesPath, "bin", "wincapture.exe")
                : null,
            proc.resourcesPath
                ? path.join(
                      proc.resourcesPath,
                      "resources",
                      "bin",
                      "wincapture.exe",
                  )
                : null,
        ].filter(Boolean) as string[];

        for (const p of candidates) {
            if (fs.existsSync(p)) return p;
        }
        return null;
    }

    async function captureNativeWindows(
        display?:
            | Electron.Display
            | {
                  bounds: {
                      x?: number;
                      y?: number;
                      width: number;
                      height: number;
                  };
                  scaleFactor?: number;
                  id?: number;
              },
    ): Promise<{
        toImageData: () => ImageData;
        toNativeImage: () => Electron.NativeImage;
    } | null> {
        const exe = getWinCapturePath();
        if (!exe) return null;

        return new Promise((resolve) => {
            let args: string[] = [];
            if (display?.bounds) {
                const sf = display.scaleFactor || 1;
                const x = Math.round((display.bounds.x || 0) * sf);
                const y = Math.round((display.bounds.y || 0) * sf);
                const w = Math.round(display.bounds.width * sf);
                const h = Math.round(display.bounds.height * sf);
                args = [String(x), String(y), String(w), String(h), "-"];
            }

            child_process.execFile(
                exe,
                args,
                { encoding: "buffer", maxBuffer: 50 * 1024 * 1024 },
                (err, stdout) => {
                    if (err || !stdout || stdout.length === 0) {
                        console.warn("wincapture error:", err);
                        resolve(null);
                        return;
                    }
                    try {
                        const img = nativeImage.createFromBuffer(stdout);
                        if (img && !img.isEmpty()) {
                            const data = nImage2Imagedata(img);
                            resolve({
                                toImageData: () => data.data,
                                toNativeImage: () => img,
                            });
                            return;
                        }
                    } catch (ex) {
                        console.warn("parse wincapture stdout failed:", ex);
                    }
                    resolve(null);
                },
            );
        });
    }

    async function safeCaptureFromMonitor(
        matchedScreen?: import("node-screenshots").Monitor,
        display?:
            | Electron.Display
            | {
                  bounds: {
                      width: number;
                      height: number;
                      x?: number;
                      y?: number;
                  };
                  scaleFactor: number;
                  id?: number;
              },
    ): Promise<{
        toImageData: () => ImageData;
        toNativeImage: () => Electron.NativeImage;
    }> {
        // 1. Windows 环境下优先使用原生高分辨率 wincapture 引擎
        if (process.platform === "win32") {
            try {
                const nativeResult = await captureNativeWindows(display);
                if (nativeResult) {
                    console.log(
                        "[SCREENSHOT_BACKEND: WIN_NATIVE] Real physical desktop capture SUCCESS",
                    );
                    return nativeResult;
                }
            } catch (e) {
                console.warn(
                    "captureNativeWindows failed, trying fallback:",
                    e,
                );
            }
        }

        // 2. 备选：node-screenshots
        if (matchedScreen) {
            try {
                const data = await matchedScreen.captureImage();
                if (data && data.width > 0 && data.height > 0) {
                    console.log(
                        "[SCREENSHOT_BACKEND: NODE_SCREENSHOTS] Real capture SUCCESS",
                    );
                    return {
                        toImageData: () =>
                            toCanvas2(
                                data.toRawSync(true),
                                data.width,
                                data.height,
                            ),
                        toNativeImage: () => {
                            return nativeImage.createFromBuffer(
                                data.toPngSync(true),
                            );
                        },
                    };
                }
            } catch (e) {
                console.warn(
                    "node-screenshots capture failed, trying desktopCapturer fallback:",
                    e,
                );
            }
        }

        // 3. 备选：desktopCapturer
        if (display && desktopCapturer) {
            try {
                const targetW = Math.round(
                    display.bounds.width * (display.scaleFactor || 1),
                );
                const targetH = Math.round(
                    display.bounds.height * (display.scaleFactor || 1),
                );
                const sources = await desktopCapturer.getSources({
                    types: ["screen"],
                    thumbnailSize: { width: targetW, height: targetH },
                });
                if (sources && sources.length > 0) {
                    const matchedSource =
                        sources.find(
                            (s) =>
                                display.id &&
                                String(s.display_id) === String(display.id),
                        ) || sources[0];
                    if (matchedSource && !matchedSource.thumbnail.isEmpty()) {
                        console.log(
                            "[SCREENSHOT_BACKEND: DESKTOP_CAPTURER] Real capture SUCCESS",
                        );
                        const nImg = matchedSource.thumbnail;
                        return {
                            toImageData: () => nImage2Imagedata(nImg).data,
                            toNativeImage: () => nImg,
                        };
                    }
                }
            } catch (err) {
                console.warn("desktopCapturer fallback failed:", err);
            }
        }

        console.error(
            "[SCREENSHOT_CAPTURE_FAILED] All backends failed to capture desktop pixels",
        );
        return {
            toImageData: () => emptyImageData(),
            toNativeImage: () => nativeImage.createEmpty(),
        };
    }

    if (screens.length === 0) {
        if (displays && displays.length > 0) {
            for (const display of displays) {
                const x: ReturnData = {
                    bounds: display.bounds,
                    size: {
                        width: display.bounds.width,
                        height: display.bounds.height,
                    },
                    scaleFactor: display.scaleFactor,
                    id: display.id,
                    capture: () => safeCaptureFromMonitor(undefined, display),
                };
                allScreens.push(x);
            }
        } else {
            allScreens.push({
                bounds: { x: 0, y: 0, width: 0, height: 0 },
                size: { width: 0, height: 0 },
                scaleFactor: 1,
                id: -1,
                capture: async () => ({
                    toImageData: () => emptyImageData(),
                    toNativeImage: () => nativeImage.createEmpty(),
                }),
            });
        }
    } else if (process.platform === "darwin" && (displays?.length ?? 0) > 0) {
        const usedScreenIds = new Set<number>();
        for (const display of displays!) {
            let matchedScreen = screens.find(
                (s) => s.id() === display.id && !usedScreenIds.has(s.id()),
            );
            if (!matchedScreen) {
                let minDistance = Number.POSITIVE_INFINITY;
                for (const s of screens) {
                    if (usedScreenIds.has(s.id())) continue;
                    const screenBounds = {
                        x: s.x(),
                        y: s.y(),
                        width: s.width(),
                        height: s.height(),
                    };
                    const distance = getCenterDistance(
                        display.bounds,
                        screenBounds,
                    );
                    if (distance < minDistance) {
                        minDistance = distance;
                        matchedScreen = s;
                    }
                }
            }
            if (matchedScreen) {
                usedScreenIds.add(matchedScreen.id());
            }
            allScreens.push({
                bounds: display.bounds,
                size: {
                    width: display.bounds.width,
                    height: display.bounds.height,
                },
                scaleFactor: display.scaleFactor,
                id: display.id,
                capture: () => safeCaptureFromMonitor(matchedScreen, display),
            });
        }
    } else if (
        (displays?.length ?? 0) > 0 &&
        displays?.length === screens.length
    ) {
        // 以displays为基准进行匹配

        // 先尝试id匹配
        const screenIds = screens.map((i) => i.id());
        if (
            screenIds.toSorted().join(",") ===
            displays
                .map((i) => i.id)
                .toSorted()
                .join(",")
        ) {
            for (const display of displays) {
                const matchedScreen = screens.find(
                    (s) => s.id() === display.id,
                )!;

                const x: ReturnData = {
                    bounds: display.bounds,
                    size: {
                        width: display.bounds.width,
                        height: display.bounds.height,
                    },
                    scaleFactor: display.scaleFactor,
                    id: display.id,
                    capture: () =>
                        safeCaptureFromMonitor(matchedScreen, display),
                };
                allScreens.push(x);
            }
        } else {
            for (const display of displays) {
                const matchedScreens = new Set<number>();
                let matchedScreen = screens[0];

                // 如果id匹配不上，用xy宽高匹配屏幕中心点
                let minDistance = Number.POSITIVE_INFINITY;
                for (const screen of screens) {
                    if (matchedScreens.has(screen.id())) {
                        continue; // 跳过已匹配的screen
                    }
                    const screenBounds = {
                        x: screen.x(),
                        y: screen.y(),
                        width: screen.width(),
                        height: screen.height(),
                    };
                    const distance = getCenterDistance(
                        display.bounds,
                        screenBounds,
                    );
                    if (distance < minDistance) {
                        minDistance = distance;
                        matchedScreen = screen;
                    }
                }

                matchedScreens.add(matchedScreen.id());
                const x: ReturnData = {
                    bounds: display.bounds,
                    size: {
                        width: display.bounds.width,
                        height: display.bounds.height,
                    },
                    scaleFactor: display.scaleFactor,
                    id: display.id,
                    capture: () =>
                        safeCaptureFromMonitor(matchedScreen, display),
                };
                allScreens.push(x);
            }
        }
    } else {
        // 如果没有displays，使用screens（但信息可能不正确）
        for (const screen of screens) {
            const x: ReturnData = {
                bounds: {
                    x: screen.x(),
                    y: screen.y(),
                    width: screen.width(),
                    height: screen.height(),
                },
                size: { width: screen.width(), height: screen.height() },
                scaleFactor: screen.scaleFactor(),
                id: screen.id(),
                capture: () => safeCaptureFromMonitor(screen),
            };
            allScreens.push(x);
        }
    }

    const safeWindows: {
        rect: { x: number; y: number; w: number; h: number };
    }[] = [];
    for (const w of windows) {
        try {
            safeWindows.push({
                rect: { x: w.x(), y: w.y(), w: w.width(), h: w.height() },
            });
        } catch {}
    }

    return {
        screen: allScreens,
        window: safeWindows,
        type: "normal",
    };
}

function emptyImageData() {
    return {
        width: 0,
        height: 0,
        data: new Uint8ClampedArray(0),
        colorSpace: "srgb",
    } as const;
}

function toCanvas(img: Buffer) {
    const image = nativeImage.createFromBuffer(img);
    return nImage2Imagedata(image);
}

function nImage2Imagedata(image: NativeImage) {
    const { width: w, height: h } = image.getSize();

    if (typeof ImageData === "undefined")
        return { data: emptyImageData(), image };
    const bitmap = image.toBitmap();
    const x = new Uint8ClampedArray(bitmap.length);
    for (let i = 0; i < bitmap.length; i += 4) {
        // 交换R和B通道的值，同时复制G和Alpha通道的值
        x[i] = bitmap[i + 2];
        x[i + 1] = bitmap[i + 1];
        x[i + 2] = bitmap[i];
        x[i + 3] = bitmap[i + 3];
    }
    const d = new ImageData(x, w, h);
    return { data: d, image };
}

function toCanvas2(img: Buffer, w: number, h: number) {
    const x = new Uint8ClampedArray(img);
    const d = new ImageData(x, w, h);
    return d;
}

export function pngBufferToImageData(img: Uint8Array): ImageData | null {
    const buf = Buffer.isBuffer(img) ? img : Buffer.from(img);
    const image = nativeImage.createFromBuffer(buf);
    if (!image || image.isEmpty()) {
        return null;
    }
    const { data } = nImage2Imagedata(image);
    if (!data || data.width === 0 || data.height === 0) {
        return null;
    }
    return data as ImageData;
}

export default init;
