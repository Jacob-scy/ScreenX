import type { setting } from "../src/ShareTypes";

/**
 * 形状标注默认透明填充（仅保留边框，不遮挡框内文字）
 */
export const DEFAULT_ANNOTATION_FILL_COLOR = "#0000";

export const DEFAULT_ANNOTATION_ATTRS: setting["图像编辑"]["默认属性"] = {
    填充颜色: DEFAULT_ANNOTATION_FILL_COLOR,
    边框颜色: "#333",
    边框宽度: 1,
    画笔颜色: "#333",
    画笔粗细: 2,
};

export const DEFAULT_SHAPE_PROPS: setting["图像编辑"]["形状属性"] = {
    arrow: { sw: 3 },
    mask: { fc: "#0005" },
    number: { fc: "#fff" },
};

export type ShapeStyleEntry = {
    fc?: string;
    sc?: string;
    sw?: number;
    shadow?: number;
};

export function mergeShapeStyleUpdate(
    current: ShapeStyleEntry | undefined,
    patch: { fill?: string | null; stroke?: string | null; sw?: number | null },
    fallback: { fc: string; sc: string; sw: number },
): Required<Pick<ShapeStyleEntry, "fc" | "sc" | "sw">> {
    return {
        fc: patch.fill ?? current?.fc ?? fallback.fc,
        sc: patch.stroke ?? current?.sc ?? fallback.sc,
        sw: patch.sw ?? current?.sw ?? fallback.sw,
    };
}
