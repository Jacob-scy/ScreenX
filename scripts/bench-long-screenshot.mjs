#!/usr/bin/env node
/**
 * ScreenX 长截图合成帧性能拐点与 Worker 离主线程拼接基准脚本
 *
 * 运行方式：
 *   node scripts/bench-long-screenshot.mjs
 *
 * 输出：
 *   终端 JSON 行 + /tmp/screenx-ui/bench-long-screenshot.json
 */
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";
import { findOffset } from "picture_match";

const picMatchHref = import.meta.resolve("picture_match");

function makeDoc(docW, docH) {
    const data = new Uint8ClampedArray(docW * docH * 4);
    for (let y = 0; y < docH; y++) {
        const rowSeed = Math.imul(y + 101, 2654435761) >>> 0;
        const section = Math.floor((y + ((y * y) >> 11)) / 97);
        const secHash = Math.imul(section + 17, 2246822519) >>> 0;
        const lineMod = (y + (secHash & 15)) % (34 + (secHash % 29));
        const inLine = lineMod >= 6 && lineMod <= 26;
        const lineLen = Math.floor(docW * (0.45 + ((secHash >>> 8) & 127) / 280));
        const rowOff = y * docW * 4;
        for (let x = 0; x < docW; x++) {
            const off = rowOff + (x << 2);
            const cellHash = Math.imul((x >> 3) ^ (rowSeed >>> 13), 3266489917) >>> 0;
            if (inLine && x >= 32 && x < lineLen && (cellHash & 7) < 5) {
                data[off] = (secHash + (x >> 2) + (cellHash & 63)) & 255;
                data[off + 1] = ((secHash >>> 8) ^ (y & 255) ^ (x >> 1)) & 255;
                data[off + 2] = ((secHash >>> 16) + (x & 127)) & 255;
                data[off + 3] = 255;
            } else if (x >= docW - Math.min(260, (docW * 0.25) | 0) && x < docW - 28 && ((y + secHash) % 131) < 84) {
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

function slice(doc, vx, vy, vw, vh) {
    const out = new Uint8ClampedArray(vw * vh * 4);
    for (let y = 0; y < vh; y++) {
        const sOff = ((vy + y) * doc.width + vx) * 4;
        out.set(doc.data.subarray(sOff, sOff + vw * 4), y * vw * 4);
    }
    return { data: out, width: vw, height: vh };
}

function downsample(src, factor) {
    const dstW = Math.max(1, (src.width / factor) | 0);
    const dstH = Math.max(1, (src.height / factor) | 0);
    const dst = new Uint8ClampedArray(dstW * dstH * 4);
    const sData = src.data;
    const sW = src.width;
    if (factor === 2) {
        for (let y = 0; y < dstH; y++) {
            const sy0 = (y << 1) * sW * 4;
            const sy1 = sy0 + sW * 4;
            let dOff = y * dstW * 4;
            for (let x = 0; x < dstW; x++) {
                const i00 = sy0 + (x << 3);
                const i10 = i00 + 4;
                const i01 = sy1 + (x << 3);
                const i11 = i01 + 4;
                dst[dOff] = (sData[i00] + sData[i10] + sData[i01] + sData[i11] + 2) >> 2;
                dst[dOff + 1] = (sData[i00 + 1] + sData[i10 + 1] + sData[i01 + 1] + sData[i11 + 1] + 2) >> 2;
                dst[dOff + 2] = (sData[i00 + 2] + sData[i10 + 2] + sData[i01 + 2] + sData[i11 + 2] + 2) >> 2;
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
            let r = 0, g = 0, b = 0;
            for (let ky = 0; ky < 4; ky++) {
                const row = (baseY + ky) * sW * 4 + baseX * 4;
                for (let kx = 0; kx < 4; kx++) {
                    const idx = row + kx * 4;
                    r += sData[idx]; g += sData[idx + 1]; b += sData[idx + 2];
                }
            }
            dst[dOff] = (r + 8) >> 4; dst[dOff + 1] = (g + 8) >> 4; dst[dOff + 2] = (b + 8) >> 4; dst[dOff + 3] = 255;
            dOff += 4;
        }
    }
    return { data: dst, width: dstW, height: dstH };
}

function refine(img0, img1, coarseMx, coarseMy, radius, allowX) {
    const w = Math.min(img0.width, img1.width);
    const h = Math.min(img0.height, img1.height);
    const d0 = img0.data, d1 = img1.data;
    const padX = Math.min((w * 0.18) | 0, 160);
    const padY = Math.min((h * 0.18) | 0, 160);
    const stride = Math.max(w, h) > 1800 ? 5 : 3;
    function cost(mx, my) {
        const xs = Math.max(padX, padX - mx), xe = Math.min(w - padX, w - padX - mx);
        const ys = Math.max(padY, padY - my), ye = Math.min(h - padY, h - padY - my);
        if (xe - xs < 32 || ye - ys < 32) return Infinity;
        let sad = 0, n = 0;
        for (let y0 = ys; y0 < ye; y0 += stride) {
            const r0 = y0 * img0.width * 4, r1 = (y0 + my) * img1.width * 4;
            for (let x0 = xs; x0 < xe; x0 += stride) {
                const i0 = r0 + (x0 << 2), i1 = r1 + ((x0 + mx) << 2);
                sad += Math.abs(d0[i0] - d1[i1]) + Math.abs(d0[i0 + 1] - d1[i1 + 1]) + Math.abs(d0[i0 + 2] - d1[i1 + 2]);
                n++;
            }
        }
        return sad / n;
    }
    let bestMx = allowX ? Math.round(coarseMx) : 0;
    let bestMy = Math.round(coarseMy);
    let best = cost(bestMx, bestMy);
    if (!allowX) {
        for (let d = -radius; d <= radius; d++) {
            const c = cost(0, bestMy + d);
            if (c < best - 1e-6) { best = c; bestMy = bestMy + d; }
        }
        return { dx: 0, dy: bestMy };
    }
    const cMx = bestMx, cMy = bestMy;
    for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
            const c = cost(cMx + dx, cMy + dy);
            if (c < best - 1e-6) { best = c; bestMx = cMx + dx; bestMy = cMy + dy; }
        }
    }
    return { dx: bestMx, dy: bestMy };
}

const workerCode = `
const { parentPort } = require("node:worker_threads");
let fn = null;
parentPort.on("message", async (msg) => {
    if (!fn) fn = (await import(${JSON.stringify(picMatchHref)})).findOffset;
    const res = await fn(
        { data: new Uint8ClampedArray(msg.buf0), width: msg.w0, height: msg.h0 },
        { data: new Uint8ClampedArray(msg.buf1), width: msg.w1, height: msg.h1 }
    );
    parentPort.postMessage({ id: msg.id, dx: res.dx, dy: res.dy });
});
`;
const worker = new Worker(workerCode, { eval: true });
let seq = 0;
const pending = new Map();
worker.on("message", (m) => { const p = pending.get(m.id); pending.delete(m.id); p?.(m); });

function runWorker(in0, in1, transfer) {
    const id = ++seq;
    const buf0 = transfer ? in0.data.buffer : in0.data.slice().buffer;
    const buf1 = transfer ? in1.data.buffer : in1.data.slice().buffer;
    return new Promise((resolve) => {
        pending.set(id, resolve);
        worker.postMessage({ id, buf0, w0: in0.width, h0: in0.height, buf1, w1: in1.width, h1: in1.height }, [buf0, buf1]);
    });
}

// Warmup main & worker WASM
const warm = makeDoc(240, 320);
await findOffset(slice(warm, 0, 0, 240, 240), slice(warm, 0, 40, 240, 240));
await runWorker(slice(warm, 0, 0, 240, 240), slice(warm, 0, 40, 240, 240), true);

const specs = [
    { label: "1x 600x450 (vertical y)", w: 600, h: 450, sx: 0, sy: 147, dir: "y" },
    { label: "1x 1000x800 (vertical y)", w: 1000, h: 800, sx: 0, sy: 243, dir: "y" },
    { label: "1x 1280x900 (vertical y)", w: 1280, h: 900, sx: 0, sy: 281, dir: "y" },
    { label: "2x Retina 1600x1200 (vertical y)", w: 1600, h: 1200, sx: 0, sy: 337, dir: "y" },
    { label: "2x Retina 2000x1600 (vertical y)", w: 2000, h: 1600, sx: 0, sy: 389, dir: "y" },
    { label: "2x Retina 2560x1600 (vertical y)", w: 2560, h: 1600, sx: 0, sy: 413, dir: "y" },
    { label: "2x Retina 2880x1800 (vertical y)", w: 2880, h: 1800, sx: 0, sy: 423, dir: "y" },
    { label: "2x Retina 3840x2160 (full 4K y)", w: 3840, h: 2160, sx: 0, sy: 517, dir: "y" },
    { label: "2x Retina 2000x1600 (2D xy)", w: 2000, h: 1600, sx: 233, sy: 341, dir: "xy" },
];

const rows = [];
for (const sp of specs) {
    const doc = makeDoc(sp.w + sp.sx + 16, sp.h + sp.sy + 16);
    const f0 = slice(doc, 0, 0, sp.w, sp.h);
    const f1 = slice(doc, sp.sx, sp.sy, sp.w, sp.h);

    // Before fix: synchronous WASM on main thread
    const tRaw0 = performance.now();
    const rawRes = await findOffset(f0, f1);
    const mainThreadBlockedBeforeMs = +(performance.now() - tRaw0).toFixed(2);
    const rawErrPx = Math.abs(-rawRes.dx - sp.sx) + Math.abs(-rawRes.dy - sp.sy);

    // After fix: main-thread downsample + zero-copy Worker WASM + main-thread 1px SAD refine
    const maxSide = Math.max(sp.w, sp.h);
    const factor = maxSide > 2400 ? 4 : maxSide > 1280 ? 2 : 1;
    const tTotal0 = performance.now();
    const tMain1 = performance.now();
    const i0 = factor === 1 ? f0 : downsample(f0, factor);
    const i1 = factor === 1 ? f1 : downsample(f1, factor);
    const dsMs = performance.now() - tMain1;
    const cRes = await runWorker(i0, i1, factor > 1);
    const tMain2 = performance.now();
    const refRes = refine(f0, f1, cRes.dx * factor, cRes.dy * factor, factor * 2 + 2, sp.dir === "xy");
    const refineMs = performance.now() - tMain2;
    const wallMs = +(performance.now() - tTotal0).toFixed(2);
    const mainThreadBlockedAfterMs = +(dsMs + refineMs).toFixed(2);
    const optErrPx = Math.abs(-refRes.dx - sp.sx) + Math.abs(-refRes.dy - sp.sy);

    const row = {
        case: sp.label,
        pixelsM: +((sp.w * sp.h) / 1e6).toFixed(2),
        frameRgbaMb: +((sp.w * sp.h * 4) / (1024 * 1024)).toFixed(1),
        mainThreadBlockedBeforeMs,
        rawErrPx,
        factor,
        mainThreadBlockedAfterMs,
        wallMs,
        optErrPx,
        rssMb: +(process.memoryUsage().rss / (1024 * 1024)).toFixed(1),
    };
    rows.push(row);
    console.log(JSON.stringify(row));
}

await worker.terminate();
fs.mkdirSync("/tmp/screenx-ui", { recursive: true });
fs.writeFileSync("/tmp/screenx-ui/bench-long-screenshot.json", JSON.stringify(rows, null, 2));
