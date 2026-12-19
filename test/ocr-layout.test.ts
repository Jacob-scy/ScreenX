import { describe, expect, it } from "vitest";
import {
    reconstructReadingLines,
    reconstructReadingText,
    type OcrTextBox,
} from "../lib/ocr-layout";

/** 用 top/left/height 合成一个近似检测框（宽度给定，四点矩形）。 */
function box(top: number, left: number, h: number, w = 400) {
    return [
        [left, top],
        [left + w, top],
        [left + w, top + h],
        [left, top + h],
    ] as OcrTextBox["box"];
}

describe("reconstructReadingLines 阅读顺序重构", () => {
    it("单列堆叠的相邻行应保持逐行分离（不被粘连）", () => {
        const input: OcrTextBox[] = [
            { text: "购买方名称：上海某某科技有限公司", box: box(238, 61, 22) },
            { text: "销售方名称：杭州某某信息技术有限公司", box: box(292, 60, 26) },
            { text: "项目名称：信息技术服务费", box: box(349, 59, 24) },
        ];
        const lines = reconstructReadingLines(input);
        expect(lines.map((l) => l.text)).toEqual([
            "购买方名称：上海某某科技有限公司",
            "销售方名称：杭州某某信息技术有限公司",
            "项目名称：信息技术服务费",
        ]);
    });

    it("同一视觉行内的左右两格按从左到右排列，不同行按从上到下排列", () => {
        const input: OcrTextBox[] = [
            // 第二行（先乱序放入）
            { text: "右格B", box: box(220, 300, 24) },
            { text: "左格B", box: box(220, 60, 24) },
            // 第一行
            { text: "右格A", box: box(120, 300, 24) },
            { text: "左格A", box: box(120, 60, 24) },
        ];
        const lines = reconstructReadingLines(input);
        expect(lines.map((l) => l.text)).toEqual([
            "左格A",
            "右格A",
            "左格B",
            "右格B",
        ]);
    });

    it("发票样本实测框：重构出 9 条逐行文本且顺序正确", () => {
        // 坐标来自 evidence/C-ocr-box-inspect.txt（zh-invoice-sample.png）
        const input: OcrTextBox[] = [
            { text: "电子发票（普通发票）", box: box(37, 332, 34, 316) },
            { text: "发票号码：24312000000123456789", box: box(126, 60, 23) },
            { text: "开票日期：2026年11月20日", box: box(182, 60, 23) },
            { text: "购买方名称：上海某某科技有限公司", box: box(238, 61, 22) },
            { text: "销售方名称：杭州某某信息技术有限公司", box: box(292, 60, 26) },
            { text: "项目名称：信息技术服务费", box: box(349, 59, 24) },
            { text: "金额：¥12,800.00 税率：6% 税额：¥768.00", box: box(404, 60, 25) },
            { text: "价税合计(大写)：壹万叁仟伍佰陆拾捌圆整", box: box(461, 60, 24) },
            { text: "备注：本发票为测试样例，非真实票据", box: box(517, 60, 25) },
        ];
        const text = reconstructReadingText(input);
        expect(text).toBe(
            [
                "电子发票（普通发票）",
                "发票号码：24312000000123456789",
                "开票日期：2026年11月20日",
                "购买方名称：上海某某科技有限公司",
                "销售方名称：杭州某某信息技术有限公司",
                "项目名称：信息技术服务费",
                "金额：¥12,800.00 税率：6% 税额：¥768.00",
                "价税合计(大写)：壹万叁仟伍佰陆拾捌圆整",
                "备注：本发票为测试样例，非真实票据",
            ].join("\n"),
        );
    });

    it("空输入 / 非法框返回空数组，不抛异常", () => {
        expect(reconstructReadingLines([])).toEqual([]);
        expect(
            reconstructReadingLines([
                { text: "", box: box(0, 0, 20) },
                null as unknown as OcrTextBox,
            ]),
        ).toEqual([]);
    });
});
