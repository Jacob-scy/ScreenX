import { addStyle, button, noI18n, p, pack, view } from "dkh-ui";
import { renderOn, renderSend } from "../../../lib/ipc";
import store from "../../../lib/store/renderStore";
import { t } from "../../../lib/translate/translate";
import type { ToastPayload } from "../../ShareTypes";
import { initStyle } from "../root/root";

initStyle(store);

addStyle({
    "html, body": {
        margin: 0,
        padding: 0,
        width: "100%",
        height: "100%",
        background: "transparent",
        overflow: "hidden",
        fontFamily: "var(--main-font), system-ui, sans-serif",
    },
    ".toast_card": {
        boxSizing: "border-box",
        width: "100%",
        height: "100%",
        padding: "12px 14px",
        borderRadius: "12px",
        background: "var(--bg)",
        color: "var(--font-color)",
        border: "1px solid color-mix(in srgb, var(--font-color) 16%, transparent)",
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.24)",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        gap: "8px",
    },
    ".toast_header": {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
    },
    ".toast_title": {
        fontSize: "13.5px",
        fontWeight: 600,
        margin: 0,
    },
    ".toast_body": {
        fontSize: "12px",
        margin: 0,
        color: "var(--font-color-l, #666)",
        wordBreak: "break-all",
        userSelect: "text",
        lineHeight: "1.4",
        maxHeight: "3.1em",
        overflow: "hidden",
    },
    ".toast_actions": {
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: "8px",
    },
    ".toast_btn": {
        height: "28px",
        paddingInline: "12px",
        borderRadius: "6px",
        fontSize: "12px",
        cursor: "pointer",
    },
    ".toast_btn_primary": {
        background: "var(--emphasis-color, #2b6cb0)",
        color: "var(--font-in-emphasis, var(--font-color))",
        fontWeight: 600,
    },
    ".toast_close": {
        width: "24px",
        height: "24px",
        padding: 0,
        borderRadius: "6px",
        fontSize: "14px",
        lineHeight: "24px",
        cursor: "pointer",
        flexShrink: 0,
    },
});

const card = view("y").class("toast_card").addInto();
let autoCloseTimer: ReturnType<typeof setTimeout> | null = null;
let hoverPaused = false;

function scheduleClose(ms = 6500) {
    if (autoCloseTimer) clearTimeout(autoCloseTimer);
    autoCloseTimer = setTimeout(() => {
        if (!hoverPaused) {
            renderSend("windowClose", []);
        }
    }, ms);
}

pack(document.body)
    .on("mouseenter", () => {
        hoverPaused = true;
    })
    .on("mouseleave", () => {
        hoverPaused = false;
        scheduleClose(3000);
    });

function renderToast(payload: ToastPayload) {
    card.clear();
    const header = view("x")
        .class("toast_header")
        .add([
            p(payload.title, true).class("toast_title"),
            button(noI18n("×"))
                .class("toast_close")
                .on("click", () => {
                    renderSend("windowClose", []);
                }),
        ]);

    const body = p(payload.body, true).class("toast_body").attr({
        title: payload.body,
    });

    const actions = view("x").class("toast_actions");
    if (payload.filePath) {
        const targetPath = payload.filePath;
        actions.add(
            button(noI18n(payload.actionLabel || t("打开所在文件夹")))
                .class("toast_btn", "toast_btn_primary")
                .on("click", () => {
                    renderSend("openSavedFolder", [targetPath]);
                    renderSend("windowClose", []);
                }),
        );
    } else if (payload.openSettingTab) {
        const tab = payload.openSettingTab;
        actions.add(
            button(noI18n(payload.actionLabel || t("修改快捷键")))
                .class("toast_btn", "toast_btn_primary")
                .on("click", () => {
                    renderSend("openSetting", [tab]);
                    renderSend("windowClose", []);
                }),
        );
    }

    card.add([header, body, actions]);
    scheduleClose(payload.durationMs ?? 6500);
}

function emitToastLog(
    level: "info" | "warn" | "error",
    step: string,
    meta?: Record<string, unknown>,
    error?: unknown,
): void {
    try {
        renderSend("saveLog", [
            {
                level,
                source: "renderer-toast",
                step,
                timestamp: new Date().toISOString(),
                meta,
                error:
                    error !== undefined
                        ? {
                              name:
                                  error instanceof Error ? error.name : "Error",
                              message:
                                  error instanceof Error
                                      ? error.message
                                      : String(error),
                              stack:
                                  error instanceof Error
                                      ? error.stack
                                      : undefined,
                          }
                        : undefined,
            },
        ]);
    } catch {
        // 日志发送失败不得影响 toast 渲染
    }
}

renderOn("toastShow", ([payload]) => {
    emitToastLog("info", "toast_show_recv", {
        filePath: payload.filePath || "",
        durationMs: payload.durationMs ?? 6500,
    });
    renderToast(payload);
});

emitToastLog("info", "toast_ready_send");
renderSend("toastReady", []);
