#!/usr/bin/env node
/**
 * ScreenX macOS 截图交互全流程 E2E 验证脚本（问题 A）
 *
 * 验证流程：
 *   1. 冻结态初始状态：暗化遮罩 + 底部提示，不默认框选全屏，浮出工具栏隐藏
 *   2. 拖拽框选：实时尺寸胶囊 + 选区旁浮出单层横排工具栏（含矩形/椭圆/箭头/直线/画笔/文字/序号/马赛克/模糊/颜色/撤销/重做/贴图/OCR/长截图/保存/复制/关闭）
 *   3. 直接标注：画矩形 -> 画箭头 -> 加文字("ScreenX") -> Esc 退出文字编辑（不关闭截图）
 *   4. Enter 复制并退出：断言剪贴板图片非空、尺寸匹配选区、且像素中真实包含红色标注内容
 *
 * 运行方式（需先 pnpm run build，不接入默认 pnpm test）：
 *   ./node_modules/.bin/electron -r ./scripts/verify-mac-screenshot-flow.cjs ./out/main/main.js --userData=/tmp/screenx-ui/e2e-mac-flow-userdata
 */
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, clipboard, nativeImage, screen } = require("electron");

const OUT_DIR = "/tmp/screenx-ui/polish";
const USER_DATA_DIR = "/tmp/screenx-ui/e2e-mac-flow-userdata";
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(USER_DATA_DIR, { recursive: true });
fs.writeFileSync(
    path.join(USER_DATA_DIR, "config.json"),
    JSON.stringify({
        保留截屏窗口: true,
        截图后行为: "copy",
        框选: { 自动框选: { 开启: false, 图像识别: false, 最小阈值: 50, 最大阈值: 150 } },
    }),
);

function makeCleanDesktopPng(W, H) {
    // Cool slate/blue subtle grid with zero red-dominant pixels (R - B < 20 everywhere)
    const bgra = Buffer.allocUnsafe(W * H * 4);
    for (let y = 0; y < H; y++) {
        const rowOff = y * W * 4;
        const isGridY = y % 80 === 0;
        for (let x = 0; x < W; x++) {
            const off = rowOff + (x << 2);
            const isGridX = x % 80 === 0;
            let r = 232;
            let g = 238;
            let b = 246;
            if (isGridX || isGridY) {
                r = 212;
                g = 222;
                b = 236;
            } else if (x > 200 && x < 1400 && y > 160 && y < 960) {
                r = 244;
                g = 247;
                b = 252;
            }
            bgra[off] = b;
            bgra[off + 1] = g;
            bgra[off + 2] = r;
            bgra[off + 3] = 255;
        }
    }
    return nativeImage.createFromBitmap(bgra, { width: W, height: H }).toPNG();
}

async function waitForClipWindow() {
    for (let i = 0; i < 80; i++) {
        const w = BrowserWindow.getAllWindows().find((win) =>
            win.webContents.getURL().includes("capture.html"),
        );
        if (w && !w.webContents.isLoading()) return w;
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("Timed out waiting for capture.html window");
}

async function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

async function drag(wc, x1, y1, x2, y2, steps = 10) {
    wc.sendInputEvent({ type: "mouseMove", x: x1, y: y1 });
    await sleep(30);
    wc.sendInputEvent({ type: "mouseDown", x: x1, y: y1, button: "left", clickCount: 1 });
    await sleep(30);
    for (let i = 1; i <= steps; i++) {
        const cx = Math.round(x1 + ((x2 - x1) * i) / steps);
        const cy = Math.round(y1 + ((y2 - y1) * i) / steps);
        wc.sendInputEvent({ type: "mouseMove", x: cx, y: cy, button: "left" });
        await sleep(16);
    }
    wc.sendInputEvent({ type: "mouseUp", x: x2, y: y2, button: "left", clickCount: 1 });
    await sleep(120);
}

async function clickEl(wc, selector) {
    const pt = await wc.executeJavaScript(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height };
    })()`);
    if (!pt || pt.w < 1 || pt.h < 1) {
        throw new Error(`Element not visible for click: ${selector}`);
    }
    wc.sendInputEvent({ type: "mouseMove", x: pt.x, y: pt.y });
    await sleep(25);
    wc.sendInputEvent({ type: "mouseDown", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await sleep(25);
    wc.sendInputEvent({ type: "mouseUp", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await sleep(120);
    return pt;
}

async function main() {
    const report = {
        timestamp: new Date().toISOString(),
        checks: [],
        passed: false,
    };
    const assertCheck = (name, ok, detail) => {
        report.checks.push({ name, ok: !!ok, detail });
        if (!ok) {
            throw new Error(`Check failed [${name}]: ${JSON.stringify(detail)}`);
        }
    };

    try {
        await app.whenReady();
        const clipWin = await waitForClipWindow();
        const d0 = screen.getPrimaryDisplay();
        const scale = d0.scaleFactor || 2;
        const physW = Math.round(d0.bounds.width * scale);
        const physH = Math.round(d0.bounds.height * scale);
        const desktopPng = makeCleanDesktopPng(physW, physH);

        clipWin.setBounds(d0.bounds);
        clipWin.show();
        clipWin.focus();

        // 1. Initialize screenshot session
        clipWin.webContents.send("ipc", "clip_init", [
            [d0],
            undefined,
            d0.id,
            undefined,
            "req-mac-flow-1",
            { [d0.id]: desktopPng },
        ]);
        await sleep(450);

        const initState = await clipWin.webContents.executeJavaScript(`(() => {
            const wh = document.getElementById("clip_wh");
            const tb = document.getElementById("mac_clip_toolbar");
            const hint = document.getElementById("mac_clip_hint");
            return {
                platform: document.documentElement.dataset.platform,
                whDisplay: wh ? getComputedStyle(wh).display : null,
                tbVisible: tb ? tb.classList.contains("mac_toolbar_show") : false,
                hintVisible: hint ? hint.classList.contains("mac_hint_show") : false,
                hintText: hint ? hint.textContent : "",
            };
        })()`);

        const initShot = await clipWin.webContents.capturePage();
        fs.writeFileSync(path.join(OUT_DIR, "issueA-after-init.png"), initShot.toPNG());

        assertCheck("data-platform is darwin", initState.platform === "darwin", initState);
        assertCheck("no full-screen pre-selection on init", initState.whDisplay === "none" && !initState.tbVisible && initState.hintVisible, initState);

        // 2. Drag selection (240, 160) -> (960, 620)
        const selX1 = 240;
        const selY1 = 160;
        const selX2 = 960;
        const selY2 = 620;
        await drag(clipWin.webContents, selX1, selY1, selX2, selY2, 12);
        await sleep(250);

        const selState = await clipWin.webContents.executeJavaScript(`(() => {
            const wh = document.getElementById("clip_wh");
            const tb = document.getElementById("mac_clip_toolbar");
            const buttons = Array.from(tb.querySelectorAll(".mac_tool_btn"));
            const rects = buttons.map((b) => {
                const r = b.getBoundingClientRect();
                return { id: b.id, left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
            });
            let overlaps = 0;
            for (let i = 0; i < rects.length; i++) {
                for (let j = i + 1; j < rects.length; j++) {
                    const ix = Math.min(rects[i].right, rects[j].right) - Math.max(rects[i].left, rects[j].left);
                    const iy = Math.min(rects[i].bottom, rects[j].bottom) - Math.max(rects[i].top, rects[j].top);
                    if (ix > 1 && iy > 1) overlaps++;
                }
            }
            const tbr = tb.getBoundingClientRect();
            return {
                whDisplay: getComputedStyle(wh).display,
                whText: wh.innerText.replace(/\\s+/g, " ").trim(),
                tbShow: tb.classList.contains("mac_toolbar_show"),
                tbRect: { left: +tbr.left.toFixed(1), top: +tbr.top.toFixed(1), right: +tbr.right.toFixed(1), bottom: +tbr.bottom.toFixed(1), w: +tbr.width.toFixed(1), h: +tbr.height.toFixed(1) },
                vw: window.innerWidth,
                vh: window.innerHeight,
                buttonCount: buttons.length,
                buttonIds: buttons.map((b) => b.id),
                overlaps,
            };
        })()`);

        const selShot = await clipWin.webContents.capturePage();
        fs.writeFileSync(path.join(OUT_DIR, "issueA-after-selected.png"), selShot.toPNG());

        const expectedButtons = [
            "mac_tool_shape_rect",
            "mac_tool_shape_circle",
            "mac_tool_shape_arrow",
            "mac_tool_shape_line",
            "mac_tool_draw_free",
            "mac_tool_shape_text",
            "mac_tool_shape_number",
            "mac_tool_filter_pixelate",
            "mac_tool_filter_blur",
            "mac_tool_color",
            "mac_tool_op_undo",
            "mac_tool_op_redo",
            "mac_tool_act_ding",
            "mac_tool_act_ocr",
            "mac_tool_act_long",
            "mac_tool_act_save",
            "mac_tool_act_copy",
            "mac_tool_act_close",
        ];
        const missingButtons = expectedButtons.filter((id) => !selState.buttonIds.includes(id));
        assertCheck("selection toolbar visible & complete", selState.tbShow && missingButtons.length === 0, { missingButtons, buttonCount: selState.buttonCount });
        assertCheck("toolbar zero overlaps and within viewport", selState.overlaps === 0 && selState.tbRect.left >= 0 && selState.tbRect.right <= selState.vw && selState.tbRect.bottom <= selState.vh, selState);

        // 3. Draw Rectangle
        await clickEl(clipWin.webContents, "#mac_tool_shape_rect");
        await drag(clipWin.webContents, 300, 220, 520, 380, 10);

        // 4. Draw Arrow
        await clickEl(clipWin.webContents, "#mac_tool_shape_arrow");
        await drag(clipWin.webContents, 560, 460, 820, 260, 10);

        // 5. Add Text ("ScreenX") and press Escape to finish text editing without closing screenshot
        await clickEl(clipWin.webContents, "#mac_tool_shape_text");
        clipWin.webContents.sendInputEvent({ type: "mouseMove", x: 320, y: 460 });
        await sleep(25);
        clipWin.webContents.sendInputEvent({ type: "mouseDown", x: 320, y: 460, button: "left", clickCount: 1 });
        await sleep(25);
        clipWin.webContents.sendInputEvent({ type: "mouseUp", x: 320, y: 460, button: "left", clickCount: 1 });
        await sleep(160);
        for (const ch of "ScreenX") {
            clipWin.webContents.sendInputEvent({ type: "char", keyCode: ch });
            await sleep(25);
        }
        await sleep(150);
        clipWin.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        await sleep(25);
        clipWin.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
        await sleep(220);

        const afterEscVisible = clipWin.isVisible();
        const annotatedShot = await clipWin.webContents.capturePage();
        fs.writeFileSync(path.join(OUT_DIR, "issueA-after-annotated.png"), annotatedShot.toPNG());
        assertCheck("Escape exits text editing without cancelling screenshot", afterEscVisible, { afterEscVisible });

        // 6. Clear clipboard, press Enter -> Copy & Exit
        clipboard.clear();
        await sleep(80);
        clipWin.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
        await sleep(30);
        clipWin.webContents.sendInputEvent({ type: "keyUp", keyCode: "Return" });
        await sleep(600);

        const clipImg = clipboard.readImage();
        const clipSize = clipImg.getSize();
        const clipPng = clipImg.toPNG();
        fs.writeFileSync(path.join(OUT_DIR, "issueA-clipboard-result.png"), clipPng);

        const expectedPhysW = Math.round((selX2 - selX1) * scale);
        const expectedPhysH = Math.round((selY2 - selY1) * scale);
        const dimMatch =
            Math.abs(clipSize.width - expectedPhysW) <= 4 &&
            Math.abs(clipSize.height - expectedPhysH) <= 4;

        // Analyze clipboard bitmap for red annotation pixels (#ff3b30 => R > 180, G < 120, B < 120)
        const bmp = clipImg.toBitmap();
        let redPixels = 0;
        for (let i = 0; i < bmp.length; i += 4) {
            // Electron nativeImage.toBitmap() is BGRA on macOS
            const b = bmp[i];
            const g = bmp[i + 1];
            const r = bmp[i + 2];
            if (r > 180 && g < 120 && b < 120) redPixels++;
        }

        assertCheck("Enter copied non-empty image matching selection dimensions", !clipImg.isEmpty() && dimMatch, {
            clipSize,
            expectedPhysW,
            expectedPhysH,
            pngBytes: clipPng.length,
        });
        assertCheck("Clipboard image pixels contain rendered annotations (rect + arrow + text)", redPixels > 1500, {
            redPixels,
        });

        report.passed = true;
        report.summary = {
            clipSize,
            expectedPhysW,
            expectedPhysH,
            redPixels,
            windowHiddenAfterEnter: !clipWin.isVisible(),
        };
    } catch (err) {
        report.error = String(err?.stack || err);
        console.error("[verify-mac-screenshot-flow] FAILED:", err);
    } finally {
        fs.writeFileSync(
            path.join(OUT_DIR, "issueA-verify-report.json"),
            JSON.stringify(report, null, 2),
        );
        console.log("[verify-mac-screenshot-flow] Report:", JSON.stringify(report, null, 2));
        app.exit(report.passed ? 0 : 1);
    }
}

main();
