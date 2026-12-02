export interface MacRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface MacDisplayLike {
    id: number;
    bounds: MacRect;
    scaleFactor?: number;
}

export function pickMacTargetDisplay<T extends MacDisplayLike>(
    displays: T[],
    cursor: { x: number; y: number },
    preferredId?: number,
): T | undefined {
    if (!displays || displays.length === 0) return undefined;
    if (preferredId !== undefined) {
        const preferred = displays.find((d) => d.id === preferredId);
        if (preferred) return preferred;
    }
    const containing = displays.find(
        (d) =>
            cursor.x >= d.bounds.x &&
            cursor.x < d.bounds.x + d.bounds.width &&
            cursor.y >= d.bounds.y &&
            cursor.y < d.bounds.y + d.bounds.height,
    );
    if (containing) return containing;

    let best = displays[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const d of displays) {
        const cx = d.bounds.x + d.bounds.width / 2;
        const cy = d.bounds.y + d.bounds.height / 2;
        const dist = (cx - cursor.x) ** 2 + (cy - cursor.y) ** 2;
        if (dist < bestDist) {
            bestDist = dist;
            best = d;
        }
    }
    return best;
}

export function computeMacOverlayBoundsCheck(
    actual: MacRect,
    target: MacRect,
    tolerancePx = 2,
): {
    ok: boolean;
    mismatch: { dx: number; dy: number; dw: number; dh: number };
} {
    const dx = Math.abs(actual.x - target.x);
    const dy = Math.abs(actual.y - target.y);
    const dw = Math.abs(actual.width - target.width);
    const dh = Math.abs(actual.height - target.height);
    const ok =
        dx <= tolerancePx &&
        dy <= tolerancePx &&
        dw <= tolerancePx &&
        dh <= tolerancePx;
    return { ok, mismatch: { dx, dy, dw, dh } };
}

export function computeMacOverlayZoom(
    canvasW: number,
    canvasH: number,
    viewportW: number,
    viewportH: number,
    fallbackScaleFactor = 1,
): {
    zoomX: number;
    zoomY: number;
    zoom: number;
    ratio: number;
    aspectMismatch: boolean;
} {
    const safeFallback =
        Number.isFinite(fallbackScaleFactor) && fallbackScaleFactor > 0
            ? fallbackScaleFactor
            : 1;
    if (canvasW <= 0 || canvasH <= 0 || viewportW <= 0 || viewportH <= 0) {
        return {
            zoomX: 1 / safeFallback,
            zoomY: 1 / safeFallback,
            zoom: 1 / safeFallback,
            ratio: safeFallback,
            aspectMismatch: false,
        };
    }
    const zoomX = viewportW / canvasW;
    const zoomY = viewportH / canvasH;
    const maxZ = Math.max(zoomX, zoomY);
    const relDiff = maxZ > 0 ? Math.abs(zoomX - zoomY) / maxZ : 0;
    const aspectMismatch = relDiff > 0.002;
    // Use viewportW / canvasW as primary zoom so horizontal coordinate mapping is 1:1;
    // when aspect ratios match (within 2%), both axes fit exact 100% of viewport.
    const zoom = zoomX;
    const ratio = canvasW / viewportW;
    return { zoomX, zoomY, zoom, ratio, aspectMismatch };
}

export type MacWindowKind = "editor" | "setting" | "ding" | "clip" | "other";

export interface MacWindowCandidate {
    id: number;
    kind: MacWindowKind;
    visible: boolean;
    minimized?: boolean;
}

export function selectMacWindowsToHide(
    windows: MacWindowCandidate[],
    hideDing: boolean,
): number[] {
    const ids: number[] = [];
    for (const w of windows) {
        if (!w.visible || w.minimized) continue;
        if (w.kind === "clip") continue;
        if (w.kind === "ding" && !hideDing) continue;
        if (w.kind === "editor" || w.kind === "setting" || w.kind === "ding") {
            ids.push(w.id);
        }
    }
    return ids;
}

export type MacCaptureEndReason =
    | "cancel"
    | "copy"
    | "save"
    | "ding"
    | "editor"
    | "ocr";

export function decideMacWindowRestoreAction(
    reason: MacCaptureEndReason,
    hiddenWindowCount: number,
): {
    restoreInactive: boolean;
    focusEditor: boolean;
} {
    if (reason === "editor" || reason === "ocr") {
        return {
            restoreInactive: hiddenWindowCount > 0,
            focusEditor: true,
        };
    }
    return {
        restoreInactive: hiddenWindowCount > 0,
        focusEditor: false,
    };
}

/**
 * 启发式检测 macOS 抓屏帧是否为空白帧/纯色帧或疑似仅壁纸（TCC 授权失效）：
 * - 对 BGRA/RGBA 缓冲区按网格采样计算亮度标准差与相邻像素梯度比例
 * - 当整图亮度标准差极低（< 2.5，纯黑/纯白/纯灰空白帧），或存在 >= 2 个真实应用窗口
 *   但画面边缘密度极低（< 0.008 且标准差 < 12）时，判定为疑似授权失效/空白帧
 */
export function detectSuspectedBlankOrWallpaperFrame(
    bitmap: Uint8Array,
    width: number,
    height: number,
    nonSystemWindowCount: number,
): {
    suspected: boolean;
    reason: "empty" | "flat-blank" | "low-detail-with-windows" | "ok";
    stdDev: number;
    edgeRatio: number;
} {
    if (width <= 0 || height <= 0 || bitmap.length < width * height * 4) {
        return { suspected: true, reason: "empty", stdDev: 0, edgeRatio: 0 };
    }

    const cols = Math.min(48, width);
    const rows = Math.min(27, height);
    const stepX = Math.max(1, Math.floor(width / cols));
    const stepY = Math.max(1, Math.floor(height / rows));

    let count = 0;
    let sum = 0;
    let sumSq = 0;
    let edgeCount = 0;
    let pairCount = 0;

    for (let y = 0; y < height; y += stepY) {
        let prevLum = -1;
        const rowOff = y * width * 4;
        for (let x = 0; x < width; x += stepX) {
            const off = rowOff + x * 4;
            const b = bitmap[off];
            const g = bitmap[off + 1];
            const r = bitmap[off + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            sum += lum;
            sumSq += lum * lum;
            count++;
            if (prevLum >= 0) {
                pairCount++;
                if (Math.abs(lum - prevLum) > 12) {
                    edgeCount++;
                }
            }
            prevLum = lum;
        }
    }

    if (count === 0) {
        return { suspected: true, reason: "empty", stdDev: 0, edgeRatio: 0 };
    }

    const mean = sum / count;
    const variance = Math.max(0, sumSq / count - mean * mean);
    const stdDev = Math.sqrt(variance);
    const edgeRatio = pairCount > 0 ? edgeCount / pairCount : 0;

    if (stdDev < 2.5) {
        return { suspected: true, reason: "flat-blank", stdDev, edgeRatio };
    }
    if (nonSystemWindowCount >= 2 && stdDev < 12 && edgeRatio < 0.008) {
        return {
            suspected: true,
            reason: "low-detail-with-windows",
            stdDev,
            edgeRatio,
        };
    }
    return { suspected: false, reason: "ok", stdDev, edgeRatio };
}

/**
 * 将 macOS 键盘事件的 e.code + 修饰键规范化为 Electron globalShortcut 加速器字符串，
 * 避免 Option/Shift/中文输入法下 e.key 产生 Dead/Process/特殊字符导致注册失败。
 */
export function normalizeMacAcceleratorFromKeyEvent(ev: {
    code?: string;
    key?: string;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
}): string | null {
    const code = ev.code || "";
    const key = ev.key || "";
    // 忽略单独按下的修饰键
    if (
        code.startsWith("Control") ||
        code.startsWith("Alt") ||
        code.startsWith("Shift") ||
        code.startsWith("Meta") ||
        key === "Control" ||
        key === "Alt" ||
        key === "Shift" ||
        key === "Meta"
    ) {
        return null;
    }

    let mainKey = "";
    if (/^Key([A-Z])$/.test(code)) {
        mainKey = code.slice(3);
    } else if (/^Digit([0-9])$/.test(code)) {
        mainKey = code.slice(5);
    } else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) {
        mainKey = code;
    } else {
        const codeMap: Record<string, string> = {
            Space: "Space",
            Escape: "Escape",
            Tab: "Tab",
            Enter: "Return",
            Backspace: "Backspace",
            Delete: "Delete",
            ArrowUp: "Up",
            ArrowDown: "Down",
            ArrowLeft: "Left",
            ArrowRight: "Right",
            Minus: "-",
            Equal: "=",
            BracketLeft: "[",
            BracketRight: "]",
            Backslash: "\\",
            Semicolon: ";",
            Quote: "'",
            Backquote: "`",
            Comma: ",",
            Period: ".",
            Slash: "/",
        };
        mainKey = codeMap[code] || (key.length === 1 ? key.toUpperCase() : "");
    }

    if (!mainKey) return null;

    const parts: string[] = [];
    if (ev.ctrlKey) parts.push("Control");
    if (ev.altKey) parts.push("Alt");
    if (ev.shiftKey) parts.push("Shift");
    if (ev.metaKey) parts.push("Command");
    parts.push(mainKey);
    return parts.join("+");
}
