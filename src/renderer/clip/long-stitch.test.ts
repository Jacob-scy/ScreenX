import { afterAll, describe, expect, it } from "vitest";
import {
    MAX_MAC_LONG_CANVAS_SIDE,
    PureRgbaLongStitcher,
    type RgbaFrame,
    chooseMatchDownsampleFactor,
    computeExpandedCanvasSize,
    computeMacLongFinishView,
    matchLongFramePair,
    terminateMatchWorker,
} from "./long-stitch";

/**
 * 生成具有非周期真实网页/文档特征的合成图像（含不规则高度卡片、段落字形纹理与横向渐变），
 * 避免周期性网格造成跨周期伪匹配，用于严格检验单像素拼接精度。
 */
function renderSyntheticDocument(
    docW: number,
    docH: number,
): { data: Uint8ClampedArray; width: number; height: number } {
    const data = new Uint8ClampedArray(docW * docH * 4);
    for (let y = 0; y < docH; y++) {
        // 非周期行特征哈希
        const rowSeed = Math.imul(y + 101, 2654435761) >>> 0;
        const section = Math.floor((y + ((y * y) >> 11)) / 97);
        const secHash = Math.imul(section + 17, 2246822519) >>> 0;
        const lineMod = (y + (secHash & 15)) % (34 + (secHash % 29));
        const inLine = lineMod >= 6 && lineMod <= 26;
        const lineLen = Math.floor(
            docW * (0.45 + ((secHash >>> 8) & 127) / 280),
        );
        const rowOff = y * docW * 4;
        for (let x = 0; x < docW; x++) {
            const off = rowOff + (x << 2);
            const cellHash =
                Math.imul((x >> 3) ^ (rowSeed >>> 13), 3266489917) >>> 0;
            if (inLine && x >= 32 && x < lineLen && (cellHash & 7) < 5) {
                data[off] = (secHash + (x >> 2) + (cellHash & 63)) & 255;
                data[off + 1] = ((secHash >>> 8) ^ (y & 255) ^ (x >> 1)) & 255;
                data[off + 2] = ((secHash >>> 16) + (x & 127)) & 255;
                data[off + 3] = 255;
            } else if (
                x >= docW - Math.min(260, Math.floor(docW * 0.25)) &&
                x < docW - 28 &&
                (y + secHash) % 131 < 84
            ) {
                // 右侧边栏插图色块（同时提供明确的 X 方向非周期特征，支撑 2D 横向/斜向拼接）
                data[off] = (x * 3 + section * 59) & 255;
                data[off + 1] = (y * 5 + section * 83) & 255;
                data[off + 2] = ((x ^ y) + 120) & 255;
                data[off + 3] = 255;
            } else {
                data[off] = 245 - ((x + y) & 3);
                data[off + 1] = 247 - ((x >> 2) & 3);
                data[off + 2] = 250 - ((y >> 2) & 3);
                data[off + 3] = 255;
            }
        }
    }
    return { data, width: docW, height: docH };
}

function sliceViewportFrame(
    doc: RgbaFrame,
    viewX: number,
    viewY: number,
    viewW: number,
    viewH: number,
    options?: { stickyHeaderPx?: number },
): RgbaFrame {
    const out = new Uint8ClampedArray(viewW * viewH * 4);
    const stickyH = options?.stickyHeaderPx ?? 0;
    for (let y = 0; y < viewH; y++) {
        const srcY = y < stickyH ? y : viewY + y;
        const srcOff = (srcY * doc.width + viewX) * 4;
        const dstOff = y * viewW * 4;
        out.set(doc.data.subarray(srcOff, srcOff + viewW * 4), dstOff);
    }
    return { data: out, width: viewW, height: viewH };
}

function maxPixelDiff(a: RgbaFrame, b: RgbaFrame): number {
    if (a.width !== b.width || a.height !== b.height) {
        return Number.POSITIVE_INFINITY;
    }
    let maxDiff = 0;
    for (let i = 0; i < a.data.length; i++) {
        const d = Math.abs(a.data[i] - b.data[i]);
        if (d > maxDiff) maxDiff = d;
    }
    return maxDiff;
}

describe("macOS long screenshot synthetic frame matching & stitching", () => {
    afterAll(() => {
        terminateMatchWorker();
    });

    it("chooses expected downsample factor for 1x, 2x Retina, and 4K frames", () => {
        expect(chooseMatchDownsampleFactor(800, 600)).toBe(1);
        expect(chooseMatchDownsampleFactor(1200, 900)).toBe(1);
        expect(chooseMatchDownsampleFactor(2000, 1600)).toBe(2);
        expect(chooseMatchDownsampleFactor(2880, 1800)).toBe(4);
    });

    it("stitches 1x vertical scroll frames with 0 pixel error (including sticky header)", async () => {
        const doc = renderSyntheticDocument(640, 1480);
        const stitcher = new PureRgbaLongStitcher("y");
        const steps = [0, 185, 390, 620, 840, 1000];
        for (const sy of steps) {
            const frame = sliceViewportFrame(doc, 0, sy, 640, 480, {
                stickyHeaderPx: 48,
            });
            const res = await stitcher.addFrame(frame);
            expect(res.stitched).toBe(true);
            expect(res.reachedLimit).toBe(false);
        }
        const stitched = stitcher.getResult();
        expect(stitched).not.toBeNull();
        expect(stitched!.width).toBe(640);
        expect(stitched!.height).toBe(1480);
        expect(maxPixelDiff(stitched!, doc)).toBe(0);
    });

    it("stitches 2x Retina (1600x1200) vertical scroll frames with odd physical pixel shifts via Worker at 0 pixel error", async () => {
        const doc = renderSyntheticDocument(1600, 2653);
        const stitcher = new PureRgbaLongStitcher("y");
        const steps = [0, 371, 749, 1117, 1453];
        for (const sy of steps) {
            const frame = sliceViewportFrame(doc, 0, sy, 1600, 1200, {
                stickyHeaderPx: 96,
            });
            const res = await stitcher.addFrame(frame);
            expect(res.stitched).toBe(true);
            if (sy > 0) {
                expect(res.match?.downsampleFactor).toBe(2);
                expect(res.match?.usedWorker).toBe(true);
            }
        }
        const stitched = stitcher.getResult();
        expect(stitched).not.toBeNull();
        expect(stitched!.width).toBe(1600);
        expect(stitched!.height).toBe(2653);
        expect(maxPixelDiff(stitched!, doc)).toBe(0);
    });

    it("recovers exact single-pixel offset on 4K Retina (2880x1800) with 4x downsample + refinement", async () => {
        const doc = renderSyntheticDocument(2880, 2223);
        const f0 = sliceViewportFrame(doc, 0, 0, 2880, 1800);
        const f1 = sliceViewportFrame(doc, 0, 423, 2880, 1800);
        const match = await matchLongFramePair(f0, f1, "y");
        expect(match.downsampleFactor).toBe(4);
        expect(match.srcDX).toBe(0);
        expect(match.srcDY).toBe(423);
    }, 15000);

    it("stitches 2D (horizontal + diagonal xy) Retina frames with 0 pixel error", async () => {
        const doc = renderSyntheticDocument(2150, 1620);
        const stitcher = new PureRgbaLongStitcher("xy");
        const coords: Array<[number, number]> = [
            [0, 0],
            [275, 0],
            [550, 213],
            [750, 420],
        ];
        for (const [sx, sy] of coords) {
            const frame = sliceViewportFrame(doc, sx, sy, 1400, 1200);
            const res = await stitcher.addFrame(frame);
            expect(res.stitched).toBe(true);
        }
        const stitched = stitcher.getResult();
        expect(stitched).not.toBeNull();
        expect(stitched!.width).toBe(2150);
        expect(stitched!.height).toBe(1620);
        const topLeftActual = sliceViewportFrame(stitched!, 0, 0, 1400, 1200);
        const topLeftExpected = sliceViewportFrame(doc, 0, 0, 1400, 1200);
        expect(maxPixelDiff(topLeftActual, topLeftExpected)).toBe(0);

        const bottomRightActual = sliceViewportFrame(
            stitched!,
            1220,
            820,
            930,
            800,
        );
        const bottomRightExpected = sliceViewportFrame(
            doc,
            1220,
            820,
            930,
            800,
        );
        expect(maxPixelDiff(bottomRightActual, bottomRightExpected)).toBe(0);
    });

    it("guards against exceeding MAX_MAC_LONG_CANVAS_SIDE and fits tall stitched images in viewport", () => {
        const safe = computeExpandedCanvasSize(
            2000,
            15000,
            0,
            0,
            0,
            14500,
            2000,
            1200,
        );
        expect(safe.height).toBe(15700);
        expect(safe.exceedsLimit).toBe(false);

        const over = computeExpandedCanvasSize(
            2000,
            MAX_MAC_LONG_CANVAS_SIDE - 200,
            0,
            0,
            0,
            MAX_MAC_LONG_CANVAS_SIDE - 600,
            2000,
            1200,
        );
        expect(over.exceedsLimit).toBe(true);

        const fit = computeMacLongFinishView(2000, 7200, 1920, 1080, 2);
        expect(fit.zoom).toBeLessThan(0.5);
        expect(Math.round(7200 * fit.zoom)).toBeLessThanOrEqual(1080 - 96);
        expect(fit.barAnchorX).toBeLessThan(1920);
        expect(fit.barAnchorY).toBeLessThan(1080);
    });
});
