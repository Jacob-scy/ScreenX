import { describe, expect, it } from "vitest";
import {
    DEFAULT_ANNOTATION_ATTRS,
    DEFAULT_ANNOTATION_FILL_COLOR,
    DEFAULT_SHAPE_PROPS,
    mergeShapeStyleUpdate,
} from "../lib/annotation-defaults";

describe("annotation-defaults - 形状标注默认透明填充与样式记忆", () => {
    it("新配置下默认填充颜色为透明（#0000），矩形/圆形标注不遮挡框内文字", () => {
        expect(DEFAULT_ANNOTATION_FILL_COLOR).toBe("#0000");
        expect(DEFAULT_ANNOTATION_ATTRS.填充颜色).toBe("#0000");
        expect(DEFAULT_ANNOTATION_ATTRS.边框颜色).toBeTruthy();
        expect(DEFAULT_ANNOTATION_ATTRS.边框宽度).toBeGreaterThan(0);
    });

    it("特殊形状（遮罩、序号、箭头）仍保留各自预期默认属性", () => {
        expect(DEFAULT_SHAPE_PROPS.mask?.fc).toBe("#0005");
        expect(DEFAULT_SHAPE_PROPS.number?.fc).toBe("#fff");
        expect(DEFAULT_SHAPE_PROPS.arrow?.sw).toBe(3);
    });

    it("仅修改边框颜色或宽度时保留透明填充，修改填充后记住上次填充设置", () => {
        const afterStrokeChange = mergeShapeStyleUpdate(
            undefined,
            { fill: null, stroke: "#ff3b30", sw: 3 },
            {
                fc: DEFAULT_ANNOTATION_ATTRS.填充颜色,
                sc: DEFAULT_ANNOTATION_ATTRS.边框颜色,
                sw: DEFAULT_ANNOTATION_ATTRS.边框宽度,
            },
        );
        expect(afterStrokeChange).toEqual({
            fc: "#0000",
            sc: "#ff3b30",
            sw: 3,
        });

        const afterFillChange = mergeShapeStyleUpdate(
            afterStrokeChange,
            { fill: "#ffee0044", stroke: null, sw: null },
            {
                fc: DEFAULT_ANNOTATION_ATTRS.填充颜色,
                sc: DEFAULT_ANNOTATION_ATTRS.边框颜色,
                sw: DEFAULT_ANNOTATION_ATTRS.边框宽度,
            },
        );
        expect(afterFillChange).toEqual({
            fc: "#ffee0044",
            sc: "#ff3b30",
            sw: 3,
        });
    });
});
