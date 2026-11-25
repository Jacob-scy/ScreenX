const fs = require("node:fs") as typeof import("fs");
const os = require("node:os") as typeof import("os");
const path = require("node:path") as typeof import("path");

export const SCREENX_TEMP_DIR_NAME = "ScreenX";

export function getScreenXTempDir(baseTmpDir: string = os.tmpdir()): string {
    return path.join(baseTmpDir, SCREENX_TEMP_DIR_NAME);
}

/**
 * 将截屏图像写入 ScreenX 统一临时目录（确保父目录存在），成功落盘后再触发打开回调。
 * 修复原 /Screenshot/tmp.png 父目录缺失导致写入静默失败及退出无法回收的问题。
 */
export function writeTempScreenshot(
    dataBuffer: Uint8Array,
    onReady: (filePath: string) => void,
    options?: {
        baseTmpDir?: string;
        fileName?: string;
        onError?: (err: Error) => void;
    },
): string {
    const dir = getScreenXTempDir(options?.baseTmpDir);
    const fileName = options?.fileName ?? "tmp.png";
    const filePath = path.join(dir, fileName);

    try {
        fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("[openApp] 创建临时目录失败:", err);
        options?.onError?.(err);
        return filePath;
    }

    fs.writeFile(filePath, dataBuffer, (err) => {
        if (err) {
            console.error("[openApp] 写入临时截图失败:", err);
            options?.onError?.(err);
            return;
        }
        onReady(filePath);
    });

    return filePath;
}
