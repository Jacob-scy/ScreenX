/**
 * OCR 检测框阅读顺序重构（纯函数，无 Electron / DOM 依赖，可单测）。
 *
 * 背景：离线 OCR（esearch-ocr）在排版分析阶段会把相邻的文本行合并进同一个段落，
 * 表格/票据这类“一行一条记录”的场景里，相邻行容易被粘连成一段。本模块基于检测框
 * 几何位置，把检测框重新按“视觉行”聚类并按阅读顺序（先上后下、行内先左后右）排列，
 * 供渲染层组装逐行文本时使用，缓解行/列粘连。
 */

export type OcrPoint = [number, number];
export type OcrBox = [OcrPoint, OcrPoint, OcrPoint, OcrPoint];

export interface OcrTextBox {
    text: string;
    box: OcrBox;
}

const boxY = (box: OcrBox): number[] => box.map((p) => p[1]);
const boxX = (box: OcrBox): number[] => box.map((p) => p[0]);

const top = (box: OcrBox): number => Math.min(...boxY(box));
const left = (box: OcrBox): number => Math.min(...boxX(box));
const height = (box: OcrBox): number =>
    Math.max(...boxY(box)) - Math.min(...boxY(box));
const centerY = (box: OcrBox): number =>
    (Math.max(...boxY(box)) + Math.min(...boxY(box))) / 2;

/** 行高中位数，作为“同一视觉行”聚类容差的基准。 */
function medianHeight(lines: OcrTextBox[]): number {
    const hs = lines.map((l) => height(l.box)).sort((a, b) => a - b);
    const mid = Math.floor(hs.length / 2);
    return hs.length % 2 === 1 ? hs[mid] : (hs[mid - 1] + hs[mid]) / 2;
}

/**
 * 将检测框按阅读顺序重构为逐行框：
 * 1. 先按顶部纵坐标、再按左侧横坐标排序；
 * 2. 以行中心纵坐标聚类为同一视觉行（容差 = 行高中位数 * rowToleranceRatio，下限 4px）；
 * 3. 每个视觉行内部按左侧横坐标排序。
 *
 * @param input OCR 检测框（text + box）
 * @param rowToleranceRatio 行中心聚类容差相对行高的比例，默认 0.6
 */
export function reconstructReadingLines(
    input: OcrTextBox[],
    rowToleranceRatio = 0.6,
): OcrTextBox[] {
    const lines = input.filter(
        (l) =>
            l &&
            typeof l.text === "string" &&
            l.text.trim() !== "" &&
            Array.isArray(l.box),
    );
    if (lines.length === 0) return [];

    const baseH = medianHeight(lines);
    const tolerance = Math.max(baseH * rowToleranceRatio, 4);

    const sorted = [...lines].sort(
        (a, b) => top(a.box) - top(b.box) || left(a.box) - left(b.box),
    );

    const rows: OcrTextBox[][] = [];
    for (const line of sorted) {
        const cy = centerY(line.box);
        const row = rows.find((r) => Math.abs(centerY(r[0].box) - cy) <= tolerance);
        if (row) {
            row.push(line);
        } else {
            rows.push([line]);
        }
    }

    return rows.flatMap((r) =>
        r.sort((a, b) => left(a.box) - left(b.box)),
    );
}

/** 等价于 `reconstructReadingLines(...).map(l => l.text).join("\n")`。 */
export function reconstructReadingText(
    input: OcrTextBox[],
    rowToleranceRatio?: number,
): string {
    return reconstructReadingLines(input, rowToleranceRatio)
        .map((l) => l.text)
        .join("\n");
}
