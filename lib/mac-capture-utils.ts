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
