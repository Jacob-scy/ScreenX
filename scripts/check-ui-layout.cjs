#!/usr/bin/env node
/**
 * ScreenX macOS 多窗口 UI 重叠与截断自动化检测脚本
 *
 * 运行方式（需先执行 pnpm run build）：
 *   ./node_modules/.bin/electron -r ./scripts/check-ui-layout.cjs ./out/main/main.js --userData=/tmp/screenx-ui/layout-userdata
 *
 * 输出目录：
 *   /tmp/screenx-ui/layout-matrix-report.json
 *   /tmp/screenx-ui/issue1-after-editor.png 及各窗口代表性截图
 */
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, nativeTheme, screen, nativeImage } = require("electron");

const OUT_DIR = "/tmp/screenx-ui";
const USER_DATA_DIR = "/tmp/screenx-ui/layout-userdata";
fs.mkdirSync(USER_DATA_DIR, { recursive: true });
fs.writeFileSync(path.join(USER_DATA_DIR, "config.json"), JSON.stringify({ 保留截屏窗口: true, mac首次引导已完成: true }));

function makeSamplePng(w, h) {
    const buf = Buffer.alloc(w * h * 4);
    for (let i = 0; i < buf.length; i += 4) {
        buf[i] = 228;
        buf[i + 1] = 234;
        buf[i + 2] = 244;
        buf[i + 3] = 255;
    }
    return nativeImage.createFromBitmap(buf, { width: w, height: h }).toPNG();
}

// Inject DOM audit helper into any webContents: checks interactive sibling collisions & text truncation
const DOM_AUDIT_FN_SOURCE = `((opts) => {
    function effectiveRect(el) {
        const r = el.getBoundingClientRect();
        let left = r.left, top = r.top, right = r.right, bottom = r.bottom;
        for (const c of el.querySelectorAll("button, input, select, .icon")) {
            const cs = getComputedStyle(c);
            if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) continue;
            const cr = c.getBoundingClientRect();
            if (cr.width > 0 && cr.height > 0) {
                left = Math.min(left, cr.left);
                top = Math.min(top, cr.top);
                right = Math.max(right, cr.right);
                bottom = Math.max(bottom, cr.bottom);
            }
        }
        return { left: +left.toFixed(1), top: +top.toFixed(1), right: +right.toFixed(1), bottom: +bottom.toFixed(1), width: +(right - left).toFixed(1), height: +(bottom - top).toFixed(1) };
    }

    function isVisible(el) {
        let cur = el;
        while (cur && cur.nodeType === 1) {
            const cs = getComputedStyle(cur);
            if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) return false;
            cur = cur.parentElement;
        }
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
    }

    function describeEl(el) {
        const icon = el.querySelector("img")?.getAttribute("src")?.split("/").pop() || "";
        const txt = (el.innerText || el.getAttribute("data-title") || el.getAttribute("title") || el.value || "").trim().slice(0, 24);
        return [el.tagName.toLowerCase(), el.id ? "#" + el.id : "", icon ? "(" + icon + ")" : "", txt ? "[" + txt + "]" : ""].filter(Boolean).join("");
    }

    const overlaps = [];
    const containers = new Set();
    const controls = Array.from(document.querySelectorAll("nav > *, #tool_bar > *, #draw_bar > *, #mac_clip_toolbar > *, #tool_bar_c > *, #menu > *, button, select, input:not([type='hidden']):not([type='file'])"))
        .filter(isVisible);

    for (const el of controls) {
        if (el.parentElement) containers.add(el.parentElement);
    }

    for (const parent of containers) {
        const pStyle = getComputedStyle(parent);
        if (pStyle.display === "none" || pStyle.visibility === "hidden" || parseFloat(pStyle.opacity) === 0) continue;
        // Skip stacked option drawers that intentionally layer children via position:absolute or height:0
        const kids = Array.from(parent.children).filter((k) => {
            if (!isVisible(k)) return false;
            const tag = k.tagName;
            if (tag === "SPACER" || k.classList.contains("spacer")) return false;
            return true;
        });
        for (let i = 0; i < kids.length; i++) {
            for (let j = i + 1; j < kids.length; j++) {
                const a = kids[i], b = kids[j];
                // Skip intentional absolute overlays like range-b fill bars
                const ca = getComputedStyle(a), cb = getComputedStyle(b);
                if (ca.position === "absolute" || cb.position === "absolute" || ca.position === "fixed" || cb.position === "fixed") continue;
                const ra = effectiveRect(a);
                const rb = effectiveRect(b);
                const ix = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
                const iy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
                if (ix > 1.5 && iy > 1.5) {
                    overlaps.push({
                        parent: parent.id ? "#" + parent.id : parent.tagName.toLowerCase(),
                        a: describeEl(a),
                        b: describeEl(b),
                        rectA: ra,
                        rectB: rb,
                        intersectW: +ix.toFixed(1),
                        intersectH: +iy.toFixed(1),
                    });
                }
            }
        }
    }

    // Check macOS traffic-light collision on frameless hidden-titlebar window (editor.html)
    if (opts.checkTrafficLights) {
        const nav = document.querySelector("nav");
        if (nav && isVisible(nav)) {
            const nr = nav.getBoundingClientRect();
            const safeX = (74 / (opts.zoomFactor || 1));
            if (nr.left < safeX - 2) {
                overlaps.push({
                    parent: "macOS-traffic-lights",
                    a: "traffic-lights(0.." + safeX.toFixed(1) + ")",
                    b: "nav(left=" + nr.left.toFixed(1) + ")",
                    intersectW: +(safeX - nr.left).toFixed(1),
                    intersectH: +nr.height.toFixed(1),
                });
            }
        }
    }

    // Check horizontal viewport clipping of top-level bars/buttons
    const viewportClipped = [];
    const vw = document.documentElement.clientWidth;
    for (const sel of ["nav", "#tool_bar", "#draw_bar", "#tool_bar_c", "h1"]) {
        const el = document.querySelector(sel);
        if (!el || !isVisible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.left < -2 || r.right > vw + 2) {
            viewportClipped.push({
                el: sel,
                rect: { left: +r.left.toFixed(1), right: +r.right.toFixed(1), width: +r.width.toFixed(1) },
                viewportW: vw,
            });
        }
    }

    // Check text/button horizontal & toolbar vertical truncation
    const truncated = [];
    for (const el of Array.from(document.querySelectorAll("button, nav, nav > *, #tool_bar, #draw_bar, #tool_bar_c, #menu > *, h1, h2, summary")).filter(isVisible)) {
        const cs = getComputedStyle(el);
        if ((cs.overflowX === "hidden" || cs.overflow === "hidden") && cs.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 4) {
            truncated.push({
                axis: "x",
                el: describeEl(el),
                clientW: el.clientWidth,
                scrollW: el.scrollWidth,
            });
        }
        if (["NAV", "BUTTON"].includes(el.tagName) && (cs.overflowY === "hidden" || cs.overflow === "hidden") && el.scrollHeight > el.clientHeight + 3) {
            truncated.push({
                axis: "y",
                el: describeEl(el),
                clientH: el.clientHeight,
                scrollH: el.scrollHeight,
            });
        }
    }

    // Also return nav button boxes if nav exists (for Issue 1 before/after proof)
    const navButtons = Array.from(document.querySelectorAll("nav > *")).filter(isVisible).map((el, idx) => ({
        idx,
        desc: describeEl(el),
        nestedButtonCount: el.querySelectorAll("button").length,
        rect: effectiveRect(el),
    }));

    return { overlaps, viewportClipped, truncated, navButtons, viewport: { w: vw, h: document.documentElement.clientHeight } };
})`;

app.whenReady().then(async () => {
    const rendererDir = path.join(process.cwd(), "out/renderer");
    const languages = ["zh-HANS", "en", "zh-HANT"];
    const themes = ["light", "dark"];
    const sizeModes = ["default", "min", "zoom150"];

    const samplePng = makeSamplePng(800, 600);
    const sampleDataUrl = "data:image/png;base64," + samplePng.toString("base64");
    const primaryDisplay = screen.getPrimaryDisplay();
    const screenPng = makeSamplePng(
        Math.round(primaryDisplay.bounds.width * primaryDisplay.scaleFactor),
        Math.round(primaryDisplay.bounds.height * primaryDisplay.scaleFactor),
    );

    const results = [];
    let totalChecks = 0;
    let totalFailures = 0;

    async function setStoreLangAndTheme(helperWc, lang, theme) {
        nativeTheme.themeSource = theme;
        await helperWc.executeJavaScript(`(() => {
            const fs = require("node:fs");
            const p = ${JSON.stringify(path.join(USER_DATA_DIR, "config.json"))};
            const cur = JSON.parse(fs.readFileSync(p, "utf8"));
            cur["语言"] = { ...(cur["语言"] || {}), "语言": ${JSON.stringify(lang)} };
            cur["全局"] = { ...(cur["全局"] || {}), "深色模式": ${JSON.stringify(theme)} };
            fs.writeFileSync(p, JSON.stringify(cur));
        })()`);
    }

    // Create reusable test windows for the 6 pages so we don't spawn 108 separate OS windows
    const basePrefs = { nodeIntegration: true, contextIsolation: false };

    const editorWin = new BrowserWindow({
        width: 800,
        height: 600,
        minWidth: 400,
        show: true,
        titleBarStyle: "hidden",
        titleBarOverlay: { height: 32, color: "#ffffff", symbolColor: "#000000" },
        webPreferences: basePrefs,
    });
    const settingWin = new BrowserWindow({
        width: 900,
        height: 700,
        minWidth: 600,
        show: false,
        webPreferences: basePrefs,
    });
    const dingWin = new BrowserWindow({
        width: primaryDisplay.bounds.width,
        height: primaryDisplay.bounds.height,
        frame: false,
        transparent: true,
        show: false,
        webPreferences: basePrefs,
    });
    const translateWin = new BrowserWindow({
        width: 700,
        height: 550,
        show: false,
        webPreferences: basePrefs,
    });
    const errorWin = new BrowserWindow({
        width: 650,
        height: 480,
        show: false,
        webPreferences: basePrefs,
    });

    // Wait for prewarmed clipWindow from main.js
    let clipWin = null;
    for (let i = 0; i < 40; i++) {
        clipWin = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("capture.html"));
        if (clipWin && !clipWin.webContents.isLoading()) break;
        await new Promise((r) => setTimeout(r, 100));
    }

    await editorWin.loadFile(path.join(rendererDir, "editor.html"));

    for (const lang of languages) {
        for (const theme of themes) {
            await setStoreLangAndTheme(editorWin.webContents, lang, theme);

            console.log(`[LAYOUT_SCAN] Loading pages for lang=${lang} theme=${theme}...`);
            await Promise.all([
                editorWin.loadFile(path.join(rendererDir, "editor.html")),
                settingWin.loadFile(path.join(rendererDir, "setting.html")),
                dingWin.loadFile(path.join(rendererDir, "ding.html")),
                translateWin.loadFile(path.join(rendererDir, "translate.html"), { query: { text: "" } }),
                errorWin.loadFile(path.join(rendererDir, "browser_bg.html"), {
                    query: {
                        type: "did-fail-load",
                        title: lang === "en" ? "Failed to load" : lang === "zh-HANT" ? "載入失敗" : "加载失败",
                        code_label: lang === "en" ? "Error code: " : "错误代码：",
                        des_label: lang === "en" ? "Description: " : "错误描述：",
                        err_code: "-105",
                        err_des: "ERR_NAME_NOT_RESOLVED",
                    },
                }),
            ]);
            editorWin.webContents.send("ipc", "editorInit", [Date.now(), { type: "text", content: "" }]);
            dingWin.webContents.send("ipc", "addDing", ["ding_test_1", 10, 10, 320, 220, sampleDataUrl, "ding"]);

            // Initialize clipWin
            if (clipWin) {
                await clipWin.loadFile(path.join(rendererDir, "capture.html"));
                clipWin.setBounds(primaryDisplay.bounds);
                clipWin.webContents.send("ipc", "clip_init", [
                    [primaryDisplay],
                    undefined,
                    primaryDisplay.id,
                    "no",
                    `req-layout-${lang}-${theme}`,
                    { [primaryDisplay.id]: screenPng },
                ]);
            }

            await new Promise((r) => setTimeout(r, 250));
            // Force ding toolbar visible
            await dingWin.webContents.executeJavaScript(`(() => {
                const tb = document.getElementById("tool_bar_c");
                if (tb) { tb.setAttribute("data-force-show", "true"); tb.style.transform = "translateY(0)"; }
            })()`);
            // Select a region in clipWin so tool_bar & draw_bar show
            if (clipWin) {
                clipWin.webContents.sendInputEvent({ type: "mouseDown", x: 200, y: 150, button: "left", clickCount: 1 });
                clipWin.webContents.sendInputEvent({ type: "mouseMove", x: 700, y: 550, button: "left" });
                clipWin.webContents.sendInputEvent({ type: "mouseUp", x: 700, y: 550, button: "left", clickCount: 1 });
            }
            await new Promise((r) => setTimeout(r, 150));

            for (const mode of sizeModes) {
                const zoom = mode === "zoom150" ? 1.5 : 1.0;
                const specs = [
                    { name: "editor", win: editorWin, w: mode === "min" ? 400 : 800, h: 600, checkTrafficLights: true },
                    { name: "setting", win: settingWin, w: mode === "min" ? 600 : 900, h: 700, checkTrafficLights: false },
                    { name: "ding", win: dingWin, w: primaryDisplay.bounds.width, h: primaryDisplay.bounds.height, checkTrafficLights: false },
                    { name: "capture", win: clipWin, w: mode === "min" ? 1280 : primaryDisplay.bounds.width, h: primaryDisplay.bounds.height, checkTrafficLights: false },
                    { name: "translate", win: translateWin, w: mode === "min" ? 400 : 700, h: 550, checkTrafficLights: false },
                    { name: "browser_bg", win: errorWin, w: mode === "min" ? 400 : 650, h: 480, checkTrafficLights: false },
                ];

                for (const sp of specs) {
                    if (!sp.win) continue;
                    sp.win.setSize(sp.w, sp.h);
                    sp.win.webContents.setZoomFactor(zoom);
                    if (sp.name === "ding") {
                        const dw = mode === "min" ? 210 : 320;
                        await sp.win.webContents.executeJavaScript(`(() => {
                            const d = document.getElementById("ding_test_1");
                            if (d) d.style.width = "${dw}px";
                        })()`);
                    }
                    await new Promise((r) => setTimeout(r, 80));

                    const audit = await sp.win.webContents.executeJavaScript(
                        `${DOM_AUDIT_FN_SOURCE}(${JSON.stringify({ checkTrafficLights: sp.checkTrafficLights, zoomFactor: zoom })})`,
                    );
                    totalChecks++;
                    const failed = audit.overlaps.length > 0 || audit.viewportClipped.length > 0 || audit.truncated.length > 0;
                    if (failed) totalFailures++;

                    results.push({
                        page: sp.name,
                        lang,
                        theme,
                        mode,
                        zoom,
                        viewport: audit.viewport,
                        overlaps: audit.overlaps,
                        viewportClipped: audit.viewportClipped,
                        truncated: audit.truncated,
                        ...(sp.name === "editor" && lang === "zh-HANS" && theme === "light" && mode === "default"
                            ? { navButtons: audit.navButtons }
                            : {}),
                    });

                    // Capture screenshots for Issue 1 after-fix proof & key matrix combinations
                    if (sp.name === "editor" && lang === "zh-HANS" && theme === "light" && mode === "default") {
                        const png = (await sp.win.webContents.capturePage()).toPNG();
                        fs.writeFileSync(path.join(OUT_DIR, "issue1-after-editor.png"), png);
                    }
                    if (lang === "zh-HANS" && theme === "dark" && mode === "default") {
                        const png = (await sp.win.webContents.capturePage()).toPNG();
                        fs.writeFileSync(path.join(OUT_DIR, `layout-${sp.name}-dark-default.png`), png);
                    }
                    if (sp.name === "editor" && lang === "en" && theme === "light" && (mode === "min" || mode === "zoom150")) {
                        const png = (await sp.win.webContents.capturePage()).toPNG();
                        fs.writeFileSync(path.join(OUT_DIR, `layout-editor-en-${mode}.png`), png);
                    }
                }
            }
        }
    }

    const summary = {
        timestamp: new Date().toISOString(),
        totalChecks,
        totalFailures,
        failures: results.filter((r) => r.overlaps.length > 0 || r.viewportClipped.length > 0 || r.truncated.length > 0),
        editorDefaultAfterFix: results.find((r) => r.page === "editor" && r.lang === "zh-HANS" && r.theme === "light" && r.mode === "default"),
    };
    fs.writeFileSync(path.join(OUT_DIR, "layout-matrix-report.json"), JSON.stringify({ summary, results }, null, 2));
    console.log("=== UI LAYOUT MATRIX SUMMARY ===");
    console.log(JSON.stringify(summary, null, 2));
    setTimeout(() => app.exit(totalFailures > 0 ? 2 : 0), 150);
});
