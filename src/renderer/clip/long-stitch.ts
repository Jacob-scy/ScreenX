/// <reference types="vite/client" />
import { findOffset } from "picture_match";

export interface RgbaFrame {
    data: Uint8ClampedArray | Uint8Array;
    width: number;
    height: number;
}

export interface OffsetMatchResult {
    /** picture_match 原始方向偏移（img1 相对 img0 的内容位移，向下滚动 S 像素时 dy = -S） */
    rawDx: number;
    rawDy: number;
    /** 拼接放置位移方向（-rawDx, -rawDy） */
    srcDX: number;
    srcDY: number;
    /** 去除固定顶栏/侧栏裁切补偿后的画布放置位移 */
    dx: number;
    dy: number;
    /** 裁切去重边距 */
    cropLeft: number;
    cropTop: number;
    cropWidth: number;
    cropHeight: number;
    /** 使用的降采样倍率（1 = 原图，2 = 1/2，4 = 1/4） */
    downsampleFactor: 1 | 2 | 4;
    /** 是否通过后台 Worker 线程执行 WASM 匹配 */
    usedWorker: boolean;
}

/** macOS Retina 长截图最大物理像素边长保护阈值（避免超出 Chromium Canvas2D / Metal 纹理上限导致空白导出） */
export const MAX_MAC_LONG_CANVAS_SIDE = 16384;

/**
 * 与原版 longMatch 中 clip(v) 完全一致的固定区域（如网页吸顶栏/侧栏）裁切宽度计算
 */
export function computeFixedBorderInset(v: number): number {
    const x = v - Math.max((v / 3) * 1, 50);
    return Math.floor(Math.max(x, 0) / 2);
}

/**
 * 根据选区物理分辨率自适应选择匹配降采样倍率：
 * - <= 1280px：原图 1x 匹配
 * - 1281..2400px（典型 Retina 2x 选区）：2x 降采样（像素传输量降为 1/4）+ 原图局部单像素精配准
 * - > 2400px（全屏 Retina / 4K 选区）：4x 降采样（像素传输量降为 1/16）+ 原图局部单像素精配准
 */
export function chooseMatchDownsampleFactor(
    width: number,
    height: number,
): 1 | 2 | 4 {
    const maxSide = Math.max(width, height);
    if (maxSide > 2400 && Math.min(width, height) >= 400) return 4;
    if (maxSide > 1280 && Math.min(width, height) >= 240) return 2;
    return 1;
}

/**
 * 整数倍率盒式滤波降采样 RGBA 帧（2x / 4x），保持边缘抗锯齿特征稳定并大幅减小跨线程传输体积
 */
export function downsampleRgbaFrame(
    src: RgbaFrame,
    factor: 2 | 4,
): { data: Uint8ClampedArray; width: number; height: number } {
    const dstW = Math.max(1, Math.floor(src.width / factor));
    const dstH = Math.max(1, Math.floor(src.height / factor));
    const dst = new Uint8ClampedArray(dstW * dstH * 4);
    const sData = src.data;
    const sW = src.width;

    if (factor === 2) {
        for (let y = 0; y < dstH; y++) {
            const sy0 = (y << 1) * sW * 4;
            const sy1 = sy0 + sW * 4;
            let dOff = y * dstW * 4;
            for (let x = 0; x < dstW; x++) {
                const sx = x << 3;
                const i00 = sy0 + sx;
                const i10 = i00 + 4;
                const i01 = sy1 + sx;
                const i11 = i01 + 4;
                dst[dOff] =
                    (sData[i00] + sData[i10] + sData[i01] + sData[i11] + 2) >>
                    2;
                dst[dOff + 1] =
                    (sData[i00 + 1] +
                        sData[i10 + 1] +
                        sData[i01 + 1] +
                        sData[i11 + 1] +
                        2) >>
                    2;
                dst[dOff + 2] =
                    (sData[i00 + 2] +
                        sData[i10 + 2] +
                        sData[i01 + 2] +
                        sData[i11 + 2] +
                        2) >>
                    2;
                dst[dOff + 3] = 255;
                dOff += 4;
            }
        }
        return { data: dst, width: dstW, height: dstH };
    }

    for (let y = 0; y < dstH; y++) {
        const baseY = y * 4;
        let dOff = y * dstW * 4;
        for (let x = 0; x < dstW; x++) {
            const baseX = x * 4;
            let r = 0;
            let g = 0;
            let b = 0;
            for (let ky = 0; ky < 4; ky++) {
                const row = (baseY + ky) * sW * 4 + baseX * 4;
                for (let kx = 0; kx < 4; kx++) {
                    const idx = row + kx * 4;
                    r += sData[idx];
                    g += sData[idx + 1];
                    b += sData[idx + 2];
                }
            }
            dst[dOff] = (r + 8) >> 4;
            dst[dOff + 1] = (g + 8) >> 4;
            dst[dOff + 2] = (b + 8) >> 4;
            dst[dOff + 3] = 255;
            dOff += 4;
        }
    }
    return { data: dst, width: dstW, height: dstH };
}

/**
 * 在原图物理像素分辨率上对粗配准偏移 (coarseMx, coarseMy) 做小邻域单像素 SAD 精化，
 * 消除 picture_match 内部金字塔量化误差与 2x/4x 降采样奇偶像素舍入误差，保证零像素损失。
 */
export function refineOffsetFullRes(
    img0: RgbaFrame,
    img1: RgbaFrame,
    coarseMx: number,
    coarseMy: number,
    radius: number,
    allowX: boolean,
): { dx: number; dy: number } {
    const w = Math.min(img0.width, img1.width);
    const h = Math.min(img0.height, img1.height);
    const d0 = img0.data;
    const d1 = img1.data;
    const w0 = img0.width;
    const w1 = img1.width;

    // 避开边缘固定顶栏、底栏与滚动条（避开 18% 或最大 160px）
    const padX = Math.min(Math.floor(w * 0.18), 160);
    const padY = Math.min(Math.floor(h * 0.18), 160);
    // 使用素数步长（3 或 5），避免与 Retina 2px/4px 周期性边框纹理发生混叠
    const sampleStride = Math.max(w, h) > 1800 ? 5 : 3;

    function evalShiftCost(mx: number, my: number): number {
        const x0Start = Math.max(padX, padX - mx);
        const x0End = Math.min(w - padX, w - padX - mx);
        const y0Start = Math.max(padY, padY - my);
        const y0End = Math.min(h - padY, h - padY - my);
        if (x0End - x0Start < 32 || y0End - y0Start < 32) {
            return Number.POSITIVE_INFINITY;
        }

        let sad = 0;
        let count = 0;
        for (let y0 = y0Start; y0 < y0End; y0 += sampleStride) {
            const y1 = y0 + my;
            const row0 = y0 * w0 * 4;
            const row1 = y1 * w1 * 4;
            for (let x0 = x0Start; x0 < x0End; x0 += sampleStride) {
                const i0 = row0 + (x0 << 2);
                const i1 = row1 + ((x0 + mx) << 2);
                sad +=
                    Math.abs(d0[i0] - d1[i1]) +
                    Math.abs(d0[i0 + 1] - d1[i1 + 1]) +
                    Math.abs(d0[i0 + 2] - d1[i1 + 2]);
                count++;
            }
        }
        return count > 0 ? sad / count : Number.POSITIVE_INFINITY;
    }

    const baseMx = allowX ? Math.round(coarseMx) : 0;
    const baseMy = Math.round(coarseMy);

    let bestMx = baseMx;
    let bestMy = baseMy;
    let bestCost = evalShiftCost(baseMx, baseMy);

    if (!allowX) {
        for (let d = -radius; d <= radius; d++) {
            if (d === 0) continue;
            const my = baseMy + d;
            if (Math.abs(my) >= h) continue;
            const cost = evalShiftCost(0, my);
            if (cost < bestCost - 1e-6) {
                bestCost = cost;
                bestMy = my;
            }
        }
        return { dx: 0, dy: bestMy };
    }

    for (let dy = -radius; dy <= radius; dy++) {
        const my = baseMy + dy;
        if (Math.abs(my) >= h) continue;
        for (let dx = -radius; dx <= radius; dx++) {
            const mx = baseMx + dx;
            if (Math.abs(mx) >= w) continue;
            const cost = evalShiftCost(mx, my);
            if (cost < bestCost - 1e-6) {
                bestCost = cost;
                bestMx = mx;
                bestMy = my;
            }
        }
    }

    return { dx: bestMx, dy: bestMy };
}

// 后台 Worker 单例：在 Electron 渲染进程使用 Vite 内联 Web Worker（兼容 app.asar），在 Node/Vitest 使用 worker_threads
type WorkerPending = {
    resolve: (v: { dx: number; dy: number }) => void;
    reject: (e: unknown) => void;
};
type UnifiedWorker = {
    post: (msg: unknown, transfer: ArrayBuffer[]) => void;
    terminate: () => void;
};
let matchWorkerPromise: Promise<UnifiedWorker | null> | null = null;
let matchWorkerFailed = false;
let matchWorkerSeq = 0;
const matchWorkerPending = new Map<number, WorkerPending>();

function handleWorkerMessage(msg: {
    id: number;
    ok: boolean;
    dx: number;
    dy: number;
    error?: string;
}) {
    const p = matchWorkerPending.get(msg.id);
    if (!p) return;
    matchWorkerPending.delete(msg.id);
    if (msg.ok) p.resolve({ dx: msg.dx, dy: msg.dy });
    else p.reject(new Error(msg.error || "Worker match failed"));
}

function handleWorkerFailure(err: unknown) {
    matchWorkerFailed = true;
    matchWorkerPromise = null;
    for (const [, p] of matchWorkerPending) p.reject(err);
    matchWorkerPending.clear();
}

function getOrCreateMatchWorker(): Promise<UnifiedWorker | null> {
    if (matchWorkerFailed) return Promise.resolve(null);
    if (matchWorkerPromise) return matchWorkerPromise;

    matchWorkerPromise = (async (): Promise<UnifiedWorker | null> => {
        // 1. Electron 渲染进程 / 浏览器环境：使用 ES Module Web Worker（独立线程运行 WASM，主线程零阻塞）
        if (typeof window !== "undefined" && typeof Worker !== "undefined") {
            try {
                const w = new Worker(
                    new URL("./long-stitch.worker.ts", import.meta.url),
                    { type: "module" },
                );
                w.onmessage = (e) => handleWorkerMessage(e.data);
                w.onerror = (e) => handleWorkerFailure(e);
                return {
                    post: (msg, transfer) => w.postMessage(msg, transfer),
                    terminate: () => w.terminate(),
                };
            } catch {
                // 继续尝试 node:worker_threads 回退
            }
        }

        // 2. Node / Vitest 环境：使用 node:worker_threads + import.meta.resolve
        try {
            if (
                typeof import.meta.resolve !== "function" ||
                typeof process === "undefined" ||
                !process.versions?.node
            ) {
                matchWorkerFailed = true;
                return null;
            }
            const moduleName = "node:worker_threads";
            const wt = (await import(
                /* @vite-ignore */ moduleName
            )) as typeof import("node:worker_threads");
            const picMatchHref = import.meta.resolve("picture_match");
            const workerCode = `
                const { parentPort } = require("node:worker_threads");
                let findOffsetFn = null;
                parentPort.on("message", async (msg) => {
                    try {
                        if (!findOffsetFn) {
                            findOffsetFn = (await import(${JSON.stringify(picMatchHref)})).findOffset;
                        }
                        const res = await findOffsetFn(
                            { data: new Uint8ClampedArray(msg.buf0), width: msg.w0, height: msg.h0 },
                            { data: new Uint8ClampedArray(msg.buf1), width: msg.w1, height: msg.h1 }
                        );
                        parentPort.postMessage({ id: msg.id, ok: true, dx: res.dx, dy: res.dy });
                    } catch (err) {
                        parentPort.postMessage({ id: msg.id, ok: false, dx: 0, dy: 0, error: String(err) });
                    }
                });
            `;
            const w = new wt.Worker(workerCode, { eval: true });
            w.unref?.();
            w.on("message", handleWorkerMessage);
            w.on("error", handleWorkerFailure);
            return {
                post: (msg, transfer) => w.postMessage(msg, transfer),
                terminate: () => {
                    void w.terminate();
                },
            };
        } catch {
            matchWorkerFailed = true;
            return null;
        }
    })();

    return matchWorkerPromise;
}

export function terminateMatchWorker(): void {
    const p = matchWorkerPromise;
    matchWorkerPromise = null;
    if (p) {
        void p.then((w) => w?.terminate());
    }
    matchWorkerPending.clear();
}

async function runCoarseFindOffset(
    in0: RgbaFrame,
    in1: RgbaFrame,
    canTransferBuffers: boolean,
    useWorker: boolean,
): Promise<{ dx: number; dy: number; usedWorker: boolean }> {
    const worker = useWorker ? await getOrCreateMatchWorker() : null;
    if (worker) {
        try {
            const id = ++matchWorkerSeq;
            const buf0 = canTransferBuffers
                ? (in0.data.buffer as ArrayBuffer)
                : in0.data.slice().buffer;
            const buf1 = canTransferBuffers
                ? (in1.data.buffer as ArrayBuffer)
                : in1.data.slice().buffer;
            const res = await new Promise<{ dx: number; dy: number }>(
                (resolve, reject) => {
                    matchWorkerPending.set(id, { resolve, reject });
                    worker.post(
                        {
                            id,
                            buf0,
                            w0: in0.width,
                            h0: in0.height,
                            buf1,
                            w1: in1.width,
                            h1: in1.height,
                        },
                        [buf0, buf1],
                    );
                },
            );
            return { dx: res.dx, dy: res.dy, usedWorker: true };
        } catch {
            // Worker 不可用时无缝回退同线程 findOffset
        }
    }
    const fallback = await findOffset(
        in0 as unknown as ImageData,
        in1 as unknown as ImageData,
    );
    return { dx: fallback.dx, dy: fallback.dy, usedWorker: false };
}

/**
 * 计算相邻两帧的拼接位移与固定区域裁切矩形（支持 Worker 离主线程 WASM + 2x/4x 降采样 + 原图单像素精配准）
 */
export async function matchLongFramePair(
    img0: RgbaFrame,
    img1: RgbaFrame,
    direction: "y" | "xy" = "y",
    options?: { forceFactor?: 1 | 2 | 4; useWorker?: boolean },
): Promise<OffsetMatchResult> {
    const factor =
        options?.forceFactor ??
        chooseMatchDownsampleFactor(img1.width, img1.height);
    const useWorker = options?.useWorker ?? true;

    const matchIn0 = factor === 1 ? img0 : downsampleRgbaFrame(img0, factor);
    const matchIn1 = factor === 1 ? img1 : downsampleRgbaFrame(img1, factor);

    // 当 factor > 1 时，downsampleRgbaFrame 已生成独立副本 ArrayBuffer，可直接零拷贝 transfer 给 Worker
    const coarse = await runCoarseFindOffset(
        matchIn0,
        matchIn1,
        factor > 1,
        useWorker,
    );

    const scaledMx = coarse.dx * factor;
    const scaledMy = coarse.dy * factor;

    const allowX = direction === "xy";
    const refineRadius = factor * 2 + 2;
    const refined =
        scaledMx === 0 && scaledMy === 0
            ? refineOffsetFullRes(img0, img1, 0, 0, factor, allowX)
            : refineOffsetFullRes(
                  img0,
                  img1,
                  scaledMx,
                  scaledMy,
                  refineRadius,
                  allowX,
              );

    const dx = allowX ? -refined.dx : 0;
    const dy = -refined.dy;

    const dw = allowX ? computeFixedBorderInset(img1.width) : 0;
    const dh = computeFixedBorderInset(img1.height);

    if (dx === 0 && dy === 0) {
        return {
            rawDx: refined.dx,
            rawDy: refined.dy,
            srcDX: 0,
            srcDY: 0,
            dx: 0,
            dy: 0,
            cropLeft: 0,
            cropTop: 0,
            cropWidth: 0,
            cropHeight: 0,
            downsampleFactor: factor,
            usedWorker: coarse.usedWorker,
        };
    }

    if (dx === 0) {
        return {
            rawDx: refined.dx,
            rawDy: refined.dy,
            srcDX: 0,
            srcDY: dy,
            dx: 0,
            dy: dy > 0 ? dy + dh : dy,
            cropLeft: 0,
            cropTop: dy > 0 ? dh : 0,
            cropWidth: img1.width,
            cropHeight: img1.height - dh,
            downsampleFactor: factor,
            usedWorker: coarse.usedWorker,
        };
    }

    if (dy === 0) {
        return {
            rawDx: refined.dx,
            rawDy: refined.dy,
            srcDX: dx,
            srcDY: 0,
            dx: dx > 0 ? dx + dw : dx,
            dy: 0,
            cropLeft: dx > 0 ? dw : 0,
            cropTop: 0,
            cropWidth: img1.width - dw,
            cropHeight: img1.height,
            downsampleFactor: factor,
            usedWorker: coarse.usedWorker,
        };
    }

    return {
        rawDx: refined.dx,
        rawDy: refined.dy,
        srcDX: dx,
        srcDY: dy,
        dx: dx > 0 ? dx + dw : dx,
        dy: dy > 0 ? dy + dh : dy,
        cropLeft: dx > 0 ? dw : 0,
        cropTop: dy > 0 ? dh : 0,
        cropWidth: img1.width - dw,
        cropHeight: img1.height - dh,
        downsampleFactor: factor,
        usedWorker: coarse.usedWorker,
    };
}

/**
 * 检查下一帧拼接后是否超出安全画布边长上限
 */
export function computeExpandedCanvasSize(
    currentW: number,
    currentH: number,
    minX: number,
    minY: number,
    patchX: number,
    patchY: number,
    patchW: number,
    patchH: number,
): { width: number; height: number; exceedsLimit: boolean } {
    const maxX = minX + currentW;
    const maxY = minY + currentH;
    let width = currentW;
    let height = currentH;
    if (patchX < minX) {
        width = minX - patchX + currentW;
    } else if (patchX + patchW > maxX) {
        width = patchX + patchW - maxX + currentW;
    }
    if (patchY < minY) {
        height = minY - patchY + currentH;
    } else if (patchY + patchH > maxY) {
        height = patchY + patchH - maxY + currentH;
    }
    return {
        width,
        height,
        exceedsLimit:
            width > MAX_MAC_LONG_CANVAS_SIDE ||
            height > MAX_MAC_LONG_CANVAS_SIDE,
    };
}

/**
 * 长截图结束后的视口自适应缩放与居中参数计算（确保超长 Retina 拼接图与右侧工具栏完整落在屏幕可视区内）
 */
export function computeMacLongFinishView(
    canvasWidth: number,
    canvasHeight: number,
    viewportWidth: number,
    viewportHeight: number,
    scaleFactor: number,
): {
    zoom: number;
    x: number;
    y: number;
    barAnchorX: number;
    barAnchorY: number;
} {
    const naturalZoom = 1 / Math.max(1, scaleFactor || 1);
    const maxDisplayW = Math.max(200, viewportWidth - 180);
    const maxDisplayH = Math.max(200, viewportHeight - 96);
    const fitZoom = Math.min(
        naturalZoom,
        maxDisplayW / Math.max(1, canvasWidth),
        maxDisplayH / Math.max(1, canvasHeight),
    );
    const dispW = canvasWidth * fitZoom;
    const dispH = canvasHeight * fitZoom;
    const screenLeft = Math.max(
        24,
        Math.round((viewportWidth - 120 - dispW) / 2),
    );
    const screenTop = Math.max(24, Math.round((viewportHeight - dispH) / 2));
    return {
        zoom: fitZoom,
        x: screenLeft / fitZoom,
        y: screenTop / fitZoom,
        barAnchorX: Math.round(screenLeft + dispW),
        barAnchorY: Math.round(screenTop + dispH),
    };
}

/**
 * 纯内存 RGBA 拼接累加器（与 clip_window.ts 的 addLong + longPutImg 几何等价，可直接用于 Node/Vitest 合成帧精度验证）
 */
export class PureRgbaLongStitcher {
    private acc: {
        data: Uint8ClampedArray;
        width: number;
        height: number;
    } | null = null;
    private imgXY = { x: 0, y: 0 };
    private lastFrame: RgbaFrame | null = null;
    private lastXY = { x: 0, y: 0 };
    public readonly direction: "y" | "xy";

    constructor(direction: "y" | "xy" = "y") {
        this.direction = direction;
    }

    async addFrame(
        frame: RgbaFrame,
        options?: { forceFactor?: 1 | 2 | 4; useWorker?: boolean },
    ): Promise<{
        stitched: boolean;
        reachedLimit: boolean;
        match?: OffsetMatchResult;
    }> {
        if (!this.lastFrame) {
            const copy = new Uint8ClampedArray(frame.data);
            this.acc = {
                data: copy,
                width: frame.width,
                height: frame.height,
            };
            this.lastFrame = {
                data: copy,
                width: frame.width,
                height: frame.height,
            };
            return { stitched: true, reachedLimit: false };
        }

        const match = await matchLongFramePair(
            this.lastFrame,
            frame,
            this.direction,
            options,
        );
        if (match.cropWidth <= 0 || match.cropHeight <= 0) {
            return { stitched: false, reachedLimit: false, match };
        }

        const placeX = (this.direction === "xy" ? match.dx : 0) + this.lastXY.x;
        const placeY = match.dy + this.lastXY.y;

        const curW = this.acc?.width ?? 0;
        const curH = this.acc?.height ?? 0;
        const expanded = computeExpandedCanvasSize(
            curW,
            curH,
            this.imgXY.x,
            this.imgXY.y,
            placeX,
            placeY,
            match.cropWidth,
            match.cropHeight,
        );
        if (expanded.exceedsLimit) {
            return { stitched: false, reachedLimit: true, match };
        }

        let srcDx = 0;
        let srcDy = 0;
        if (placeX < this.imgXY.x) {
            srcDx = this.imgXY.x - placeX;
            this.imgXY.x -= srcDx;
        }
        if (placeY < this.imgXY.y) {
            srcDy = this.imgXY.y - placeY;
            this.imgXY.y -= srcDy;
        }

        const nextBuf = new Uint8ClampedArray(
            expanded.width * expanded.height * 4,
        );
        if (this.acc) {
            for (let y = 0; y < this.acc.height; y++) {
                const srcRow = y * this.acc.width * 4;
                const dstRow = ((y + srcDy) * expanded.width + srcDx) * 4;
                nextBuf.set(
                    this.acc.data.subarray(srcRow, srcRow + this.acc.width * 4),
                    dstRow,
                );
            }
        }

        const nx = placeX - this.imgXY.x;
        const ny = placeY - this.imgXY.y;
        for (let y = 0; y < match.cropHeight; y++) {
            const srcY = y + match.cropTop;
            const srcStart = (srcY * frame.width + match.cropLeft) * 4;
            const dstStart = ((ny + y) * expanded.width + nx) * 4;
            nextBuf.set(
                frame.data.subarray(srcStart, srcStart + match.cropWidth * 4),
                dstStart,
            );
        }

        this.acc = {
            data: nextBuf,
            width: expanded.width,
            height: expanded.height,
        };
        this.lastFrame = {
            data: new Uint8ClampedArray(frame.data),
            width: frame.width,
            height: frame.height,
        };
        this.lastXY.x += this.direction === "xy" ? match.srcDX : 0;
        this.lastXY.y += match.srcDY;

        return { stitched: true, reachedLimit: false, match };
    }

    getResult(): {
        data: Uint8ClampedArray;
        width: number;
        height: number;
    } | null {
        return this.acc;
    }
}
