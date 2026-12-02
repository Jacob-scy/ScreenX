import { describe, expect, it } from "vitest";
import {
    computeMacOverlayBoundsCheck,
    computeMacOverlayZoom,
    decideMacWindowRestoreAction,
    detectSuspectedBlankOrWallpaperFrame,
    normalizeMacAcceleratorFromKeyEvent,
    pickMacTargetDisplay,
    selectMacWindowsToHide,
} from "../lib/mac-capture-utils";

describe("mac-capture-utils", () => {
    describe("pickMacTargetDisplay & computeMacOverlayBoundsCheck", () => {
        const displays = [
            { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
            { id: 2, bounds: { x: 1920, y: 0, width: 1512, height: 982 } },
        ];

        it("picks display containing cursor when no preferredId is given", () => {
            expect(pickMacTargetDisplay(displays, { x: 2100, y: 400 })?.id).toBe(
                2,
            );
            expect(pickMacTargetDisplay(displays, { x: 100, y: 100 })?.id).toBe(
                1,
            );
        });

        it("respects preferredId when present", () => {
            expect(
                pickMacTargetDisplay(displays, { x: 2100, y: 400 }, 1)?.id,
            ).toBe(1);
        });

        it("detects bounds mismatch beyond tolerance", () => {
            expect(
                computeMacOverlayBoundsCheck(
                    { x: 0, y: 0, width: 1920, height: 1080 },
                    { x: 0, y: 0, width: 1920, height: 1080 },
                ).ok,
            ).toBe(true);
            const bad = computeMacOverlayBoundsCheck(
                { x: 0, y: 25, width: 1920, height: 560 },
                { x: 0, y: 0, width: 1920, height: 1080 },
            );
            expect(bad.ok).toBe(false);
            expect(bad.mismatch.dh).toBe(520);
        });
    });

    describe("computeMacOverlayZoom", () => {
        it("fits exact 2x Retina canvas to logical viewport", () => {
            const res = computeMacOverlayZoom(3840, 2160, 1920, 1080, 2);
            expect(res.zoom).toBeCloseTo(0.5, 4);
            expect(res.ratio).toBeCloseTo(2.0, 4);
            expect(res.aspectMismatch).toBe(false);
        });

        it("flags slight aspect mismatch (e.g. 3531x1973 on 1920x1080)", () => {
            const res = computeMacOverlayZoom(3531, 1973, 1920, 1080, 2);
            expect(res.aspectMismatch).toBe(true);
            expect(res.zoomX * 3531).toBeCloseTo(1920, 1);
            expect(res.zoomY * 1973).toBeCloseTo(1080, 1);
        });
    });

    describe("selectMacWindowsToHide & decideMacWindowRestoreAction", () => {
        const candidates = [
            { id: 1, kind: "editor" as const, visible: true },
            { id: 2, kind: "setting" as const, visible: true },
            { id: 3, kind: "ding" as const, visible: true },
            { id: 4, kind: "clip" as const, visible: true },
            { id: 5, kind: "editor" as const, visible: false },
        ];

        it("keeps ding windows visible by default and hides editor/setting", () => {
            expect(selectMacWindowsToHide(candidates, false)).toEqual([1, 2]);
        });

        it("hides ding windows when hideDing is enabled", () => {
            expect(selectMacWindowsToHide(candidates, true)).toEqual([1, 2, 3]);
        });

        it("restores inactive on cancel/copy/save and focuses editor on ocr/editor", () => {
            expect(decideMacWindowRestoreAction("cancel", 2)).toEqual({
                restoreInactive: true,
                focusEditor: false,
            });
            expect(decideMacWindowRestoreAction("copy", 1)).toEqual({
                restoreInactive: true,
                focusEditor: false,
            });
            expect(decideMacWindowRestoreAction("ocr", 1)).toEqual({
                restoreInactive: true,
                focusEditor: true,
            });
            expect(decideMacWindowRestoreAction("editor", 1)).toEqual({
                restoreInactive: true,
                focusEditor: true,
            });
        });
    });

    describe("detectSuspectedBlankOrWallpaperFrame", () => {
        it("flags flat/blank solid frames", () => {
            const w = 160;
            const h = 90;
            const flat = new Uint8Array(w * h * 4).fill(240);
            const res = detectSuspectedBlankOrWallpaperFrame(flat, w, h, 3);
            expect(res.suspected).toBe(true);
            expect(res.reason).toBe("flat-blank");
        });

        it("accepts rich desktop frames with UI edges", () => {
            const w = 160;
            const h = 90;
            const buf = new Uint8Array(w * h * 4);
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const off = (y * w + x) * 4;
                    const v = ((x >> 2) ^ (y >> 2)) & 1 ? 230 : 30;
                    buf[off] = v;
                    buf[off + 1] = v;
                    buf[off + 2] = v;
                    buf[off + 3] = 255;
                }
            }
            const res = detectSuspectedBlankOrWallpaperFrame(buf, w, h, 4);
            expect(res.suspected).toBe(false);
            expect(res.reason).toBe("ok");
        });
    });

    describe("normalizeMacAcceleratorFromKeyEvent", () => {
        it("normalizes Option/Command + letter/digit via e.code even if e.key is mangled", () => {
            expect(
                normalizeMacAcceleratorFromKeyEvent({
                    code: "KeyA",
                    key: "å",
                    altKey: true,
                    metaKey: true,
                }),
            ).toBe("Alt+Command+A");
            expect(
                normalizeMacAcceleratorFromKeyEvent({
                    code: "Digit4",
                    key: "$",
                    shiftKey: true,
                    metaKey: true,
                }),
            ).toBe("Shift+Command+4");
            expect(
                normalizeMacAcceleratorFromKeyEvent({
                    code: "MetaLeft",
                    key: "Meta",
                    metaKey: true,
                }),
            ).toBeNull();
        });
    });
});
