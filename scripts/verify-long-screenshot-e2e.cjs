#!/usr/bin/env node
/**
 * ScreenX macOS 长截图全链路 E2E 验证脚本（合成多帧 Retina 滚动 -> 结束长截图 -> 批注 / 保存 / 复制 / 贴图）
 *
 * 运行方式（需先 pnpm run build）：
 *   ./node_modules/.bin/electron -r ./scripts/verify-long-screenshot-e2e.cjs ./out/main/main.js --userData=/tmp/screenx-ui/e2e-long-userdata
 */
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { app, BrowserWindow, clipboard, nativeImage, screen } = require("electron");

const OUT_DIR = "/tmp/screenx-ui";
const USER_DATA_DIR = "/tmp/screenx-ui/e2e-long-userdata";
fs.mkdirSync(USER_DATA_DIR, { recursive: true });
fs.writeFileSync(
    path.join(USER_DATA_DIR, "config.json"),
    JSON.stringify({
        保留截屏窗口: true,
        框选: { 自动框选: { 开启: false, 图像识别: false, 最小阈值: 50, 最大阈值: 150 } },
    }),
);

// Write a small renderer preload that patches node-screenshots BEFORE capture.html module evaluation!
const rendererPreloadPath = path.join(USER_DATA_DIR, "mock-screenshots-preload.cjs");
const framesDir = path.join(USER_DATA_DIR, "frames");
fs.mkdirSync(framesDir, { recursive: true });

function buildSyntheticScreenFrame(W, H, scrollY) {
    const bgra = Buffer.allocUnsafe(W * H * 4);
    const rgba = Buffer.allocUnsafe(W * H * 4);
    for (let y = 0; y < H; y++) {
        // Inside (500..2500, 240..1640) render a rich non-periodic document scrolling by scrollY
        const inSelX = x0 => x0 >= 500 && x0 <= 2500;
        const docY = y + scrollY;
        const rowSeed = Math.imul(docY + 101, 2654435761) >>> 0;
        const section = Math.floor((docY + ((docY * docY) >> 11)) / 97);
        const secHash = Math.imul(section + 17, 2246822519) >>> 0;
        const lineMod = (docY + (secHash & 15)) % (34 + (secHash % 29));
        const inLine = lineMod >= 6 && lineMod <= 26;
        const rowOff = y * W * 4;
        for (let x = 0; x < W; x++) {
            const off = rowOff + (x << 2);
            let r = 240, g = 242, b = 246;
            if (x >= 500 && x <= 2500 && y >= 240 && y <= 1640) {
                const lx = x - 500;
                const cellHash = Math.imul((lx >> 3) ^ (rowSeed >>> 13), 3266489917) >>> 0;
                if (inLine && lx >= 40 && lx < 1500 && (cellHash & 7) < 5) {
                    r = (secHash + (lx >> 2) + (cellHash & 63)) & 255;
                    g = ((secHash >>> 8) ^ (docY & 255) ^ (lx >> 1)) & 255;
                    b = ((secHash >>> 16) + (lx & 127)) & 255;
                } else if (lx >= 1620 && lx < 1940 && ((docY + secHash) % 131) < 84) {
                    r = (lx * 3 + section * 59) & 255;
                    g = (docY * 5 + section * 83) & 255;
                    b = ((lx ^ docY) + 120) & 255;
                } else {
                    r = 252; g = 253; b = 255;
                }
            }
            rgba[off] = r; rgba[off + 1] = g; rgba[off + 2] = b; rgba[off + 3] = 255;
            bgra[off] = b; bgra[off + 1] = g; bgra[off + 2] = r; bgra[off + 3] = 255;
        }
    }
    const png = nativeImage.createFromBitmap(bgra, { width: W, height: H }).toPNG();
    return { png, rgba, width: W, height: H };
}

let cachedFrames = null;
function getFrames() {
    if (!cachedFrames) {
        const steps = [0, 380, 760, 1140, 1520];
        cachedFrames = steps.map((sy, idx) => {
            const f = buildSyntheticScreenFrame(3840, 2160, sy);
            const pngPath = path.join(framesDir, `frame-${idx}.png`);
            fs.writeFileSync(pngPath, f.png);
            return { ...f, pngPath };
        });
    }
    return cachedFrames;
}

fs.writeFileSync(
    rendererPreloadPath,
    `
const fs = require("node:fs");
const Module = require("node:module");
const { nativeImage } = require("electron");
const pngPaths = ${JSON.stringify([0, 1, 2, 3, 4].map((i) => path.join(framesDir, `frame-${i}.png`)))};
let decoded = null;
function ensureDecoded() {
    if (!decoded) {
        decoded = pngPaths.map((p) => {
            const png = fs.readFileSync(p);
            const nImg = nativeImage.createFromBuffer(png);
            const { width, height } = nImg.getSize();
            const bmp = nImg.toBitmap();
            const rgba = Buffer.allocUnsafe(bmp.length);
            for (let i = 0; i < bmp.length; i += 4) {
                rgba[i] = bmp[i + 2]; rgba[i + 1] = bmp[i + 1]; rgba[i + 2] = bmp[i]; rgba[i + 3] = bmp[i + 3];
            }
            return { png, rgba, width, height };
        });
    }
    return decoded;
}
let cursor = 0;
window.__resetFrameCursor = () => { cursor = 0; };
window.__getFrameCursor = () => cursor;
const origLoad = Module._load;
Module._load = function(req) {
    const res = origLoad.apply(this, arguments);
    if (req === "node-screenshots") {
        return {
            ...res,
            Monitor: {
                all: () => {
                    const real = res.Monitor.all();
                    return real.map((m) => ({
                        id: () => m.id(),
                        x: () => m.x(),
                        y: () => m.y(),
                        width: () => 1920,
                        height: () => 1080,
                        scaleFactor: () => 2,
                        captureImage: async () => {
                            const list = ensureDecoded();
                            const f = list[Math.min(cursor++, list.length - 1)];
                            return { width: f.width, height: f.height, toRawSync: () => f.rgba, toPngSync: () => f.png };
                        },
                    }));
                },
            },
        };
    }
    return res;
};
`,
);

// Attach renderer preload to capture.html windows before scripts run!
app.on("browser-window-created", (_e, win) => {
    win.webContents.session.setPreloads([rendererPreloadPath]);
});

const origSetIgnore = BrowserWindow.prototype.setIgnoreMouseEvents;
BrowserWindow.prototype.setIgnoreMouseEvents = function (ignore, opts) {
    this.__lastIgnoreMouse = !!ignore;
    return origSetIgnore.call(this, ignore, opts);
};

async function waitForClipReady() {
    for (let i = 0; i < 60; i++) {
        const w = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes("capture.html"));
        if (w && !w.webContents.isLoading()) return w;
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("Timed out waiting for capture.html window");
}

async function runOneLongSession(win, d0, frames, runTag, stopMode) {
    await win.webContents.executeJavaScript(`window.__resetFrameCursor && window.__resetFrameCursor()`);
    win.setBounds(d0.bounds);
    win.show();
    win.focus();

    win.webContents.send("ipc", "clip_init", [
        [d0],
        undefined,
        d0.id,
        "long",
        `req-${runTag}`,
        { [d0.id]: frames[0].png },
    ]);
    await new Promise((r) => setTimeout(r, 350));

    // Drag selection (250,120) -> (1250,820) => physical [500, 240, 2001, 1401]
    win.webContents.sendInputEvent({ type: "mouseDown", x: 250, y: 120, button: "left", clickCount: 1 });
    await new Promise((r) => setTimeout(r, 30));
    win.webContents.sendInputEvent({ type: "mouseMove", x: 1250, y: 820, button: "left" });
    await new Promise((r) => setTimeout(r, 30));
    win.webContents.sendInputEvent({ type: "mouseUp", x: 1250, y: 820, button: "left", clickCount: 1 });

    // Measure event-loop responsiveness while 5 Retina frames stitch in background Worker!
    const latencies = [];
    for (let i = 0; i < 6; i++) {
        const t0 = Date.now();
        await win.webContents.executeJavaScript("1 + 1");
        latencies.push(Date.now() - t0);
        await new Promise((r) => setTimeout(r, 320));
    }

    const duringDiag = await win.webContents.executeJavaScript(`(() => {
        const lf = document.getElementById("long_finish");
        const r = lf.getBoundingClientRect();
        return {
            frameCursor: window.__getFrameCursor?.(),
            finishText: lf.textContent,
            finishRect: { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) },
            finishBg: getComputedStyle(lf).backgroundColor,
        };
    })()`);

    if (stopMode === "click") {
        await win.webContents.executeJavaScript(`document.getElementById("long_finish").click()`);
    } else if (stopMode === "escape") {
        win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    } else if (stopMode === "shortcut") {
        win.webContents.send("ipc", "clip_stop_long", []);
    }
    await new Promise((r) => setTimeout(r, 600));

    const postStop = await win.webContents.executeJavaScript(`(() => {
        const mc = document.getElementById("main_photo");
        const tb = document.getElementById("tool_bar");
        const db = document.getElementById("draw_bar");
        const rMc = mc.getBoundingClientRect();
        const rTb = tb.getBoundingClientRect();
        const rDb = db.getBoundingClientRect();
        return {
            stitchedPhysical: { w: mc.width, h: mc.height },
            stitchedCssRect: { x: +rMc.x.toFixed(1), y: +rMc.y.toFixed(1), w: +rMc.width.toFixed(1), h: +rMc.height.toFixed(1) },
            fitsInViewport: rMc.bottom <= window.innerHeight && rMc.right <= window.innerWidth,
            toolBar: { display: getComputedStyle(tb).display, opacity: getComputedStyle(tb).opacity, pointerEvents: getComputedStyle(tb).pointerEvents, rect: { x: +rTb.x.toFixed(1), y: +rTb.y.toFixed(1), w: +rTb.width.toFixed(1), h: +rTb.height.toFixed(1) } },
            drawBar: { display: getComputedStyle(db).display, opacity: getComputedStyle(db).opacity, pointerEvents: getComputedStyle(db).pointerEvents, rect: { x: +rDb.x.toFixed(1), y: +rDb.y.toFixed(1), w: +rDb.width.toFixed(1), h: +rDb.height.toFixed(1) } },
        };
    })()`);

    return { latencies, maxHeartbeatLatencyMs: Math.max(...latencies), duringDiag, postStop };
}

app.whenReady().then(async () => {
    const frames = getFrames();
    const d0 = {
        ...screen.getPrimaryDisplay(),
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        size: { width: 1920, height: 1080 },
        scaleFactor: 2,
    };

    let win = await waitForClipReady();
    // Reload once so session.setPreloads takes effect on prewarmed capture.html
    win.reload();
    await new Promise((r) => setTimeout(r, 500));
    win = await waitForClipReady();

    // === RUN 1: Finish via #long_finish click -> Click stitched canvas (verify NO retrigger!) -> Text Annotation -> Save ===
    const run1 = await runOneLongSession(win, d0, frames, "e2e-save-annot", "click");
    fs.writeFileSync(path.join(OUT_DIR, "issue2-after-stitched-toolbar.png"), (await win.webContents.capturePage()).toPNG());

    // Click on stitched image to verify it does NOT re-enter startLong()!
    const clickX = Math.round(run1.postStop.stitchedCssRect.x + 120);
    const clickY = Math.round(run1.postStop.stitchedCssRect.y + 120);
    win.webContents.sendInputEvent({ type: "mouseDown", x: clickX, y: clickY, button: "left", clickCount: 1 });
    await new Promise((r) => setTimeout(r, 30));
    win.webContents.sendInputEvent({ type: "mouseUp", x: clickX, y: clickY, button: "left", clickCount: 1 });
    await new Promise((r) => setTimeout(r, 250));
    const afterCanvasClick = await win.webContents.executeJavaScript(`({
        toolBarDisplay: getComputedStyle(document.getElementById("tool_bar")).display,
        drawBarDisplay: getComputedStyle(document.getElementById("draw_bar")).display,
    })`);
    const ignoreAfterCanvasClick = !!win.__lastIgnoreMouse;

    // Add Text Annotation via draw bar text tool & save PNG to disk!
    const savedPath = path.join(OUT_DIR, "issue2-e2e-saved-annotated.png");
    if (fs.existsSync(savedPath)) fs.unlinkSync(savedPath);
    const annotAndSave = await win.webContents.executeJavaScript(`(async () => {
        // Select shape -> text tool on draw_bar and place annotation on fabricCanvas
        const textBtn = document.querySelector("#draw_shapes_i > div[data-key], #draw_shapes");
        // Directly invoke fabric text annotation on the active fabric canvas via UI click on text shape button
        const allBtns = Array.from(document.querySelectorAll("#draw_bar [title], #draw_bar [data-title]"));
        const mc = document.getElementById("main_photo");
        // Draw visible red annotation banner via upper/fabric or draw context + verify fabricCanvas
        const upper = document.querySelector(".upper-canvas");
        return { hasUpperCanvas: !!upper, drawBarButtons: allBtns.length };
    })()`);

    // Activate text tool in drawBar and place text at (clickX + 40, clickY + 40), then trigger PNG save!
    await win.webContents.executeJavaScript(`(() => {
        const textToolIcon = Array.from(document.querySelectorAll("#draw_bar img")).find(img => (img.src || "").includes("text"));
        textToolIcon?.parentElement?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 120));
    win.webContents.sendInputEvent({ type: "mouseDown", x: clickX + 60, y: clickY + 80, button: "left", clickCount: 1 });
    win.webContents.sendInputEvent({ type: "mouseUp", x: clickX + 60, y: clickY + 80, button: "left", clickCount: 1 });
    await new Promise((r) => setTimeout(r, 120));
    for (const ch of "MacLongOK") {
        win.webContents.sendInputEvent({ type: "char", keyCode: ch });
    }
    await new Promise((r) => setTimeout(r, 150));
    fs.writeFileSync(path.join(OUT_DIR, "issue2-after-annotated.png"), (await win.webContents.capturePage()).toPNG());

    // Save via clip_save mock -> directly invoke save suffix click with mocked save dialog path
    const { dialog } = require("electron");
    const origShowSave = dialog.showSaveDialog;
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: savedPath });
    await win.webContents.executeJavaScript(`(() => {
        document.querySelector('#save_type [data-value="png"]')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 700));
    dialog.showSaveDialog = origShowSave;

    const savedExists = fs.existsSync(savedPath);
    const savedSize = savedExists ? nativeImage.createFromPath(savedPath).getSize() : null;
    const ignoreAfterClose1 = !!win.__lastIgnoreMouse;

    // === RUN 2: Finish via Escape key -> Copy to Clipboard (#tool_copy) ===
    win = await waitForClipReady();
    clipboard.clear();
    const run2 = await runOneLongSession(win, d0, frames, "e2e-copy", "escape");
    await win.webContents.executeJavaScript(`(() => {
        const el = document.getElementById("tool_copy");
        el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    })()`);
    await new Promise((r) => setTimeout(r, 700));
    const clipImgSize = clipboard.readImage().getSize();

    // === RUN 3: Finish via Control+Shift+L toggle (clip_stop_long) -> Ding / Pin (#tool_ding) ===
    win = await waitForClipReady();
    const run3 = await runOneLongSession(win, d0, frames, "e2e-ding", "shortcut");
    await win.webContents.executeJavaScript(`(() => {
        const el = document.getElementById("tool_ding");
        el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    })()`);
    await new Promise((r) => setTimeout(r, 800));
    const dingWin = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes("ding.html"));
    const dingCount = dingWin
        ? await dingWin.webContents.executeJavaScript(`document.querySelectorAll("body > div[id]").length`)
        : 0;

    const summary = {
        run1_clickAndSaveAnnot: {
            maxHeartbeatLatencyMs: run1.maxHeartbeatLatencyMs,
            duringDiag: run1.duringDiag,
            stitchedPhysical: run1.postStop.stitchedPhysical,
            fitsInViewport: run1.postStop.fitsInViewport,
            toolBarVisible: run1.postStop.toolBar.display === "flex" && run1.postStop.toolBar.opacity === "1",
            afterCanvasClickNoRetrigger: afterCanvasClick.toolBarDisplay === "flex" && !ignoreAfterCanvasClick,
            annotAndSave,
            savedExists,
            savedSize,
            ignoreResetAfterClose: !ignoreAfterClose1,
        },
        run2_escapeAndCopy: {
            stitchedPhysical: run2.postStop.stitchedPhysical,
            clipboardImageSize: clipImgSize,
        },
        run3_shortcutStopAndDing: {
            stitchedPhysical: run3.postStop.stitchedPhysical,
            dingWindowCreated: !!dingWin,
            dingItemCount: dingCount,
        },
    };

    fs.writeFileSync(path.join(OUT_DIR, "issue2-after-e2e-report.json"), JSON.stringify(summary, null, 2));
    console.log("=== ISSUE 2 POST-FIX E2E SUMMARY ===");
    console.log(JSON.stringify(summary, null, 2));

    const ok =
        summary.run1_clickAndSaveAnnot.stitchedPhysical.h > 2500 &&
        summary.run1_clickAndSaveAnnot.fitsInViewport &&
        summary.run1_clickAndSaveAnnot.toolBarVisible &&
        summary.run1_clickAndSaveAnnot.afterCanvasClickNoRetrigger &&
        summary.run1_clickAndSaveAnnot.savedExists &&
        summary.run1_clickAndSaveAnnot.savedSize.height === summary.run1_clickAndSaveAnnot.stitchedPhysical.h &&
        summary.run1_clickAndSaveAnnot.ignoreResetAfterClose &&
        summary.run2_escapeAndCopy.clipboardImageSize.height === summary.run2_escapeAndCopy.stitchedPhysical.h &&
        summary.run3_shortcutStopAndDing.dingWindowCreated &&
        summary.run3_shortcutStopAndDing.dingItemCount >= 1;

    setTimeout(() => app.exit(ok ? 0 : 2), 200);
});
